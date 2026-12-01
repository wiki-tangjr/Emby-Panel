import { NextResponse } from 'next/server';

import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';
import { createReauthOptions, relyingPartyFromRequest } from '@/lib/webauthn';

/**
 * Step 1 of the wizard's 「使用 Passkey 验证」 button, mirroring upstream
 * `POST /users/me/security/reauthentication/passkey/options` with `{ purpose }`.
 *
 * `purpose` is echoed into the ceremony so the token minted on verify can only
 * unlock that one operation.
 */
export async function POST(request: Request) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const body = await readJsonBody(request);
    const purpose = String(body.purpose ?? '');
    if (!purpose) return NextResponse.json({ error: '无效参数' }, { status: 400 });

    const result = await createReauthOptions(session.id, purpose, relyingPartyFromRequest(request));
    return NextResponse.json({ ok: true, data: { ...result.options, ceremony_id: result.ceremony_id } });
  } catch (error) {
    return flowError(error, '无法开始 Passkey 验证');
  }
}
