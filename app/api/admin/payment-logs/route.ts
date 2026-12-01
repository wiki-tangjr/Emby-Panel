import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

/**
 * Admin view over the raw inbound gateway callbacks (`PaymentLog`).
 * Supports paging plus gateway/result filters and an optional per-order lookup.
 */

const ALLOWED_GATEWAYS = ['epay', 'coinbase', 'mgate', 'manual'] as const;
const ALLOWED_RESULTS = ['settled', 'duplicate', 'failed', 'ignored', 'manual'] as const;

function clampInt(value: string | null, fallback: number, min: number, max: number) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(req.url);
  const page = clampInt(searchParams.get('page'), 1, 1, 100000);
  const pageSize = clampInt(searchParams.get('pageSize'), 20, 1, 100);
  const gateway = (searchParams.get('gateway') || 'all').trim().toLowerCase();
  const result = (searchParams.get('result') || 'all').trim().toLowerCase();
  const orderIdRaw = searchParams.get('orderId');

  const where: any = {};
  if (gateway !== 'all' && (ALLOWED_GATEWAYS as readonly string[]).includes(gateway)) {
    where.gateway = gateway;
  }
  if (result !== 'all' && (ALLOWED_RESULTS as readonly string[]).includes(result)) {
    where.result = result;
  }
  const orderId = orderIdRaw ? Number(orderIdRaw) : null;
  if (orderId != null && Number.isInteger(orderId)) where.orderId = orderId;

  try {
    const [total, logs, counts] = await Promise.all([
      prisma.paymentLog.count({ where }),
      prisma.paymentLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.paymentLog.groupBy({
        by: ['result'],
        _count: { _all: true },
      }),
    ]);

    const stats: Record<string, number> = { total: 0 };
    for (const row of counts) {
      stats[row.result] = row._count._all;
      stats.total += row._count._all;
    }

    return NextResponse.json({
      list: logs,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      stats,
    });
  } catch (error) {
    console.error('Failed to load payment logs:', error);
    return NextResponse.json({ error: '回调日志加载失败' }, { status: 500 });
  }
}
