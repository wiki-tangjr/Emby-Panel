import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { resolveCoupon } from '@/lib/payment/subscription';

type Payload = { code?: unknown; planId?: unknown; plan_id?: unknown };

/**
 * Validate a coupon code before checkout.
 *
 * Upstream's dialog applies the code locally and only learns whether it is good
 * when 预览结算 runs; ours answers immediately so 应用 can show a real error
 * instead of silently accepting a dead code.
 */
export async function POST(req: Request) {
  const session = (await getSession()) as { id?: number } | null;
  if (!session || session.id == null) {
    return NextResponse.json({ ok: false, msg: 'Unauthorized' }, { status: 401 });
  }

  try {
    const payload = (await req.json().catch(() => ({}))) as Payload;
    const planId = Number(payload.planId ?? payload.plan_id);

    if (!Number.isInteger(planId) || planId <= 0) {
      return NextResponse.json({ ok: false, msg: '请选择有效套餐' }, { status: 400 });
    }

    const found = await resolveCoupon(payload.code, planId);
    if (!found.ok) {
      // Business failures stay HTTP 200 + `ok: false`, like upstream's API.
      return NextResponse.json({ ok: false, msg: found.msg });
    }

    const remaining = found.coupon.totalCount - found.coupon.usedCount;
    return NextResponse.json({
      ok: true,
      data: {
        code: found.coupon.code,
        discount_percent: found.discountPercent,
        remaining_count: remaining,
      },
    });
  } catch (error) {
    console.error('Coupon verify failed:', error);
    return NextResponse.json({ ok: false, msg: '优惠码校验失败' }, { status: 500 });
  }
}
