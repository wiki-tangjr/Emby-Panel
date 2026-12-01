import { NextResponse } from 'next/server';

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
  ticketSession,
  validateContent,
} from '@/lib/tickets';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 用户侧单张工单：详情（含线程）、追问、关单/重开。
 *
 * 所有分支都先做归属校验再谈业务：别人的工单一律 404 而不是 403，
 * 免得用返回码泄露「这张单子存在」这件事。
 */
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
  return '发言失败';
}

export async function GET(_request: Request, { params }: Ctx) {
  const session = await ticketSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (id === null) return NextResponse.json({ error: '无效参数' }, { status: 400 });

  try {
    const ticket = await prisma.ticket.findFirst({
      where: { id, userId: session.id },
      include: TICKET_DETAIL_INCLUDE,
    });
    if (!ticket) return NextResponse.json({ error: '工单不存在' }, { status: 404 });

    // 读详情就清掉自己那侧的未读；对方（客服）的红点不动。
    await markRead(id, 'user');
    return NextResponse.json(detailFromRow({ ...ticket, userUnread: false }, 'user'));
  } catch (error) {
    console.error('Load ticket failed:', error);
    return NextResponse.json({ error: '工单加载失败' }, { status: 500 });
  }
}

/** 用户在原工单下追问。已关闭的单子不允许发言（409），先重开再问。 */
export async function POST(request: Request, { params }: Ctx) {
  const session = await ticketSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (id === null) return NextResponse.json({ error: '无效参数' }, { status: 400 });

  let body: { content?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: '请求体格式错误' }, { status: 400 });
  }
  const content = validateContent(body.content);
  if (!content.ok) return NextResponse.json({ error: content.error }, { status: 400 });

  const owned = await prisma.ticket.findFirst({
    where: { id, userId: session.id },
    select: { id: true },
  });
  if (!owned) return NextResponse.json({ error: '工单不存在' }, { status: 404 });

  try {
    await appendMessage({
      ticketId: id,
      authorRole: 'user',
      authorName: session.username ?? null,
      content: content.value,
      // 用户追问把单子从「已回复」推回「处理中」。
      nextStatus: 'open',
    });
    const ticket = await prisma.ticket.findUnique({
      where: { id },
      include: TICKET_DETAIL_INCLUDE,
    });
    if (!ticket) return NextResponse.json({ error: '工单不存在' }, { status: 404 });
    return NextResponse.json(detailFromRow(ticket, 'user'));
  } catch (error) {
    const status = appendErrorStatus(error);
    if (status !== 500) {
      return NextResponse.json({ error: appendErrorMessage(error) }, { status });
    }
    console.error('Append ticket message failed:', error);
    return NextResponse.json({ error: '发言失败，请稍后重试' }, { status: 500 });
  }
}

/** 关单 / 重开。`status` 只接受 `closed` 与 `open`。 */
export async function PUT(request: Request, { params }: Ctx) {
  const session = await ticketSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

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
    const owned = await prisma.ticket.findFirst({
      where: { id, userId: session.id },
      select: { id: true, status: true },
    });
    if (!owned) return NextResponse.json({ error: '工单不存在' }, { status: 404 });
    if (owned.status === status) {
      return NextResponse.json({ error: '工单已处于该状态' }, { status: 409 });
    }

    const updated = await changeStatus({ ticketId: id, status, actorRole: 'user' });
    if (!updated) return NextResponse.json({ error: '工单不存在' }, { status: 404 });

    const row = await prisma.ticket.findUnique({ where: { id }, include: TICKET_LIST_INCLUDE });
    if (!row) return NextResponse.json({ error: '工单不存在' }, { status: 404 });
    return NextResponse.json(summaryFromRow(row, 'user'));
  } catch (error) {
    console.error('Update ticket status failed:', error);
    return NextResponse.json({ error: '状态更新失败' }, { status: 500 });
  }
}
