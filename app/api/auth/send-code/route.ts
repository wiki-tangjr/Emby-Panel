import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { sendEmail } from '@/lib/mail';
import { checkEmailPolicy } from '@/lib/email-policy';

export async function POST(req: Request) {
  const session = await getSession();

  const { email } = await req.json();
  if (!email) {
      return NextResponse.json({ error: '请填写邮箱地址' }, { status: 400 });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(normalizedEmail)) {
      return NextResponse.json({ error: '邮箱格式不正确' }, { status: 400 });
  }

  // 后台「Gmail多别名限制」/「邮箱后缀白名单」：注册表单先发码再注册，所以这里
  // 就要拦，否则被名单挡掉的邮箱会先白收一封验证码。只对匿名注册生效 —— 带会话
  // 的调用（已登录用户改绑邮箱）不属于"注册安全"，不该被白名单卡住。
  if (!session) {
      const policyError = await checkEmailPolicy(normalizedEmail);
      if (policyError) {
          return NextResponse.json({ error: policyError }, { status: 400 });
      }
  }

  const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existingUser && (!session || (session as any).id !== existingUser.id)) {
      return NextResponse.json({ error: '该邮箱已被使用' }, { status: 400 });
  }

  // Generate code
  const code = Math.floor(100000 + Math.random() * 900000).toString();
  // Upstream's dialog copy promises "5 分钟后失效"; keep the real TTL honest.
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 mins

  // Save to DB
  await prisma.verificationCode.create({
      data: {
          email: normalizedEmail,
          code,
          expiresAt
      }
  });

  try {
      await sendEmail(
          normalizedEmail,
          '视屿影业邮箱验证码',
          `<p>您的验证码是 <strong>${code}</strong>。</p><p>验证码 5 分钟内有效，如非本人操作请忽略。</p>`
      );
  } catch (e) {
      console.error('Send email failed:', e);
      return NextResponse.json({ error: '邮件发送失败，请检查邮箱服务配置或稍后重试' }, { status: 500 });
  }

  return NextResponse.json({ success: true, message: '验证码已发送' });
}
