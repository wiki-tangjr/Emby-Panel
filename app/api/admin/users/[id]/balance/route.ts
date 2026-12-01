import { NextResponse } from 'next/server';

import { ADMIN_FORBIDDEN, adjustAdminUserBalance, requireAdminActor } from '@/lib/admin-security';
import { flowError, readJsonBody } from '@/lib/security-flow-routes';

/**
 * `PATCH /api/v1/admin/users/:id/balance` - the 「余额」 tab.
 *
 * Upstream sends a relative `amount` (「正数增加，负数扣除」) rather than an
 * absolute value, so two operators cannot overwrite each other's adjustment,
 * and the panel can preview 「调整后：$ 」 client side.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminActor();
  if (!admin) return ADMIN_FORBIDDEN;

  const { id } = await params;
  const userId = Number(id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return NextResponse.json({ ok: false, error: '无效参数', msg: '无效参数' }, { status: 400 });
  }

  const body = await readJsonBody(request);
  try {
    const result = await adjustAdminUserBalance({
      actorId: admin.id,
      userId,
      amount: body.amount,
      remark: body.remark,
      request,
    });
    return NextResponse.json({ ok: true, data: result });
  } catch (error) {
    return flowError(error, '调整失败');
  }
}

export const dynamic = 'force-dynamic';
