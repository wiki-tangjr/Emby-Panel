import bcrypt from 'bcryptjs';
import { NextResponse } from 'next/server';

import { deleteChallengesForEmail } from '@/lib/account-recovery';
import { getSession, revokeUserSessions } from '@/lib/auth';
import { decryptCredential, encryptCredential } from '@/lib/credential-vault';
import { clientIp } from '@/lib/sessions';
import { validateLocalPassword, validateUpstreamMemberPassword } from '@/lib/password-policy';
import { prisma } from '@/lib/prisma';
import { resolveAdminAccessRole } from '@/lib/admin-permissions';
import { EMAIL_PATTERN, SecurityFlowError } from '@/lib/security-flow';
import { unbindTotp, TOTP_DISABLED_ERROR } from '@/lib/totp-account';
import { recordSecurityEvent } from '@/lib/webauthn';

/**
 * Server side of upstream's admin 「紧急操作」 panel
 * (routes/users-B2kpAR28.js, `rs()` + `POST /api/v1/admin/users/:id/security/actions`).
 *
 * Two upstream rules shape every branch here:
 *
 * 1. 「每次只执行一项紧急操作」 - one action per request, no batching.
 * 2. 「撤销该用户全部网页和媒体客户端会话；Platform API Key 保持有效」 - every
 *    action ends with `revokeUserSessions()`, which drops `platform` and
 *    `stream` rows only, so an integration key survives.
 *
 * Every action also writes a `SecurityEvent` with `actorKind: 'admin'` and the
 * operator's mandatory free-text `reason` (「必填，将写入安全事件」).
 */

/** Action ids the upstream Select offers, in the same order. */
export const ADMIN_SECURITY_ACTIONS = [
  'reset_password',
  'change_email',
  'clear_email',
  'change_telegram',
  'clear_telegram',
  'remove_totp',
  'remove_passkey',
] as const;

export type AdminSecurityAction = (typeof ADMIN_SECURITY_ACTIONS)[number];

/** Upstream's `te` map - reused verbatim for the 「{action}成功」 toast. */
export const ADMIN_SECURITY_ACTION_LABELS: Record<AdminSecurityAction, string> = {
  reset_password: '重置密码',
  change_email: '修改邮箱',
  clear_email: '清除邮箱',
  change_telegram: '修改 Telegram',
  clear_telegram: '解除 Telegram',
  remove_totp: '移除 TOTP',
  remove_passkey: '移除 Passkey',
};

export function isAdminSecurityAction(value: unknown): value is AdminSecurityAction {
  return typeof value === 'string' && (ADMIN_SECURITY_ACTIONS as readonly string[]).includes(value);
}

/** The four status tiles at the top of the panel. */
export type AdminSecurityView = {
  email: string | null;
  tg_id: string | null;
  totp_enabled: boolean;
  passkeys: Array<{ id: string; name: string }>;
};

/** `GET /api/v1/admin/users/:id/security` - what the panel reads on open. */
export async function getAdminSecurityView(userId: number): Promise<AdminSecurityView> {
  const [user, passkeys] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, telegramId: true, totpEnabledAt: true },
    }),
    prisma.passkey.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);
  return {
    email: user.email || null,
    tg_id: user.telegramId || null,
    // Upstream only counts a bound authenticator once it has been confirmed.
    totp_enabled: !!user.totpEnabledAt,
    passkeys,
  };
}

/** Reject operators who are not signed in as a super administrator. */
export async function requireAdminActor() {
  const session = (await getSession()) as { id: number; role?: string; username?: string } | null;
  if (!session) return null;
  const row = session.id != null
    ? await prisma.user.findUnique({ where: { id: session.id }, select: { role: true, adminRole: true } })
    : null;
  return resolveAdminAccessRole(row) === 'super' ? session : null;
}

/**
 * 返回可以区分“未登录”和“已登录但无权”的超级管理员守卫。
 * 需要精确响应 401/403 的路由应使用本函数；只关心是否放行的路由可直接
 * 调用 `requireAdminActor()`。
 */
export async function resolveSuperAdminActor() {
  const session = (await getSession()) as { id: number; role?: string } | null;
  if (!session) return { actor: null, response: ADMIN_UNAUTHORIZED };
  const actor = await requireAdminActor();
  return actor ? { actor, response: null } : { actor: null, response: ADMIN_FORBIDDEN };
}

/**
 * Content-management guard for routes that media administrators may use.
 * The proxy enforces the same boundary at the request entrance; this second
 * check keeps route handlers safe if they are ever invoked outside that path.
 */
export async function requireContentAdminActor() {
  const session = (await getSession()) as { id: number; role?: string } | null;
  if (!session) return null;
  const row = session.id != null
    ? await prisma.user.findUnique({ where: { id: session.id }, select: { role: true, adminRole: true } })
    : null;
  return resolveAdminAccessRole(row) ? session : null;
}

export const ADMIN_FORBIDDEN = NextResponse.json({ ok: false, error: 'Forbidden', msg: 'Forbidden' }, { status: 403 });
export const ADMIN_UNAUTHORIZED = NextResponse.json({ ok: false, error: 'Unauthorized', msg: 'Unauthorized' }, { status: 401 });

/** Trim + bound the mandatory operator reason (textarea `maxLength=500`). */
export function normalizeAdminReason(value: unknown): string {
  return String(value ?? '').trim().slice(0, 500);
}

type ActionInput = {
  action: AdminSecurityAction;
  reason: string;
  password?: unknown;
  email?: unknown;
  tg_id?: unknown;
  passkey_id?: unknown;
};

/**
 * Run one emergency action. Throws `SecurityFlowError` carrying the same
 * Chinese wording the panel toasts, so the route only has to map it.
 */
export async function performAdminSecurityAction(input: {
  actorId: number;
  userId: number;
  action: ActionInput;
  request?: Request;
}): Promise<{ action: AdminSecurityAction }> {
  const { actorId, userId, action, request } = input;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      password: true,
      plainPassword: true,
      email: true,
      telegramId: true,
      uhdMemberId: true,
      totpEnabledAt: true,
    },
  });
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);

  const ip = request ? clientIp(request) : null;
  const userAgent = request ? request.headers.get('user-agent') : null;

  /** Common tail: audit row first, then the global revoke upstream promises. */
  const finish = async (detail: string) => {
    await recordSecurityEvent({
      userId,
      actorId,
      actorKind: 'admin',
      action: action.action,
      reason: action.reason,
      detail,
      ip,
      userAgent,
    });
    await revokeUserSessions(userId);
  };

  switch (action.action) {
    case 'reset_password': {
      const password = String(action.password ?? '');
      const byteError = validateLocalPassword(password);
      if (byteError) throw new SecurityFlowError(byteError);
      // A mirrored upstream member must still satisfy the narrower 8-32 char rule.
      if (user.uhdMemberId) {
        const upstreamError = validateUpstreamMemberPassword(password);
        if (upstreamError) throw new SecurityFlowError(upstreamError);
      }
      if (await bcrypt.compare(password, user.password)) {
        throw new SecurityFlowError('新密码不能与旧密码相同');
      }

      const hashed = await bcrypt.hash(password, 10);
      const oldRecoverablePassword = decryptCredential(user.plainPassword);
      if (user.uhdMemberId) {
        const { updateMember } = await import('@/lib/uhd');
        await updateMember(user.uhdMemberId, { password });
      }

      try {
        await prisma.user.update({
          where: { id: userId },
          // Reversible local mirror: upstream stores no customer credentials, so
          // the encrypted value is what future upstream replays use.
          data: { password: hashed, plainPassword: encryptCredential(password) },
        });
      } catch (error) {
        // The remote member is already changed at this point. Restore its old
        // password when a recoverable local credential exists; otherwise return
        // a neutral reconciliation error instead of claiming the reset failed
        // while leaving the two systems on different passwords.
        if (user.uhdMemberId) {
          if (!oldRecoverablePassword) {
            throw new SecurityFlowError('本地密码更新失败，远端状态待人工核对', undefined, 502);
          }
          try {
            const { updateMember } = await import('@/lib/uhd');
            await updateMember(user.uhdMemberId, { password: oldRecoverablePassword });
          } catch (rollbackError) {
            console.error('Failed to roll back upstream password after local update error:', rollbackError);
            throw new SecurityFlowError('本地密码更新失败，远端状态待人工核对', undefined, 502);
          }
        }
        throw error;
      }

      await finish(`username=${user.username}`);
      return { action: 'reset_password' };
    }

    case 'change_email': {
      const email = String(action.email ?? '').trim().toLowerCase();
      if (!email || !EMAIL_PATTERN.test(email)) throw new SecurityFlowError('请输入有效邮箱');
      const taken = await prisma.user.findFirst({
        where: { email, id: { not: userId } },
        select: { id: true },
      });
      if (taken) throw new SecurityFlowError('该邮箱已被其他账号使用');

      const previous = user.email || null;
      await prisma.user.update({ where: { id: userId }, data: { email } });
      // Pending forgot-password codes for the dropped address must die with it.
      if (previous) await deleteChallengesForEmail(previous);

      await finish(`from=${previous ?? 'none'};to=${email}`);
      return { action: 'change_email' };
    }

    case 'clear_email': {
      if (!user.email) throw new SecurityFlowError('该用户未绑定邮箱');
      const previous = user.email;
      await prisma.user.update({ where: { id: userId }, data: { email: null } });
      await deleteChallengesForEmail(previous);
      await finish(`cleared=${previous}`);
      return { action: 'clear_email' };
    }

    case 'change_telegram': {
      const raw = action.tg_id;
      const numeric = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
      if (!Number.isSafeInteger(numeric) || numeric <= 0) {
        throw new SecurityFlowError('请输入有效的 Telegram ID');
      }
      const previous = user.telegramId || null;
      await prisma.user.update({ where: { id: userId }, data: { telegramId: String(numeric) } });
      // A deep link minted for the old chat id must not become usable again.
      await prisma.telegramBindToken.deleteMany({ where: { userId, consumedAt: null } });
      await finish(`from=${previous ?? 'none'};to=${numeric}`);
      return { action: 'change_telegram' };
    }

    case 'clear_telegram': {
      if (!user.telegramId) throw new SecurityFlowError('该用户未绑定 Telegram');
      const previous = user.telegramId;
      await prisma.user.update({ where: { id: userId }, data: { telegramId: null } });
      await prisma.telegramBindToken.deleteMany({ where: { userId } });
      await finish(`cleared=${previous}`);
      return { action: 'clear_telegram' };
    }

    case 'remove_totp': {
      if (!user.totpEnabledAt) throw new SecurityFlowError(TOTP_DISABLED_ERROR);
      await unbindTotp(userId);
      await finish(`username=${user.username}`);
      return { action: 'remove_totp' };
    }

    case 'remove_passkey': {
      const passkeyId = String(action.passkey_id ?? '').trim();
      if (!passkeyId) throw new SecurityFlowError('请选择要移除的 Passkey');
      const passkey = await prisma.passkey.findUnique({ where: { id: passkeyId } });
      if (!passkey || passkey.userId !== userId) {
        throw new SecurityFlowError('没有可移除的 Passkey', undefined, 404);
      }
      await prisma.passkey.delete({ where: { id: passkey.id } });
      await finish(`name=${passkey.name};passkey_id=${passkey.id}`);
      return { action: 'remove_passkey' };
    }
  }
}

/**
 * Relative balance adjustment for the 「余额」 tab
 * (`PATCH /api/v1/admin/users/:id/balance`, `{ amount, remark }`).
 *
 * Upstream reads the remark as optional (「操作原因（可选）」), unlike the
 * emergency panel where a reason is mandatory. The remark still lands in the
 * audit row so finance questions stay answerable.
 */
export async function adjustAdminUserBalance(input: {
  actorId: number;
  userId: number;
  amount: unknown;
  remark?: unknown;
  request?: Request;
}): Promise<{ balance: number }> {
  const { actorId, userId, request } = input;
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount === 0) throw new SecurityFlowError('请输入有效金额');
  if (Math.abs(amount) > 1_000_000) throw new SecurityFlowError('请输入有效金额');

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, username: true, balance: true },
  });
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);

  // Money is stored as a float, so round away the binary noise a plain
  // `balance + amount` would leave behind (0.1 + 0.2 !== 0.3).
  const balance = Math.round((user.balance + amount) * 100) / 100;
  if (balance < 0) throw new SecurityFlowError('余额不能为负数');

  await prisma.user.update({ where: { id: userId }, data: { balance } });
  await recordSecurityEvent({
    userId,
    actorId,
    actorKind: 'admin',
    action: 'balance_adjust',
    reason: String(input.remark ?? '').trim().slice(0, 500) || null,
    detail: `amount=${amount};from=${user.balance};to=${balance}`,
    ip: request ? clientIp(request) : null,
    userAgent: request ? request.headers.get('user-agent') : null,
  });

  return { balance };
}

/** Upstream's `admin_role` levels, mapped onto our `role` + `adminRole` pair. */
export type AdminRoleLevel = 'super' | 'media' | null;

export function describeAdminRole(user: { role: string; adminRole?: string | null }): AdminRoleLevel {
  if (user.role !== 'admin') return null;
  return user.adminRole === 'media' ? 'media' : 'super';
}

/**
 * Grant the media-administrator level from the edit tab's checkbox
 * (「授予媒体管理员权限」). A media admin keeps `role: 'admin'` so the existing
 * guards keep working, but `adminRole: 'media'` narrows the reachable screens
 * to content management.
 */
export async function grantMediaAdminRole(input: {
  actorId: number;
  userId: number;
  request?: Request;
}): Promise<{ admin_role: 'media' }> {
  const { actorId, userId, request } = input;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, username: true, role: true, adminRole: true },
  });
  if (!user) throw new SecurityFlowError('用户不存在', undefined, 404);
  if (user.id === actorId) throw new SecurityFlowError('不能修改自己的管理员角色');
  if (user.role === 'admin' && user.adminRole === 'media') {
    throw new SecurityFlowError('该用户已经是媒体管理员');
  }

  await prisma.user.update({ where: { id: userId }, data: { role: 'admin', adminRole: 'media' } });
  await recordSecurityEvent({
    userId,
    actorId,
    actorKind: 'admin',
    action: 'admin_role_grant',
    reason: null,
    detail: `username=${user.username};admin_role=media`,
    ip: request ? clientIp(request) : null,
    userAgent: request ? request.headers.get('user-agent') : null,
  });
  return { admin_role: 'media' };
}
