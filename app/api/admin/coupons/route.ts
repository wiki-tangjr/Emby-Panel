import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';
import { parseApplicablePlanIds } from '@/lib/payment/subscription';

const MAX_TOTAL_COUNT = 50_000;

function parseIds(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  }
  if (typeof value === 'string') return parseApplicablePlanIds(value);
  return [];
}

/** Row shape upstream's 优惠码 table renders (`remaining_count` is computed). */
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

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(req.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 20 },
  );
  const keyword = (searchParams.get('code') ?? searchParams.get('keyword') ?? '').trim();
  const activeParam = searchParams.get('is_active');

  const where = {
    ...(keyword ? { code: { contains: keyword } } : {}),
    ...(activeParam === 'true' || activeParam === 'false' ? { isActive: activeParam === 'true' } : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.coupon.count({ where }),
    prisma.coupon.findMany({
      where,
      orderBy: { id: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return NextResponse.json({
    ok: true,
    data: { page, page_size: pageSize, total, list: rows.map(serialize) },
  });
}

export async function POST(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    const discountPercent = Number(body.discount_percent);
    const totalCount = Number(body.total_count);
    const isActive = body.is_active !== false;
    const planIds = parseIds(body.applicable_plan_ids);

    if (!code) return NextResponse.json({ ok: false, msg: '请填写优惠码' }, { status: 400 });
    if (!Number.isFinite(discountPercent) || discountPercent <= 0 || discountPercent > 100) {
      return NextResponse.json({ ok: false, msg: '折扣比例须在 0–100 之间' }, { status: 400 });
    }
    if (!Number.isInteger(totalCount) || totalCount < 1 || totalCount > MAX_TOTAL_COUNT) {
      return NextResponse.json({ ok: false, msg: '发行数量须在 1–50,000 之间' }, { status: 400 });
    }

    const existing = await prisma.coupon.findUnique({ where: { code } });
    if (existing) return NextResponse.json({ ok: false, msg: '优惠码已存在' }, { status: 400 });

    const created = await prisma.coupon.create({
      data: {
        code,
        discountPercent,
        totalCount,
        isActive,
        applicablePlanIds: JSON.stringify(planIds),
      },
    });

    return NextResponse.json({ ok: true, data: serialize(created) });
  } catch (error) {
    console.error('Coupon create failed:', error);
    return NextResponse.json({ ok: false, msg: '创建优惠码失败' }, { status: 500 });
  }
}
