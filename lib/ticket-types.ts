/**
 * 客服工单的**前端**载荷类型与状态口径。
 *
 * 为什么不直接从 `lib/tickets.ts` 导出：那个文件顶层 import 了 `@/lib/auth`
 * 与 `@/lib/prisma`，客户端组件一旦 import 它，Prisma client 就会被拖进浏览器
 * bundle。所以类型与展示口径单独放这里，代价是必须与服务端
 * `toTicketSummary` / `toTicketDetail` 的输出**逐字段对齐**：改一边就要改另一边。
 *
 * 状态标签、徽标配色与圆点都集中在此，用户端与后台共用一份，避免两个界面
 * 对同一个 `status` 说出两种话。
 */

export type TicketStatus = 'open' | 'replied' | 'closed';
export type TicketAuthorRole = 'user' | 'admin';

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: '处理中',
  replied: '已回复',
  closed: '已关闭',
};

/** 与 `lib/tickets.ts` 的 `TICKET_STATUS_LABELS` 必须一致（那里是权威来源）。 */
export function ticketStatusLabel(status: string): string {
  return TICKET_STATUS_LABELS[status as TicketStatus] ?? status;
}

/**
 * 状态徽标配色。全部走语义 token 或成对 `dark:` 变体——`theme-sweep.mjs`
 * 会抓「明暗两主题下墨色不变而背景变了」的冻结色。
 */
const STATUS_BADGE: Record<TicketStatus, string> = {
  open: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  replied: 'border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  closed: 'border-border bg-muted/40 text-muted-foreground',
};

const STATUS_DOT: Record<TicketStatus, string> = {
  open: 'bg-amber-500',
  replied: 'bg-sky-500',
  closed: 'bg-foreground/30',
};

const FALLBACK_BADGE = 'border-border bg-muted/40 text-muted-foreground';

export function ticketStatusBadge(status: string): string {
  return STATUS_BADGE[status as TicketStatus] ?? FALLBACK_BADGE;
}

export function ticketStatusDot(status: string): string {
  return STATUS_DOT[status as TicketStatus] ?? STATUS_DOT.closed;
}

/** 后端 `summaryFromRow` / `detailFromRow` 的列表项载荷。 */
export type TicketSummaryPayload = {
  id: number;
  title: string;
  content: string;
  status: string;
  statusLabel: string;
  /** 最后一条客服回复的镜像，仅为兼容旧消费者；线程以 `messages` 为准。 */
  reply: string | null;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string;
  closedAt: string | null;
  /** 观看者一侧的未读：用户看是「客服回复了没看」，后台看是「用户发言了没看」。 */
  unread: boolean;
  messageCount: number;
  lastMessage: TicketMessagePayload | null;
  /** 仅后台列表返回。 */
  user?: { username: string; email?: string | null };
};

/** 后端 `detailFromRow` 的详情载荷：摘要 + 完整时间线。 */
export type TicketDetailPayload = TicketSummaryPayload & {
  messages: TicketMessagePayload[];
};

export type TicketMessagePayload = {
  id: number;
  ticketId: number;
  authorRole: TicketAuthorRole;
  authorName: string | null;
  content: string;
  createdAt: string;
  /**
   * `true` 表示这条发言是从旧的 `content` / `reply` 列合成出来的（历史工单或
   * 裸 INSERT 种子没有发言行）。渲染上不区分，只有 `id` 会是 0 / -1。
   */
  synthetic?: boolean;
};

export type TicketStats = {
  total: number;
  open: number;
  replied: number;
  closed: number;
  unread: number;
};

/** 与 `/api/admin/redeem-codes` 一致的列表信封。 */
export type TicketListEnvelope<T> = {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
  stats: TicketStats;
};

const EMPTY_STATS: TicketStats = { total: 0, open: 0, replied: 0, closed: 0, unread: 0 };

/** 后端返回非预期形状时给一个确定的空信封，而不是让页面 `.map` 崩掉。 */
export function asTicketEnvelope<T>(raw: unknown): TicketListEnvelope<T> {
  const data = (raw ?? {}) as Partial<TicketListEnvelope<T>>;
  return {
    list: Array.isArray(data.list) ? data.list : [],
    total: Number(data.total ?? 0),
    page: Number(data.page ?? 1),
    pageSize: Number(data.pageSize ?? 10),
    stats: { ...EMPTY_STATS, ...(data.stats ?? {}) },
  };
}

/** 时间线气泡上的短格式：月/日 时:分。`localeTag` 让客服页跟随五语切换。 */
export function formatTicketTime(value: string, localeTag = 'zh-CN'): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(localeTag, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 悬浮提示与后台表格用的完整格式；客服页传入当前语言标签。 */
export function formatTicketDateTime(value: string, localeTag = 'zh-CN'): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(localeTag);
}

/** 发言者的显示名：客服侧优先用快照名，用户侧用「我」。 */
export function ticketAuthorName(message: TicketMessagePayload, fallback = '客服'): string {
  if (message.authorRole === 'admin') return message.authorName || fallback;
  return message.authorName || '我';
}

/** 建单与追问的正文长度限制，与服务端 `CONTENT_MIN/MAX` 一致。 */
export const TICKET_CONTENT_MIN = 5;
export const TICKET_CONTENT_MAX = 2000;
export const TICKET_TITLE_MIN = 2;
export const TICKET_TITLE_MAX = 80;
