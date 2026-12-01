import bcrypt from 'bcryptjs';

import { consumeSecurityChallenge, type SecurityChallengePurpose } from '@/lib/security-challenge';
import { prisma } from '@/lib/prisma';
import { verifyReauthToken } from '@/lib/reauth-token';
import { SecurityFlowError } from '@/lib/security-flow';
import { verifyUserTotp } from '@/lib/totp-account';

/**
 * Identity proof for the security dialogs that live *outside* the flow wizard.
 *
 * Upstream drives these from one hook (`ee`) whose `requireLoginProof(mode)`
 * switches on how many factors the dialog wants:
 *
 * - `base`             - password **or** a Passkey assertion, plus a live TOTP
 *                        code when an authenticator is already bound. Used by
 *                        「启用动态验证码」, which must not lock anybody out of a
 *                        channel they still control.
 * - `password-passkey` - password **and** a Passkey assertion, no TOTP code.
 *                        Used by 「移除动态验证码」 when a Passkey exists.
 * - `password-only`    - password alone, no TOTP code. Used by the same dialog
 *                        when no Passkey is bound.
 *
 * Note the removal modes deliberately ask for no live code: someone who lost
 * the phone can still drop the authenticator, but only with the password plus
 * (when available) an on-device assertion plus a recovery-channel code.
 */
export type LoginProofMode = 'base' | 'password-passkey' | 'password-only';

export type LoginProofInput = {
  password?: string;
  totp_code?: string;
  reauthentication_token?: string;
};

type ProofUser = { id: number; password: string; totpEnabledAt: Date | null; passkeyCount: number };

async function loadProofUser(userId: number): Promise<ProofUser> {
  const [user, passkeyCount] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, password: true, totpEnabledAt: true },
    }),
    prisma.passkey.count({ where: { userId } }),
  ]);
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);
  return { ...user, passkeyCount };
}

const TOTP_PATTERN = /^\d{6}$/;

function codeOf(value: unknown) {
  return String(value ?? '').replace(/\s+/g, '');
}

/**
 * Verify the login half of the proof and report whether a Passkey assertion was
 * used, so callers can audit which factor actually unlocked the action.
 */
export async function proveStandaloneIdentity(
  userId: number,
  purpose: SecurityChallengePurpose,
  mode: LoginProofMode,
  input: LoginProofInput,
): Promise<{ passkeyUsed: boolean }> {
  const user = await loadProofUser(userId);
  const token = String(input.reauthentication_token ?? '').trim();
  const passkeyUsed = verifyReauthToken(token, userId, purpose);

  if (mode === 'base' && passkeyUsed) {
    // A live assertion replaces both the password and the TOTP code.
    return { passkeyUsed: true };
  }

  const password = String(input.password ?? '');
  if (!password) {
    throw new SecurityFlowError(
      mode === 'base' ? '请输入当前密码或使用 Passkey 验证' : '请输入当前密码',
    );
  }
  if (!(await bcrypt.compare(password, user.password))) {
    throw new SecurityFlowError('当前密码不正确');
  }

  if (mode === 'base' && user.totpEnabledAt) {
    const code = codeOf(input.totp_code);
    if (!TOTP_PATTERN.test(code)) throw new SecurityFlowError('请输入动态验证码');
    if (!(await verifyUserTotp(userId, code))) throw new SecurityFlowError('动态验证码不正确');
  }

  if (mode === 'password-passkey' && user.passkeyCount > 0 && !passkeyUsed) {
    throw new SecurityFlowError('请使用 Passkey 验证');
  }

  return { passkeyUsed };
}

/**
 * Redeem the recovery-channel code that the dialog collected. Purpose-bound and
 * single-use, so a code minted for binding can never unlock a removal.
 */
export async function proveStandaloneRecovery(
  userId: number,
  purpose: SecurityChallengePurpose,
  input: { recovery_challenge_id?: string; recovery_channel?: string; recovery_code?: string },
): Promise<void> {
  await consumeSecurityChallenge(userId, {
    purpose,
    challenge_id: input.recovery_challenge_id,
    channel: input.recovery_channel,
    code: input.recovery_code,
  });
}
