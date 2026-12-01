import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

/**
 * Coupon redemption log (upstream 财务管理 → 优惠码记录).
 *
 * Upstream filters by one field at a time, chosen from a dropdown: coupon_id,
 * user_id, plan_id or fund_transaction_id. We accept the same keys plus a plain
 * `code` substring search, which the console's search box uses.
 */
export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(req.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('page_size') ?? searchParams.get('pageSize'),
    { fallbackPageSize: 15 },
  );

  const where: Record<string, unknown> = {};
  const couponId = Number(searchParams.get('coupon_id'));
  if (Number.isInteger(couponId) && couponId > 0) where.couponId = couponId;

  const userId = Number(searchParams.get('user_id'));
  if (Number.isInteger(userId) && userId >= 0) where.userId = userId;

  const planId = Number(searchParams.get('plan_id'));
  if (Number.isInteger(planId) && planId > 0) where.planId = planId;

  const orderId = Number(searchParams.get('fund_transaction_id') ?? searchParams.get('order_id'));
  if (Number.isInteger(orderId) && orderId > 0) where.orderId = orderId;

  const code = (searchParams.get('code') ?? '').trim();
  if (code) where.couponCode = { contains: code.toUpperCase() };

  const [total, rows] = await Promise.all([
    prisma.couponUsage.count({ where }),
    prisma.couponUsage.findMany({
      where,
      orderBy: { id: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return NextResponse.json({
    ok: true,
    data: {
      page,
      page_size: pageSize,
      total,
      list: rows.map((row) => ({
        id: row.id,
        coupon_id: row.couponId,
        coupon_code: row.couponCode,
        user: { id: row.userId, name: row.userName },
        original_amount: row.originalAmount,
        discount_percent: row.discountPercent,
        discount_amount: row.discountAmount,
        final_amount: row.payableAmount,
        plan_id: row.planId,
        plan_name: row.planName,
        fund_transaction_id: row.orderId,
        created_at: row.createdAt.toISOString(),
      })),
    },
  });
}
