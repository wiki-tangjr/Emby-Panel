import crypto from 'node:crypto';
import { getTotpEncryptionSecret } from '@/lib/jwt-secret';

/**
 * Minimal RFC 6238 TOTP implementation (SHA-1 / 6 digits / 30s) plus the
 * helpers the account-security flows need: a base32 secret, an otpauth:// URL
 * for the QR code, and AES-256-GCM encryption so the secret is never stored in
 * plaintext.
 *
 * Deliberately dependency-free: `node:crypto` is enough, and the QR image is
 * rendered with the `qrcode` package on the client-facing endpoint.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DEFAULT_PERIOD = 30;
const DEFAULT_DIGITS = 6;
/** Tolerate one step of clock skew in either direction. */
const DEFAULT_WINDOW = 1;

export function generateTotpSecret(bytes = 20): string {
  const raw = crypto.randomBytes(bytes);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of raw) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(secret: string): Buffer {
  const cleaned = secret.replace(/=+$/g, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) throw new Error('TOTP 密钥格式不正确');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Current 6-digit code for a base32 secret at the given instant. */
export function totpCode(secret: string, at: Date = new Date()): string {
  const counter = Math.floor(at.getTime() / 1000 / DEFAULT_PERIOD);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const truncated =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(truncated % 10 ** DEFAULT_DIGITS).padStart(DEFAULT_DIGITS, '0');
}

export function verifyTotp(secret: string, code: string, at: Date = new Date()): boolean {
  const candidate = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(candidate)) return false;

  const step = Math.floor(at.getTime() / 1000 / DEFAULT_PERIOD);
  for (let offset = -DEFAULT_WINDOW; offset <= DEFAULT_WINDOW; offset += 1) {
    const probe = new Date((step + offset) * DEFAULT_PERIOD * 1000);
    if (totpCode(secret, probe) === candidate) return true;
  }
  return false;
}

export function otpauthUrl(params: { secret: string; accountName: string; issuer: string }): string {
  const { secret, accountName, issuer } = params;
  const label = `${issuer}:${accountName}`;
  const query = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DEFAULT_DIGITS),
    period: String(DEFAULT_PERIOD),
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${query.toString()}`;
}

/* ---------------- encrypted storage ---------------- */

const CIPHER = 'aes-256-gcm';
let cachedKey: Buffer | null = null;

/**
 * Encryption key for secrets at rest. Derived from a dedicated env var when set,
 * otherwise from `JWT_SECRET`, so an operator can rotate one without losing the
 * other. The derivation is cached per process.
 */
function encryptionKey(): Buffer {
  if (cachedKey) return cachedKey;
  const source = getTotpEncryptionSecret();
  cachedKey = crypto.scryptSync(source, 'emby-panel:totp:v1', 32);
  return cachedKey;
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(CIPHER, encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((part) => part.toString('base64')).join('.');
}

/** Returns null when the payload is unreadable (e.g. the key was rotated). */
export function decryptSecret(payload: string): string | null {
  try {
    const [ivPart, tagPart, dataPart] = String(payload).split('.');
    if (!ivPart || !tagPart || !dataPart) return null;
    const decipher = crypto.createDecipheriv(CIPHER, encryptionKey(), Buffer.from(ivPart, 'base64'));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
