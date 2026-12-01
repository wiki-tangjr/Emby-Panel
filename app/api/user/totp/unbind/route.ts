import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { refreshSessionCookie } from '@/lib/cookie-policy';
import { clientIp } from '@/lib/sessions';
import { prisma } from '@/lib/prisma';
import { SecurityFlowError } from '@/lib/security-flow';
import { flowError, readJsonBody } from '@/lib/security-flow-routes';
import { proveStandaloneIdentity, proveStandaloneRecovery } from '@/lib/standalone-proof';
import { unbindTotp } from '@/lib/totp-account';
import { countPasskeys, recordSecurityEvent } from '@/lib/webauthn';

type SessionPayload = { id: number; username?: string; role?: string };

/**
 * Remove the authenticator, mirroring upstream `/users/me/totp/unbind`.
 *
 * Upstream's 「移除动态验证码」 dialog asks for `requireLoginProof(hasPasskey ?
 * "password-passkey" : "password-only")` **and** `requireRecoveryProof()`. Note
 * what it does *not* ask for: a live authenticator code. Losing the phone must
 * not trap the user on a channel they want to delete, so the proof is the
 * current password, a Passkey assertion when one is bound, and a recovery-channel
 * code. Every other session is revoked afterwards - that is exactly what the
 * 「TOTP 已移除，其他会话已撤销」 toast means.
 */
export async function POST(request: Request) {
  const session = (await getSession()) as SessionPayload | null;
  if (!session || session.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await readJsonBody(request);

    // Upstream checks the login proof first here, then the recovery code.
    const mode = (await countPasskeys(session.id)) > 0 ? 'password-passkey' : 'password-only';
    const { passkeyUsed } = await proveStandaloneIdentity(session.id, 'totp_unbind', mode, {
      password: str(body.password),
      totp_code: str(body.totp_code),
      reauthentication_token: str(body.reauthentication_token),
    });

    await proveStandaloneRecovery(session.id, 'totp_unbind', {
      recovery_challenge_id: str(body.recovery_challenge_id),
      recovery_channel: str(body.recovery_channel),
      recovery_code: str(body.recovery_code),
    });

    const user = await prisma.user.findUnique({
      where: { id: session.id },
      select: { id: true, username: true, role: true, totpEnabledAt: true },
    });
    if (!user?.totpEnabledAt) throw new SecurityFlowError('尚未启用动态验证码');

    await unbindTotp(session.id, { revokeSessions: true });
    await recordSecurityEvent({
      userId: session.id,
      action: 'totp_unbind',
      detail: `method=${passkeyUsed ? 'passkey' : 'password'};mode=${mode}`,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });

    // Revocation is a watermark bump, so the token the browser is currently
    // holding dies with every other session. Re-issue one for this request so
    // the user stays signed in while their other devices are logged out.
    await refreshSessionCookie(request, { id: user.id, username: user.username, role: user.role });

    return NextResponse.json({ ok: true, data: { success: true, totp_enabled: false } });
  } catch (error) {
    return flowError(error, 'TOTP 移除失败');
  }
}

function str(value: unknown) {
  return typeof value === 'string' ? value : '';
}
