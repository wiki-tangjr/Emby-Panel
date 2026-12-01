import { NextResponse } from 'next/server';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';
import { clientIp } from '@/lib/sessions';
import { recordSecurityEvent, verifyReauth } from '@/lib/webauthn';

/**
 * Step 2 of the wizard's Passkey branch, mirroring upstream
 * `POST /users/me/security/reauthentication/passkey/verify`.
 *
 * The returned `reauthentication_token` is what the wizard submits to
 * `verify-identity` in place of a password, so the flow itself stays the single
 * source of truth about which step the user is on.
 */
export async function POST(request: Request) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const body = await readJsonBody(request);
    const purpose = String(body.purpose ?? '');
    const ceremonyId = String(body.ceremony_id ?? '');
    if (!purpose || !ceremonyId) {
      return NextResponse.json({ error: '无效参数' }, { status: 400 });
    }

    const data = await verifyReauth({
      userId: session.id,
      purpose,
      ceremonyId,
      credential: body.credential as AuthenticationResponseJSON,
    });
    await recordSecurityEvent({
      userId: session.id,
      action: 'passkey_reauth',
      detail: `purpose=${purpose};passkey=${data.passkey_id}`,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    return NextResponse.json({ ok: true, data: { reauthentication_token: data.reauthentication_token } });
  } catch (error) {
    return flowError(error, 'Passkey 验证失败');
  }
}
