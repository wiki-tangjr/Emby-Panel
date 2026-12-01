import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import bcrypt from 'bcryptjs';
import { signSessionToken } from '@/lib/auth';
import { verifyUserTotp } from '@/lib/totp-account';
import { cookies } from 'next/headers';
import { sessionCookieMaxAge, shouldUseSecureCookie } from '@/lib/cookie-policy';
import {
  clientIp,
  createSession,
  DEFAULT_SESSION_LIMIT,
  describeDevice,
  enforceSessionLimit,
  newSessionId,
} from '@/lib/sessions';
import {
  checkLoginThrottle,
  clearLoginThrottle,
  readLoginThrottleSettings,
  recordLoginFailure,
} from '@/lib/auth-throttle';
import { recordSecurityEvent } from '@/lib/webauthn';
import { notifyUserLogin } from '@/lib/telegram-notify';

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const { username, password, rememberMe, totpCode, totp_code } =
      typeof body === 'object' && body !== null ? body : {};

    // A malformed request must read as a bad request, not a server fault:
    // Prisma rejects an empty `where`, which would surface as a 500.
    if (typeof username !== 'string' || !username.trim()
      || typeof password !== 'string' || !password) {
      return NextResponse.json({ error: '用户名或密码错误' }, { status: 400 });
    }

    // Read the console's 密码尝试限制 once and reuse it for both the gate and the
    // counter, so the two cannot disagree within a single request.
    const throttle = await readLoginThrottleSettings();
    const blocked = await checkLoginThrottle(req, username, throttle);
    if (blocked.locked) {
      return NextResponse.json(
        { error: blocked.message, retryAfterMinutes: blocked.retryAfterMinutes },
        { status: 429, headers: { 'Retry-After': String(blocked.retryAfterMinutes * 60) } },
      );
    }

    const user = await prisma.user.findUnique({
      where: { username },
      include: { plan: { select: { loginDeviceLimit: true } } },
    });

    if (!user || !(await bcrypt.compare(password, user.password))) {
      const failure = await recordLoginFailure(req, username, throttle);
      if (failure.lockedNow && user) {
        // The lock itself is the news an operator wants in the audit trail; the
        // ordinary wrong-password attempts stay unlogged so a bot cannot fill it.
        // SecurityEvent keys on a user id, so an unknown username has nowhere to
        // land and simply is not logged.
        await recordSecurityEvent({
          userId: user.id,
          action: 'login_lockout',
          status: 'failed',
          detail: `lockout=${failure.retryAfterMinutes}min;subject=account`,
          ip: clientIp(req),
          userAgent: req.headers.get('user-agent'),
        });
      }
      return NextResponse.json({ error: '用户名或密码错误' }, { status: 401 });
    }

    if (user.isDisabled) {
      return NextResponse.json({ error: '账号已被停用，请联系代理商或客服' }, { status: 403 });
    }

    // Upstream gates login on the authenticator once it is enabled; the code is
    // optional in the form, so only challenge accounts that actually bound one.
    if (user.totpEnabledAt) {
      const code = String(totpCode ?? totp_code ?? '').replace(/\s+/g, '');
      if (!code) {
        return NextResponse.json({ error: '请输入 6 位动态验证码' }, { status: 400 });
      }
      if (!(await verifyUserTotp(user.id, code))) {
        // A wrong TOTP code is a wrong credential too: counting it keeps the
        // second factor from becoming the cheaper target once passwords are limited.
        await recordLoginFailure(req, username, throttle);
        return NextResponse.json({ error: '动态验证码不正确' }, { status: 401 });
      }
    }

    // Proven credentials clear the counters: a user who mistyped twice in the
    // morning must not arrive at the limit that evening.
    await clearLoginThrottle(req, username, throttle.enabled);

    // The lifetime rides inside the token so a later re-issue can keep the same
    // lifetime; the browser never echoes cookie attributes back. `jti` names the
    // Session row that makes this token revocable from the security page.
    const maxAge = sessionCookieMaxAge(rememberMe);
    const jti = newSessionId();
    const token = signSessionToken({ id: user.id, username: user.username, role: user.role, maxAge, jti });

    // Register the credential before enforcing the cap, then evict the oldest
    // unlocked sessions so the plan's device limit holds without refusing a login.
    await createSession({
      id: jti,
      userId: user.id,
      credentialType: 'platform',
      deviceName: describeDevice(req.headers.get('user-agent')),
      ip: clientIp(req),
      maxAgeSeconds: maxAge,
    });
    const planLimit = user.plan?.loginDeviceLimit ?? DEFAULT_SESSION_LIMIT;
    await enforceSessionLimit(user.id, planLimit > 0 ? planLimit : DEFAULT_SESSION_LIMIT, jti);

    // Member alert (「异地登录提醒」); excluded `jti` is the row just created.
    void notifyUserLogin({
      userId: user.id,
      username: user.username,
      ip: clientIp(req),
      deviceName: describeDevice(req.headers.get('user-agent')),
      excludeSessionId: jti,
    });

    const cookieStore = await cookies();
    cookieStore.set('token', token, {
        httpOnly: true,
        secure: shouldUseSecureCookie(req),
        sameSite: 'lax',
        maxAge: maxAge,
        path: '/',
    });

    return NextResponse.json({ user: { id: user.id, username: user.username, role: user.role } });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: '登录服务暂时不可用，请稍后重试' }, { status: 500 });
  }
}
