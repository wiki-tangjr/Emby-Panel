import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import bcrypt from 'bcryptjs';
import { validateLocalPassword } from '@/lib/password-policy';
import { consumeEmailBindCode } from '@/lib/email-bind-captcha';

export async function PUT(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    // `telegramId` is deliberately not accepted here: binding a recovery channel
    // must go through the security flow + bot deep link, otherwise a stolen
    // cookie could attach an attacker's chat and use it to reset the password.
    const { username, oldPassword, newPassword, email, telegramId, code } = body;
    const userId = (session as any).id;

    const updateData: any = {};

    // 1. Fetch current user and account metadata
    const currentUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!currentUser) {
         return NextResponse.json({ error: '用户不存在' }, { status: 404 });
    }

    // Validate and prepare update data
    if (username) {
        // Check if username already exists (if changed)
        const existingUser = await prisma.user.findFirst({
            where: { 
                username: username,
                NOT: { id: userId }
            }
        });
        if (existingUser) {
            return NextResponse.json({ error: '用户名已被使用' }, { status: 400 });
        }
        
        // Note: Changing the remote username is generally not supported or risky.
        // We will only update local username for now. 
        // If sync is required, we might need to recreate the remote user, which is complex.
        updateData.username = username;
    }

    if (newPassword) {
        if (!oldPassword) {
            return NextResponse.json({ error: '请提供旧密码以进行验证' }, { status: 400 });
        }

        if (!currentUser.password) {
             return NextResponse.json({ error: '用户密码未设置' }, { status: 404 });
        }

        const isValid = await bcrypt.compare(oldPassword, currentUser.password);
        if (!isValid) {
            return NextResponse.json({ error: '旧密码错误，请重新输入' }, { status: 400 });
        }

        const byteError = validateLocalPassword(newPassword, { label: 'new' });
        if (byteError) {
             return NextResponse.json({ error: byteError }, { status: 400 });
        }
        
        const isSame = await bcrypt.compare(newPassword, currentUser.password);
        if (isSame) {
             return NextResponse.json({ error: '新密码不能与旧密码相同' }, { status: 400 });
        }

        const hashedPassword = await bcrypt.hash(newPassword, 10);
        updateData.password = hashedPassword;
    }

    if (email !== undefined) {
        if (email === '') {
            updateData.email = null; // Allow clearing email
        } else {
             // 归一化口径与注册路由一致（`body.email.trim().toLowerCase()`）：
             // 邮箱是恢复渠道的唯一性键，大小写不统一会让 `Foo@bar.com` 与
             // `foo@bar.com` 各占一行；发码路由也是先小写再存，不归一化的话
             // 「邮箱验证码」开关打开时混合大小写的地址会永远匹配不到那张码。
            const normalizedEmail = String(email).trim().toLowerCase();
             // Basic email regex
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(normalizedEmail)) {
                 return NextResponse.json({ error: '邮箱格式不正确' }, { status: 400 });
            }
             // Check uniqueness
            const existingEmail = await prisma.user.findFirst({
                where: { 
                    email: normalizedEmail,
                    NOT: { id: userId }
                }
            });
            if (existingEmail) {
                return NextResponse.json({ error: '该邮箱已被其他账号使用' }, { status: 400 });
            }

            // 后台「邮箱验证码」(enable_email_captcha) 打开时，这条自助写入必须
            // 带上一张发给**该新地址**的验证码（由 POST /api/auth/send-code 在登录
            // 态下发）。码在这里一次性消费：失败计数防爆破，成功即删码，见
            // lib/email-bind-captcha.ts。开关关闭时本调用直接放行，行为与接线前一致。
            //
            // 地址没变时不校验：开关的承诺是"绑定邮箱时验证"，而整份资料表单（只
            // 改用户名/密码）通常会把当前邮箱一并回显提交，对未变化的地址索要验证码
            // 会把这条正常路径打死。唯一性检查已经排除"改成别人的地址"，所以剩下的
            // 只有"原样提交自己已验证过的地址"。
            const emailChanged = (currentUser.email ?? '') !== normalizedEmail;
            const captcha = emailChanged
              ? await consumeEmailBindCode(userId, normalizedEmail, code)
              : ({ ok: true } as const);
            if (!captcha.ok) {
                return NextResponse.json(
                    {
                        error: captcha.error,
                        ...(captcha.retryAfterMinutes ? { retry_after_minutes: captcha.retryAfterMinutes } : {}),
                    },
                    { status: captcha.status },
                );
            }

            updateData.email = normalizedEmail;
        }
    }

    if (telegramId !== undefined) {
        return NextResponse.json(
            { error: 'Telegram 绑定请在「账户安全」中通过验证流程完成' },
            { status: 400 },
        );
    }

    if (Object.keys(updateData).length === 0) {
        return NextResponse.json({ message: '没有需要保存的变更' });
    }

    const updatedUser = await prisma.user.update({
        where: { id: userId },
        data: updateData,
        select: { id: true, username: true, email: true, telegramId: true }
    });

    return NextResponse.json({ user: updatedUser, message: '账号资料已更新' });

  } catch (error) {
    console.error('Profile update error:', error);
    return NextResponse.json({ error: '资料更新失败，请稍后重试' }, { status: 500 });
  }
}
