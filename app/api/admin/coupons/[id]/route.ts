import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { parseApplicablePlanIds } from '@/lib/payment/subscription';

type Params = { params: Promise<{ id: string }> };

const MAX_TOTAL_COUNT = 50_000;

function parseIds(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  }
  if (typeof value === 'string') return parseApplicablePlanIds(value);
  return [];
}

function serialize(row: {
  id: number;
  code: string;
  discountPercent: number;
  totalCount: number;
  usedCount: number;
  isActive: boolean;
  applicablePlanIds: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    code: row.code,
    discount_percent: row.discountPercent,
    total_count: row.totalCount,
    used_count: row.usedCount,
    remaining_count: Math.max(0, row.totalCount - row.usedCount),
    is_active: row.isActive,
    applicable_plan_ids: parseIds(row.applicablePlanIds),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function GET(_req: Request, { params }: Params) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id } = await params;
  const coupon = await prisma.coupon.findUnique({ where: { id: Number(id) } });
  if (!coupon) return NextResponse.json({ ok: false, msg: '优惠码不存在' }, { status: 404 });

  return NextResponse.json({ ok: true, data: serialize(coupon) });
}

export async function PUT(req: Request, { params }: Params) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id } = await params;
  const couponId = Number(id);
  if (!Number.isInteger(couponId) || couponId <= 0) {
    return NextResponse.json({ ok: false, msg: '无效参数' }, { status: 400 });
  }

  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const existing = await prisma.coupon.findUnique({ where: { id: couponId } });
    if (!existing) return NextResponse.json({ ok: false, msg: '优惠码不存在' }, { status: 404 });

    const data: Record<string, unknown> = {};

    if (body.code !== undefined) {
      const code = String(body.code ?? '').trim().toUpperCase();
      if (!code) return NextResponse.json({ ok: false, msg: '请填写优惠码' }, { status: 400 });
      const clash = await prisma.coupon.findUnique({ where: { code } });
      if (clash && clash.id !== couponId) {
        return NextResponse.json({ ok: false, msg: '优惠码已存在' }, { status: 400 });
      }
      data.code = code;
    }

    if (body.discount_percent !== undefined) {
      const percent = Number(body.discount_percent);
      if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
        return NextResponse.json({ ok: false, msg: '折扣比例须在 0–100 之间' }, { status: 400 });
      }
      data.discountPercent = percent;
    }

    if (body.total_count !== undefined) {
      const total = Number(body.total_count);
      if (!Number.isInteger(total) || total < 1 || total > MAX_TOTAL_COUNT) {
        return NextResponse.json({ ok: false, msg: '发行数量须在 1–50,000 之间' }, { status: 400 });
      }
      // Issued count can never drop below what was already redeemed.
      if (total < existing.usedCount) {
        return NextResponse.json({ ok: false, msg: `发行数量不能少于已使用的 ${existing.usedCount} 次` }, { status: 400 });
      }
      data.totalCount = total;
    }

    if (body.is_active !== undefined) data.isActive = body.is_active !== false;
    if (body.applicable_plan_ids !== undefined) {
      data.applicablePlanIds = JSON.stringify(parseIds(body.applicable_plan_ids));
    }

    const updated = await prisma.coupon.update({ where: { id: couponId }, data });
    return NextResponse.json({ ok: true, data: serialize(updated) });
  } catch (error) {
    console.error('Coupon update failed:', error);
    return NextResponse.json({ ok: false, msg: '更新优惠码失败' }, { status: 500 });
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id } = await params;
  const couponId = Number(id);
  if (!Number.isInteger(couponId) || couponId <= 0) {
    return NextResponse.json({ ok: false, msg: '无效参数' }, { status: 400 });
  }
  const existing = await prisma.coupon.findUnique({ where: { id: couponId } });
  if (!existing) return NextResponse.json({ ok: false, msg: '优惠码不存在' }, { status: 404 });

  // Deleting a redeemed coupon would orphan the finance audit trail. Keep the
  // row and let the operator disable it instead.
  const [usageCount, coupon] = await Promise.all([
    prisma.couponUsage.count({ where: { couponId } }),
    prisma.coupon.findUnique({ where: { id: couponId }, select: { usedCount: true } }),
  ]);
  if (usageCount > 0 || (coupon?.usedCount ?? 0) > 0) {
    const usedCount = Math.max(usageCount, coupon?.usedCount ?? 0);
    return NextResponse.json(
      { ok: false, msg: `已使用的优惠码不能删除（${usedCount} 次），请改为停用`, used_count: usedCount },
      { status: 409 },
    );
  }

  try {
    await prisma.coupon.delete({ where: { id: couponId } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    // The FK is RESTRICT as a second line of defence. A concurrent redemption
    // can land between the check above and the delete, so surface the same 409
    // instead of a generic 500.
    const message = error instanceof Error ? error.message : '';
    if (/foreign key|constraint|P2003/i.test(message)) {
      return NextResponse.json(
        { ok: false, msg: '该优惠码已有兑换记录，请改为停用' },
        { status: 409 },
      );
    }
    console.error('Coupon delete failed:', error);
    return NextResponse.json({ ok: false, msg: '删除优惠码失败' }, { status: 500 });
  }
}
