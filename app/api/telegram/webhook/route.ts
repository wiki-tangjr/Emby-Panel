import crypto from 'node:crypto';

import { NextResponse } from 'next/server';

import { getTelegramConfig, sendTelegramMessage } from '@/lib/telegram';
import { handleBotUpdate } from '@/lib/telegram-bind';

/** Telegram delivers updates by POST; the response body is ignored by them. */
export const dynamic = 'force-dynamic';

/**
 * Inbound Bot API webhook, the endpoint `setWebhook` points at.
 *
 * Public by necessity - Telegram cannot carry our session - so the only
 * authentication is the shared secret configured in the admin panel and echoed
 * back in `X-Telegram-Bot-Api-Secret-Token`. When no secret is configured the
 * endpoint still refuses anything that is not a well-formed update, and the only
 * state change it can make is redeeming a single-use, time-boxed bind token
 * that the account holder generated from a fully verified security flow.
 *
 * Every path answers `200`: returning an error makes Telegram retry, and a
 * malformed or forged update must never be replayed.
 */
export async function POST(request: Request) {
  try {
    const config = await getTelegramConfig();
    if (!config.botToken) {
      return NextResponse.json({ ok: false, error: 'bot not configured' }, { status: 200 });
    }
    if (config.webhookSecret) {
      const header = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
      // Fixed-length comparison: a timing leak here would let an attacker forge
      // updates and bind arbitrary chats to arbitrary accounts.
      const expected = Buffer.from(config.webhookSecret);
      const actual = Buffer.from(header);
      if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
        console.warn('Telegram webhook rejected: bad secret token');
        return NextResponse.json({ ok: false, error: 'forbidden' }, { status: 200 });
      }
    }

    const update = await request.json().catch(() => null);
    if (!update || typeof update !== 'object') {
      return NextResponse.json({ ok: false, error: 'bad update' }, { status: 200 });
    }

    const reply = await handleBotUpdate(update);
    if (reply) {
      await sendTelegramMessage(reply.chatId, reply.text, reply.replyMarkup).catch((error) => {
        // The binding itself already committed; only the confirmation failed.
        console.error('Telegram webhook reply failed:', error);
      });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Telegram webhook failed:', error);
    return NextResponse.json({ ok: false }, { status: 200 });
  }
}

/** Health probe used by the admin panel's webhook card. */
export async function GET() {
  const config = await getTelegramConfig();
  return NextResponse.json({
    ok: true,
    configured: Boolean(config.botToken),
    secret: Boolean(config.webhookSecret),
  });
}
