import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import {
  adminTicketWhere,
  pageOf,
  summaryFromRow,
  TICKET_LIST_INCLUDE,
} from '@/lib/tickets';

/**
 * 后台工单列表：筛选（状态 / 未读 / 关键词）+ 分页 + 统计。
 *
 * 统计口径与列表筛选**解耦**：stats 始终按全站工单算，否则「未读 3 条」这种
 * 数字会随当前筛选漂移，客服看到的待处理量就不可信了。
 */
export async function GET(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(request.url);
  const { page, pageSize } = pageOf(searchParams.get('page'), searchParams.get('pageSize'));
  const where = adminTicketWhere({
    status: searchParams.get('status'),
    unread: searchParams.get('unread'),
    query: searchParams.get('query'),
    page,
    pageSize,
  });

  try {
    const [rows, total, grouped, unread] = await Promise.all([
      prisma.ticket.findMany({
        where,
        include: TICKET_LIST_INCLUDE,
        orderBy: [{ adminUnread: 'desc' }, { lastMessageAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.ticket.count({ where }),
      prisma.ticket.groupBy({ by: ['status'], _count: true }),
      prisma.ticket.count({ where: { adminUnread: true } }),
    ]);

    return NextResponse.json({
      list: rows.map((row) => summaryFromRow(row, 'admin')),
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
