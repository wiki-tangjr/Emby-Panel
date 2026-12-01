import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

/**
 * The signed-in user's own rebate ledger: settled rows are what actually landed
 * in the wallet, reversed rows are commissions clawed back when an order was
 * cancelled. Payout history is included so the user can see both at once.
 */
export async function GET(request: Request) {
  const session: any = await getSession();
  if (session?.id == null) return NextResponse.json({ error: '请先登录' }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 20, minPageSize: 5 },
  );

  const [user, total, rows, settled, withdrawals] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session.id },
      select: { commissionBalance: true },
    }),
    prisma.commissionLog.count({ where: { inviterId: session.id } }),
    prisma.commissionLog.findMany({
      where: { inviterId: session.id },
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { createdAt: 'desc' },
      include: { invitee: { select: { username: true } } },
    }),
    prisma.commissionLog.aggregate({
      where: { inviterId: session.id, status: 'settled' },
      _sum: { amount: true },
      _count: true,
    }),
    prisma.withdrawRequest.findMany({
      where: { userId: session.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
  ]);

  return NextResponse.json({
    page,
    pageSize,
    total,
    commissionBalance: Number(user?.commissionBalance || 0),
    stats: {
      settledAmount: Number(settled._sum.amount || 0),
      settledCount: settled._count || 0,
    },
    list: rows.map((row) => ({
      id: row.id,
      orderId: row.orderId,
      invitee: row.invitee?.username || `#${row.inviteeId}`,
      amount: row.amount,
      rate: row.rate,
      orderAmount: row.orderAmount,
      target: row.target,
      status: row.status,
      createdAt: row.createdAt,
    })),
    withdrawals: withdrawals.map((row) => ({
      id: row.id,
      amount: row.amount,
      method: row.method,
      account: row.account,
      status: row.status,
      note: row.note,
      createdAt: row.createdAt,
      handledAt: row.handledAt,
    })),
  });
}
