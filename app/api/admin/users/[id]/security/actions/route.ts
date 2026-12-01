import { NextResponse } from 'next/server';

import {
  ADMIN_FORBIDDEN,
  ADMIN_SECURITY_ACTION_LABELS,
  isAdminSecurityAction,
  normalizeAdminReason,
  performAdminSecurityAction,
  requireAdminActor,
} from '@/lib/admin-security';
import { flowError, readJsonBody } from '@/lib/security-flow-routes';

/**
 * `POST /api/v1/admin/users/:id/security/actions` - upstream's single-action
 * emergency endpoint (「每次只执行一项紧急操作」).
 *
 * The body carries one `action` plus that action's payload and a mandatory
 * free-text `reason`, which is written into the audit row verbatim.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminActor();
  if (!admin) return ADMIN_FORBIDDEN;

  const { id } = await params;
  const userId = Number(id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return NextResponse.json({ ok: false, error: '无效参数', msg: '无效参数' }, { status: 400 });
  }

  const body = await readJsonBody(request);
  const action = body.action;
  if (!isAdminSecurityAction(action)) {
    return NextResponse.json({ ok: false, error: '无效参数', msg: '无效参数' }, { status: 400 });
  }

  // Upstream's client blocks this locally (「请填写操作原因」); enforcing it here
  // too keeps a scripted call from writing an anonymous audit entry.
  const reason = normalizeAdminReason(body.reason);
  if (!reason) {
    return NextResponse.json({ ok: false, error: '请填写操作原因', msg: '请填写操作原因' }, { status: 400 });
  }

  try {
    const result = await performAdminSecurityAction({
      actorId: admin.id,
      userId,
      action: {
        action,
        reason,
        password: body.password,
        email: body.email,
        tg_id: body.tg_id,
        passkey_id: body.passkey_id,
      },
      request,
    });
    return NextResponse.json({
      ok: true,
      data: { action: result.action, label: ADMIN_SECURITY_ACTION_LABELS[result.action] },
    });
  } catch (error) {
    return flowError(error, '安全操作失败');
  }
}

export const dynamic = 'force-dynamic';
