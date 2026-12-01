import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';

import { consumeRecoveryChallenge } from '@/lib/account-recovery';
import { revokeUserSessions } from '@/lib/auth';
import { BusinessError } from '@/lib/business-error';
import { prisma } from '@/lib/prisma';
import { encryptCredential } from '@/lib/credential-vault';
import { validateLocalPassword } from '@/lib/password-policy';
import { decryptSecret, encryptSecret, generateTotpSecret, otpauthUrl, verifyTotp } from '@/lib/totp';

/**
 * Authenticator (TOTP) lifecycle: start a binding, confirm it, remove it, and
 * the public recovery path used by `/forgot-password` when the authenticator is
 * lost.
 *
 * Upstream treats the secret as "issued but not trusted" until the user proves
 * they can generate a matching code, so `totpSecret` alone must never imply
 * `totp_enabled`; only `totpEnabledAt` does.
 */

const QR_DARK = '#18181b';
const QR_LIGHT = '#ffffff';

export const TOTP_CODE_PATTERN = /^\d{6}$/;
export const TOTP_CODE_ERROR = '请输入 6 位动态验证码';
export const TOTP_DISABLED_ERROR = '尚未启用动态验证码';
export const TOTP_INIT_FAILED = 'TOTP 初始化失败';

async function siteIssuer(): Promise<string> {
  const settings = await prisma.systemSetting.findMany({
    where: { key: { in: ['site_name', 'site_title'] } },
  });
  const map = new Map(settings.map((row) => [row.key, row.value]));
  return (map.get('site_name') || map.get('site_title') || '视屿影业').trim();
}

/** Read the live base32 secret for a user, or null when it cannot be decrypted. */
export async function readTotpSecret(userId: number): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { totpSecret: true },
  });
  if (!user?.totpSecret) return null;
  return decryptSecret(user.totpSecret);
}

export type TotpInitResult = { secret: string; qr_url: string; otpauth_url: string };

/**
 * Issue (or re-issue) a pending secret and return the QR payload, mirroring
 * upstream's `{ secret, qr_url }` response from `/users/me/totp/initiate`.
 */
export async function initiateTotp(userId: number): Promise<TotpInitResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, username: true },
  });
  if (!user) throw new Error('用户不存在');

  const secret = generateTotpSecret();
  const issuer = await siteIssuer();
  const otpauth = otpauthUrl({ secret, accountName: user.username, issuer });
  const qrUrl = await QRCode.toDataURL(otpauth, {
    margin: 1,
    width: 320,
    errorCorrectionLevel: 'M',
    color: { dark: QR_DARK, light: QR_LIGHT },
  });

  await prisma.user.update({
    where: { id: userId },
    data: { totpSecret: encryptSecret(secret), totpEnabledAt: null },
  });

  return { secret, qr_url: qrUrl, otpauth_url: otpauth };
}

/** Confirm a pending secret; only now does the account count as TOTP-enabled. */
export async function confirmTotp(userId: number, code: string): Promise<void> {
  const candidate = String(code ?? '').replace(/\s+/g, '');
  if (!TOTP_CODE_PATTERN.test(candidate)) throw new BusinessError(TOTP_CODE_ERROR);

  const secret = await readTotpSecret(userId);
  if (!secret) throw new BusinessError(TOTP_INIT_FAILED);
  if (!verifyTotp(secret, candidate)) throw new BusinessError('TOTP 绑定失败');

  await prisma.user.update({ where: { id: userId }, data: { totpEnabledAt: new Date() } });
}

/** Remove the authenticator. `revokeSessions` matches upstream's wording. */
export async function unbindTotp(userId: number, { revokeSessions = false } = {}): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, totpEnabledAt: true },
  });
  if (!user?.totpEnabledAt) throw new BusinessError(TOTP_DISABLED_ERROR);

  await prisma.user.update({
    where: { id: userId },
    data: { totpSecret: null, totpEnabledAt: null },
  });
  if (revokeSessions) await revokeUserSessions(userId);
}

/** Check a login code against an enabled authenticator. */
export async function verifyUserTotp(userId: number, code: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { totpEnabledAt: true },
  });
  if (!user?.totpEnabledAt) return true; // no authenticator bound: nothing to check
  const secret = await readTotpSecret(userId);
  if (!secret) return false;
  return verifyTotp(secret, code);
}

export async function isTotpEnabled(userId: number): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { totpEnabledAt: true },
  });
  return Boolean(user?.totpEnabledAt);
}

/**
 * Public lost-authenticator recovery, mirroring upstream
 * `POST /api/v1/auth/totp-recovery` with its two sub-modes:
 * - `password` present: prove the current password, remove the authenticator.
 * - `new_password` present: also reset the password (the user forgot both).
 *
 * Both consume the emailed challenge and revoke every session issued so far.
 */
export async function recoverTotp(params: {
  challengeId?: string;
  username?: string;
  email?: string;
  code?: string;
  password?: string;
  newPassword?: string;
}) {
  const wantsPasswordReset = params.newPassword !== undefined && params.newPassword !== null;

  if (wantsPasswordReset) {
    const byteError = validateLocalPassword(params.newPassword, { label: 'new' });
    if (byteError) throw new BusinessError(byteError);
  } else if (!params.password) {
    throw new BusinessError('请输入当前密码');
  }

  const userId = await consumeRecoveryChallenge({
    challengeId: params.challengeId,
    username: params.username,
    email: params.email,
    code: params.code,
  });

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, password: true, email: true, totpEnabledAt: true },
  });
  // The challenge already proved the account exists; keep the message generic.
  if (!user) throw new BusinessError('验证码无效或已过期');

  if (wantsPasswordReset) {
    const newPassword = String(params.newPassword);
    if (await bcrypt.compare(newPassword, user.password)) {
      throw new BusinessError('新密码不能与旧密码相同');
    }
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: await bcrypt.hash(newPassword, 10),
        // Encrypted local mirror; upstream does not retain the password.
        plainPassword: encryptCredential(newPassword),
        totpSecret: null,
        totpEnabledAt: null,
      },
    });
    await prisma.verificationCode.deleteMany({ where: { email: user.email ?? '' } });
  } else {
    const password = String(params.password);
    if (!(await bcrypt.compare(password, user.password))) {
      throw new BusinessError('当前密码不正确');
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { totpSecret: null, totpEnabledAt: null },
    });
  }

  await revokeUserSessions(user.id);

  return { userId: user.id, totpEnabled: Boolean(user.totpEnabledAt), passwordReset: wantsPasswordReset };
}
