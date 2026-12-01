import jwt from 'jsonwebtoken';
import { cookies, headers } from 'next/headers';
import { prisma } from '@/lib/prisma';
import { resolveApiKey, touchSession } from '@/lib/sessions';
import { getJwtSecret } from '@/lib/jwt-secret';

/**
 * 签发 JWT Token
 * @param payload 需要加密的数据 (如用户ID, 角色)
 * @returns 加密后的 Token 字符串
 */
export function signToken(payload: string | Buffer | object) {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: '7d' }); // 默认有效期 7 天
}

/**
 * 验证 JWT Token
 * @param token Token Token 字符串
 * @returns 解码后的数据，如果验证失败则返回 null
 */
export function verifyToken(token: string) {
  try {
    return jwt.verify(token, getJwtSecret());
  } catch {
    return null;
  }
}

/** Session claims carried inside every signed token. */
export type SessionClaims = {
  id: number;
  username?: string;
  role?: string;
  /** Cookie lifetime in seconds, so a re-issued session keeps its own expiry. */
  maxAge?: number;
  /**
   * Row id of the `Session` backing this token. A per-device revoke deletes
   * that row, which is what makes "撤销会话" take effect immediately instead of
   * waiting for the token to age out.
   */
  jti?: string;
};

export function signSessionToken(claims: SessionClaims) {
  return signToken(claims);
}
/**
 * 撤销某个用户在此之前签发的全部会话。
 *
 * 上游在账户恢复完成后会撤销现有登录会话；我们没有 session 表，因此用
 * `User.sessionsInvalidBefore` 作为撤销水位线，令牌 `iat` 早于该时间的会被拒绝。
 */
export async function revokeUserSessions(userId: number) {
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { sessionsInvalidBefore: new Date() },
    }),
    // Cookie and media-client rows die too; locked API keys survive a global
    // revoke because upstream's lock promise is "never evicted automatically".
    prisma.session.deleteMany({
      where: { userId, credentialType: { in: ['platform', 'stream'] } },
    }),
  ]);
}

/**
 * 校验解码后的令牌是否仍然有效（未被撤销、用户仍存在）。
 * 令牌与撤销水位线同秒签发时视为有效，避免刚签发的令牌被立刻拒绝。
 */
type DecodedSession = jwt.JwtPayload & {
  id: number;
  username?: string;
  role?: string;
  jti?: string;
  iat?: number;
};

function asDecodedSession(value: unknown): DecodedSession | null {
  if (!value || typeof value !== 'object') return null;
  const decoded = value as DecodedSession;
  return typeof decoded.id === 'number' ? decoded : null;
}

export async function enforceSessionRevocation(decodedInput: unknown) {
  const decoded = asDecodedSession(decodedInput);
  if (!decoded) return null;

  const user = await prisma.user.findUnique({
    where: { id: Number(decoded.id) },
    select: { id: true, sessionsInvalidBefore: true, isDisabled: true },
  });
  if (!user) return null;
  if (user.isDisabled) return null;

  // Tokens signed before the Session table existed carry no `jti`; they keep
  // working under the watermark alone so nobody gets logged out by the upgrade.
  if (typeof decoded.jti === 'string' && decoded.jti) {
    const row = await prisma.session.findUnique({
      where: { id: decoded.jti },
      select: { id: true, userId: true, expiresAt: true },
    });
    if (!row || row.userId !== user.id) return null;
    if (row.expiresAt.getTime() <= Date.now()) {
      await prisma.session.delete({ where: { id: row.id } }).catch(() => undefined);
      return null;
    }
  }

  const issuedAt = typeof decoded.iat === 'number' ? decoded.iat : null;
  if (user.sessionsInvalidBefore && issuedAt !== null) {
    // JWT `iat` only carries whole seconds, so the watermark has to be floored
    // to the same granularity. Comparing raw milliseconds would reject the token
    // a revoking endpoint re-issues in the very same second, logging the caller
    // out of the session that performed the change.
    const invalidBeforeSeconds = Math.floor(user.sessionsInvalidBefore.getTime() / 1000);
    if (issuedAt < invalidBeforeSeconds) return null;
  }

  touchSession(typeof decoded.jti === 'string' ? decoded.jti : null);
  return decoded;
}

/**
 * 获取当前会话 (Session)
 * 从 Cookie 中读取 Token 并验证，同时检查会话是否已被撤销
 * @returns 用户信息对象 或 null
 */
export async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get('token')?.value;
  if (!token) return null;
  const decoded = verifyToken(token);
  if (!decoded) return null;
  return enforceSessionRevocation(decoded);
}

/**
 * Authenticate a machine-to-machine call with a platform API key.
 *
 * Accepts the raw `Authorization` value (upstream uses the token itself, no
 * `Bearer` prefix) or `x-api-key`. Returns the same claim shape `getSession()`
 * yields so the routes downstream do not need to know which credential arrived.
 */
export async function getApiKeySession() {
  try {
    const headerStore = await headers();
    const raw = headerStore.get('authorization') || headerStore.get('x-api-key');
    if (!raw) return null;
    return resolveApiKey(raw);
  } catch {
    return null;
  }
}

/** Cookie session first, then API key - the single entry point for new routes. */
export async function getSessionOrApiKey() {
  const session = await getSession();
  if (session) return session;
  return getApiKeySession();
}
