import { prisma } from '@/lib/prisma';
import { clientIp, createSession, describeDevice, newSessionId } from '@/lib/sessions';

/**
 * Shared rule for deciding whether the auth cookie may be flagged `Secure`.
 *
 * Split out of the login route because session-revoking endpoints (TOTP
 * removal, password change) have to re-issue the cookie with identical
 * attributes, or the browser silently drops the replacement.
 */
export function shouldUseSecureCookie(req: Request) {
  const { protocol, hostname } = new URL(req.url);
  const forwardedProto = req.headers.get('x-forwarded-proto');
  const isLocalhost =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  return process.env.NODE_ENV === 'production' && !isLocalhost && (protocol === 'https:' || forwardedProto === 'https');
}

/** Session cookie lifetimes, shared by login and every re-issue path. */
export const SESSION_MAX_AGE = 60 * 60 * 24; // 1 day
export const REMEMBER_ME_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

export function sessionCookieMaxAge(rememberMe?: boolean) {
  return rememberMe ? REMEMBER_ME_MAX_AGE : SESSION_MAX_AGE;
}

/** Read the raw `token` cookie from an incoming request header. */
function tokenFromRequest(req: Request) {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === 'token') return decodeURIComponent(rest.join('='));
  }
  return null;
}

/**
 * Write a freshly signed session token, preserving the current cookie's
 * lifetime when one already exists.
 */
export async function refreshSessionCookie(
  req: Request,
  claims: { id: number; username?: string; role?: string },
) {
  const { cookies } = await import('next/headers');
  // A browser never echoes cookie attributes back, so the previous lifetime can
  // only be recovered from the `maxAge` claim inside the outgoing token.
  // Re-issuing with a blind default would silently shorten remembered sessions.
  const { signSessionToken, verifyToken } = await import('@/lib/auth');
  const previousToken = tokenFromRequest(req);
  const previousClaims = previousToken
    ? (verifyToken(previousToken) as { maxAge?: number; jti?: string } | null)
    : null;
  const maxAge =
    typeof previousClaims?.maxAge === 'number' && previousClaims.maxAge > 0
      ? previousClaims.maxAge
      : SESSION_MAX_AGE;
  // Revoke-everything flows delete the Session rows first, so the re-issued
  // token gets a fresh row and the caller stays signed in on this device.
  const jti = previousClaims?.jti || newSessionId();
  const existing = await prisma.session.findUnique({ where: { id: jti }, select: { id: true } });
  if (existing) {
    await prisma.session.update({
      where: { id: jti },
      data: { lastActiveAt: new Date(), expiresAt: new Date(Date.now() + maxAge * 1000) },
    });
  } else {
    await createSession({
      id: jti,
      userId: claims.id,
      credentialType: 'platform',
      deviceName: describeDevice(req.headers.get('user-agent')),
      ip: clientIp(req),
      maxAgeSeconds: maxAge,
    });
  }

  const cookieStore = await cookies();
  cookieStore.set('token', signSessionToken({ ...claims, maxAge, jti }), {
    httpOnly: true,
    secure: shouldUseSecureCookie(req),
    sameSite: 'lax',
    maxAge,
    path: '/',
  });
}
