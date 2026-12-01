import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

export async function GET(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const { page, pageSize } = parsePagination(
      searchParams.get('page'),
      searchParams.get('pageSize'),
      { fallbackPageSize: 10, minPageSize: 5 },
    );
    const query = (searchParams.get('query') || '').trim();
    const paidStatuses = ['success', 'paid', 'completed'];

    const baseFilter = {
      OR: [
        { referrals: { some: {} } },
        { commissionBalance: { gt: 0 } },
        { role: 'agent' },
      ],
    };

    const searchFilter = query
      ? {
          OR: [
            { username: { contains: query } },
            { email: { contains: query } },
            { note: { contains: query } },
            { inviteCodes: { some: { code: { contains: query.toUpperCase() } } } },
          ],
        }
      : null;

    const where = searchFilter ? { AND: [baseFilter, searchFilter] } : baseFilter;

    const [total, inviters, totalCommission, totalInvites, activeInviters] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: [{ role: 'asc' }, { commissionBalance: 'desc' }, { createdAt: 'desc' }],
        include: {
          inviteCodes: {
            select: { code: true, uses: true },
            take: 1,
          },
          referrals: {
            take: 20,
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              username: true,
              email: true,
              createdAt: true,
              expireDate: true,
              orders: {
                where: { status: { in: paidStatuses } },
                // `details` 必须下发：前端要按行判币种（充值行的 `amount` 是网关
                // 实收的人民币，其余类型是钱包单位），见 `lib/currency.ts`。
                select: { id: true, amount: true, type: true, details: true, createdAt: true },
              },
            },
          },
          _count: {
            select: { referrals: true },
          },
        },
      }),
      prisma.user.aggregate({ _sum: { commissionBalance: true } }),
      prisma.user.count({ where: { inviterId: { not: null } } }),
      prisma.user.count({ where: { referrals: { some: {} } } }),
    ]);

    const inviterIds = inviters.map((item) => item.id);
    const consumedByInviter = await Promise.all(
      inviterIds.map((id) =>
        prisma.order.aggregate({
          where: {
            status: { in: paidStatuses },
            user: { inviterId: id },
          },
          _sum: { amount: true },
        })
      )
    );

    const list = inviters.map((inviter, index) => {
      const invitedUsers = inviter.referrals.map((referral) => {
        const consumption = referral.orders.reduce((sum, order) => sum + Number(order.amount || 0), 0);
        return {
          id: referral.id,
          username: referral.username,
          email: referral.email,
          createdAt: referral.createdAt,
          expireDate: referral.expireDate,
          consumption,
          orders: referral.orders,
        };
      });

      return {
        id: inviter.id,
        user: inviter.username,
        email: inviter.email,
        role: inviter.role,
        code: inviter.inviteCodes?.[0]?.code || '-',
        uses: inviter.inviteCodes?.[0]?.uses || 0,
        invites: inviter._count.referrals,
        rebate: Number(inviter.commissionBalance || 0),
        referredConsumption: Number(consumedByInviter[index]._sum.amount || 0),
        invitedUsers,
      };
    });

    return NextResponse.json({
      list,
      total,
      page,
      pageSize,
      stats: {
        totalCommission: Number(totalCommission._sum.commissionBalance || 0),
        totalInvites,
        activeInviters,
      },
    });
  } catch (error) {
    console.error('Failed to fetch referral stats:', error);
    return NextResponse.json({ error: 'Failed to fetch referral stats' }, { status: 500 });
  }
}
