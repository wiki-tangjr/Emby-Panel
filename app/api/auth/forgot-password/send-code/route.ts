import { NextResponse } from 'next/server';

import { createRecoveryChallenge } from '@/lib/account-recovery';
import { sendEmail } from '@/lib/mail';

/** Upstream zod: username 3-16 chars, trimmed valid email. */
const USERNAME_ERROR = '用户名长度必须在 3-16 个字符之间';
const EMAIL_ERROR = '请输入有效邮箱';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Start account recovery, mirroring upstream `POST /auth/forgot-password`.
 *
 * The response is identical whether or not an account matches, so this endpoint
 * cannot be used to probe which usernames are registered. The only real signal
 * is the mailbox itself.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const username = String(body?.username || '').trim();
    const email = String(body?.email || '').trim().toLowerCase();

    if (username.length < 3 || username.length > 16) {
      return NextResponse.json({ error: USERNAME_ERROR }, { status: 400 });
    }
    if (!email || !EMAIL_PATTERN.test(email)) {
      return NextResponse.json({ error: EMAIL_ERROR }, { status: 400 });
    }

    const challenge = await createRecoveryChallenge(username, email);

    // Mail only when an account matched; the caller cannot tell the difference.
    if (challenge.userId) {
      await sendEmail(
        email,
        '视屿影业账户恢复验证码',
        `<p>你正在恢复账号 <strong>${challenge.username}</strong>。</p><p>验证码是 <strong>${challenge.code}</strong>，10 分钟内有效。</p><p>如非本人操作，请忽略此邮件并留意账号安全。</p>`
      );
    }

    return NextResponse.json({ success: true, challenge_id: challenge.challengeId });
  } catch (error) {
    console.error('Forgot password send code failed:', error);
    return NextResponse.json({ error: '无法开始账户恢复' }, { status: 500 });
  }
}
