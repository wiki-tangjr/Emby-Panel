import { NextResponse } from 'next/server';

import { createRecoveryChallenge } from '@/lib/account-recovery';
import { sendEmail } from '@/lib/mail';

/** Upstream zod: username 3-16 chars, trimmed valid email. */
const USERNAME_ERROR = '用户名长度必须在 3-16 个字符之间';
const EMAIL_ERROR = '请输入有效邮箱';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Start lost-authenticator recovery, mirroring upstream
 * `POST /api/v1/auth/totp-recovery/challenges`. Same non-disclosing contract as
 * the password flow: an unmatched account still gets a challenge and an
 * identical response, so neither endpoint can enumerate accounts.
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

    if (challenge.userId) {
      await sendEmail(
        email,
        '视屿影业账户恢复验证码',
        `<p>你正在恢复账号 <strong>${challenge.username}</strong> 的动态验证码。</p><p>验证码是 <strong>${challenge.code}</strong>，10 分钟内有效。</p><p>恢复完成后，该账号此前的所有登录会话都会被撤销。</p><p>如非本人操作，请忽略此邮件并留意账号安全。</p>`
      );
    }

    return NextResponse.json({ success: true, challenge_id: challenge.challengeId });
  } catch (error) {
    console.error('TOTP recovery challenge failed:', error);
    return NextResponse.json({ error: '无法开始账户恢复' }, { status: 500 });
  }
}
