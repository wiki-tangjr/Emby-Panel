import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import {
  appendMessage,
  changeStatus,
  detailFromRow,
  markRead,
  summaryFromRow,
  TICKET_DETAIL_INCLUDE,
  TICKET_LIST_INCLUDE,
  TicketClosedError,
  TicketFullError,
  TicketThrottledError,
  validateContent,
} from '@/lib/tickets';

type Ctx = { params: Promise<{ id: string }> };

/** 后台单张工单：详情（读详情即清客服侧未读）、回复、状态变更。 */
function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id >= 1 ? id : null;
}

function appendErrorStatus(error: unknown) {
  if (error instanceof TicketClosedError) return 409;
  if (error instanceof TicketThrottledError) return 429;
  if (error instanceof TicketFullError) return 409;
  return 500;
}

function appendErrorMessage(error: unknown) {
  if (
    error instanceof TicketClosedError
    || error instanceof TicketThrottledError
    || error instanceof TicketFullError
  ) {
    return error.message;
  }
  return '回复失败';
}

export async function GET(_request: Request, { params }: Ctx) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (id === null) return NextResponse.json({ error: '无效参数' }, { status: 400 });

  try {
    const ticket = await prisma.ticket.findUnique({ where: { id }, include: TICKET_DETAIL_INCLUDE });
    if (!ticket) return NextResponse.json({ error: '工单不存在' }, { status: 404 });

    await markRead(id, 'admin');
    return NextResponse.json(detailFromRow({ ...ticket, adminUnread: false }, 'admin'));
  } catch (error) {
    console.error('Load ticket failed:', error);
    return NextResponse.json({ error: '工单加载失败' }, { status: 500 });
  }
}

/** 客服回复：追加一条 admin 发言，状态推到 `replied`，未读交给用户侧。 */
export async function POST(request: Request, { params }: Ctx) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (id === null) return NextResponse.json({ error: '无效参数' }, { status: 400 });

  let body: { content?: unknown; reply?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: '请求体格式错误' }, { status: 400 });
  }
  // 旧后台面板传 `reply`，新线程视图传 `content`：两者都收，避免升级期互相打空。
  const content = validateContent(body.content ?? body.reply);
  if (!content.ok) return NextResponse.json({ error: content.error }, { status: 400 });

  const exists = await prisma.ticket.findUnique({ where: { id }, select: { id: true } });
  if (!exists) return NextResponse.json({ error: '工单不存在' }, { status: 404 });

  try {
    await appendMessage({
      ticketId: id,
      authorRole: 'admin',
      authorName: auth.actor.username ?? '客服',
      content: content.value,
    });
    const ticket = await prisma.ticket.findUnique({ where: { id }, include: TICKET_DETAIL_INCLUDE });
    if (!ticket) return NextResponse.json({ error: '工单不存在' }, { status: 404 });
    return NextResponse.json(detailFromRow(ticket, 'admin'));
  } catch (error) {
    const status = appendErrorStatus(error);
    if (status !== 500) {
      return NextResponse.json({ error: appendErrorMessage(error) }, { status });
    }
    console.error('Reply ticket failed:', error);
    return NextResponse.json({ error: '回复失败，请稍后重试' }, { status: 500 });
  }
}

/** 关单 / 重开。用户侧也能关自己的单，这里额外允许客服代关。 */
export async function PUT(request: Request, { params }: Ctx) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (id === null) return NextResponse.json({ error: '无效参数' }, { status: 400 });

  let body: { status?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: '请求体格式错误' }, { status: 400 });
  }
  const status = String(body.status ?? '').trim().toLowerCase();
  if (status !== 'closed' && status !== 'open') {
    return NextResponse.json({ error: '不支持的目标状态' }, { status: 400 });
  }

  try {
    const existing = await prisma.ticket.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!existing) return NextResponse.json({ error: '工单不存在' }, { status: 404 });
    if (existing.status === status) {
      return NextResponse.json({ error: '工单已处于该状态' }, { status: 409 });
    }

    const updated = await changeStatus({ ticketId: id, status, actorRole: 'admin' });
    if (!updated) return NextResponse.json({ error: '工单不存在' }, { status: 404 });

    const row = await prisma.ticket.findUnique({ where: { id }, include: TICKET_LIST_INCLUDE });
    if (!row) return NextResponse.json({ error: '工单不存在' }, { status: 404 });
    return NextResponse.json(summaryFromRow(row, 'admin'));
  } catch (error) {
    console.error('Update ticket status failed:', error);
    return NextResponse.json({ error: '状态更新失败' }, { status: 500 });
  }
}
