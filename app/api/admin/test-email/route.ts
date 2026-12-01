import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { sendEmail } from '@/lib/mail';

export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const body = await request.json();
    const email = String(body.email || '').trim().toLowerCase();

    if (!email) {
      return NextResponse.json({ error: '请输入收件人邮箱' }, { status: 400 });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return NextResponse.json({ error: '邮箱格式不正确' }, { status: 400 });
    }

    await sendEmail(
      email,
      '视屿影业测试邮件',
      '<p>这是一封来自视屿影业后台的测试邮件。</p><p>如果你收到这封邮件，说明 SMTP 配置已经生效。</p>'
    );

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Test email failed:', error);
    return NextResponse.json({ error: '测试邮件发送失败' }, { status: 500 });
  }
}
