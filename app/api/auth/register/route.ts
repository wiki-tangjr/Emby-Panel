import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { encryptCredential } from '@/lib/credential-vault';
import bcrypt from 'bcryptjs';
import { signSessionToken } from '@/lib/auth';
import { clientIp, createSession, describeDevice, newSessionId } from '@/lib/sessions';
import { cookies } from 'next/headers';

import { generateInviteCode } from '@/lib/invite';
import { validateLocalPassword } from '@/lib/password-policy';
import {
  checkRegisterThrottle,
  readRegisterThrottleSettings,
  recordRegistration,
} from '@/lib/auth-throttle';
import { checkEmailPolicy, EMAIL_FORMAT } from '@/lib/email-policy';
import { notifyAdminEvent } from '@/lib/telegram-notify';

function shouldUseSecureCookie(req: Request) {
  const { protocol, hostname } = new URL(req.url);
  const forwardedProto = req.headers.get('x-forwarded-proto');
  const isLocalhost =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  return process.env.NODE_ENV === 'production' && !isLocalhost && (protocol === 'https:' || forwardedProto === 'https');
}

/**
 * 注册 API 路由
 * 处理用户注册请求，创建新用户并分发 JWT Token
 */
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { username, password, inviteCode, code } = body;

    // 后台「IP注册限制」：在读取任何输入之前先判断，避免同一网段的批量脚本把
    // 邮箱验证码消耗掉之后才被拒绝。
    const registerThrottle = await readRegisterThrottleSettings();
    const throttled = await checkRegisterThrottle(req, registerThrottle);
    if (throttled.locked) {
      return NextResponse.json({ error: throttled.message }, { status: 429 });
    }

    const settingsList = await prisma.systemSetting.findMany({
      where: {
        key: {
          in: [
            'stop_registration',
            'register_invite_required',
            'enable_force_invite',
            'email_verification_required',
            'trial_plan_id',
            'trial_duration',
          ],
        },
      },
    });
    const settings = settingsList.reduce((acc, item) => {
      acc[item.key] = item.value;
      return acc;
    }, {} as Record<string, string>);

    if (settings.stop_registration === 'true') {
      return NextResponse.json({ error: '当前已停止新用户注册' }, { status: 403 });
    }

    // 验证必填字段
    const emailVerificationRequired = settings.email_verification_required !== 'false';
    // Email is optional when verification is disabled, but an explicitly
    // supplied email still follows the uniqueness, format, and policy rules.
    // This preserves the API's legacy email-registration path while allowing
    // the upstream form to omit the field entirely in the disabled branch.
    const email = body.email ? String(body.email).trim().toLowerCase() : null;
    if (!username || !password || (emailVerificationRequired && (!email || !code))) {
      return NextResponse.json({ error: '请填写所有必填项' }, { status: 400 });
    }

    if (email && !EMAIL_FORMAT.test(email)) {
      return NextResponse.json({ error: '邮箱格式不正确' }, { status: 400 });
    }

    // 验证用户名长度
    if (username.length < 3 || username.length > 16) {
      return NextResponse.json({ error: '用户名长度必须在 3-16 个字符之间' }, { status: 400 });
    }

    // 验证密码长度：与上游一致，按 UTF-8 字节计（8-64）
    const passwordError = validateLocalPassword(password);
    if (passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }

    // 检查用户名是否已存在 (本地数据库)
    const existingUser = await prisma.user.findUnique({
      where: { username },
    });

    if (existingUser) {
      return NextResponse.json({ error: '用户名已被使用' }, { status: 400 });
    }

    // 检查邮箱是否已存在
    const existingEmail = email
      ? await prisma.user.findUnique({ where: { email } })
      : null;

    if (existingEmail) {
      return NextResponse.json({ error: '邮箱已被注册' }, { status: 400 });
    }

    // 后台「Gmail多别名限制」与「邮箱后缀白名单」（lib/email-policy.ts）。
    // 位置是刻意的：晚于上面两条唯一性检查，好让"精确重复邮箱"继续返回它自己那条
    // 更准确的文案（别名规则会把同一个地址也算作"被占用"）；又必须早于验证码校验，
    // 否则被名单挡掉的邮箱会先白消耗掉一张验证码。
    const emailPolicyError = email ? await checkEmailPolicy(email) : null;
    if (emailPolicyError) {
      return NextResponse.json({ error: emailPolicyError }, { status: 400 });
    }

    // 验证邮箱验证码
    if (emailVerificationRequired && email) {
      const verificationCode = await prisma.verificationCode.findFirst({
        where: {
          email,
          code,
          expiresAt: { gt: new Date() }, // 检查是否过期
        },
      });

      if (!verificationCode) {
        return NextResponse.json({ error: '验证码无效或已过期' }, { status: 400 });
      }

      // 删除验证码
      await prisma.verificationCode.delete({
        where: { id: verificationCode.id },
      });
    }

    // 检查是否开启邀请码必填
    const isInviteRequired = settings.register_invite_required === 'true' || settings.enable_force_invite === 'true';

    if (isInviteRequired && !inviteCode) {
        return NextResponse.json({ error: '邀请码为必填项' }, { status: 400 });
    }

    // Upstream validates `invite_code` with zod `.length(6)`; every code we mint is
    // 6 characters (lib/invite.ts), so this only rejects pasted/URL-supplied junk.
    if (inviteCode && inviteCode.length !== 6) {
        return NextResponse.json({ error: '邀请码必须是 6 位' }, { status: 400 });
    }

    // 处理邀请码逻辑
    let inviterId = null;
    if (inviteCode) {
        const invite = await prisma.inviteCode.findUnique({ where: { code: inviteCode } });
        if (!invite) {
                return NextResponse.json({ error: '无效的邀请码' }, { status: 400 });
        }
        inviterId = invite.ownerId;
        // 增加邀请码使用次数
        await prisma.inviteCode.update({
            where: { id: invite.id },
            data: { uses: { increment: 1 } }
        });
    }

    // 密码加密 (Bcrypt)
    const hashedPassword = await bcrypt.hash(password, 10);

    // 生成随机邀请码
    const newInviteCode = await generateInviteCode();
    const trialPlanId = Number(settings.trial_plan_id || 0);
    const trialPlan = trialPlanId > 0 ? await prisma.plan.findFirst({ where: { id: trialPlanId, isActive: true } }) : null;
    const trialDuration = Number(settings.trial_duration || 0);
    const trialDays = trialPlan ? Math.max(1, Number.isFinite(trialDuration) && trialDuration > 0 ? trialDuration : trialPlan.duration) : 0;
    const trialExpireDate = trialDays > 0 ? new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000) : undefined;

    // 创建用户
    const user = await prisma.user.create({
      data: {
        username,
        password: hashedPassword,
        plainPassword: encryptCredential(password),
        email,
        inviterId: inviterId,
        ...(trialPlan
          ? {
              planId: trialPlan.id,
              expireDate: trialExpireDate,
              trafficLimit: trialPlan.traffic,
              trafficUsed: 0,
            }
          : {}),
        inviteCodes: {
            create: {
                code: newInviteCode
            }
        }
      },
    });

    await recordRegistration(req, registerThrottle);

    // Operator alert (「新用户注册通知」). Fire-and-forget: a dead bot must never
    // turn a successful registration into a 500.
    const inviterName = inviterId
      ? await prisma.user.findUnique({ where: { id: inviterId }, select: { username: true } })
          .then((row) => row?.username ?? null)
          .catch(() => null)
      : null;
    void notifyAdminEvent({
      kind: 'admin_register',
      userId: user.id,
      username: user.username,
      email,
      ip: clientIp(req),
      inviterName,
    });

    const requestedPlanId = Number(body.planId || 0);
    if (requestedPlanId > 0) {
      const requestedPlan = await prisma.plan.findFirst({
        where: { id: requestedPlanId, isActive: true },
      });

      if (requestedPlan) {
        await prisma.order.create({
          data: {
            userId: user.id,
            amount: requestedPlan.price,
            type: 'plan_interest',
            status: 'pending',
            details: JSON.stringify({
              planId: requestedPlan.id,
              planName: requestedPlan.name,
              source: 'signup',
            }),
          },
        });
      }
    }

    // 生成 JWT Token（有效期 1 周，并随令牌声明，便于撤销会话类接口重签时保留原寿命）
    const maxAge = 60 * 60 * 24 * 7;
    const jti = newSessionId();
    const token = signSessionToken({ id: user.id, username: user.username, role: user.role, maxAge, jti });
    await createSession({
      id: jti,
      userId: user.id,
      credentialType: 'platform',
      deviceName: describeDevice(req.headers.get('user-agent')),
      ip: clientIp(req),
      maxAgeSeconds: maxAge,
    });

    // 设置 Cookie
    const cookieStore = await cookies();
    cookieStore.set('token', token, {
        httpOnly: true, // 防止 XSS 攻击
        secure: shouldUseSecureCookie(req),
        sameSite: 'lax',
        maxAge,
        path: '/',
    });

    return NextResponse.json({ user: { id: user.id, username: user.username, role: user.role } });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: '注册失败，请稍后重试' }, { status: 500 });
  }
}
