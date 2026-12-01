import { NextResponse } from 'next/server';
import { getSession, type SessionClaims } from '@/lib/auth';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 50 },
  );

  try {
    const orders = await prisma.order.findMany({
      where: { userId: Number((session as SessionClaims).id) },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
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
    console.error('Fetch all orders failed:', error);
    return NextResponse.json({ error: '订单记录加载失败' }, { status: 500 });
  }
}
