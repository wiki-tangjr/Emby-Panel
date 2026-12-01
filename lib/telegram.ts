import { prisma } from '@/lib/prisma';
import { PublicError } from '@/lib/safe-error';

/**
 * Telegram Bot transport and site configuration.
 *
 * Everything that talks to the Bot API goes through here so the operator's
 * proxy setting applies to security codes, subscription reminders and admin
 * notifications alike - `api.telegram.org` is unreachable from most mainland
 * deployments, and a panel without a working transport silently loses its
 * second recovery channel.
 */

export const TELEGRAM_API_DEFAULT = 'https://api.telegram.org';
export const BOT_NOT_CONFIGURED_ERROR = 'Telegram 机器人尚未配置，请联系管理员';

/** A configuration failure that is safe to translate into setup guidance. */
export class BotNotConfiguredError extends PublicError {
  constructor() {
    super(BOT_NOT_CONFIGURED_ERROR, 503);
  }
}

export type TelegramConfig = {
  botToken: string;
  /** `@BotFather` username without the leading `@`; used to build deep links. */
  botUsername: string;
  siteName: string;
  siteUrl: string;
  /** Webhook shared secret, verified on every inbound update when configured. */
  webhookSecret: string;
  /** Bot API base URL; an operator-supplied proxy when the default is blocked. */
  apiBase: string;
};

async function getSettings(keys: string[]) {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  return Object.fromEntries(rows.map((row) => [row.key, (row.value ?? '').trim()])) as Record<string, string>;
}

export async function getTelegramConfig(): Promise<TelegramConfig> {
  const settings = await getSettings([
    'tg_bot_token',
    'tg_bot_username',
    'tg_webhook_secret',
    'tg_api_base',
    'site_name',
    'site_title',
    'site_url',
  ]);
  const apiBase = (settings.tg_api_base || process.env.TELEGRAM_API_BASE || TELEGRAM_API_DEFAULT)
    .trim()
    .replace(/\/+$/, '');
  return {
    botToken: settings.tg_bot_token || '',
    botUsername: String(settings.tg_bot_username || '').replace(/^@/, '').trim(),
    siteName: settings.site_name || settings.site_title || '视屿影业',
    siteUrl: settings.site_url || '',
    webhookSecret: settings.tg_webhook_secret || '',
    apiBase: apiBase || TELEGRAM_API_DEFAULT,
  };
}

export type TelegramCall = Record<string, unknown>;

export type TelegramMessageOptions = {
  /** Forum topic/thread identifier for group broadcasts. */
  messageThreadId?: number;
  /** Keep high-volume release notices from notifying every subscriber. */
  disableNotification?: boolean;
  /** Optional Bot API parse mode; plain text is the default for operator templates. */
  parseMode?: 'HTML' | 'MarkdownV2';
};

function messageOptions(options?: TelegramMessageOptions) {
  return {
    ...(options?.messageThreadId !== undefined ? { message_thread_id: options.messageThreadId } : {}),
    ...(options?.disableNotification !== undefined ? { disable_notification: options.disableNotification } : {}),
    ...(options?.parseMode ? { parse_mode: options.parseMode } : {}),
  };
}

/** One Bot API call. Transport failures are logged server-side, not returned. */
export async function callTelegram(method: string, payload?: TelegramCall): Promise<any> {
  const config = await getTelegramConfig();
  if (!config.botToken) throw new BotNotConfiguredError();

  const response = await fetch(`${config.apiBase}/bot${config.botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok !== true) {
    throw new Error(`Telegram API request failed (${response.status})`);
  }
  return data.result;
}

/**
 * Send a plain text message to one chat.
 *
 * `replyMarkup` carries an inline/reply keyboard. It is an argument rather than a
 * separate call because the bot menu must ride the *same* `sendMessage` as the
 * text it accompanies - sending the menu as a second message would double the
 * outbound calls and break the "one reply per update" invariant the webhook
 * relies on.
 */
export async function sendTelegramMessage(
  chatId: string,
  text: string,
  replyMarkup?: TelegramReplyMarkup,
  options?: TelegramMessageOptions,
): Promise<void> {
  await callTelegram('sendMessage', {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    ...messageOptions(options),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

/** Send a poster with the same topic/notification controls as a text notice. */
export async function sendTelegramPhoto(
  chatId: string,
  photo: string,
  caption: string,
  options?: TelegramMessageOptions,
): Promise<void> {
  await callTelegram('sendPhoto', {
    chat_id: chatId,
    photo,
    caption,
    ...messageOptions(options),
  });
}

/** A bottom-of-chat keyboard: rows of labelled buttons Telegram keeps visible. */
export type TelegramReplyMarkup = {
  keyboard?: Array<Array<{ text: string }>>;
  resize_keyboard?: boolean;
  inline_keyboard?: Array<Array<{ text: string; url?: string; callback_data?: string }>>;
};
