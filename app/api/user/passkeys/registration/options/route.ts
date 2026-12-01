import { NextResponse } from 'next/server';

import { requireFlowActionReady } from '@/lib/security-flow';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';
import { createRegistrationOptions, relyingPartyFromRequest } from '@/lib/webauthn';

/**
 * Step 1 of 「添加 Passkey」, mirroring upstream
 * `POST /users/me/passkeys/registration/options` with body `{ flow_id }`.
 *
 * The flow has to have reached its `action` step: identity and the recovery
 * channel were both proved, so a stolen cookie alone cannot enrol a credential.
 * The options payload is handed to the browser as-is; only the `ceremony_id`
 * comes back on verify.
 */
export async function POST(request: Request) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const body = await readJsonBody(request);
    const flowId = String(body.flow_id ?? '');
    if (!flowId) return NextResponse.json({ error: '请先完成安全验证' }, { status: 400 });
    await requireFlowActionReady(session.id, flowId, 'authenticator_bind');

    const result = await createRegistrationOptions(session.id, relyingPartyFromRequest(request));
    return NextResponse.json({ ok: true, data: { ...result.options, ceremony_id: result.ceremony_id } });
  } catch (error) {
    return flowError(error, 'Passkey 注册初始化失败');
  }
}
