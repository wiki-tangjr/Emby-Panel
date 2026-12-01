import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { getJwtSecret } from '../jwt-secret';

/** A short-lived capability for one member to read one media source. */
export type PlaybackTokenPayload = {
  assetId: string;
  userId: number;
  kind: 'video' | 'download' | 'subtitle';
  subtitleId?: string;
  exp: number;
};

const TOKEN_TTL_SECONDS = 6 * 60 * 60;
const TOKEN_VERSION = 1;
const RESOURCE_VERSION = 1;

function encode(value: string) {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function decode(value: string) {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function signature(value: string) {
  return createHmac('sha256', getJwtSecret()).update(value).digest('base64url');
}

function payloadIsValid(value: unknown): value is PlaybackTokenPayload {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Record<string, unknown>;
  return (
    payload.v === TOKEN_VERSION
    && typeof payload.assetId === 'string'
    && payload.assetId.length > 0
    && payload.assetId.length <= 200
    && Number.isInteger(payload.userId)
    // The local seed uses id 0 for the team owner. IDs are never negative,
    // and rejecting zero would make that valid account's playback tokens
    // unverifiable even though the asset endpoint issued them.
    && Number(payload.userId) >= 0
    && (payload.kind === 'video' || payload.kind === 'download' || payload.kind === 'subtitle')
    && (payload.subtitleId === undefined || (typeof payload.subtitleId === 'string' && payload.subtitleId.length > 0 && payload.subtitleId.length <= 200))
    && Number.isInteger(payload.exp)
    && Number(payload.exp) > Math.floor(Date.now() / 1000)
  );
}

/**
 * Mint a capability URL. The browser sees only this opaque token; the source
 * URL, provider host and member identity remain in server-side storage.
 */
export function createPlaybackProxyUrl(input: Omit<PlaybackTokenPayload, 'exp'>, now = Date.now()) {
  const payload = {
    v: TOKEN_VERSION,
    ...input,
    exp: Math.floor(now / 1000) + TOKEN_TTL_SECONDS,
  };
  const encoded = encode(JSON.stringify(payload));
  return `/api/media/proxy?token=${encodeURIComponent(`${encoded}.${signature(encoded)}`)}`;
}

/** Verify the capability signature and expiry without exposing raw source data. */
export function verifyPlaybackProxyToken(token: string | null | undefined): PlaybackTokenPayload | null {
  if (typeof token !== 'string' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

  const expected = signature(parts[0]);
  const received = parts[1];
  const expectedBytes = Buffer.from(expected);
  const receivedBytes = Buffer.from(received);
  if (expectedBytes.length !== receivedBytes.length || !timingSafeEqual(expectedBytes, receivedBytes)) return null;

  try {
    const parsed = JSON.parse(decode(parts[0])) as Record<string, unknown>;
    if (!payloadIsValid(parsed)) return null;
    return {
      assetId: parsed.assetId as string,
      userId: parsed.userId as number,
      kind: parsed.kind as 'video' | 'download' | 'subtitle',
      ...(typeof parsed.subtitleId === 'string' ? { subtitleId: parsed.subtitleId } : {}),
      exp: parsed.exp as number,
    };
  } catch {
    return null;
  }
}

type PlaybackResourcePayload = {
  v: number;
  assetId: string;
  userId: number;
  kind: 'video' | 'download' | 'subtitle';
  subtitleId?: string;
  target: string;
  lineId: string;
  exp: number;
};

function resourceKey() {
  return createHash('sha256').update(`media-resource:${getJwtSecret()}`).digest();
}

/** Encrypt nested HLS/DASH targets so the browser sees only an opaque token. */
export function createPlaybackResourceToken(input: Omit<PlaybackResourcePayload, 'v' | 'exp'>, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ ...input, v: RESOURCE_VERSION, exp: Math.floor(now / 1000) + TOKEN_TTL_SECONDS }), 'utf8');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', resourceKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('.');
}

export function verifyPlaybackResourceToken(token: string | null | undefined): PlaybackResourcePayload | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', resourceKey(), Buffer.from(parts[0], 'base64url'));
    decipher.setAuthTag(Buffer.from(parts[1], 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64url')), decipher.final()]);
    const parsed = JSON.parse(plain.toString('utf8')) as Partial<PlaybackResourcePayload>;
    if (
      parsed.v !== RESOURCE_VERSION || typeof parsed.target !== 'string' || !parsed.target || parsed.target.length > 4096
      || typeof parsed.lineId !== 'string' || parsed.lineId.length > 200
      || typeof parsed.assetId !== 'string' || !parsed.assetId || typeof parsed.userId !== 'number' || !Number.isInteger(parsed.userId) || parsed.userId < 0
      || !['video', 'download', 'subtitle'].includes(String(parsed.kind))
      || !Number.isInteger(parsed.exp) || Number(parsed.exp) <= Math.floor(Date.now() / 1000)
    ) return null;
    return parsed as PlaybackResourcePayload;
  } catch {
    return null;
  }
}

/** Relative paths stay on this service; absolute URLs are fetched server-side. */
export function resolvePlaybackTarget(source: string, requestUrl: string) {
  const value = source.trim();
  if (!value) return null;
  if (value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')) {
    return new URL(value, requestUrl);
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Provider credentials are deployment-local secrets. They are sent only when
 * the target origin is explicitly trusted by the operator. Keeping this gate
 * here (rather than at each call site) makes it difficult for a newly added
 * media route to accidentally leak the credentials to an arbitrary URL.
 *
 * `UHD_MEDIA_PROVIDER_ORIGINS` accepts a comma/newline separated list of full
 * origins (`https://media.example.test:8443`). `UHD_MEDIA_PROVIDER_HOSTS`
 * accepts exact host names when the provider uses more than one port/origin.
 */
export function isTrustedPlaybackProviderTarget(target: URL | string | null | undefined) {
  if (!target) return false;
  let parsed: URL;
  try {
    parsed = target instanceof URL ? target : new URL(target);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const origins = (process.env.UHD_MEDIA_PROVIDER_ORIGINS || '')
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean)
    .flatMap((value) => {
      try {
        const origin = new URL(value);
        if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return [];
        return [origin.origin.toLowerCase()];
      } catch {
        return [];
      }
    });
  if (origins.includes(parsed.origin.toLowerCase())) return true;

  const hosts = (process.env.UHD_MEDIA_PROVIDER_HOSTS || '')
    .split(/[\s,]+/)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return hosts.includes(parsed.hostname.toLowerCase());
}

export function playbackProviderHeaders(
  target: URL | string | null | undefined,
  uhdMemberId: string | null | undefined,
) {
  const headers = new Headers();
  if (!isTrustedPlaybackProviderTarget(target)) return headers;
  const authorization = process.env.UHD_MEDIA_AUTHORIZATION?.trim();
  if (authorization) headers.set('authorization', authorization);
  if (uhdMemberId?.trim()) headers.set('x-upstream-member-id', uhdMemberId.trim());
  return headers;
}

export const playbackProxyTokenTtlSeconds = TOKEN_TTL_SECONDS;
