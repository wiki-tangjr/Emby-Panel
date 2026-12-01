import { NextResponse } from 'next/server';

import { ADMIN_FORBIDDEN, requireAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

/**
 * Upstream's 财务管理 → 兑换记录 screen (routes/finance-redeem-records-*.js):
 * a read-only log of every redeemed code, filtered one field at a time.
 *
 * Upstream filters by `code`, `user_id` or `fund_transaction_id`, sorts by
 * `code desc` and pages 15 rows at a time - the same three keys are accepted
 * here. Our ledger row is the `activation` Order written by POST /api/redeem,
 * which RedeemCode.orderId now points at, so 关联流水 ID resolves locally.
 */
export async function GET(req: Request) {
  const admin = await requireAdminActor();
  if (!admin) return ADMIN_FORBIDDEN;

  const { searchParams } = new URL(req.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize') ?? searchParams.get('page_size'),
    { fallbackPageSize: 15 },
  );

  const where: Record<string, unknown> = { isUsed: true };

  const code = (searchParams.get('code') ?? '').trim();
  if (code) where.code = { contains: code.toUpperCase() };

  const userId = Number(searchParams.get('user_id'));
  if (searchParams.get('user_id') !== null && searchParams.get('user_id') !== '') {
    if (!Number.isInteger(userId) || userId <= 0) {
      return NextResponse.json({ ok: false, msg: '无效参数' }, { status: 400 });
    }
    where.usedBy = userId;
  }

  const orderId = Number(searchParams.get('fund_transaction_id'));
  if (searchParams.get('fund_transaction_id') !== null && searchParams.get('fund_transaction_id') !== '') {
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return NextResponse.json({ ok: false, msg: '无效参数' }, { status: 400 });
    }
    where.orderId = orderId;
  }

  const [total, rows] = await Promise.all([
    prisma.redeemCode.count({ where }),
    prisma.redeemCode.findMany({
      where,
      orderBy: { code: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { user: { select: { id: true, username: true, email: true } } },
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
        code: row.code,
        type: row.type,
        value: row.value,
        user: row.user ? { id: row.user.id, name: row.user.username, email: row.user.email } : null,
        // Codes redeemed before RedeemCode.orderId existed have no ledger link.
        fund_transaction_id: row.orderId,
        used_at: row.usedAt ? row.usedAt.toISOString() : null,
      })),
    },
  });
}
