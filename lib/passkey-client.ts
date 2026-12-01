'use client';

import axios from 'axios';
import { startAuthentication } from '@simplewebauthn/browser';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';

/**
 * Shared Passkey ceremony helpers for the browser.
 *
 * Upstream wraps every options payload in `{ options: { publicKey: ... } }` and
 * unwraps it with `Ls()`; our own routes return the WebAuthn JSON directly plus
 * a `ceremony_id`, so the unwrap here is a destructure plus the same shape
 * guard. The abort check is
 * a transcription of upstream's `Fs()`: it walks `error.cause` up to three
 * levels and stays silent when the user simply cancelled the prompt.
 */

export type CeremonyOptions = Record<string, unknown> & { ceremony_id?: string };

/**
 * Split our `{ ...optionsJSON, ceremony_id }` payload into the two halves.
 *
 * Upstream's `Ls()` guards `data.options.publicKey` because every options
 * payload there is wrapped twice; our routes hand back the WebAuthn JSON
 * itself, so the equivalent shape guard is "the payload is an object carrying
 * a string challenge". Both failure messages are kept verbatim.
 */
export function splitCeremony<T extends CeremonyOptions>(data: T) {
  if (typeof data !== 'object' || data === null) {
    throw new Error('服务端返回的 Passkey 参数格式不正确');
  }
  const { ceremony_id: ceremonyId, ...optionsJSON } = data;
  if (typeof optionsJSON !== 'object' || optionsJSON === null || typeof (optionsJSON as { challenge?: unknown }).challenge !== 'string') {
    throw new Error('服务端返回的 Passkey challenge 无效');
  }
  return { ceremonyId: String(ceremonyId ?? ''), optionsJSON: optionsJSON as Omit<T, 'ceremony_id'> };
}

const ABORT_NAMES = ['NotAllowedError', 'AbortError'];
const ABORT_MESSAGE = 'The operation either timed out or was not allowed';

type MaybeError = { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };

export function isPasskeyAbort(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof current !== 'object' || current === null) return false;
    const candidate = current as MaybeError;
    if (
      ABORT_NAMES.includes(String(candidate.name ?? '')) ||
      candidate.code === 'ERROR_CEREMONY_ABORTED' ||
      (typeof candidate.message === 'string' && candidate.message.includes(ABORT_MESSAGE))
    ) {
      return true;
    }
    if (!('cause' in candidate) || candidate.cause === candidate) return false;
    current = candidate.cause;
  }
  return false;
}

/** Upstream's `H()`: codes are compared whitespace-free and upper-cased. */
export function normalizeCode(value: string) {
  return value.replace(/\D/g, '').slice(0, 6);
}

export function isRecoveryCode(value: string) {
  return /^\d{6}$/.test(value);
}

export function passkeyError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

type Envelope<T> = { ok?: boolean; data?: T; msg?: string; error?: string };

function unwrap<T>(res: { data?: Envelope<T> }, fallback: string): T {
  const value = res.data?.data;
  if (!res.data?.ok || value === undefined) {
    throw new Error(res.data?.msg || res.data?.error || fallback);
  }
  return value;
}

/**
 * Upstream's `I()` (security-reauthentication module): options -> assertion ->
 * verify, folded into one call that hands back the `reauthentication_token`.
 *
 * The token is purpose-bound server-side, so a proof minted for one dialog can
 * never unlock another. Callers surface aborts themselves via
 * `isPasskeyAbort`, which is why this throws rather than toasts.
 */
export async function reauthenticateWithPasskey(purpose: string): Promise<string> {
  const optionsRes = await axios.post('/api/user/security/reauthentication/passkey/options', { purpose });
  const options = unwrap(optionsRes, '无法开始 Passkey 验证') as CeremonyOptions;
  const { ceremonyId, optionsJSON } = splitCeremony(options);
  const credential = await startAuthentication({
    optionsJSON: optionsJSON as unknown as PublicKeyCredentialRequestOptionsJSON,
  });
  const verifyRes = await axios.post('/api/user/security/reauthentication/passkey/verify', {
    purpose,
    ceremony_id: ceremonyId,
    credential,
  });
  const data = unwrap(verifyRes, 'Passkey 验证失败') as { reauthentication_token?: string };
  const token = String(data.reauthentication_token ?? '');
  if (!token) throw new Error('Passkey 验证失败');
  return token;
}
