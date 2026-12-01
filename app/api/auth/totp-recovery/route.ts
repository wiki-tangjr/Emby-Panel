import { NextResponse } from 'next/server';

import { BusinessError } from '@/lib/business-error';
import { recoverTotp } from '@/lib/totp-account';

/**
 * Lost-authenticator recovery, mirroring upstream
 * `POST /api/v1/auth/totp-recovery`.
 *
 * Two sub-modes share one endpoint:
 * - `password` -> prove the current password, remove the authenticator only.
 * - `new_password` -> remove the authenticator and reset the password.
 *
 * Either way every session issued before now is revoked, which is what the
 * recovery screen promises ("所有网页登录、媒体客户端和 API Key 会话都会被撤销").
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: '请填写所有必填项' }, { status: 400 });
    }

    const result = await recoverTotp({
      challengeId: String(body.challenge_id ?? body.challengeId ?? ''),
      username: body.username,
      email: body.email,
      code: body.code,
      password: body.password,
      newPassword: body.new_password ?? body.newPassword,
    });

    return NextResponse.json({ success: true, password_reset: result.passwordReset });
  } catch (error) {
    if (error instanceof BusinessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('TOTP recovery failed:', error);
    return NextResponse.json({ error: '动态验证码恢复失败' }, { status: 500 });
  }
}
