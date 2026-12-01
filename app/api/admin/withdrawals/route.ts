import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { parsePagination } from '@/lib/pagination';

/** Admin queue of rebate payout requests. */
export async function GET(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(request.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 20, minPageSize: 5 },
  );
  const status = (searchParams.get('status') || '').trim();
  const query = (searchParams.get('query') || '').trim();

  const where: any = {};
  if (['pending', 'approved', 'rejected'].includes(status)) where.status = status;
  if (query) where.user = { username: { contains: query } };

  const [total, rows, pendingCount, pendingAmount, paidAmount] = await Promise.all([
    prisma.withdrawRequest.count({ where }),
    prisma.withdrawRequest.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      include: { user: { select: { id: true, username: true, email: true } } },
    }),
    prisma.withdrawRequest.count({ where: { status: 'pending' } }),
    prisma.withdrawRequest.aggregate({ where: { status: 'pending' }, _sum: { amount: true } }),
    prisma.withdrawRequest.aggregate({ where: { status: 'approved' }, _sum: { amount: true } }),
  ]);

  return NextResponse.json({
    total,
    page,
    pageSize,
    stats: {
      pendingCount,
      pendingAmount: Number(pendingAmount._sum.amount || 0),
      paidAmount: Number(paidAmount._sum.amount || 0),
    },
    list: rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      username: row.user?.username || `#${row.userId}`,
      email: row.user?.email || null,
      amount: row.amount,
      method: row.method,
      account: row.account,
      note: row.note,
      status: row.status,
      handledBy: row.handledBy,
      handledAt: row.handledAt,
      createdAt: row.createdAt,
    })),
  });
}
