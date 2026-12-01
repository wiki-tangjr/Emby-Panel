import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { isSmtpConfigured, readSmtpConfig } from '@/lib/mail';
import { runEmailAlertSweep, EMAIL_EXPIRY_REMINDER_DAYS, EMAIL_TRAFFIC_LOW_RATIO } from '@/lib/email-alerts';

/**
 * 「立即扫描」邮件提醒，对应 Telegram 那边的 /api/admin/test-telegram?action=sweep。
 *
 * 存在的理由与那个端点完全相同：自动提醒是小时级定时器（lib/email-alerts.ts），
 * 运营者刚打开「邮件提醒功能」开关、或刚配好 SMTP，不该等到下个整点才知道通不通。
 * 没有它，`enable_email_alerts` 在自动化验证里也覆盖不到。
 *
 * 响应里回传 `enabled` 与 `smtpConfigured`：这两个都是「为什么一封都没发」的
 * 常见答案（开关关着 / 没配 relay），让调用方能直接看出原因，而不是只看到全 0 计数。
 */

export async function POST() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    // 手动杠杆要把操作人记进审计日志（定时器那条路径 sentBy 为 null = 系统自动）。
    const [result, config] = await Promise.all([
      runEmailAlertSweep(Number(auth.actor.id)),
      readSmtpConfig(),
    ]);
    return NextResponse.json({
      success: true,
      ...result,
      smtpConfigured: isSmtpConfigured(config),
      window: {
        expiryDays: EMAIL_EXPIRY_REMINDER_DAYS,
        trafficLowRatio: EMAIL_TRAFFIC_LOW_RATIO,
      },
    });
  } catch (error) {
    console.error('Email alert sweep failed:', error);
    return NextResponse.json({ error: '邮件提醒扫描失败' }, { status: 500 });
  }
}
