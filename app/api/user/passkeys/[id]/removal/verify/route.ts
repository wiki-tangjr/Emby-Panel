import { NextResponse } from 'next/server';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';
import { clientIp } from '@/lib/sessions';
import { recordSecurityEvent, verifyRemoval } from '@/lib/webauthn';

type Params = { params: Promise<{ id: string }> };

/**
 * Step 2 of 「验证并移除」, mirroring upstream
 * `POST /users/me/passkeys/:id/removal/verify` with body
 * `{ ceremony_id, credential, recovery_challenge_id, recovery_channel, recovery_code }`.
 *
 * Both proofs are required: the recovery-channel code and an on-device
 * assertion from the credential being removed.
 */
export async function POST(request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  const { id } = await params;
  try {
    const body = await readJsonBody(request);
    await verifyRemoval(session.id, {
      passkeyId: id,
      ceremonyId: String(body.ceremony_id ?? ''),
      credential: body.credential as AuthenticationResponseJSON,
      challengeId: String(body.recovery_challenge_id ?? ''),
      channel: String(body.recovery_channel ?? ''),
      code: String(body.recovery_code ?? ''),
    });
    return NextResponse.json({ ok: true, data: { removed: true } });
  } catch (error) {
    await recordSecurityEvent({
      userId: session.id,
      action: 'passkey_remove',
      status: 'failed',
      detail: 'reason=passkey_removal_failed',
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    return flowError(error, 'Passkey 移除失败');
  }
}
