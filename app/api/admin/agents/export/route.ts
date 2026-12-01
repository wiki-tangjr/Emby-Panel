import { NextRequest, NextResponse } from 'next/server';
import Papa from 'papaparse';
import { prisma } from '@/lib/prisma';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { PAID_ORDER_STATUSES } from '@/lib/payment/order-types';

const PAID = [...PAID_ORDER_STATUSES];

function csv(data: Record<string, unknown>[], filename: string) {
  return new NextResponse(Papa.unparse(data), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="agents-${filename}-${new Date().toISOString().split('T')[0]}.csv"`,
    },
  });
}

/**
 * Agent detail exports:
 *   type=conversion   one row per referred user (did they convert to paying?)
 *   type=consumption  one row per paid order placed by a referred user
 */
export async function GET(req: NextRequest) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const type = req.nextUrl.searchParams.get('type') || 'conversion';

  try {
    if (type === 'conversion') {
      const referrals = await prisma.user.findMany({
        where: { invitedBy: { role: 'agent' } },
        select: {
          id: true,
          username: true,
          email: true,
          createdAt: true,
          expireDate: true,
          invitedBy: { select: { id: true, username: true } },
          orders: {
            where: { status: { in: PAID } },
            select: { id: true, amount: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      const commissions = await prisma.commissionLog.findMany({
        where: { inviter: { role: 'agent' } },
        select: { inviteeId: true, amount: true, status: true },
      });
      const commissionByInvitee = new Map<number, number>();
      for (const c of commissions) {
        if (c.status !== 'settled') continue;
        commissionByInvitee.set(c.inviteeId, (commissionByInvitee.get(c.inviteeId) || 0) + c.amount);
      }

      const rows = referrals.map((r) => {
        const consumption = r.orders.reduce((sum, o) => sum + Number(o.amount || 0), 0);
        return {
          agentId: r.invitedBy?.id ?? '',
          agent: r.invitedBy?.username ?? '',
          userId: r.id,
          username: r.username,
          email: r.email || '',
          registeredAt: r.createdAt.toISOString(),
          expireDate: r.expireDate ? r.expireDate.toISOString() : '',
          paidOrderCount: r.orders.length,
          converted: r.orders.length > 0 ? 'yes' : 'no',
          consumption: consumption.toFixed(2),
          commissionEarned: (commissionByInvitee.get(r.id) || 0).toFixed(2),
        };
      });
      return csv(rows, 'conversion');
    }

    if (type === 'consumption') {
      const logs = await prisma.commissionLog.findMany({
        where: { inviter: { role: 'agent' } },
        select: { orderId: true, amount: true, rate: true, orderAmount: true, status: true },
      });
      const logByOrder = new Map(logs.map((l) => [l.orderId, l]));

      const orders = await prisma.order.findMany({
        where: { status: { in: PAID }, user: { invitedBy: { role: 'agent' } } },
        select: {
          id: true,
          amount: true,
          type: true,
          status: true,
          createdAt: true,
          paidAt: true,
          user: { select: { id: true, username: true, invitedBy: { select: { id: true, username: true } } } },
        },
        orderBy: { createdAt: 'desc' },
      });

      const rows = orders.map((o) => {
        const log = logByOrder.get(o.id);
        return {
          orderId: o.id,
          agentId: o.user.invitedBy?.id ?? '',
          agent: o.user.invitedBy?.username ?? '',
          userId: o.user.id,
          username: o.user.username,
          orderType: o.type,
          orderStatus: o.status,
          orderAmount: Number(o.amount || 0).toFixed(2),
          commissionBase: log ? Number(log.orderAmount || 0).toFixed(2) : '',
          commissionRate: log ? log.rate : '',
          commission: log && log.status === 'settled' ? Number(log.amount || 0).toFixed(2) : '',
          commissionReversed: log?.status === 'reversed' ? 'yes' : 'no',
          createdAt: o.createdAt.toISOString(),
          paidAt: o.paidAt ? o.paidAt.toISOString() : '',
        };
      });
      return csv(rows, 'consumption');
    }

    return NextResponse.json({ error: 'Unknown type, expected conversion or consumption' }, { status: 400 });
  } catch (error) {
    console.error('Agent export failed:', error);
    return NextResponse.json({ error: 'Export failed' }, { status: 500 });
  }
}
