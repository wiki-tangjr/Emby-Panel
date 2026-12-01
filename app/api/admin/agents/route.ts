
import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { PAID_ORDER_STATUSES } from '@/lib/payment/order-types';
import { getAgentScopeIds } from '@/lib/agent-permissions';
import type { Prisma } from '@prisma/client';

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
      const { searchParams } = new URL(req.url);
      const rawPage = Number(searchParams.get('page') || '1');
      const rawPageSize = Number(searchParams.get('pageSize') || '10');
      const page = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1;
      const pageSize = Number.isFinite(rawPageSize)
          ? Math.min(100, Math.max(1, Math.trunc(rawPageSize)))
          : 10;
      const query = (searchParams.get('query') || '').trim();

      const where: Prisma.UserWhereInput = {
          role: 'agent'
      };

      if (query) {
          where.OR = [
              { username: { contains: query } },
              { email: { contains: query } }
          ];
      }

        const paidStatuses = [...PAID_ORDER_STATUSES];
        const [agents, total, globalStats, leaderboard] = await Promise.all([
            prisma.user.findMany({
                where,
                skip: (page - 1) * pageSize,
                take: pageSize,
                orderBy: { createdAt: 'desc' },
                include: {
                    _count: {
                        select: { referrals: true }
                    }
                }
            }),
            prisma.user.count({ where }),
            // Global aggregates over ALL agents, independent of page/search,
            // so the stats cards never reflect just the current page.
            Promise.all([
                prisma.user.aggregate({
                    where: { role: 'agent' },
                    _sum: { commissionBalance: true },
                }),
                prisma.user.count({ where: { invitedBy: { role: 'agent' } } }),
                prisma.order.aggregate({
                    where: { status: { in: paidStatuses }, user: { invitedBy: { role: 'agent' } } },
                    _sum: { amount: true },
                }),
                prisma.commissionLog.aggregate({
                    where: { status: 'settled', inviter: { role: 'agent' } },
                    _sum: { amount: true },
                }),
                prisma.user.count({ where: { role: 'agent' } }),
            ]),
            // Ranking is deliberately global: it must not change when the table is
            // searched or paged. Consumption uses the same paid-order definition as
            // the summary cards and CSV exports.
            (async () => {
                const [rankedAgents, referrals, paidOrders, commissions] = await Promise.all([
                    prisma.user.findMany({
                        where: { role: 'agent' },
                        select: {
                            id: true,
                            username: true,
                            commissionBalance: true,
                            _count: { select: { referrals: true } },
                        },
                    }),
                    prisma.user.findMany({
                        where: { invitedBy: { role: 'agent' } },
                        select: { id: true, inviterId: true },
                    }),
                    prisma.order.groupBy({
                        by: ['userId'],
                        where: {
                            status: { in: paidStatuses },
                            user: { invitedBy: { role: 'agent' } },
                        },
                        _sum: { amount: true },
                    }),
                    prisma.commissionLog.groupBy({
                        by: ['inviterId'],
                        where: {
                            status: 'settled',
                            inviter: { role: 'agent' },
                        },
                        _sum: { amount: true },
                    }),
                ]);

                const agentByReferral = new Map<number, number>();
                for (const referral of referrals) {
                    if (referral.inviterId !== null) {
                        agentByReferral.set(referral.id, referral.inviterId);
                    }
                }

                const consumptionByAgent = new Map<number, number>();
                for (const order of paidOrders) {
                    const agentId = agentByReferral.get(order.userId);
                    if (agentId === undefined) continue;
                    consumptionByAgent.set(
                        agentId,
                        (consumptionByAgent.get(agentId) || 0) + Number(order._sum.amount || 0),
                    );
                }

                const settledByAgent = new Map<number, number>();
                for (const commission of commissions) {
                    settledByAgent.set(commission.inviterId, Number(commission._sum.amount || 0));
                }

                return rankedAgents
                    .map((agent) => ({
                        id: agent.id,
                        username: agent.username,
                        referralsCount: agent._count.referrals,
                        referredConsumption: consumptionByAgent.get(agent.id) || 0,
                        settledCommission: settledByAgent.get(agent.id) || 0,
                        commissionBalance: Number(agent.commissionBalance || 0),
                    }))
                    .sort((a, b) =>
                        b.referredConsumption - a.referredConsumption
                        || b.referralsCount - a.referralsCount
                        || b.settledCommission - a.settledCommission
                        || a.username.localeCompare(b.username),
                    )
                    .slice(0, 10)
                    .map((agent, index) => ({ ...agent, rank: index + 1 }));
            })(),
        ]);
        const [agentAgg, referredUsers, referredConsumption, settledCommission, allAgents] = globalStats;

      const formattedAgents = agents.map(agent => ({
          id: agent.id,
          username: agent.username,
          email: agent.email,
          balance: agent.balance,
          commissionBalance: agent.commissionBalance,
          discount: agent.agentDiscount,
          referralsCount: agent._count.referrals,
          createdAt: agent.createdAt,
          status: agent.isDisabled ? 'disabled' : 'active',
          isDisabled: agent.isDisabled,
      }));

      return NextResponse.json({
          list: formattedAgents,
          total,
          page,
          pageSize,
          leaderboard,
          stats: {
              totalAgents: allAgents,
              commissionBalance: Number(agentAgg._sum.commissionBalance || 0),
              referredUsers,
              referredConsumption: Number(referredConsumption._sum.amount || 0),
              settledCommission: Number(settledCommission._sum.amount || 0)
          }
      });

  } catch (error) {
      console.error('Failed to fetch agents:', error);
      return NextResponse.json({ error: 'Failed to fetch agents' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
    const auth = await resolveSuperAdminActor();
    if (auth.response) return auth.response;

    try {
        const body = await req.json() as Record<string, unknown>;
        const id = Number(body.id);
        const { discount, role } = body;

        if (!Number.isInteger(id) || id <= 0) {
            return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
        }
        if (discount === undefined && role === undefined) {
            return NextResponse.json({ error: 'No fields to update' }, { status: 400 });
        }
        if (role !== undefined && role !== 'agent' && role !== 'user') {
            return NextResponse.json({ error: 'Invalid role' }, { status: 400 });
        }

        const data: Prisma.UserUpdateInput = {};
        if (discount !== undefined) {
            const numericDiscount = typeof discount === 'number' ? discount : Number(discount);
            if (!Number.isFinite(numericDiscount) || numericDiscount < 0.1 || numericDiscount > 1) {
                return NextResponse.json({ error: 'Invalid discount' }, { status: 400 });
            }
            data.agentDiscount = numericDiscount;
        }
        if (role === 'agent') data.role = 'agent';

        const agent = await prisma.user.findFirst({ where: { id, role: 'agent' }, select: { id: true } });
        if (!agent) {
            return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
        }

        if (role === 'user') {
            // Demoting an agent must also revoke every descendant grant. If the
            // former child grants were left active, they would look like new
            // root agents after their parent stopped being an agent.
            const scopeIds = await getAgentScopeIds(id);
            await prisma.$transaction([
                prisma.user.update({ where: { id }, data: { ...data, role: 'user' } }),
                prisma.agentPermissionGrant.updateMany({ where: { agentId: { in: scopeIds } }, data: { status: 'revoked' } }),
            ]);
        } else {
            await prisma.user.update({ where: { id }, data });
        }

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Failed to update agent:', error);
        return NextResponse.json({ error: 'Failed to update agent' }, { status: 500 });
    }
}
