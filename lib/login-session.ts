import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

import { signSessionToken } from '@/lib/auth';
import { sessionCookieMaxAge, shouldUseSecureCookie } from '@/lib/cookie-policy';
import { prisma } from '@/lib/prisma';
import { notifyUserLogin } from '@/lib/telegram-notify';
import {
  clientIp,
  createSession,
  DEFAULT_SESSION_LIMIT,
  describeDevice,
  enforceSessionLimit,
  newSessionId,
} from '@/lib/sessions';

/**
 * Issue the session cookie shared by every sign-in path (password, TOTP and
 * Passkey). Kept in one place so the device-limit enforcement and the
 * `rememberMe` lifetime cannot drift between routes.
 *
 * The row is created *before* the cap is enforced so the evictor never drops the
 * session that is signing in right now.
 */
export async function issueLoginSession(
  request: Request,
  userId: number,
  options: { rememberMe?: boolean } = {},
) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      role: true,
      plan: { select: { loginDeviceLimit: true } },
    },
  });
  if (!user) return null;

  const maxAge = sessionCookieMaxAge(options.rememberMe);
  const jti = newSessionId();
  const token = signSessionToken({
    id: user.id,
    username: user.username,
    role: user.role,
    maxAge,
    jti,
  });

  await createSession({
    id: jti,
    userId: user.id,
    credentialType: 'platform',
    deviceName: describeDevice(request.headers.get('user-agent')),
    ip: clientIp(request),
    maxAgeSeconds: maxAge,
  });
  const planLimit = user.plan?.loginDeviceLimit ?? DEFAULT_SESSION_LIMIT;
  await enforceSessionLimit(user.id, planLimit > 0 ? planLimit : DEFAULT_SESSION_LIMIT, jti);

  // Member alert (「异地登录提醒」). Fire-and-forget after the session exists;
  // `jti` is excluded from the history lookup because this row was just written.
  void notifyUserLogin({
    userId: user.id,
    username: user.username,
    ip: clientIp(request),
    deviceName: describeDevice(request.headers.get('user-agent')),
    excludeSessionId: jti,
  });

  const cookieStore = await cookies();
  cookieStore.set('token', token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: 'lax',
    maxAge,
    path: '/',
  });

  return { id: user.id, username: user.username, role: user.role };
}

/**
 * Uniform sign-in response body. Identical to `POST /api/auth/login`, because
 * the session rides in the httpOnly cookie and the client only needs the
 * account identity to route and render.
 */
export function loginResponse(user: { id: number; username: string; role: string }) {
  return NextResponse.json({ user });
}
