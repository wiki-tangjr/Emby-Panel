import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { BotNotConfiguredError, callTelegram } from '@/lib/telegram';

/**
 * Point the bot at our inbound endpoint (or drop it again).
 *
 * Goes through `lib/telegram` so the operator's proxy base URL applies here too,
 * and registers the shared secret that `/api/telegram/webhook` verifies on every
 * inbound update - without it anyone who knows the URL could forge a bind.
 */

async function getSetting(key: string) {
  const row = await prisma.systemSetting.findUnique({ where: { key } });
  return (row?.value ?? '').trim();
}

export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const body = await request.json().catch(() => ({}));
    const token = String(body.token || (await getSetting('tg_bot_token'))).trim();
    const siteUrl = String(body.siteUrl || (await getSetting('site_url'))).trim().replace(/\/$/, '');
    const webhookUrl = String(body.webhookUrl || (siteUrl ? `${siteUrl}/api/telegram/webhook` : '')).trim();
    const secret = String(body.secretToken ?? (await getSetting('tg_webhook_secret'))).trim();

    if (!token) {
      return NextResponse.json({ error: '请先配置 Telegram Bot Token' }, { status: 400 });
    }
    if (!webhookUrl || !/^https:\/\//i.test(webhookUrl)) {
      return NextResponse.json({ error: '请先配置 HTTPS 站点地址，Webhook 必须使用 HTTPS' }, { status: 400 });
    }
    if (secret && !/^[A-Za-z0-9_-]{1,64}$/.test(secret)) {
      return NextResponse.json({ error: 'Webhook 密钥只能是 1-64 位字母、数字、下划线或连字符' }, { status: 400 });
    }

    await callTelegram('setWebhook', {
      url: webhookUrl,
      drop_pending_updates: true,
      ...(secret ? { secret_token: secret } : {}),
    });

    await prisma.systemSetting.upsert({
      where: { key: 'tg_webhook_url' },
      update: { value: webhookUrl },
      create: { key: 'tg_webhook_url', value: webhookUrl, isPublic: false },
    });
    if (secret) {
      await prisma.systemSetting.upsert({
        where: { key: 'tg_webhook_secret' },
        update: { value: secret },
        create: { key: 'tg_webhook_secret', value: secret, isPublic: false },
      });
    }

    return NextResponse.json({ success: true, webhookUrl, secret: Boolean(secret) });
  } catch (error: unknown) {
    console.error('Set Telegram webhook failed:', error);
    return NextResponse.json(
      { error: error instanceof BotNotConfiguredError ? '请先配置 Telegram Bot Token' : 'Webhook 设置失败' },
      { status: 400 },
    );
  }
}

export async function DELETE() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    await callTelegram('deleteWebhook');
    await prisma.systemSetting.deleteMany({ where: { key: 'tg_webhook_url' } });
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error('Delete Telegram webhook failed:', error);
    return NextResponse.json(
      { error: error instanceof BotNotConfiguredError ? '请先配置 Telegram Bot Token' : 'Webhook 移除失败' },
      { status: 400 },
    );
  }
}
