import { NextResponse } from 'next/server';

import { listPasskeys, pruneExpiredCeremonies } from '@/lib/webauthn';
import { requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

/**
 * The signed-in user's Passkeys, mirroring upstream `GET /users/me/passkeys`.
 * Newest first, so the card renders without sorting.
 */
export async function GET() {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    await pruneExpiredCeremonies();
    return NextResponse.json({ ok: true, data: await listPasskeys(session.id) });
  } catch (error) {
    console.error('Passkey list failed:', error);
    return NextResponse.json({ error: 'Passkey 加载失败' }, { status: 500 });
  }
}
