import { NextResponse } from 'next/server';

import { flowError, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';
import { createRemovalOptions, relyingPartyFromRequest } from '@/lib/webauthn';

type Params = { params: Promise<{ id: string }> };

/**
 * Step 1 of 「验证并移除」, mirroring upstream
 * `POST /users/me/passkeys/:id/removal/options` (no body).
 *
 * The allow-list carries only this credential, so the browser cannot offer a
 * different Passkey to authorise removing the selected one.
 */
export async function POST(request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const { id } = await params;
    const result = await createRemovalOptions(session.id, id, relyingPartyFromRequest(request));
    return NextResponse.json({ ok: true, data: { ...result.options, ceremony_id: result.ceremony_id } });
  } catch (error) {
    return flowError(error, '无法开始 Passkey 验证');
  }
}
