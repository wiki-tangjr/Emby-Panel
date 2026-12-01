import crypto from 'node:crypto';

import { prisma } from '@/lib/prisma';

/**
 * Live-credential bookkeeping behind upstream's "活跃会话" card.
 *
 * One `Session` row backs every kind of credential we issue: a browser cookie
 * session (`platform`, keyed by the JWT `jti`), a media client session
 * (`stream`) and a long-lived `platform_api_key` (keyed by the SHA-256 of the
 * plaintext token). Keeping them in one table is what lets the security page
 * list, rename, lock and revoke all three through the same endpoints.
 */

export type CredentialType = 'platform' | 'stream' | 'platform_api_key';

/** Upstream's fixed cap for web + media-client sessions. */
export const DEFAULT_SESSION_LIMIT = 10;

/** API keys live exactly one year, matching upstream's dialog copy. */
export const API_KEY_TTL_MS = 365 * 24 * 60 * 60 * 1000;

/** Row shape the security page renders; field names mirror upstream. */
export type SessionView = {
  id: string;
  credential_type: CredentialType;
  device_name: string | null;
  ip: string | null;
  locked: boolean;
  last_active_at: string;
  expires_at: string;
  /** Our own addition: lets the UI react to revoking the session in use. */
  is_current: boolean;
};

export const CREDENTIAL_TYPE_LABELS: Record<CredentialType, string> = {
  platform: '网页登录',
  stream: '媒体客户端',
  platform_api_key: '平台 API Key',
};

export function isCredentialType(value: unknown): value is CredentialType {
  return value === 'platform' || value === 'stream' || value === 'platform_api_key';
}

/** New `jti` for a freshly signed cookie token. */
export function newSessionId() {
  return crypto.randomUUID();
}

/**
 * Derive a readable device label from the User-Agent, since the browser never
 * tells us a friendly name the way a native client would.
 */
export function describeDevice(userAgent?: string | null): string {
  const ua = userAgent ?? '';
  if (!ua) return '未知设备';

  let browser = '浏览器';
  if (/edg(e|a|ios)?\//i.test(ua)) browser = 'Edge';
  else if (/opr\/|opera/i.test(ua)) browser = 'Opera';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/chrome|crios|chromium/i.test(ua)) browser = 'Chrome';
  else if (/safari/i.test(ua)) browser = 'Safari';

  let os = '未知系统';
  if (/windows nt/i.test(ua)) os = 'Windows';
  else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/cros/i.test(ua)) os = 'ChromeOS';
  else if (/linux|x11/i.test(ua)) os = 'Linux';

  return `${browser} · ${os}`;
}

/**
 * Client IP, preferring the proxy headers our payment callbacks already use.
 *
 * Loopback (and any dual-stack listener) hands Node an IPv4-mapped IPv6 peer,
 * so `::ffff:127.0.0.1` would otherwise reach the session list and the admin
 * audit log verbatim. Unwrapping it keeps both displays as plain IPv4.
 */
export function clientIp(req: Pick<Request, 'headers'>): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return normalizeIp(first);
  }
  const real = req.headers.get('x-real-ip');
  if (real) return normalizeIp(real.trim());
  return null;
}

/** `::ffff:1.2.3.4` -> `1.2.3.4`; every other form passes through untouched. */
export function normalizeIp(value: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value.trim());
  return mapped ? mapped[1] : value.trim();
}

function toView(
  row: {
    id: string;
    credentialType: string;
    deviceName: string | null;
    ip: string | null;
    locked: boolean;
    lastActiveAt: Date;
    expiresAt: Date;
  },
  currentId?: string | null,
): SessionView {
  return {
    id: row.id,
    credential_type: isCredentialType(row.credentialType) ? row.credentialType : 'platform',
    device_name: row.deviceName,
    ip: row.ip,
    locked: row.locked,
    last_active_at: row.lastActiveAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
    is_current: Boolean(currentId) && currentId === row.id,
  };
}

/**
 * Register a credential. Cookie sessions pass the JWT `jti`; API keys pass the
 * generated id and its hash.
 */
export async function createSession(input: {
  id: string;
  userId: number;
  credentialType?: CredentialType;
  deviceName?: string | null;
  ip?: string | null;
  tokenHash?: string | null;
  locked?: boolean;
  maxAgeSeconds?: number;
  expiresAt?: Date;
}) {
  const expiresAt =
    input.expiresAt ?? new Date(Date.now() + (input.maxAgeSeconds ?? 86400) * 1000);
  return prisma.session.create({
    data: {
      id: input.id,
      userId: input.userId,
      credentialType: input.credentialType ?? 'platform',
      deviceName: input.deviceName ?? null,
      ip: input.ip ?? null,
      tokenHash: input.tokenHash ?? null,
      locked: input.locked ?? false,
      lastActiveAt: new Date(),
      expiresAt,
    },
  });
}

/**
 * Sessions the security page lists: every unexpired credential of the account,
 * most recently active first, exactly like upstream's device list.
 */
export async function listSessions(userId: number, currentId?: string | null): Promise<SessionView[]> {
  const rows = await prisma.session.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    orderBy: [{ lastActiveAt: 'desc' }, { createdAt: 'desc' }],
  });
  return rows.map((row) => toView(row, currentId));
}

async function findOwnedSession(userId: number, id: string) {
  return prisma.session.findFirst({ where: { id, userId } });
}

export async function renameSession(userId: number, id: string, name: string) {
  const row = await findOwnedSession(userId, id);
  if (!row) return null;
  await prisma.session.update({ where: { id }, data: { deviceName: name } });
  return toView({ ...row, deviceName: name }, id);
}

export async function setSessionLocked(userId: number, id: string, locked: boolean) {
  const row = await findOwnedSession(userId, id);
  if (!row) return null;
  await prisma.session.update({ where: { id }, data: { locked } });
  return toView({ ...row, locked }, id);
}

/** Hard revoke: the row dies, so the credential stops validating at once. */
export async function revokeSession(userId: number, id: string) {
  const row = await findOwnedSession(userId, id);
  if (!row) return false;
  await prisma.session.delete({ where: { id } });
  return true;
}

/**
 * Enforce the plan's device cap when a new web/media session signs in.
 *
 * Locked sessions are promised never to be evicted, so only unlocked rows are
 * dropped (oldest first). If every session is locked the cap goes soft rather
 * than refusing a login - locking yourself out of your own account would be a
 * worse failure than one extra row.
 */
export async function enforceSessionLimit(userId: number, limit: number, keepId?: string | null) {
  if (!Number.isFinite(limit) || limit <= 0) return;
  const rows = await prisma.session.findMany({
    where: {
      userId,
      credentialType: { in: ['platform', 'stream'] },
      expiresAt: { gt: new Date() },
    },
    orderBy: [{ lastActiveAt: 'asc' }, { createdAt: 'asc' }],
  });
  const evictable = rows.filter((row) => !row.locked && row.id !== keepId);
  const overflow = rows.length - limit;
  if (overflow <= 0 || evictable.length === 0) return;
  const doomed = evictable.slice(0, Math.min(overflow, evictable.length)).map((row) => row.id);
  if (doomed.length === 0) return;
  await prisma.session.deleteMany({ where: { id: { in: doomed } } });
}

/** Drop every expired row; called opportunistically from the list endpoint. */
export async function pruneExpiredSessions() {
  await prisma.session.deleteMany({ where: { expiresAt: { lte: new Date() } } }).catch(() => undefined);
}

/* ---------------------------- activity tracking --------------------------- */

/**
 * `lastActiveAt` is only what the card displays, so it is refreshed on a coarse
 * interval instead of on every request: 98 API routes call `getSession()`.
 */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const lastTouched = new Map<string, number>();

export function touchSession(id: string | null | undefined) {
  if (!id) return;
  const now = Date.now();
  const previous = lastTouched.get(id) ?? 0;
  if (now - previous < TOUCH_INTERVAL_MS) return;
  lastTouched.set(id, now);
  // Fire and forget: a bookkeeping write must never delay or fail a request.
  prisma.session
    .update({ where: { id }, data: { lastActiveAt: new Date(now) } })
    .catch(() => undefined);
}

/* ------------------------------- API keys -------------------------------- */

/** Brand-prefixed opaque key; the plaintext is shown once and never stored. */
export function generateApiKey() {
  return `sy_${crypto.randomBytes(24).toString('base64url')}`;
}

export function hashApiKey(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Resolve a presented key (raw `Authorization` value or `x-api-key`) onto the
 * owning user. Returns null for unknown, expired or malformed keys.
 */
export async function resolveApiKey(raw: string | null | undefined) {
  const token = (raw ?? '').trim().replace(/^Bearer\s+/i, '');
  if (!token.startsWith('sy_')) return null;
  const row = await prisma.session.findFirst({
    where: { tokenHash: hashApiKey(token), credentialType: 'platform_api_key' },
    include: { user: { select: { id: true, username: true, role: true } } },
  });
  if (!row || row.expiresAt.getTime() <= Date.now()) return null;
  touchSession(row.id);
  return { ...row.user, sessionId: row.id, credentialType: 'platform_api_key' as const };
}

export const SESSION_NAME_MAX = 64;

/** Trim + bound a user-supplied session or key name. */
export function normalizeSessionName(value: unknown): string | null {
  const name = String(value ?? '').trim();
  if (!name) return null;
  return name.slice(0, SESSION_NAME_MAX);
}
