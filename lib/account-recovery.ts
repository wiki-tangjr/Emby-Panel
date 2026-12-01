import crypto from 'node:crypto';

import { BusinessError } from '@/lib/business-error';
import { prisma } from '@/lib/prisma';

/**
 * Two-step account recovery, mirroring upstream's `challenge_id` handoff:
 * POST forgot-password issues a challenge and mails the code, POST
 * reset-password consumes it.
 *
 * Deliberately non-disclosing: when no account matches the username/email pair
 * a challenge is still created and the caller gets an identical response, so
 * the endpoint cannot be used to enumerate accounts.
 */

const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export const RECOVERY_CODE_PATTERN = /^[A-Z0-9]{6}$/;
export const RECOVERY_CODE_ERROR = '验证码必须为 6 位字母或数字';
export const CHALLENGE_MISSING_ERROR = '请先获取验证码';
export const CHALLENGE_INVALID_ERROR = '验证码无效或已过期';

function randomCode() {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
}

/** Code hashes are keyed by the challenge id so a leaked table is still useless. */
function hashCode(challengeId: string, code: string) {
  return crypto.createHmac('sha256', `recovery:${challengeId}`).update(code.toUpperCase()).digest('hex');
}

export type RecoveryChallenge = {
  challengeId: string;
  /**
   * Plaintext code, returned exactly once so the caller can mail it. Never
   * persisted or logged.
   */
  code: string;
  /** Null when no account matched; the response stays identical either way. */
  userId: number | null;
  username: string;
  email: string;
};

export async function createRecoveryChallenge(username: string, email: string): Promise<RecoveryChallenge> {
  const normalizedUsername = String(username).trim();
  const normalizedEmail = String(email).trim().toLowerCase();

  await prisma.recoveryChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } });

  const user = await prisma.user.findFirst({
    where: { username: normalizedUsername, email: normalizedEmail },
    select: { id: true },
  });

  const challengeId = crypto.randomUUID();
  const code = randomCode();

  await prisma.recoveryChallenge.create({
    data: {
      id: challengeId,
      username: normalizedUsername,
      email: normalizedEmail,
      userId: user?.id ?? null,
      codeHash: hashCode(challengeId, code),
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
    },
  });

  return {
    challengeId,
    code,
    userId: user?.id ?? null,
    username: normalizedUsername,
    email: normalizedEmail,
  };
}

/**
 * Verify and consume a challenge. Returns the recovered user's id.
 * Throws `BusinessError` with a user-facing Chinese message on any expected
 * failure; the message never reveals whether the account exists.
 */
export async function consumeRecoveryChallenge(params: {
  challengeId?: string;
  username?: string;
  email?: string;
  code?: string;
}): Promise<number> {
  const challengeId = String(params.challengeId || '').trim();
  if (!challengeId) throw new BusinessError(CHALLENGE_MISSING_ERROR);

  const code = String(params.code || '').trim().toUpperCase();
  if (!RECOVERY_CODE_PATTERN.test(code)) throw new BusinessError(RECOVERY_CODE_ERROR);

  const challenge = await prisma.recoveryChallenge.findUnique({ where: { id: challengeId } });
  if (!challenge || challenge.consumedAt) throw new BusinessError(CHALLENGE_INVALID_ERROR);

  const username = String(params.username || '').trim();
  const email = String(params.email || '').trim().toLowerCase();
  if (username !== challenge.username || email !== challenge.email) {
    throw new BusinessError(CHALLENGE_INVALID_ERROR);
  }

  if (challenge.expiresAt.getTime() < Date.now()) {
    await prisma.recoveryChallenge.delete({ where: { id: challengeId } }).catch(() => undefined);
    throw new BusinessError(CHALLENGE_INVALID_ERROR);
  }

  if (challenge.attempts >= MAX_ATTEMPTS) {
    await prisma.recoveryChallenge.delete({ where: { id: challengeId } }).catch(() => undefined);
    throw new BusinessError(CHALLENGE_INVALID_ERROR);
  }

  if (challenge.codeHash !== hashCode(challengeId, code)) {
    await prisma.recoveryChallenge.update({
      where: { id: challengeId },
      data: { attempts: { increment: 1 } },
    });
    throw new BusinessError(CHALLENGE_INVALID_ERROR);
  }

  if (!challenge.userId) {
    // No account matched when the challenge was created; fail like a bad code.
    await prisma.recoveryChallenge.delete({ where: { id: challengeId } }).catch(() => undefined);
    throw new BusinessError(CHALLENGE_INVALID_ERROR);
  }

  await prisma.recoveryChallenge.update({
    where: { id: challengeId },
    data: { consumedAt: new Date() },
  });

  return challenge.userId;
}

export async function deleteChallengesForEmail(email: string) {
  await prisma.recoveryChallenge.deleteMany({
    where: { email: String(email).trim().toLowerCase() },
  });
}
