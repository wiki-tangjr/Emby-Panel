import type { Prisma } from '@prisma/client';

import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

/**
 * 客服工单的服务端逻辑。
 *
 * 上游没有工单模块（63 条路由的 manifest 里无 `tickets`，chunk 快照里搜不到
 * 「工单」），所以线程语义由我们自己定，但响应约定跟本项目其余接口保持一致：
 * 列表用 `{ list, total, page, pageSize, stats }`（同 `/api/admin/redeem-codes`），
 * 失败用 `{ error }` + 4xx（同旧的 `/api/support/tickets`，既有脚本依赖它）。
 *
 * 关键不变量，改这里之前先读：
 * 1. **每张工单的时间线里一定有建单首帖**。`Ticket.content` 是权威首帖，
 *    发言表只是它的镜像；历史工单由迁移回填，新建工单在事务里同时写两处。
 * 2. **`reply` 永远是最后一条客服回复的镜像**，不是权威来源。它存在的唯一
 *    理由是兼容旧前端与旧脚本（`load-failure-check.mjs` 断言它渲染出来）。
 * 3. **未读标记是双向的**：`adminUnread` 表示「用户发言了客服还没看」，
 *    `userUnread` 表示「客服回复了用户还没看」。只在**对方**发言时置位，
 *    在**自己**读详情时清零，否则红点会自己长出来。
 */

export const TICKET_STATUSES = ['open', 'replied', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: '处理中',
  replied: '已回复',
  closed: '已关闭',
};

/** 上游文案口径：标题 2-80、正文 5-2000。沿用旧接口的限制，避免放宽后旧数据不一致。 */
export const TITLE_MIN = 2;
export const TITLE_MAX = 80;
export const CONTENT_MIN = 5;
export const CONTENT_MAX = 2000;

/** 单张工单最多保留多少条发言：防止刷接口把线程撑成无限长。 */
export const MESSAGES_PER_TICKET_LIMIT = 200;
/** 一次追问/回复之间最小间隔（毫秒），挡连点与脚本空转。 */
export const MIN_MESSAGE_INTERVAL_MS = 1000;

export function isTicketStatus(value: unknown): value is TicketStatus {
  return typeof value === 'string' && (TICKET_STATUSES as readonly string[]).includes(value);
}

export type ValidateResult = { ok: true; value: string } | { ok: false; error: string };

export function validateTitle(raw: unknown): ValidateResult {
  const value = String(raw ?? '').trim();
  if (value.length < TITLE_MIN || value.length > TITLE_MAX) {
    return { ok: false, error: `标题长度需要在 ${TITLE_MIN}-${TITLE_MAX} 个字符之间` };
  }
  return { ok: true, value };
}

export function validateContent(raw: unknown): ValidateResult {
  const value = String(raw ?? '').trim();
  if (value.length < CONTENT_MIN || value.length > CONTENT_MAX) {
    return { ok: false, error: `内容长度需要在 ${CONTENT_MIN}-${CONTENT_MAX} 个字符之间` };
  }
  return { ok: true, value };
}

export type SessionLike = { id: number; role?: string; username?: string };

export async function ticketSession(): Promise<SessionLike | null> {
  const session = (await getSession()) as SessionLike | null;
  // `id` 可以合法地为 0（种子管理员），所以只有 `== null` 才算未登录。
  if (!session || session.id == null) return null;
  return session;
}

export type MessageAuthorRole = 'user' | 'admin';

export type TicketMessageRow = {
  id: number;
  ticketId: number;
  authorRole: string;
  authorName: string | null;
  content: string;
  createdAt: Date;
};

export type TicketThread = TicketMessageRow & { synthetic?: boolean };

/**
 * 时间线：有发言记录就用记录；没有就从 `content`（+ 旧 `reply`）合成。
 *
 * 合成分支不是历史包袱清理不干净，而是**必要的兜底**：迁移之后仍可能有
 * 直接写库的种子（`load-failure-check.mjs` 用裸 INSERT 造工单），若不合成，
 * 这些工单在 UI 上会变成「点开是空的」，而列表里明明有标题——正是本项目
 * 反复清理的那类「失败/缺失伪装成空态」。
 */
export function threadOf(ticket: {
  id: number;
  content: string;
  createdAt: Date;
  reply?: string | null;
  messages?: TicketMessageRow[];
}): TicketThread[] {
  const rows = ticket.messages ?? [];
  if (rows.length) {
    return [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id);
  }
  const out: TicketThread[] = [
    {
      id: 0,
      ticketId: ticket.id,
      authorRole: 'user',
      authorName: null,
      content: ticket.content,
      createdAt: ticket.createdAt,
      synthetic: true,
    },
  ];
  if (ticket.reply) {
    out.push({
      id: -1,
      ticketId: ticket.id,
      authorRole: 'admin',
      authorName: '客服',
      content: ticket.reply,
      // 旧模型没有回复时间，只能排在首帖之后（同秒，靠 id 稳定排序）。
      createdAt: ticket.createdAt,
      synthetic: true,
    });
  }
  return out;
}

export type CreateTicketInput = {
  userId: number;
  authorName?: string | null;
  title: string;
  content: string;
};

/** 建单：工单行与首帖必须同生同灭，否则会出现「有单无线程」的空详情。 */
export async function createTicket(input: CreateTicketInput) {
  return prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.create({
      data: {
        userId: input.userId,
        title: input.title,
        content: input.content,
        status: 'open',
        lastMessageAt: new Date(),
        userUnread: false,
        adminUnread: true,
      },
    });
    await tx.ticketMessage.create({
      data: {
        ticketId: ticket.id,
        authorRole: 'user',
        authorName: input.authorName ?? null,
        content: input.content,
        createdAt: ticket.createdAt,
      },
    });
    return ticket;
  });
}

export type AppendInput = {
  ticketId: number;
  authorRole: MessageAuthorRole;
  authorName?: string | null;
  content: string;
  /** 追加后的目标状态。客服回复默认 `replied`，用户追问默认 `open`。 */
  nextStatus?: TicketStatus;
};

/**
 * 追加一条发言，并在同一个事务里维护全部派生状态。
 *
 * 返回 `null` 表示工单不存在；抛 `TicketClosedError` 表示已关单不允许发言。
 * 这两个分支分开，是为了让路由给出不同的状态码（404 vs 409），而不是都变成
 * 一句「更新失败」——客服需要知道到底是单子没了还是被关了。
 */
export class TicketClosedError extends Error {
  constructor(message = '工单已关闭，请重新开启后再继续沟通') {
    super(message);
    this.name = 'TicketClosedError';
  }
}

export class TicketThrottledError extends Error {
  constructor(message = '发言太快了，请稍后再试') {
    super(message);
    this.name = 'TicketThrottledError';
  }
}

export class TicketFullError extends Error {
  constructor(message = `这张工单的对话已达 ${MESSAGES_PER_TICKET_LIMIT} 条上限，请新建工单继续`) {
    super(message);
    this.name = 'TicketFullError';
  }
}

export async function appendMessage(input: AppendInput) {
  const nextStatus = input.nextStatus ?? (input.authorRole === 'admin' ? 'replied' : 'open');
  return prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findUnique({
      where: { id: input.ticketId },
      include: { user: { select: { username: true } } },
    });
    if (!ticket) return null;
    if (ticket.status === 'closed') throw new TicketClosedError();

    const existing = await tx.ticketMessage.findMany({
      where: { ticketId: ticket.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MESSAGES_PER_TICKET_LIMIT + 1,
    });
    if (existing.length >= MESSAGES_PER_TICKET_LIMIT) throw new TicketFullError();
    const last = existing[0];
    if (last && Date.now() - last.createdAt.getTime() < MIN_MESSAGE_INTERVAL_MS) {
      throw new TicketThrottledError();
    }

    /**
     * 首帖自愈：发言表为空的工单（迁移之后仍可能出现的裸 INSERT 种子，例如
     * `load-failure-check.mjs`）在追加第一条发言前，先把 `content` 落成一行。
     * 不补的话 `threadOf` 会走「有记录」分支，建单首帖就此从时间线里消失——
     * 正是本文件开头声明的不变量 1 要防的事。
     */
    if (existing.length === 0) {
      await tx.ticketMessage.create({
        data: {
          ticketId: ticket.id,
          authorRole: 'user',
          authorName: ticket.user?.username ?? null,
          content: ticket.content,
          createdAt: ticket.createdAt,
        },
      });
      // 旧 `reply` 也要一起落行：只补首帖的话，历史客服回复会在这次追加之后
      // 从时间线里消失（不变量 2 同样适用于裸种子）。旧模型没有回复时间，
      // 只能放在首帖之后 1ms，保证正序里排在首帖与本次新发言之间。
      if (ticket.reply) {
        await tx.ticketMessage.create({
          data: {
            ticketId: ticket.id,
            authorRole: 'admin',
            authorName: '客服',
            content: ticket.reply,
            createdAt: new Date(ticket.createdAt.getTime() + 1),
          },
        });
      }
    }

    const message = await tx.ticketMessage.create({
      data: {
        ticketId: ticket.id,
        authorRole: input.authorRole,
        authorName: input.authorName ?? null,
        content: input.content,
      },
    });
    const now = message.createdAt;
    await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        status: nextStatus,
        lastMessageAt: now,
        updatedAt: now,
        // 镜像「最后一条客服回复」，供列表预览与旧消费者使用。
        ...(input.authorRole === 'admin' ? { reply: input.content } : {}),
        // 对方发言才置未读；自己发言时反而要清掉自己那侧的未读。
        ...(input.authorRole === 'admin'
          ? { userUnread: true, adminUnread: false }
          : { adminUnread: true, userUnread: false }),
        closedAt: null,
      },
    });
    return message;
  });
}

export type StatusChange = {
  ticketId: number;
  status: TicketStatus;
  /** 谁点的关单，用来决定清哪一侧的未读。 */
  actorRole: MessageAuthorRole;
};

/** 关单 / 重开。重开必须回到 `open`（重新等客服处理），不是回到上一个状态。 */
export async function changeStatus(input: StatusChange) {
  return prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findUnique({ where: { id: input.ticketId } });
    if (!ticket) return null;
    if (ticket.status === input.status) return ticket;
    const now = new Date();
    return tx.ticket.update({
      where: { id: ticket.id },
      data: {
        status: input.status,
        updatedAt: now,
        closedAt: input.status === 'closed' ? now : null,
        // 关单时两侧未读都清掉：单子都不看了，红点留着只会误导。
        // 重开时按发起人身份把未读交给对方。
        ...(input.status === 'closed'
          ? { userUnread: false, adminUnread: false }
          : input.actorRole === 'user'
            ? { adminUnread: true, userUnread: false }
            : { adminUnread: false, userUnread: true }),
      },
    });
  });
}

/** 读详情时清掉自己这一侧的未读。对方那侧不动，否则红点会互相清。 */
export async function markRead(ticketId: number, readerRole: MessageAuthorRole) {
  const data = readerRole === 'user' ? { userUnread: false } : { adminUnread: false };
  return prisma.ticket.update({ where: { id: ticketId }, data }).catch(() => null);
}

export type AdminTicketFilter = {
  status?: string | null;
  unread?: string | null;
  query?: string | null;
  page?: number;
  pageSize?: number;
};

/** 后台列表筛选。未知状态值按 `all` 处理，而不是报错——筛选器不该让页面 500。 */
export function adminTicketWhere(filter: AdminTicketFilter) {
  const where: Record<string, unknown> = {};
  if (filter.status && isTicketStatus(filter.status)) where.status = filter.status;
  if (filter.unread === 'true') where.adminUnread = true;
  else if (filter.unread === 'false') where.adminUnread = false;
  const query = String(filter.query ?? '').trim();
  if (query) {
    where.OR = [
      { title: { contains: query } },
      { content: { contains: query } },
      { user: { is: { username: { contains: query } } } },
    ];
  }
  return where;
}

export function pageOf(page: unknown, pageSize: unknown, maxPageSize = 100) {
  const rawPage = Number(page ?? 1);
  const rawSize = Number(pageSize ?? 10);
  return {
    page: Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1,
    pageSize: Number.isFinite(rawSize)
      ? Math.min(maxPageSize, Math.max(1, Math.trunc(rawSize)))
      : 10,
  };
}

/** 列表项载荷：不含整条线程，只带最后一条发言做预览，避免列表请求放大。 */
export function toTicketSummary(ticket: {
  id: number;
  title: string;
  content: string;
  status: string;
  reply: string | null;
  createdAt: Date;
  updatedAt: Date;
  lastMessageAt: Date;
  userUnread: boolean;
  adminUnread: boolean;
  closedAt: Date | null;
  messageCount?: number;
  lastMessage?: TicketMessageRow | null;
  user?: { username: string; email?: string | null } | null;
}, viewer: MessageAuthorRole) {
  const last = ticket.lastMessage ?? null;
  return {
    id: ticket.id,
    title: ticket.title,
    content: ticket.content,
    status: ticket.status,
    statusLabel: TICKET_STATUS_LABELS[ticket.status as TicketStatus] ?? ticket.status,
    reply: ticket.reply,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    lastMessageAt: ticket.lastMessageAt,
    closedAt: ticket.closedAt,
    unread: viewer === 'user' ? ticket.userUnread : ticket.adminUnread,
    messageCount: ticket.messageCount ?? 0,
    lastMessage: last
      ? {
          authorRole: last.authorRole,
          authorName: last.authorName,
          // 预览截断，列表里不需要整段正文。
          content: last.content.length > 120 ? `${last.content.slice(0, 120)}…` : last.content,
          createdAt: last.createdAt,
        }
      : null,
    ...(ticket.user ? { user: ticket.user } : {}),
  };
}

/** 详情载荷：带完整线程（合成兜底已在 `threadOf` 里处理）。 */
export function toTicketDetail(
  ticket: Parameters<typeof toTicketSummary>[0] & { messages?: TicketMessageRow[] },
  viewer: MessageAuthorRole,
) {
  return {
    ...toTicketSummary(ticket, viewer),
    messages: threadOf(ticket),
  };
}

/** Prisma 查询行：`_count` 与 `messages` 是 include 带出来的派生字段。 */
type TicketRow = {
  id: number;
  title: string;
  content: string;
  status: string;
  reply: string | null;
  createdAt: Date;
  updatedAt: Date;
  lastMessageAt: Date;
  userUnread: boolean;
  adminUnread: boolean;
  closedAt: Date | null;
  _count?: { messages: number } | null;
  messages?: TicketMessageRow[] | null;
  user?: { username: string; email?: string | null } | null;
};

/**
 * 列表查询：只带最后一条发言做预览，不把整条线程拉出来。
 * 类型标注用 Prisma 自己的 `TicketInclude`，不能写 `as const`——那会让
 * `orderBy` 数组变成 readonly，Prisma 的入参类型不收。
 */
export const TICKET_LIST_INCLUDE: Prisma.TicketInclude = {
  user: { select: { username: true, email: true } },
  _count: { select: { messages: true } },
  messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
};

/** 详情查询：整条线程按时间正序。 */
export const TICKET_DETAIL_INCLUDE: Prisma.TicketInclude = {
  user: { select: { username: true, email: true } },
  _count: { select: { messages: true } },
  messages: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
};

function baseOf(row: TicketRow) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    status: row.status,
    reply: row.reply,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastMessageAt: row.lastMessageAt,
    closedAt: row.closedAt,
    userUnread: row.userUnread,
    adminUnread: row.adminUnread,
    messageCount: row._count?.messages ?? 0,
    ...(row.user ? { user: row.user } : {}),
  };
}

/**
 * 没有发言行的工单（裸 INSERT 种子）在列表里也要有预览与条数，否则列表说
 * 「0 条对话」而详情画出 2 条时间线——同一张单在两个界面自相矛盾。
 * 取值与 `threadOf` 的合成分支保持一致：有 `reply` 就算两条、预览取回复。
 */
function syntheticLastOf(row: TicketRow) {
  const content = row.reply ?? row.content;
  return {
    id: -1,
    ticketId: row.id,
    authorRole: row.reply ? 'admin' : 'user',
    authorName: row.reply ? '客服' : null,
    content,
    createdAt: row.lastMessageAt,
  } satisfies TicketMessageRow;
}

/** 列表行 -> 载荷。`messages` 里只有最后一条（desc）。 */
export function summaryFromRow(row: TicketRow, viewer: MessageAuthorRole) {
  const [lastMessage] = row.messages ?? [];
  const hasRows = (row.messages ?? []).length > 0;
  return toTicketSummary(
    {
      ...baseOf(row),
      lastMessage: lastMessage ?? syntheticLastOf(row),
      // `_count` 只统计真实发言行，合成时间线要另外补上。
      messageCount: hasRows ? row._count?.messages ?? 0 : row.reply ? 2 : 1,
    },
    viewer,
  );
}

/** 详情行 -> 载荷。`messages` 是正序全量，末元素即最后一条。 */
export function detailFromRow(row: TicketRow, viewer: MessageAuthorRole) {
  const messages = row.messages ?? [];
  // 摘要部分与列表同口径（含裸种子的合成预览），线程交给 `threadOf`。
  const summary = toTicketSummary(
    {
      ...baseOf(row),
      lastMessage: messages.length ? messages[messages.length - 1] : syntheticLastOf(row),
      messageCount: messages.length ? row._count?.messages ?? 0 : row.reply ? 2 : 1,
    },
    viewer,
  );
  return { ...summary, messages: threadOf({ ...row, messages }) };
}
