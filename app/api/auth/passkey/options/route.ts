import { NextResponse } from 'next/server';

import { createLoginOptions, relyingPartyFromRequest } from '@/lib/webauthn';

/**
 * Step 1 of Passkey sign-in, mirroring upstream's unauthenticated login
 * ceremony. No allow-list is sent, so the browser offers every credential
 * registered under this RP ID and the account is resolved from the assertion.
 */
export async function POST(request: Request) {
  try {
    const result = await createLoginOptions(relyingPartyFromRequest(request));
    return NextResponse.json({ ok: true, data: { ...result.options, ceremony_id: result.ceremony_id } });
  } catch (error) {
    console.error('Passkey login options failed:', error);
    return NextResponse.json({ error: '无法开始 Passkey 登录' }, { status: 500 });
  }
}
