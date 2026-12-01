import crypto from 'node:crypto';

import { sendEmail } from '@/lib/mail';
import { maskEmail, maskTelegramId } from '@/lib/notify';
import { prisma } from '@/lib/prisma';
import { recoveryChannelsFor, SecurityFlowError } from '@/lib/security-flow';
import { sendTelegramMessage } from '@/lib/telegram';
import { BOT_NOT_CONFIGURED_ERROR, BotNotConfiguredError, logTelegramCode } from '@/lib/telegram-bind';

/**
 * Standalone verification codes for a *logged-in* sensitive action, mirroring
 * upstream's `POST /users/me/security/recovery-channel-challenges`.
 *
 * The Passkey removal dialog needs its own code (`passkey_unbind`, or
 * `passkey_recovery` once the authenticator itself is lost) because it is not
 * part of the flow wizard: there is no `flow_id`, and a code minted for one
 * purpose must never unlock another. 「添加 Telegram」 is the same shape - one
 * screen, no wizard - and upstream sends its code under `recovery_channel_change`.
 * Codes are single-use, 5 minutes, hashed with an HMAC keyed by the challenge id.
 */

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const CODE_PATTERN = /^\d{6}$/;

export const CODE_INVALID_ERROR = '验证码不正确';
export const CODE_EXPIRED_ERROR = '验证码已失效，请重新发送';
export const CODE_MISSING_ERROR = '请先发送验证码';
export const CODE_FORMAT_ERROR = '请输入 6 位验证码';
export const CHANNEL_INVALID_ERROR = '无效的恢复渠道';

/**
 * Every purpose a standalone (non-wizard) sensitive action can mint a code for.
 *
 * Upstream splits these across two endpoints: `recovery-channel-challenges`
 * takes the purpose from the client, while `authenticator-challenges` pins it
 * to `authenticator_bind` server-side and only accepts `{ channel }`. Both land
 * on the same table here, so the union covers both.
 */
export type SecurityChallengePurpose =
  | 'passkey_unbind'
  | 'passkey_recovery'
  | 'authenticator_bind'
  | 'totp_unbind'
  /** 「添加 Telegram」: upstream names its inline proof after the email step. */
  | 'recovery_channel_change';

const PURPOSES: SecurityChallengePurpose[] = [
  'passkey_unbind',
  'passkey_recovery',
  'authenticator_bind',
  'totp_unbind',
  'recovery_channel_change',
];

/**
 * The subset a *client* may name on `recovery-channel-challenges`. The TOTP
 * binding dialog has its own endpoint, so `authenticator_bind` is deliberately
 * excluded: a code minted for one purpose must never unlock another.
 */
export const CLIENT_CHALLENGE_PURPOSES = [
  'passkey_unbind',
  'passkey_recovery',
  'totp_unbind',
  'recovery_channel_change',
] as const;

export type ClientChallengePurpose = (typeof CLIENT_CHALLENGE_PURPOSES)[number];

export function isClientChallengePurpose(value: unknown): value is ClientChallengePurpose {
  return (CLIENT_CHALLENGE_PURPOSES as readonly string[]).includes(String(value ?? ''));
}

export function isSecurityChallengePurpose(value: unknown): value is SecurityChallengePurpose {
  return PURPOSES.includes(value as SecurityChallengePurpose);
}

/** Upstream's toast copy, per channel. */
export function challengeSentMessage(channel: string) {
  return `验证码已发送到${channel === 'email' ? '邮箱' : ' Telegram'}`;
}

function randomCode() {
  return Array.from({ length: 6 }, () => String(crypto.randomInt(0, 10))).join('');
}

function hashCode(challengeId: string, code: string) {
  return crypto.createHmac('sha256', `security-challenge:${challengeId}`).update(code).digest('hex');
}

export type ChallengeView = {
  challenge_id: string;
  channel: string;
  masked_target: string;
  expires_at: string;
};

type ChallengeUser = {
  id: number;
  email: string | null;
  telegramId: string | null;
};

async function loadUser(userId: number): Promise<ChallengeUser> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, telegramId: true },
  });
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);
  return user;
}

/**
 * Issue a code for one channel and purpose. Any previous live code for the same
 * pair is dropped first, so 「重新发送验证码」 leaves exactly one redeemable row
 * and a stale `challenge_id` can no longer be replayed.
 */
export async function issueSecurityChallenge(
  userId: number,
  input: { channel?: string; purpose?: string },
): Promise<ChallengeView> {
  const purpose = String(input.purpose ?? '');
  if (!isSecurityChallengePurpose(purpose)) {
    throw new SecurityFlowError('无效参数');
  }

  const user = await loadUser(userId);
  const channel = String(input.channel ?? '');
  if (!recoveryChannelsFor(user).includes(channel)) {
    throw new SecurityFlowError(CHANNEL_INVALID_ERROR);
  }

  const target = channel === 'telegram' ? String(user.telegramId ?? '').trim() : String(user.email ?? '').trim();
  if (!target) throw new SecurityFlowError(CHANNEL_INVALID_ERROR);

  const challengeId = crypto.randomUUID();
  const code = randomCode();
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
  const masked = channel === 'telegram' ? maskTelegramId(target) : maskEmail(target);
  const subject = '视屿影业安全操作验证码';

  await prisma.securityChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.securityChallenge.deleteMany({ where: { userId, purpose } });
  await prisma.securityChallenge.create({
    data: {
      id: challengeId,
      userId,
      channel,
      purpose,
      target,
      codeHash: hashCode(challengeId, code),
      expiresAt,
    },
  });

  try {
    if (channel === 'telegram') {
      const body =
        `${subject}\n\n` +
        `您的验证码是 ${code}。\n` +
        `验证码 5 分钟内有效，只能用于本次安全操作，如非本人操作请立即修改密码。`;
      await sendTelegramMessage(target, body);
      await logTelegramCode(userId, target, subject, body, 'sent', 'ok');
    } else {
      const html =
        `<p>您的验证码是 <strong>${code}</strong>。</p>` +
        `<p>验证码 5 分钟内有效，只能用于本次安全操作，如非本人操作请立即修改密码。</p>`;
      await sendEmail(target, subject, html);
      await prisma.notifyLog.create({
        data: {
          userId,
          template: 'security_code',
          channel: 'email',
          target: masked,
          subject,
          content: html,
          status: 'sent',
        },
      });
    }
  } catch (error) {
    // Delivery failure keeps the hashed row (support can still hand the code out
    // of band), but the plaintext mirror is dropped so a stale code cannot leak.
    console.error('Security challenge delivery failed:', error);
    await prisma.verificationCode.deleteMany({ where: { email: target, code } }).catch(() => undefined);
    if (channel === 'telegram') {
      throw new SecurityFlowError(
        error instanceof BotNotConfiguredError ? BOT_NOT_CONFIGURED_ERROR : '验证码发送失败，请稍后重试或改用邮箱验证',
        undefined,
        502,
      );
    }
    throw new SecurityFlowError('验证码发送失败，请检查邮箱服务配置或稍后重试', undefined, 502);
  }

  // Plaintext mirror of the code, matching the flow wizard: upstream keeps no
  // customer data, so retention is ours alone.
  await prisma.verificationCode.create({ data: { email: target, code, expiresAt } });

  return { challenge_id: challengeId, channel, masked_target: masked, expires_at: expiresAt.toISOString() };
}

/**
 * Redeem a code. The row must belong to this account and purpose, still be
 * unexpired and unconsumed, and the channel echoed by the client has to match
 * the one the code was sent to.
 */
export async function consumeSecurityChallenge(
  userId: number,
  input: {
    challenge_id?: string;
    channel?: string;
    code?: string;
    purpose: SecurityChallengePurpose;
  },
): Promise<void> {
  const challengeId = String(input.challenge_id ?? '').trim();
  if (!challengeId) throw new SecurityFlowError(CODE_MISSING_ERROR);

  const row = await prisma.securityChallenge.findUnique({ where: { id: challengeId } });
  if (!row || row.userId !== userId || row.purpose !== input.purpose || row.consumedAt) {
    throw new SecurityFlowError(CODE_EXPIRED_ERROR);
  }
  if (row.expiresAt.getTime() < Date.now()) {
    await prisma.securityChallenge.delete({ where: { id: row.id } }).catch(() => undefined);
    throw new SecurityFlowError(CODE_EXPIRED_ERROR);
  }
  if (input.channel && row.channel !== String(input.channel)) {
    throw new SecurityFlowError(CHANNEL_INVALID_ERROR);
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    await prisma.securityChallenge.delete({ where: { id: row.id } }).catch(() => undefined);
    throw new SecurityFlowError(CODE_EXPIRED_ERROR);
  }

  const code = String(input.code ?? '').replace(/\s+/g, '');
  if (!CODE_PATTERN.test(code)) throw new SecurityFlowError(CODE_FORMAT_ERROR);
  if (row.codeHash !== hashCode(row.id, code)) {
    await prisma.securityChallenge.update({
      where: { id: row.id },
      data: { attempts: { increment: 1 } },
    });
    throw new SecurityFlowError(CODE_INVALID_ERROR);
  }

  await prisma.$transaction([
    prisma.securityChallenge.update({ where: { id: row.id }, data: { consumedAt: new Date() } }),
    prisma.verificationCode.deleteMany({ where: { email: row.target, code } }),
  ]);
}
