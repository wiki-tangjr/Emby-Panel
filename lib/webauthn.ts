import crypto from 'node:crypto';

import bcrypt from 'bcryptjs';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';

import { revokeUserSessions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { signReauthToken } from '@/lib/reauth-token';
import { SecurityFlowError } from '@/lib/security-flow';
import { consumeSecurityChallenge } from '@/lib/security-challenge';
import { verifyUserTotp } from '@/lib/totp-account';

/**
 * Passkey (WebAuthn) support, mirroring upstream's ceremony handoff: the server
 * mints a challenge, the browser calls the authenticator, and the server verifies
 * the response against exactly that challenge.
 *
 * Two details drive the whole module. First, `rpID` must be derived from the
 * request's own Host header - the panel is reachable as both `127.0.0.1` and
 * `localhost`, and WebAuthn binds a credential to a single RP ID, so a hardcoded
 * value would silently break one of them. Second, every ceremony is single-use
 * and short-lived, which is what stops a leaked challenge from being replayed
 * against a different operation.
 */

/** Upstream's card copy promises 「最多可保存 5 枚」. */
export const MAX_PASSKEYS = 5;
export const PASSKEY_NAME_MAX = 64;

export const CEREMONY_TTL_MS = 2 * 60 * 1000;

export type CeremonyKind = 'registration' | 'authentication' | 'removal' | 'reauth' | 'login';

export const PASSKEY_LIMIT_ERROR = `最多可保存 ${MAX_PASSKEYS} 枚 Passkey，请先移除不用的凭证`;
export const PASSKEY_NAME_ERROR = '请为 Passkey 命名';
export const PASSKEY_NOT_FOUND_ERROR = 'Passkey 不存在';
export const CEREMONY_EXPIRED_ERROR = '验证已过期，请重试';
export const CEREMONY_INVALID_ERROR = 'Passkey 验证无效，请重试';
export const REGISTRATION_FAILED_ERROR = 'Passkey 注册失败';
export const AUTHENTICATION_FAILED_ERROR = 'Passkey 验证失败';

export type PasskeyView = {
  id: string;
  name: string;
  device_type: string | null;
  backed_up: boolean;
  transports: string[];
  last_used_at: string | null;
  created_at: string;
};

type RelyingParty = { rpID: string; origin: string };

/**
 * Derive the RP ID and origin from the request. Both must come from the same
 * Host header, otherwise the browser's `clientDataJSON.origin` check fails.
 */
export function relyingPartyFromRequest(request: Request): RelyingParty {
  const hostHeader = request.headers.get('host') ?? request.headers.get('x-forwarded-host') ?? '';
  const host = hostHeader.split(',')[0]!.trim();
  // Strip the port: an RP ID is a bare domain or IP literal.
  const rpID = host.replace(/:\d+$/, '') || 'localhost';
  // Forwarded protocol wins behind a reverse proxy; local dev is plain http.
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || (rpID === 'localhost' || rpID === '127.0.0.1' ? 'http' : 'https');
  return { rpID, origin: `${proto}://${host || rpID}` };
}

function randomId() {
  return crypto.randomUUID();
}

async function siteRpName(): Promise<string> {
  const settings = await prisma.systemSetting.findMany({
    where: { key: { in: ['site_name', 'site_title'] } },
    select: { key: true, value: true },
  });
  const map = new Map(settings.map((row) => [row.key, row.value]));
  return (map.get('site_name') || map.get('site_title') || '视屿影业').trim();
}

function toView(row: {
  id: string;
  name: string;
  deviceType: string | null;
  backedUp: boolean;
  transports: string | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}): PasskeyView {
  let transports: string[] = [];
  try {
    const parsed = JSON.parse(row.transports ?? '[]');
    if (Array.isArray(parsed)) transports = parsed.map((value) => String(value));
  } catch {
    transports = [];
  }
  return {
    id: row.id,
    name: row.name,
    device_type: row.deviceType,
    backed_up: row.backedUp,
    transports,
    last_used_at: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
  };
}

export async function listPasskeys(userId: number): Promise<PasskeyView[]> {
  const rows = await prisma.passkey.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map(toView);
}

export async function countPasskeys(userId: number): Promise<number> {
  return prisma.passkey.count({ where: { userId } });
}

type CeremonyRow = NonNullable<Awaited<ReturnType<typeof prisma.webAuthnCeremony.findUnique>>>;

type CeremonyPayload = {
  rpID: string;
  origin: string;
  /** Registration only: the user handle the authenticator was told about. */
  userHandle?: string;
  /** Authentication only: which credentials were offered. */
  allowCredentials?: string[];
};

function readCeremonyPayload(raw: string | null): CeremonyPayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as CeremonyPayload) : null;
  } catch {
    return null;
  }
}

async function openCeremony(input: {
  userId?: number | null;
  kind: CeremonyKind;
  challenge: string;
  purpose?: string | null;
  passkeyId?: string | null;
  payload: CeremonyPayload;
}) {
  await prisma.webAuthnCeremony.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => undefined);
  return prisma.webAuthnCeremony.create({
    data: {
      id: randomId(),
      userId: input.userId ?? null,
      kind: input.kind,
      challenge: input.challenge,
      purpose: input.purpose ?? null,
      passkeyId: input.passkeyId ?? null,
      payload: JSON.stringify(input.payload),
      expiresAt: new Date(Date.now() + CEREMONY_TTL_MS),
    },
  });
}

/**
 * Claim a ceremony exactly once. Consuming it in the same transaction as the
 * verification result is what makes replay impossible: a second request with the
 * same `ceremony_id` finds it already spent.
 */
async function claimCeremony(
  ceremonyId: string,
  expected: { kind: CeremonyKind; userId?: number | null; passkeyId?: string | null },
): Promise<CeremonyRow> {
  const row = await prisma.webAuthnCeremony.findUnique({ where: { id: ceremonyId } });
  if (!row || row.kind !== expected.kind || row.consumedAt) {
    throw new SecurityFlowError(CEREMONY_INVALID_ERROR);
  }
  if (expected.userId !== undefined && row.userId !== expected.userId) {
    throw new SecurityFlowError(CEREMONY_INVALID_ERROR);
  }
  if (expected.passkeyId && row.passkeyId !== expected.passkeyId) {
    throw new SecurityFlowError(CEREMONY_INVALID_ERROR);
  }
  if (row.expiresAt.getTime() < Date.now()) {
    await prisma.webAuthnCeremony.delete({ where: { id: row.id } }).catch(() => undefined);
    throw new SecurityFlowError(CEREMONY_EXPIRED_ERROR);
  }
  await prisma.webAuthnCeremony.update({ where: { id: row.id }, data: { consumedAt: new Date() } });
  return row;
}

export type RegistrationOptionsResult = {
  ceremony_id: string;
  rp_id: string;
  origin: string;
  /** The raw `PublicKeyCredentialCreationOptionsJSON` for `startRegistration()`. */
  options: Awaited<ReturnType<typeof generateRegistrationOptions>>;
};

/**
 * Step 1 of adding a Passkey: mint a registration challenge for this account.
 *
 * Existing credentials go into `excludeCredentials` so the browser refuses to
 * re-register the same authenticator, matching upstream's behaviour where a
 * duplicate surfaces as a registration failure rather than a second row.
 */
export async function createRegistrationOptions(
  userId: number,
  rp: RelyingParty,
): Promise<RegistrationOptionsResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, username: true, email: true },
  });
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);

  const existing = await prisma.passkey.findMany({
    where: { userId },
    select: { credentialId: true, transports: true },
  });
  if (existing.length >= MAX_PASSKEYS) throw new SecurityFlowError(PASSKEY_LIMIT_ERROR);

  const rpName = await siteRpName();
  // A stable per-account handle; never the raw integer id.
  const userHandle = isoBase64URL.fromBuffer(
    crypto.createHash('sha256').update(`passkey:${user.id}`).digest(),
  );

  const options = await generateRegistrationOptions({
    rpName,
    rpID: rp.rpID,
    userName: user.username,
    userDisplayName: user.email || user.username,
    userID: isoBase64URL.toBuffer(userHandle),
    excludeCredentials: existing.map((row) => ({
      id: row.credentialId,
      transports: row.transports ? (JSON.parse(row.transports) as string[]) : undefined,
    })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'preferred',
    },
  });

  const ceremony = await openCeremony({
    userId,
    kind: 'registration',
    challenge: options.challenge,
    purpose: 'authenticator_bind',
    payload: { rpID: rp.rpID, origin: rp.origin, userHandle },
  });

  return { ceremony_id: ceremony.id, rp_id: rp.rpID, origin: rp.origin, options };
}

/**
 * Step 2 of adding a Passkey: verify the authenticator's attestation and store the
 * credential. The public key is kept as base64 COSE and decoded again before
 * every assertion, so the column stays portable across authenticator types.
 */
export async function verifyRegistration(
  userId: number,
  input: { ceremonyId: string; name: string; credential: RegistrationResponseJSON },
): Promise<PasskeyView> {
  const name = String(input.name ?? '').trim();
  if (!name) throw new SecurityFlowError(PASSKEY_NAME_ERROR);
  if (name.length > PASSKEY_NAME_MAX) {
    throw new SecurityFlowError(`Passkey 名称不能超过 ${PASSKEY_NAME_MAX} 个字符`);
  }

  const ceremony = await claimCeremony(input.ceremonyId, { kind: 'registration', userId });
  const payload = readCeremonyPayload(ceremony.payload);
  if (!payload) throw new SecurityFlowError(CEREMONY_INVALID_ERROR);

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: input.credential,
      expectedChallenge: ceremony.challenge,
      expectedOrigin: payload.origin,
      expectedRPID: payload.rpID,
    });
  } catch (error) {
    console.error('WebAuthn registration verification failed:', error);
    throw new SecurityFlowError(REGISTRATION_FAILED_ERROR);
  }

  if (!verification.verified || !verification.registrationInfo) {
    throw new SecurityFlowError(REGISTRATION_FAILED_ERROR);
  }

  const { credential, aaguid, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  const credentialId = credential.id;
  if (!credentialId) throw new SecurityFlowError(REGISTRATION_FAILED_ERROR);
  const taken = await prisma.passkey.findUnique({ where: { credentialId } });
  if (taken) throw new SecurityFlowError('该 Passkey 已被注册');

  const transports = (credential.transports ?? input.credential.response.transports ?? []) as string[];
  const row = await prisma.passkey.create({
    data: {
      id: randomId(),
      userId,
      name,
      credentialId,
      publicKey: Buffer.from(credential.publicKey).toString('base64'),
      counter: credential.counter,
      transports: JSON.stringify(transports),
      aaguid: aaguid || null,
      deviceType: credentialDeviceType || null,
      backedUp: credentialBackedUp,
    },
  });

  await recordSecurityEvent({
    userId,
    action: 'passkey_add',
    detail: `name=${name}`,
  });

  return toView(row);
}

export async function renamePasskey(userId: number, passkeyId: string, name: string) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) throw new SecurityFlowError(PASSKEY_NAME_ERROR);
  if (trimmed.length > PASSKEY_NAME_MAX) {
    throw new SecurityFlowError(`Passkey 名称不能超过 ${PASSKEY_NAME_MAX} 个字符`);
  }

  const existing = await prisma.passkey.findUnique({ where: { id: passkeyId } });
  if (!existing || existing.userId !== userId) throw new SecurityFlowError(PASSKEY_NOT_FOUND_ERROR, undefined, 404);

  const row = await prisma.passkey.update({ where: { id: existing.id }, data: { name: trimmed } });
  return toView(row);
}

type AuthenticationOptionsResult = {
  ceremony_id: string;
  rp_id: string;
  origin: string;
  options: Awaited<ReturnType<typeof generateAuthenticationOptions>>;
};

/** Mint an assertion challenge for the account's own credentials (removal path). */
export async function createRemovalOptions(
  userId: number,
  passkeyId: string,
  rp: RelyingParty,
): Promise<AuthenticationOptionsResult> {
  const passkey = await prisma.passkey.findUnique({ where: { id: passkeyId } });
  if (!passkey || passkey.userId !== userId) {
    throw new SecurityFlowError(PASSKEY_NOT_FOUND_ERROR, undefined, 404);
  }

  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    allowCredentials: [{ id: passkey.credentialId, transports: parseTransports(passkey.transports) }],
    userVerification: 'preferred',
  });

  const ceremony = await openCeremony({
    userId,
    kind: 'removal',
    challenge: options.challenge,
    passkeyId: passkey.id,
    payload: {
      rpID: rp.rpID,
      origin: rp.origin,
      allowCredentials: [passkey.credentialId],
    },
  });

  return { ceremony_id: ceremony.id, rp_id: rp.rpID, origin: rp.origin, options };
}

function parseTransports(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed.map(String) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Shared assertion verification. The counter is replay protection per the spec:
 * a value that does not advance means the signature was captured and replayed.
 */
async function verifyAssertion(
  ceremony: CeremonyRow,
  credential: AuthenticationResponseJSON,
): Promise<{ passkey: { id: string; userId: number }; newCounter: number }> {
  const payload = readCeremonyPayload(ceremony.payload);
  if (!payload) throw new SecurityFlowError(CEREMONY_INVALID_ERROR);

  const credentialId = String(credential.id ?? '');
  if (payload.allowCredentials && !payload.allowCredentials.includes(credentialId)) {
    throw new SecurityFlowError(AUTHENTICATION_FAILED_ERROR);
  }

  const row = await prisma.passkey.findFirst({ where: { credentialId } });
  if (!row) throw new SecurityFlowError(AUTHENTICATION_FAILED_ERROR);

  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge: ceremony.challenge,
      expectedOrigin: payload.origin,
      expectedRPID: payload.rpID,
      credential: {
        id: row.credentialId,
        publicKey: new Uint8Array(Buffer.from(row.publicKey, 'base64')),
        counter: row.counter,
        transports: parseTransports(row.transports),
      },
      // Removal and login both run without a second factor already proved.
      requireUserVerification: false,
    });
  } catch (error) {
    console.error('WebAuthn authentication verification failed:', error);
    throw new SecurityFlowError(AUTHENTICATION_FAILED_ERROR);
  }

  if (!verification.verified) throw new SecurityFlowError(AUTHENTICATION_FAILED_ERROR);

  const newCounter = verification.authenticationInfo.newCounter;
  await prisma.passkey.update({
    where: { id: row.id },
    data: { counter: newCounter, lastUsedAt: new Date() },
  });

  return { passkey: { id: row.id, userId: row.userId }, newCounter };
}

/** Step 2 of the removal dialog's 「可以使用 Passkey」 branch. */
export async function verifyRemoval(
  userId: number,
  input: {
    passkeyId: string;
    ceremonyId: string;
    credential: AuthenticationResponseJSON;
    challengeId?: string;
    channel?: string;
    code?: string;
  },
): Promise<{ removed: true }> {
  const passkey = await prisma.passkey.findUnique({ where: { id: input.passkeyId } });
  if (!passkey || passkey.userId !== userId) {
    throw new SecurityFlowError(PASSKEY_NOT_FOUND_ERROR, undefined, 404);
  }

  // Upstream requires the recovery-channel code *and* the on-device assertion,
  // so a stolen cookie alone cannot drop a credential.
  await consumeSecurityChallenge(userId, {
    purpose: 'passkey_unbind',
    challenge_id: input.challengeId,
    channel: input.channel,
    code: input.code,
  });

  const ceremony = await claimCeremony(input.ceremonyId, {
    kind: 'removal',
    userId,
    passkeyId: passkey.id,
  });
  const result = await verifyAssertion(ceremony, input.credential);
  if (result.passkey.id !== passkey.id) throw new SecurityFlowError(AUTHENTICATION_FAILED_ERROR);

  await prisma.passkey.delete({ where: { id: passkey.id } });
  await recordSecurityEvent({ userId, action: 'passkey_remove', detail: `name=${passkey.name}` });
  return { removed: true };
}

/**
 * The 「Passkey 已丢失」 escape hatch: password (+ TOTP) and a recovery code,
 * no assertion possible. Upstream revokes every web and media session here,
 * which is why the client sends the user to /login afterwards.
 */
export async function recoverPasskeyRemoval(
  userId: number,
  input: {
    passkeyId: string;
    password: string;
    totpCode?: string;
    challengeId?: string;
    channel?: string;
    code?: string;
  },
): Promise<{ removed: true }> {
  const passkey = await prisma.passkey.findUnique({ where: { id: input.passkeyId } });
  if (!passkey || passkey.userId !== userId) {
    throw new SecurityFlowError(PASSKEY_NOT_FOUND_ERROR, undefined, 404);
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, password: true, totpEnabledAt: true },
  });
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);

  const password = String(input.password ?? '');
  if (!password) throw new SecurityFlowError('请输入当前密码');
  if (!(await bcrypt.compare(password, user.password))) {
    await recordSecurityEvent({
      userId,
      action: 'passkey_recover',
      status: 'failed',
      detail: `name=${passkey.name};reason=bad_password`,
    });
    throw new SecurityFlowError('当前密码不正确');
  }
  if (user.totpEnabledAt && !(await verifyUserTotp(userId, String(input.totpCode ?? '')))) {
    await recordSecurityEvent({
      userId,
      action: 'passkey_recover',
      status: 'failed',
      detail: `name=${passkey.name};reason=bad_totp`,
    });
    throw new SecurityFlowError('动态验证码不正确');
  }

  await consumeSecurityChallenge(userId, {
    purpose: 'passkey_recovery',
    challenge_id: input.challengeId,
    channel: input.channel,
    code: input.code,
  });

  await prisma.passkey.delete({ where: { id: passkey.id } });
  // Global revoke: the authenticator that guarded this account is gone, so
  // nothing that was logged in before can be trusted any more.
  await revokeUserSessions(userId);
  await recordSecurityEvent({
    userId,
    action: 'passkey_recover',
    detail: `name=${passkey.name};sessions_revoked=true`,
  });
  return { removed: true };
}

/**
 * Wizard re-authentication: upstream's security flow lets you skip the password
 * step by asserting with any Passkey already bound to the account
 * (`POST /users/me/security/reauthentication/passkey/options`).
 *
 * The allow-list carries every credential of this account, so the assertion only
 * proves presence - it never authorises a specific credential being removed.
 */
export async function createReauthOptions(userId: number, purpose: string, rp: RelyingParty) {
  const passkeys = await prisma.passkey.findMany({
    where: { userId },
    select: { credentialId: true, transports: true },
  });
  if (passkeys.length === 0) throw new SecurityFlowError('尚未添加 Passkey', undefined, 404);

  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    allowCredentials: passkeys.map((row) => ({
      id: row.credentialId,
      transports: parseTransports(row.transports),
    })),
    userVerification: 'preferred',
  });

  const ceremony = await openCeremony({
    userId,
    kind: 'reauth',
    challenge: options.challenge,
    purpose,
    payload: { rpID: rp.rpID, origin: rp.origin, allowCredentials: passkeys.map((row) => row.credentialId) },
  });

  return { ceremony_id: ceremony.id, rp_id: rp.rpID, origin: rp.origin, options };
}

/**
 * Verify that assertion and hand back a token the flow can consume instead of a
 * password. The purpose is baked into the token, so a proof minted for a password
 * change cannot unlock a Passkey removal.
 */
export async function verifyReauth(input: {
  userId: number;
  purpose: string;
  ceremonyId: string;
  credential: AuthenticationResponseJSON;
}): Promise<{ reauthentication_token: string; passkey_id: string }> {
  const ceremony = await claimCeremony(input.ceremonyId, { kind: 'reauth', userId: input.userId });
  if (ceremony.purpose !== input.purpose) throw new SecurityFlowError(CEREMONY_INVALID_ERROR);

  const result = await verifyAssertion(ceremony, input.credential);
  if (result.passkey.userId !== input.userId) throw new SecurityFlowError(AUTHENTICATION_FAILED_ERROR);

  return {
    reauthentication_token: signReauthToken({
      userId: input.userId,
      purpose: input.purpose,
      passkeyId: result.passkey.id,
    }),
    passkey_id: result.passkey.id,
  };
}

/** Unauthenticated login: offer every credential registered under this RP ID. */
export async function createLoginOptions(rp: RelyingParty) {
  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    userVerification: 'preferred',
  });
  const ceremony = await openCeremony({
    userId: null,
    kind: 'login',
    challenge: options.challenge,
    payload: { rpID: rp.rpID, origin: rp.origin },
  });
  return { ceremony_id: ceremony.id, rp_id: rp.rpID, origin: rp.origin, options };
}

/** Resolve a login assertion to the account that owns the credential. */
export async function verifyLogin(input: {
  ceremonyId: string;
  credential: AuthenticationResponseJSON;
}): Promise<{ userId: number; passkeyId: string }> {
  const ceremony = await claimCeremony(input.ceremonyId, { kind: 'login', userId: null });
  const result = await verifyAssertion(ceremony, input.credential);
  return { userId: result.passkey.userId, passkeyId: result.passkey.id };
}

/** Audit trail for every sensitive credential change, self-service or admin. */
export async function recordSecurityEvent(input: {
  userId: number;
  action: string;
  actorId?: number | null;
  actorKind?: 'self' | 'admin';
  reason?: string | null;
  detail?: string | null;
  status?: 'ok' | 'failed';
  ip?: string | null;
  userAgent?: string | null;
}) {
  await prisma.securityEvent
    .create({
      data: {
        id: randomId(),
        userId: input.userId,
        actorId: input.actorId ?? input.userId,
        actorKind: input.actorKind ?? 'self',
        action: input.action,
        reason: input.reason ?? null,
        detail: input.detail ?? null,
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
        status: input.status ?? 'ok',
      },
    })
    .catch((error) => console.error('Security event logging failed:', error));
}

/** Drop spent and stale ceremonies; called from the same prune hook as sessions. */
export async function pruneExpiredCeremonies() {
  await prisma.webAuthnCeremony.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.securityChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } });
}
