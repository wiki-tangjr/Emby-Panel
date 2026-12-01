import { NextResponse } from 'next/server';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

import { issueLoginSession, loginResponse } from '@/lib/login-session';
import { readJsonBody } from '@/lib/security-flow-routes';
import { clientIp } from '@/lib/sessions';
import { recordSecurityEvent, verifyLogin } from '@/lib/webauthn';

/**
 * Step 2 of Passkey sign-in: verify the assertion, resolve the owning account,
 * then issue exactly the same session cookie the password route does.
 *
 * Upstream hands back a bearer token here; we stay on httpOnly cookies so the
 * two sign-in paths are indistinguishable to the rest of the app.
 */
export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const ceremonyId = String(body.ceremony_id ?? '');
    if (!ceremonyId) {
      return NextResponse.json({ error: '无法开始 Passkey 登录' }, { status: 400 });
    }

    const { userId, passkeyId } = await verifyLogin({
      ceremonyId,
      credential: body.credential as AuthenticationResponseJSON,
    });

    const user = await issueLoginSession(request, userId);
    if (!user) {
      return NextResponse.json({ error: 'Passkey 登录失败' }, { status: 401 });
    }

    await recordSecurityEvent({
      userId,
      action: 'passkey_login',
      detail: `passkey=${passkeyId}`,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
    });

    return loginResponse(user);
  } catch (error) {
    console.error('Passkey login verify failed:', error);
    return NextResponse.json({ error: 'Passkey 登录失败' }, { status: 401 });
  }
}
