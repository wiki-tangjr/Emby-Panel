import { NextResponse } from 'next/server';

import {
  ADMIN_FORBIDDEN,
  getAdminSecurityView,
  requireAdminActor,
} from '@/lib/admin-security';
import { flowError } from '@/lib/security-flow-routes';

/**
 * `GET /api/v1/admin/users/:id/security` - the four status tiles the panel
 * renders before the operator picks an action (email / Telegram / TOTP /
 * Passkey count).
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminActor();
  if (!admin) return ADMIN_FORBIDDEN;

  const { id } = await params;
  const userId = Number(id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return NextResponse.json({ ok: false, error: '无效参数', msg: '无效参数' }, { status: 400 });
  }

  try {
    return NextResponse.json({ ok: true, data: await getAdminSecurityView(userId) });
  } catch (error) {
    return flowError(error, '安全操作失败');
  }
}

export const dynamic = 'force-dynamic';
