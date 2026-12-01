import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { parsePagination } from '@/lib/pagination';

/** Admin ledger of automatically settled invite commissions. */
export async function GET(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(request.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 20, minPageSize: 5 },
  );
  const query = (searchParams.get('query') || '').trim();
  const status = (searchParams.get('status') || '').trim();

  const where: any = {};
  if (status === 'settled' || status === 'reversed') where.status = status;
  if (query) {
    const inviter = await prisma.user.findFirst({ where: { username: { contains: query } }, select: { id: true } });
    const invitee = await prisma.user.findFirst({ where: { username: { contains: query } }, select: { id: true } });
    const ids = [inviter?.id, invitee?.id].filter((v): v is number => v != null);
    where.OR = ids.length ? [{ inviterId: { in: ids } }, { inviteeId: { in: ids } }] : [];
  }

  const [total, rows, sumSettled, sumReversed, inviterCount] = await Promise.all([
    prisma.commissionLog.count({ where }),
    prisma.commissionLog.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { createdAt: 'desc' },
      include: {
        inviter: { select: { id: true, username: true } },
        invitee: { select: { id: true, username: true } },
      },
    }),
    prisma.commissionLog.aggregate({ where: { status: 'settled' }, _sum: { amount: true } }),
    prisma.commissionLog.aggregate({ where: { status: 'reversed' }, _sum: { amount: true } }),
    prisma.commissionLog.groupBy({ by: ['inviterId'], where: { status: 'settled' } }),
  ]);

  return NextResponse.json({
    total,
    page,
    pageSize,
    stats: {
      settledAmount: Number(sumSettled._sum.amount || 0),
      reversedAmount: Number(sumReversed._sum.amount || 0),
      records: total,
      activeInviters: inviterCount.length,
    },
    list: rows.map((row) => ({
      id: row.id,
      orderId: row.orderId,
      inviterId: row.inviterId,
      inviter: row.inviter?.username || `#${row.inviterId}`,
      inviteeId: row.inviteeId,
      invitee: row.invitee?.username || `#${row.inviteeId}`,
      amount: row.amount,
      rate: row.rate,
      orderAmount: row.orderAmount,
      target: row.target,
      status: row.status,
      createdAt: row.createdAt,
    })),
  });
}
