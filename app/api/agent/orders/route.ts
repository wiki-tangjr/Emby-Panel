import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';
import { agentHasPermission, getAgentScopeIds } from '@/lib/agent-permissions';

async function getActor() {
  const session = await getSession() as { id?: number } | null;
  if (session?.id == null) return null;
  return prisma.user.findFirst({
    where: { id: session.id, role: 'agent' },
    select: { id: true, username: true },
  });
}

function csvCell(value: unknown) {
  const text = value == null ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: Request) {
  const actor = await getActor();
  if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!(await agentHasPermission(actor.id, 'orders.read'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const format = searchParams.get('format');
  if (format === 'csv' && !(await agentHasPermission(actor.id, 'reports.export'))) {
    return NextResponse.json({ error: '没有导出权限' }, { status: 403 });
  }

  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 30 },
  );
  const scopeIds = await getAgentScopeIds(actor.id);
  const where = { userId: { in: scopeIds } };

  const [total, orders] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: format === 'csv' ? 5000 : pageSize,
      include: {
        user: { select: { username: true, role: true } },
        upstreamDeliveryTasks: {
          select: { id: true, kind: true, status: true, compensationStatus: true, completedAt: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    }),
  ]);

  if (format === 'csv') {
    const lines = [
      ['订单号', '代理树账号', '角色', '类型', '金额（CNY）', '状态', '创建时间'].map(csvCell).join(','),
      ...orders.map((order) => [
        order.id,
        order.user.username,
        order.user.role === 'agent' ? '代理商' : '用户',
        order.type,
        order.amount,
        order.status,
        order.createdAt.toISOString(),
      ].map(csvCell).join(',')),
    ];
    return new Response(`\uFEFF${lines.join('\n')}\n`, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="agent-orders-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    });
  }

  return NextResponse.json({
    orders: orders.map((order) => ({
      id: order.id,
      username: order.user.username,
      role: order.user.role,
      amount: order.amount,
      type: order.type,
      status: order.status,
      details: order.details,
      createdAt: order.createdAt,
      upstreamDeliveryTasks: order.upstreamDeliveryTasks,
    })),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  });
}
