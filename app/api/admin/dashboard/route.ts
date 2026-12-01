
import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { uhdClient } from '@/lib/uhd';

function withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('request timeout')), timeoutMs)),
  ]);
}

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const paidStatuses = ['success', 'paid', 'completed'];

      // 1. Basic Stats
      const [
          totalUsers,
          totalAgents,
          totalIncomeResult,
          todayNewUsers,
          todayAgentNewUsers,
          todayOrders
      ] = await Promise.all([
          prisma.user.count({ where: { role: { not: 'admin' } } }),
          prisma.user.count({ where: { role: 'agent' } }),
          prisma.order.aggregate({ _sum: { amount: true }, where: { status: { in: paidStatuses } } }),
          prisma.user.count({ where: { createdAt: { gte: today } } }),
          prisma.user.count({ where: { createdAt: { gte: today }, invitedBy: { role: 'agent' } } }),
          prisma.order.count({ where: { createdAt: { gte: today }, status: { in: paidStatuses } } })
      ]);

      const totalIncome = totalIncomeResult._sum.amount || 0;

      // Fetch Team Traffic (External API)
      let teamTraffic = null;
      try {
          const trafficRes = await withTimeout(uhdClient.getTeamTraffic(), 1200);
          // API returns { ok: true, msg: 'success', data: { traffic: ... } }
          if (trafficRes && (trafficRes.ok || trafficRes.code === 200) && trafficRes.data) {
             teamTraffic = trafficRes.data;
          } else {
             console.warn('Team Traffic API returned unexpected structure:', JSON.stringify(trafficRes));
          }
      } catch (e) {
          console.warn('Failed to fetch team traffic:', e instanceof Error ? e.message : e);
      }

      // 2. Agent Today Income (Orders from users invited by agents)
      const agentTodayIncomeResult = await prisma.order.aggregate({
          _sum: { amount: true },
          where: {
              createdAt: { gte: today },
              status: { in: paidStatuses },
              user: {
                  invitedBy: {
                      role: 'agent'
                  }
              }
          }
      });
      const agentTodayIncome = agentTodayIncomeResult._sum.amount || 0;

      // 3. Recent Users (Local DB Only for speed)
      const recentUsersLocal = await prisma.user.findMany({
          take: 5,
          orderBy: { createdAt: 'desc' },
          include: {
              invitedBy: {
                  select: { username: true }
              }
          }
      });

      const recentUsers = recentUsersLocal.map((u) => ({
          id: u.uhdMemberId || u.id.toString(),
          username: u.username,
          createdAt: u.createdAt,
          trafficLimit: u.trafficLimit || 0,
          agentName: u.invitedBy?.username || null
      }));

      // 4. Recent Orders
      const recentOrders = await prisma.order.findMany({
          take: 5,
          orderBy: { createdAt: 'desc' },
          include: { user: { select: { username: true } } }
      });

      // 5. Data Alerts
      const now = new Date();
      const threeDaysLater = new Date(now);
      threeDaysLater.setDate(now.getDate() + 3);
      const sevenDaysLater = new Date(now);
      sevenDaysLater.setDate(now.getDate() + 7);

      const expiringIn3Days = await prisma.user.findMany({
          where: {
              role: 'user',
              expireDate: {
                  gte: now,
                  lte: threeDaysLater
              }
          },
          select: { 
              id: true, 
              username: true, 
              expireDate: true, 
              trafficLimit: true, 
              trafficUsed: true,
              invitedBy: {
                  select: { username: true }
              }
          },
          orderBy: { expireDate: 'asc' }
      });

      const expiringIn7Days = await prisma.user.findMany({
          where: {
              role: 'user',
              expireDate: {
                  gte: now,
                  lte: sevenDaysLater
              }
          },
          select: { 
              id: true, 
              username: true, 
              expireDate: true, 
              trafficLimit: true, 
              trafficUsed: true,
              invitedBy: {
                  select: { username: true }
              }
          },
          orderBy: { expireDate: 'asc' }
      });

      // Low Traffic (< 20% remaining => Used > 80%)
      const usersWithTraffic = await prisma.user.findMany({
          where: {
              role: 'user',
              trafficLimit: { gt: 0 }
          },
          select: { 
              id: true, 
              username: true, 
              trafficLimit: true, 
              trafficUsed: true,
              invitedBy: {
                  select: { username: true }
              }
          }
      });

      const lowTrafficUsers = usersWithTraffic.filter(u => {
          if (!u.trafficLimit) return false;
          const limitMB = u.trafficLimit * 1024;
          const usedMB = u.trafficUsed || 0;
          return (usedMB / limitMB) > 0.8;
      }).map(u => ({
          ...u,
          agentName: u.invitedBy?.username || null
      }));

      return NextResponse.json({
          stats: {
              totalUsers,
              totalAgents,
              totalIncome,
              agentTodayIncome,
              todayNewUsers,
              todayAgentNewUsers,
              todayOrders,
              teamTraffic,
          },
          recentUsers,
          recentOrders,
          alerts: {
              expiringIn3Days: expiringIn3Days.map(u => ({ ...u, agentName: u.invitedBy?.username || null })),
              expiringIn7Days: expiringIn7Days.map(u => ({ ...u, agentName: u.invitedBy?.username || null })),
              lowTrafficUsers
          }
      });

  } catch (error) {
      console.error('Dashboard API Error:', error);
      return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
