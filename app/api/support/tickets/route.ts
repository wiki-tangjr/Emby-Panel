import { NextResponse } from 'next/server';

import { prisma } from '@/lib/prisma';
import {
  createTicket,
  pageOf,
  summaryFromRow,
  TICKET_LIST_INCLUDE,
  ticketSession,
  validateContent,
  validateTitle,
} from '@/lib/tickets';

/**
 * 用户端工单列表与建单。
 *
 * 响应信封与 `/api/admin/redeem-codes` 一致（`{ list, total, page, pageSize,
 * stats }`），失败沿用旧口径 `{ error }` + 4xx——`load-failure-check.mjs` 与
 * `verify.mjs` 都按这个约定断言。
 */
export async function GET(request: Request) {
  const session = await ticketSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const { page, pageSize } = pageOf(searchParams.get('page'), searchParams.get('pageSize'));
  const status = searchParams.get('status');
  const where: Record<string, unknown> = { userId: session.id };
  if (status === 'open' || status === 'replied' || status === 'closed') where.status = status;

  try {
    const [rows, total, grouped, unread] = await Promise.all([
      prisma.ticket.findMany({
        where,
        include: TICKET_LIST_INCLUDE,
        orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.ticket.count({ where }),
      prisma.ticket.groupBy({ by: ['status'], where: { userId: session.id }, _count: true }),
      prisma.ticket.count({ where: { userId: session.id, userUnread: true } }),
    ]);

    return NextResponse.json({
      list: rows.map((row) => summaryFromRow(row, 'user')),
      total,
      page,
      pageSize,
      stats: {
        total: grouped.reduce((sum, row) => sum + row._count, 0),
        open: grouped.find((row) => row.status === 'open')?._count ?? 0,
        replied: grouped.find((row) => row.status === 'replied')?._count ?? 0,
        closed: grouped.find((row) => row.status === 'closed')?._count ?? 0,
        unread,
      },
    });
  } catch (error) {
    console.error('Fetch tickets failed:', error);
    return NextResponse.json({ error: 'Failed to fetch tickets' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await ticketSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let body: { title?: unknown; content?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: '请求体格式错误' }, { status: 400 });
  }

  const title = validateTitle(body.title);
  if (!title.ok) return NextResponse.json({ error: title.error }, { status: 400 });
  const content = validateContent(body.content);
  if (!content.ok) return NextResponse.json({ error: content.error }, { status: 400 });

  try {
    const ticket = await createTicket({
      userId: session.id,
      authorName: session.username ?? null,
      title: title.value,
      content: content.value,
    });
    return NextResponse.json(ticket);
  } catch (error) {
    console.error('Create ticket failed:', error);
    return NextResponse.json({ error: 'Failed to create ticket' }, { status: 500 });
  }
}
