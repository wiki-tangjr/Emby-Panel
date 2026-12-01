import { NextResponse } from 'next/server';

import { BusinessError } from '@/lib/business-error';
import { resetPasswordWithChallenge } from '@/lib/reset-password';

/**
 * Complete account recovery. Path and payload mirror upstream
 * `POST /api/v1/auth/reset-password` (snake_case `challenge_id` / `new_password`).
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: '请填写所有必填项' }, { status: 400 });
    }

    const challengeId = String(body.challenge_id ?? body.challengeId ?? '');
    const newPassword = String(body.new_password ?? body.newPassword ?? '');

    if (!challengeId || !newPassword) {
      return NextResponse.json({ error: '请填写所有必填项' }, { status: 400 });
    }

    await resetPasswordWithChallenge({
      challengeId,
      username: body.username,
      email: body.email,
      code: body.code,
      newPassword,
    });

    return NextResponse.json({ success: true, message: '密码已重置' });
  } catch (error) {
    if (error instanceof BusinessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Reset password failed:', error);
    return NextResponse.json({ error: '密码重置失败' }, { status: 500 });
  }
}
