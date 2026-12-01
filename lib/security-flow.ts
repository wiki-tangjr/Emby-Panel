import crypto from 'node:crypto';

import bcrypt from 'bcryptjs';

import { sendEmail } from '@/lib/mail';
import { maskEmail, maskTelegramId } from '@/lib/notify';
import { sendTelegramMessage } from '@/lib/telegram';
import {
  BIND_TOKEN_INVALID_ERROR,
  BOT_NOT_CONFIGURED_ERROR,
  BotNotConfiguredError,
  logTelegramCode,
  unbindTelegram,
} from '@/lib/telegram-bind';
import { validateLocalPassword } from '@/lib/password-policy';
import { prisma } from '@/lib/prisma';
import { GENERIC_TELEGRAM_UNBIND_ERROR, PublicError } from '@/lib/safe-error';
import { encryptCredential } from '@/lib/credential-vault';
import { verifyReauthToken } from '@/lib/reauth-token';
import {
  API_KEY_TTL_MS,
  createSession,
  generateApiKey,
  hashApiKey,
  normalizeSessionName,
} from '@/lib/sessions';
import { verifyUserTotp } from '@/lib/totp-account';

/**
 * Multi-step security operations, mirroring upstream's `flow_id` handoff: the
 * client proves identity, then proves a recovery channel, and only then reaches
 * the `action` step where the sensitive change is applied.
 *
 * Every hop is short-lived and single-purpose, so a leaked `flow_id` can never be
 * replayed against another operation or after it expires.
 */

export const FLOW_TTL_MS = 10 * 60 * 1000;
export const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;

export type FlowPurpose =
  | 'password_change'
  | 'recovery_channel_change'
  | 'api_key_create'
  | 'telegram_unbind'
  /** Adding a Passkey; upstream names this purpose `authenticator_bind`. */
  | 'authenticator_bind';

/**
 * Telegram unbinding always proves the *email* channel: the credential being
 * removed can never vouch for itself, and upstream's own wizard copy says
 * 「依次验证当前身份和恢复邮箱」. Adding a Telegram is a single-screen dialog
 * upstream (`et`), not a wizard, so it has no flow purpose at all.
 */
const EMAIL_ONLY_PURPOSES: FlowPurpose[] = ['telegram_unbind'];
export type FlowStep = 'identity' | 'recovery' | 'action' | 'done';

/** Upstream's machine-readable codes; the wizard resets itself on these. */
export const FLOW_EXPIRED_CODE = 'SECURITY_OPERATION_EXPIRED';
export const FLOW_STEP_INVALID_CODE = 'SECURITY_OPERATION_STEP_INVALID';

export const FLOW_EXPIRED_ERROR = '安全验证已过期，请重新开始';
export const FLOW_NOT_FOUND_ERROR = '安全验证无效，请重新开始';
export const FLOW_STEP_INVALID_ERROR = '请先完成上一步验证';

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Re-exported so the webhook route can answer deep-link failures in kind. */
export { BIND_TOKEN_INVALID_ERROR };

/** Thrown for every user-facing failure so the routes stay thin. */
export class SecurityFlowError extends PublicError {
  readonly errorCode?: string;

  constructor(message: string, errorCode?: string, status = 400) {
    super(message, status);
    this.errorCode = errorCode;
  }
}

type FlowPayload = {
  challengeId?: string | null;
  codeSentAt?: string | null;
  /** Delivery target of the pending code: an email address or a chat id. */
  codeTarget?: string | null;
  /** Address the pending code belongs to; set only while rebinding email. */
  newEmail?: string | null;
  /** Step the wizard lands on once identity proof succeeds. */
  nextStep?: FlowStep;
};

export type FlowView = {
  flow_id: string;
  step: FlowStep;
  purpose: FlowPurpose;
  recovery_channels: string[];
  channel?: string | null;
  challenge_id?: string | null;
  requires_totp?: boolean;
  expires_at: string;
};

function readPayload(raw: string | null): FlowPayload {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as FlowPayload) : {};
  } catch {
    return {};
  }
}

/** Code hashes are keyed by the flow id, so a leaked table stays useless. */
function hashCode(flowId: string, code: string) {
  return crypto.createHmac('sha256', `security-flow:${flowId}`).update(code).digest('hex');
}

function randomCode() {
  return Array.from({ length: 6 }, () => String(crypto.randomInt(0, 10))).join('');
}

async function requireUser(userId: number) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      password: true,
      email: true,
      telegramId: true,
      totpEnabledAt: true,
    },
  });
  if (!user) throw new SecurityFlowError('用户不存在', FLOW_EXPIRED_CODE, 404);
  return user;
}

type ChannelUser = { email: string | null; telegramId?: string | null };

/** Every channel we can actually deliver a code to. */
export function recoveryChannelsFor(user: ChannelUser): string[] {
  const channels: string[] = [];
  if (user.email) channels.push('email');
  if (String(user.telegramId ?? '').trim()) channels.push('telegram');
  return channels;
}

/** Channels offered for one purpose; Telegram flows are email-only. */
export function flowChannelsFor(user: ChannelUser, purpose: string): string[] {
  const channels = recoveryChannelsFor(user);
  return EMAIL_ONLY_PURPOSES.includes(purpose as FlowPurpose)
    ? channels.filter((channel) => channel === 'email')
    : channels;
}

/** Audit an identity proof that skipped the password step. */
async function recordFlowIdentity(userId: number, flowId: string, method: 'passkey') {
  await prisma.securityEvent
    .create({
      data: {
        id: crypto.randomUUID(),
        userId,
        actorId: userId,
        actorKind: 'self',
        action: 'flow_reauth',
        detail: `flow=${flowId};method=${method}`,
      },
    })
    .catch((error) => console.error('Flow identity audit failed:', error));
}

async function loadFlow(flowId: string, userId: number) {
  const flow = await prisma.securityFlow.findUnique({ where: { id: flowId } });
  // A flow is only ever valid for the account that opened it.
  if (!flow || flow.userId !== userId) {
    throw new SecurityFlowError(FLOW_NOT_FOUND_ERROR, FLOW_EXPIRED_CODE, 404);
  }
  if (flow.expiresAt.getTime() < Date.now()) {
    await prisma.securityFlow.delete({ where: { id: flowId } }).catch(() => undefined);
    throw new SecurityFlowError(FLOW_EXPIRED_ERROR, FLOW_EXPIRED_CODE);
  }
  return flow;
}

type FlowRow = Awaited<ReturnType<typeof loadFlow>>;

function toView(flow: FlowRow, user: ChannelUser & { totpEnabledAt: Date | null }): FlowView {
  const payload = readPayload(flow.payload);
  return {
    flow_id: flow.id,
    step: flow.step as FlowStep,
    purpose: flow.purpose as FlowPurpose,
    recovery_channels: flowChannelsFor(user, flow.purpose),
    channel: flow.channel,
    challenge_id: payload.challengeId ?? null,
    requires_totp: Boolean(user.totpEnabledAt),
    expires_at: flow.expiresAt.toISOString(),
  };
}

/** Open a new flow, replacing any stale one for the same purpose. */
export async function createFlow(userId: number, purpose: FlowPurpose): Promise<FlowView> {
  const user = await requireUser(userId);

  // Upstream refuses to open the unbind wizard without the prerequisite.
  if (purpose === 'telegram_unbind' && !user.telegramId) {
    throw new SecurityFlowError('尚未绑定 Telegram');
  }

  await prisma.securityFlow.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.securityFlow.deleteMany({ where: { userId, purpose } });

  const channels = flowChannelsFor(user, purpose);
  const flow = await prisma.securityFlow.create({
    data: {
      id: crypto.randomUUID(),
      userId,
      purpose,
      step: 'identity',
      channel: channels[0] ?? null,
      expiresAt: new Date(Date.now() + FLOW_TTL_MS),
      // No recovery channel means there is nothing to verify in step two, so the
      // wizard goes straight to `action` (upstream calls that `authorized`).
      payload: JSON.stringify({ nextStep: channels.length > 0 ? 'recovery' : 'action' }),
    },
  });
  return toView(flow, user);
}

export async function getFlow(userId: number, flowId: string): Promise<FlowView> {
  const [flow, user] = await Promise.all([loadFlow(flowId, userId), requireUser(userId)]);
  return toView(flow, user);
}

/**
 * Step 1: prove the current password, plus a live authenticator code when one is
 * bound - exactly upstream's `hasTotp` branch.
 */
export async function verifyIdentity(
  userId: number,
  flowId: string,
  input: { password?: string; totp_code?: string; reauthentication_token?: string },
): Promise<FlowView> {
  const [flow, user] = await Promise.all([loadFlow(flowId, userId), requireUser(userId)]);
  if (flow.step !== 'identity') {
    throw new SecurityFlowError(FLOW_STEP_INVALID_ERROR, FLOW_STEP_INVALID_CODE);
  }

  if (verifyReauthToken(input.reauthentication_token, userId, flow.purpose)) {
    // A live Passkey assertion already proved presence on this device, which is
    // exactly what upstream accepts in place of the password step.
    await recordFlowIdentity(userId, flowId, 'passkey');
  } else {
    const password = String(input.password ?? '');
    if (!password) throw new SecurityFlowError('请输入当前密码');
    if (!(await bcrypt.compare(password, user.password))) {
      throw new SecurityFlowError('当前密码不正确');
    }
    if (user.totpEnabledAt && !(await verifyUserTotp(userId, String(input.totp_code ?? '')))) {
      throw new SecurityFlowError('动态验证码不正确');
    }
  }

  const payload = readPayload(flow.payload);
  const channels = flowChannelsFor(user, flow.purpose);
  const nextStep: FlowStep = payload.nextStep === 'action' || channels.length === 0 ? 'action' : 'recovery';

  const updated = await prisma.securityFlow.update({
    where: { id: flow.id },
    data: {
      step: nextStep,
      channel: channels[0] ?? null,
      payload: JSON.stringify({ ...payload, nextStep, identityVerifiedAt: new Date().toISOString() }),
    },
  });
  return toView(updated, user);
}

/**
 * Step 2a: mail a 6-digit code for this flow's recovery channel.
 *
 * The plaintext code is retained in `VerificationCode` (the project's existing
 * retention mechanism) because upstream keeps no customer data; only an HMAC
 * lives on the flow row.
 */
export async function sendFlowCode(
  userId: number,
  flowId: string,
  input?: { new_email?: string; channel?: string },
): Promise<FlowView & { masked_target: string }> {
  const [flow, user] = await Promise.all([loadFlow(flowId, userId), requireUser(userId)]);
  if (flow.step !== 'recovery' && flow.step !== 'action') {
    throw new SecurityFlowError(FLOW_STEP_INVALID_ERROR, FLOW_STEP_INVALID_CODE);
  }

  const payload = readPayload(flow.payload);
  const isRebind = flow.purpose === 'recovery_channel_change';
  // An email rebind proves the *existing* channel first and the *new* address
  // second, so the target depends on which step the flow is sitting on.
  const provesNewAddress = isRebind && flow.step === 'action';
  const nextEmail = String(input?.new_email ?? payload.newEmail ?? '').trim().toLowerCase();
  const offered = flowChannelsFor(user, flow.purpose);
  const requested = String(input?.channel ?? flow.channel ?? offered[0] ?? 'email').trim();
  // The new-address proof is always email; anything else follows the picker.
  const channel = provesNewAddress ? 'email' : requested;
  // Two cases must not be rejected here: proving a *new* address (the account
  // may have no channel yet - that is exactly what it is trying to add), and an
  // account with nothing bound at all, which should hit the 「请先绑定…」 prompt
  // below instead of an "invalid channel" error it cannot act on.
  if (!provesNewAddress && offered.length > 0 && !offered.includes(channel)) {
    throw new SecurityFlowError('无效的恢复渠道');
  }

  const telegramChat = String(user.telegramId ?? '').trim();
  const target = provesNewAddress ? nextEmail : channel === 'telegram' ? telegramChat : (user.email ?? '');

  if (provesNewAddress) {
    if (!target) throw new SecurityFlowError('请填写新邮箱');
    if (!EMAIL_PATTERN.test(target)) throw new SecurityFlowError('邮箱格式不正确');
    if (target === (user.email ?? '').toLowerCase()) throw new SecurityFlowError('新邮箱不能与当前邮箱相同');
    const taken = await prisma.user.findFirst({ where: { email: target, NOT: { id: userId } }, select: { id: true } });
    if (taken) throw new SecurityFlowError('该邮箱已被其他账号使用');
  } else if (!target) {
    throw new SecurityFlowError(
      isRebind ? '请先绑定邮箱，才能更换。' : '请先绑定邮箱或 Telegram，才能修改密码。',
    );
  }

  const code = randomCode();
  const challengeId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  const masked = channel === 'telegram' ? maskTelegramId(target) : maskEmail(target);

  // The retention row keys off the delivery target, so a Telegram code is kept
  // under the chat id and cleared exactly like its email counterpart.
  await prisma.verificationCode.create({ data: { email: target, code, expiresAt } });

  const subject = provesNewAddress ? '视屿影业新邮箱验证码' : '视屿影业安全操作验证码';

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
        `<p>验证码 5 分钟内有效，只能用于本次${provesNewAddress ? '邮箱绑定' : '安全操作'}，如非本人操作请立即修改密码。</p>`;
      await sendEmail(target, subject, html);
      await prisma.notifyLog.create({
        data: {
          userId,
          template: isRebind ? 'security_email_bind' : 'security_code',
          channel: 'email',
          target: maskEmail(target),
          subject,
          content: html,
          status: 'sent',
        },
      });
    }
  } catch (error) {
    // The retention row stays: the usual cause is missing SMTP/bot config, and
    // support still needs to hand the code to the user out of band.
    console.error('Security flow code delivery failed:', error);
    await logTelegramCode(
      userId,
      channel === 'telegram' ? target : '',
      subject,
      code,
      'failed',
      '发送失败',
    ).catch(() => undefined);
    if (channel === 'telegram') {
      throw new SecurityFlowError(
        error instanceof BotNotConfiguredError ? BOT_NOT_CONFIGURED_ERROR : '验证码发送失败，请稍后重试或改用邮箱验证',
        undefined,
        502,
      );
    }
    throw new SecurityFlowError('验证码发送失败，请检查邮箱服务配置或稍后重试', undefined, 502);
  }

  const updated = await prisma.securityFlow.update({
    where: { id: flow.id },
    data: {
      channel,
      codeHash: hashCode(flow.id, code),
      codeAttempts: 0,
      payload: JSON.stringify({
        ...payload,
        challengeId,
        codeSentAt: new Date().toISOString(),
        codeExpiresAt: expiresAt.toISOString(),
        codeTarget: target,
        newEmail: provesNewAddress ? target : payload.newEmail ?? null,
      }),
    },
  });

  return { ...toView(updated, user), masked_target: masked };
}

/** Step 2b: redeem the existing-channel code and unlock the `action` step. */
export async function verifyFlowCode(
  userId: number,
  flowId: string,
  input: { code?: string; challenge_id?: string },
): Promise<FlowView> {
  const [flow, user] = await Promise.all([loadFlow(flowId, userId), requireUser(userId)]);
  if (flow.step !== 'recovery') {
    throw new SecurityFlowError(FLOW_STEP_INVALID_ERROR, FLOW_STEP_INVALID_CODE);
  }
  const payload = readPayload(flow.payload);

  if (!flow.codeHash) throw new SecurityFlowError('请先发送验证码');
  if (flow.codeAttempts >= MAX_CODE_ATTEMPTS) {
    await prisma.securityFlow.delete({ where: { id: flow.id } }).catch(() => undefined);
    throw new SecurityFlowError(FLOW_EXPIRED_ERROR, FLOW_EXPIRED_CODE);
  }

  const code = String(input.code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) throw new SecurityFlowError('请输入 6 位验证码');
  if (input.challenge_id && payload.challengeId && input.challenge_id !== payload.challengeId) {
    throw new SecurityFlowError('验证码已失效，请重新发送');
  }
  if (flow.codeHash !== hashCode(flow.id, code)) {
    await prisma.securityFlow.update({
      where: { id: flow.id },
      data: { codeAttempts: { increment: 1 } },
    });
    const remaining = MAX_CODE_ATTEMPTS - flow.codeAttempts - 1;
    throw new SecurityFlowError(remaining > 0 ? `验证码不正确，还可尝试 ${remaining} 次` : '验证码不正确');
  }

  const updated = await prisma.securityFlow.update({
    where: { id: flow.id },
    data: {
      step: 'action',
      codeHash: null,
      codeAttempts: 0,
      payload: JSON.stringify({ ...payload, codeVerified: true }),
    },
  });
  // The proven code is single-use; drop every retained copy. The row is keyed
  // by delivery target, which is the email address or the Telegram chat id.
  const provenTarget = String(payload.codeTarget ?? (flow.channel === 'telegram' ? user.telegramId ?? '' : user.email ?? ''));
  if (provenTarget) await prisma.verificationCode.deleteMany({ where: { email: provenTarget, code } });
  return toView(updated, user);
}

/**
 * Create a platform API key once an `api_key_create` flow reaches `action`.
 *
 * Upstream gates this behind two preconditions (a bound recovery email, and a
 * bound authenticator or passkey) and then hands back the plaintext exactly
 * once; only its hash is stored, so a leaked database never yields a usable key.
 */
export async function createApiKeyFromFlow(
  userId: number,
  flowId: string,
  name: string,
): Promise<{ id: string; name: string; token: string; expires_at: string }> {
  const [flow, user] = await Promise.all([loadFlow(flowId, userId), requireUser(userId)]);

  if (!user.email) throw new SecurityFlowError('请先绑定邮箱，才能创建 API Key。');
  const passkeyCount = await prisma.passkey.count({ where: { userId } });
  if (!user.totpEnabledAt && passkeyCount === 0) {
    throw new SecurityFlowError('请先绑定动态验证码或 Passkey，再创建 API Key。');
  }
  if (flow.purpose !== 'api_key_create') throw new SecurityFlowError(FLOW_NOT_FOUND_ERROR, FLOW_EXPIRED_CODE, 404);
  if (flow.step !== 'action') {
    throw new SecurityFlowError(FLOW_STEP_INVALID_ERROR, FLOW_STEP_INVALID_CODE);
  }

  const keyName = normalizeSessionName(name);
  if (!keyName) throw new SecurityFlowError('请输入 API Key 名称');

  const token = generateApiKey();
  const expiresAt = new Date(Date.now() + API_KEY_TTL_MS);
  const row = await createSession({
    id: crypto.randomUUID(),
    userId,
    credentialType: 'platform_api_key',
    deviceName: keyName,
    tokenHash: hashApiKey(token),
    expiresAt,
  });

  await prisma.securityFlow.update({ where: { id: flow.id }, data: { step: 'done' } });

  return { id: row.id, name: keyName, token, expires_at: expiresAt.toISOString() };
}

/**
 * Step 3 (unbind): drop the recovery channel on a verified flow.
 *
 * Deleting the channel also invalidates every pending bind token, so a stale
 * deep link can never re-attach a chat afterwards.
 */
export async function unbindTelegramFromFlow(
  userId: number,
  flowId: string,
): Promise<{ purpose: FlowPurpose; unbound: boolean }> {
  const [flow, user] = await Promise.all([loadFlow(flowId, userId), requireUser(userId)]);
  if (flow.purpose !== 'telegram_unbind') {
    throw new SecurityFlowError(FLOW_NOT_FOUND_ERROR, FLOW_EXPIRED_CODE, 404);
  }
  if (flow.step !== 'action') {
    throw new SecurityFlowError(FLOW_STEP_INVALID_ERROR, FLOW_STEP_INVALID_CODE);
  }
  if (!user.telegramId) throw new SecurityFlowError('尚未绑定 Telegram');

  try {
    const result = await unbindTelegram(userId);
    await prisma.securityFlow.update({ where: { id: flow.id }, data: { step: 'done' } });
    return { purpose: 'telegram_unbind', unbound: result.unbound };
  } catch (error) {
    console.error('Telegram unbind failed:', error);
    throw new SecurityFlowError(GENERIC_TELEGRAM_UNBIND_ERROR, undefined, 500);
  }
}

/**
 * Gate for endpoints that apply their own action but still ride a flow, e.g.
 * Passkey registration. Returns the flow only when identity and the recovery
 * channel were both proved, so a stolen cookie cannot reach the action step.
 */
export async function requireFlowActionReady(
  userId: number,
  flowId: string,
  purpose: FlowPurpose,
) {
  const flow = await loadFlow(flowId, userId);
  if (flow.purpose !== purpose) {
    throw new SecurityFlowError(FLOW_NOT_FOUND_ERROR, FLOW_EXPIRED_CODE, 404);
  }
  if (flow.step !== 'action') {
    throw new SecurityFlowError(FLOW_STEP_INVALID_ERROR, FLOW_STEP_INVALID_CODE);
  }
  return flow;
}

/** Close a flow once its owning endpoint finished the sensitive action. */
export async function markFlowDone(userId: number, flowId: string) {
  const flow = await loadFlow(flowId, userId);
  await prisma.securityFlow.update({ where: { id: flow.id }, data: { step: 'done' } });
}

/**
 * Step 3: apply the sensitive change on a fully verified flow.
 *
 * This only writes the change. Revoking the other sessions is the calling
 * route's job (it needs the `Request` to re-sign this device's cookie so the
 * caller stays signed in), mirroring upstream's 「密码已更新，其他会话已撤销」.
 */
export async function completeFlow(
  userId: number,
  flowId: string,
  input: { new_password?: string; code?: string; challenge_id?: string },
): Promise<{ purpose: FlowPurpose; email?: string }> {
  const [flow, user] = await Promise.all([loadFlow(flowId, userId), requireUser(userId)]);
  if (flow.step !== 'action') {
    throw new SecurityFlowError(FLOW_STEP_INVALID_ERROR, FLOW_STEP_INVALID_CODE);
  }
  // API keys and Telegram binding have their own endpoints: one returns a
  // one-time plaintext, the other mints a one-time deep link.
  if (flow.purpose === 'api_key_create') {
    throw new SecurityFlowError('请使用 API Key 创建接口完成本次操作', FLOW_STEP_INVALID_CODE);
  }
  if (flow.purpose === 'telegram_unbind') {
    throw new SecurityFlowError('请使用 Telegram 解绑接口完成本次操作', FLOW_STEP_INVALID_CODE);
  }
  if (flow.purpose === 'authenticator_bind') {
    throw new SecurityFlowError('请使用 Passkey 注册接口完成本次操作', FLOW_STEP_INVALID_CODE);
  }
  const payload = readPayload(flow.payload);

  if (flow.purpose === 'recovery_channel_change') {
    const newEmail = String(payload.newEmail ?? '').trim().toLowerCase();
    if (!newEmail) throw new SecurityFlowError('请先发送新邮箱验证码');
    if (!EMAIL_PATTERN.test(newEmail)) throw new SecurityFlowError('邮箱格式不正确');
    if (!flow.codeHash) throw new SecurityFlowError('请先发送验证码');
    if (flow.codeAttempts >= MAX_CODE_ATTEMPTS) {
      await prisma.securityFlow.delete({ where: { id: flow.id } }).catch(() => undefined);
      throw new SecurityFlowError(FLOW_EXPIRED_ERROR, FLOW_EXPIRED_CODE);
    }

    const code = String(input.code ?? '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) throw new SecurityFlowError('请输入 6 位验证码');
    if (input.challenge_id && payload.challengeId && input.challenge_id !== payload.challengeId) {
      throw new SecurityFlowError('验证码已失效，请重新发送');
    }
    if (flow.codeHash !== hashCode(flow.id, code)) {
      await prisma.securityFlow.update({
        where: { id: flow.id },
        data: { codeAttempts: { increment: 1 } },
      });
      throw new SecurityFlowError('验证码不正确');
    }

    const taken = await prisma.user.findFirst({ where: { email: newEmail, NOT: { id: userId } }, select: { id: true } });
    if (taken) throw new SecurityFlowError('该邮箱已被其他账号使用');

    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { email: newEmail } }),
      prisma.verificationCode.deleteMany({ where: { email: newEmail, code } }),
      prisma.securityFlow.update({ where: { id: flow.id }, data: { step: 'done' } }),
    ]);
    return { purpose: flow.purpose as FlowPurpose, email: newEmail };
  }

  const newPassword = String(input.new_password ?? '');
  const byteError = validateLocalPassword(newPassword, { label: 'new' });
  if (byteError) throw new SecurityFlowError(byteError);
  if (await bcrypt.compare(newPassword, user.password)) {
    throw new SecurityFlowError('新密码不能与旧密码相同');
  }

  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: {
        password: await bcrypt.hash(newPassword, 10),
        // Encrypted mirror is our own retention mechanism; upstream stores none.
        plainPassword: encryptCredential(newPassword),
      },
    }),
    prisma.securityFlow.update({ where: { id: flow.id }, data: { step: 'done' } }),
  ]);
  return { purpose: flow.purpose as FlowPurpose };
}
