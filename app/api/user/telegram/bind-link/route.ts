import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { clientIp } from '@/lib/sessions';
import { SecurityFlowError } from '@/lib/security-flow';
import { flowError, readJsonBody } from '@/lib/security-flow-routes';
import { proveStandaloneIdentity, proveStandaloneRecovery } from '@/lib/standalone-proof';
import { BotNotConfiguredError, issueBindToken } from '@/lib/telegram-bind';
import { recordSecurityEvent } from '@/lib/webauthn';

/**
 * Mint the one-time Telegram deep link, mirroring upstream
 * `POST /users/me/tg/bind-link`.
 *
 * Upstream's 「添加 Telegram」 is a single-screen dialog, not a wizard, so there
 * is no `flow_id`: the body carries the login proof (`password` / `totp_code`,
 * or a Passkey `reauthentication_token`) plus the recovery-email code as
 * `current_challenge_id` / `current_channel` / `current_code`. Both halves are
 * re-checked here - a hijacked cookie must not be able to attach its own chat
 * and start intercepting security codes.
 *
 * The plaintext token is returned exactly once and redeemed only by the bot
 * webhook; the database keeps just its SHA-256 digest.
 */
export async function POST(request: Request) {
  const session = await getSession();
  // The seeded admin account has id 0, so never test `id` for truthiness.
  if (!session || session.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await readJsonBody(request);

    const user = await requireBindableUser(session.id);
    if (!user.email) throw new SecurityFlowError('请先绑定邮箱，再添加 Telegram。');
    if (user.telegramId) throw new SecurityFlowError('Telegram 已绑定，请先解绑后再重新添加');

    // Upstream checks the login proof first, then the recovery email code.
    const { passkeyUsed } = await proveStandaloneIdentity(session.id, 'recovery_channel_change', 'base', {
      password: str(body.password),
      totp_code: str(body.totp_code),
      reauthentication_token: str(body.reauthentication_token),
    });
    await proveStandaloneRecovery(session.id, 'recovery_channel_change', {
      recovery_challenge_id: str(body.current_challenge_id),
      recovery_channel: str(body.current_channel),
      recovery_code: str(body.current_code),
    });

    let link;
    try {
      link = await issueBindToken(session.id);
    } catch (error) {
      if (error instanceof BotNotConfiguredError) throw error;
      throw error;
    }

    await recordSecurityEvent({
      userId: session.id,
      action: 'telegram_bind_link',
      detail: `method=${passkeyUsed ? 'passkey' : 'password'};channel=${str(body.current_channel) || 'email'}`,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });

    return NextResponse.json({ ok: true, data: link });
  } catch (error) {
    return flowError(error, 'Telegram 绑定链接生成失败');
  }
}

async function requireBindableUser(userId: number) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, telegramId: true },
  });
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);
  return user;
}

function str(value: unknown) {
  return typeof value === 'string' ? value : '';
}
