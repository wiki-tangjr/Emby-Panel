
import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
      const { searchParams } = new URL(req.url);
      const { page, pageSize } = parsePagination(
        searchParams.get('page'),
        searchParams.get('pageSize'),
        { fallbackPageSize: 10 },
      );
      const query = (searchParams.get('query') || '').trim();
      const status = searchParams.get('status') || 'all';
      const paidStatuses = ['success', 'paid', 'completed'];
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const where: any = {};

      if (status !== 'all') {
          where.status = status;
      }

      if (query) {
          where.OR = [
              { details: { contains: query } },
              { user: { username: { contains: query } } }
          ];

          if (!Number.isNaN(Number(query))) {
              where.OR.push({ id: Number(query) });
          }
      }

      const [
          orders,
          total,
          todayOrders,
          todayRevenue,
          pendingCount,
          totalRevenue,
          failedCount
      ] = await Promise.all([
          prisma.order.findMany({
              where,
              skip: (page - 1) * pageSize,
              take: pageSize,
              orderBy: { createdAt: 'desc' },
              include: {
                  user: {
                      select: {
                          username: true,
                          email: true
                      }
                  },
                  upstreamDeliveryTasks: {
                      select: {
                          id: true,
                          kind: true,
                         status: true,
                         compensationStatus: true,
                         compensationNote: true,
                         compensatedAt: true,
                         attempts: true,
                          lastError: true,
                          upstreamMemberId: true,
                          lastAttemptAt: true,
                          completedAt: true,
                      },
                      orderBy: { createdAt: 'asc' },
                  },
              }
          }),
          prisma.order.count({ where }),
          prisma.order.count({ where: { createdAt: { gte: today } } }),
          prisma.order.aggregate({
              where: {
                  createdAt: { gte: today },
                  status: { in: paidStatuses }
              },
              _sum: { amount: true }
          }),
          prisma.order.count({ where: { status: 'pending' } }),
          prisma.order.aggregate({
              where: { status: { in: paidStatuses } },
              _sum: { amount: true }
          }),
          prisma.order.count({ where: { status: { in: ['failed', 'cancelled'] } } })
      ]);

      const formattedOrders = orders.map(order => ({
          id: order.id,
          userId: order.userId,
          username: order.user.username,
          amount: order.amount,
          status: order.status,
          type: order.type,
          details: order.details,
          createdAt: order.createdAt,
          gatewayTradeNo: order.gatewayTradeNo,
          paidAt: order.paidAt,
          statusNote: order.statusNote,
          handledBy: order.handledBy,
          handledAt: order.handledAt,
          upstreamDeliveryTasks: order.upstreamDeliveryTasks,
      }));

      return NextResponse.json({
          list: formattedOrders,
          total,
          page,
          pageSize,
          stats: {
              todayOrders,
              todayRevenue: todayRevenue._sum.amount || 0,
              pendingCount,
              totalRevenue: totalRevenue._sum.amount || 0,
              failedCount
          }
      });

  } catch (error) {
      console.error('Failed to fetch orders:', error);
      return NextResponse.json({ error: 'Failed to fetch orders' }, { status: 500 });
  }
}
