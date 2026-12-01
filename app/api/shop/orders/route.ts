import { NextResponse } from 'next/server';
import { getSession, type SessionClaims } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  try {
    const userId = Number((session as SessionClaims).id);
    const orders = await prisma.order.findMany({
      where: {
        userId,
        type: { in: ['plan_purchase', 'plan_switch'] },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        upstreamDeliveryTasks: {
          select: {
            id: true,
            kind: true,
            status: true,
            compensationStatus: true,
            completedAt: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    return NextResponse.json(orders);
  } catch (error) {
    console.error('Fetch subscription records failed:', error);
    return NextResponse.json({ error: '订阅记录加载失败' }, { status: 500 });
  }
}
