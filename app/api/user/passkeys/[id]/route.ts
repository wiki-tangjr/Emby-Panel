import { NextResponse } from 'next/server';

import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';
import { renamePasskey } from '@/lib/webauthn';

type Params = { params: Promise<{ id: string }> };

/**
 * Rename a credential, mirroring upstream `PATCH /users/me/passkeys/:id` with
 * body `{ name }`. The name is display-only, so no verification is required -
 * upstream's dialog confirms this by saving straight away.
 */
export async function PATCH(request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    const passkey = await renamePasskey(session.id, id, String(body.name ?? ''));
    return NextResponse.json({ ok: true, data: passkey });
  } catch (error) {
    return flowError(error, '重命名失败');
  }
}
