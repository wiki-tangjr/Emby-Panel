import { NextResponse } from 'next/server';

import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';
import { clientIp } from '@/lib/sessions';
import { recordSecurityEvent, recoverPasskeyRemoval } from '@/lib/webauthn';

type Params = { params: Promise<{ id: string }> };

/**
 * The 「Passkey 已丢失」 escape hatch, mirroring upstream
 * `POST /users/me/passkeys/:id/recover` with body
 * `{ password, totp_code?, recovery_challenge_id, recovery_channel, recovery_code }`.
 *
 * No assertion is possible here, so the bar is higher: current password, a live
 * TOTP code when one is bound, and a recovery-channel code. Every web and media
 * session is revoked afterwards, which is why the client bounces to /login.
 */
export async function POST(request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  const { id } = await params;
  try {
    const body = await readJsonBody(request);
    await recoverPasskeyRemoval(session.id, {
      passkeyId: id,
      password: String(body.password ?? ''),
      totpCode: body.totp_code ? String(body.totp_code) : undefined,
      challengeId: String(body.recovery_challenge_id ?? ''),
      channel: String(body.recovery_channel ?? ''),
      code: String(body.recovery_code ?? ''),
    });
    return NextResponse.json({ ok: true, data: { removed: true } });
  } catch (error) {
    await recordSecurityEvent({
      userId: session.id,
      action: 'passkey_recover',
      status: 'failed',
      detail: 'reason=passkey_recovery_failed',
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    return flowError(error, 'Passkey 恢复删除失败');
  }
}
