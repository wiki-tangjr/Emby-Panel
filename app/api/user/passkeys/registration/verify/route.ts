import { NextResponse } from 'next/server';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';

import { markFlowDone } from '@/lib/security-flow';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';
import { clientIp } from '@/lib/sessions';
import { recordSecurityEvent, verifyRegistration } from '@/lib/webauthn';

/**
 * Step 2 of 「添加 Passkey」, mirroring upstream
 * `POST /users/me/passkeys/registration/verify` with body
 * `{ flow_id, ceremony_id, name, credential }`.
 *
 * The flow is closed only after the credential is stored, so a failed
 * attestation leaves the wizard on the action step and the user can retry.
 */
export async function POST(request: Request) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const body = await readJsonBody(request);
    const flowId = String(body.flow_id ?? '');
    const ceremonyId = String(body.ceremony_id ?? '');
    if (!flowId || !ceremonyId) {
      return NextResponse.json({ error: '请先完成安全验证' }, { status: 400 });
    }

    const passkey = await verifyRegistration(session.id, {
      ceremonyId,
      name: String(body.name ?? ''),
      credential: body.credential as RegistrationResponseJSON,
    });
    await markFlowDone(session.id, flowId);
    return NextResponse.json({ ok: true, data: passkey });
  } catch (error) {
    await recordSecurityEvent({
      userId: session.id,
      action: 'passkey_add',
      status: 'failed',
      detail: 'reason=passkey_registration_failed',
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    return flowError(error, 'Passkey 注册失败');
  }
}
