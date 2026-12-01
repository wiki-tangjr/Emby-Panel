import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { getTelegramConfig, sendTelegramMessage } from '@/lib/telegram';
import { runTelegramUserSweep } from '@/lib/telegram-notify';

/**
 * 「发送测试消息」+「立即扫描」，对应邮件那边的 /api/admin/test-email。
 *
 * 存在的理由是这两个动作原本只能靠小时级定时器触发（见 lib/telegram-notify.ts
 * 的 initTelegramNotifyService）：运营者填完 Bot Token 无法立刻知道通不通，
 * 而「到期提醒 / 流量不足」两个开关改完之后最长要等一小时才能看到效果。没有这个
 * 端点，那两个开关在自动化验证里也覆盖不到。
 */

export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const body = await request.json().catch(() => ({}));
  const action = body?.action === 'sweep' ? 'sweep' : 'test';

  try {
    const config = await getTelegramConfig();
    if (!config.botToken) {
      return NextResponse.json({ error: '请先配置 Telegram Bot Token' }, { status: 400 });
    }

    if (action === 'sweep') {
      const result = await runTelegramUserSweep();
      return NextResponse.json({ success: true, ...result });
    }

    const row = await prisma.systemSetting.findUnique({ where: { key: 'tg_admin_chat_id' } });
    const chatId = (row?.value ?? '').trim();
    if (!chatId) {
      return NextResponse.json({ error: '请先填写管理员 ID (Admin ID)' }, { status: 400 });
    }

    const siteName = config.siteName || '视屿影业';
    await sendTelegramMessage(
      chatId,
      `✅ ${siteName} 测试消息\n机器人配置已生效，可以正常接收系统通知。`,
    );
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error('Telegram test failed:', error);
    return NextResponse.json({ error: 'Telegram 测试失败' }, { status: 400 });
  }
}
