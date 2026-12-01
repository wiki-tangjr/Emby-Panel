import crypto from 'node:crypto';

import { prisma } from '@/lib/prisma';
import { maskTelegramId } from '@/lib/notify';
import { PublicError, safeErrorDetail } from '@/lib/safe-error';
import { safeTelegramBotUsername } from '@/lib/safe-link';
import { buildBotMenu, getBotMenuState, handleBotCommand, handleBotConversation } from '@/lib/telegram-bot';
import {
  BOT_NOT_CONFIGURED_ERROR,
  BotNotConfiguredError,
  getTelegramConfig,
  sendTelegramMessage,
  type TelegramReplyMarkup,
} from '@/lib/telegram';

export { BOT_NOT_CONFIGURED_ERROR, BotNotConfiguredError, sendTelegramMessage };

/**
 * Telegram recovery-channel plumbing, mirroring upstream's
 * `POST /users/me/tg/bind-link` + `https://t.me/<bot>?start=bind<token>` handoff.
 *
 * The web wizard proves identity and the recovery email first, then a one-time
 * token is issued. The user taps the deep link, Telegram delivers `/start
 * bind<token>` to our webhook together with the chat id, and only then does the
 * account learn which chat it may send security codes to. The plaintext token is
 * returned exactly once; the database keeps only its SHA-256 digest, so neither a
 * leaked row nor a leaked webhook can be replayed into a binding.
 */

/** Matches the flow TTL: a stale wizard should not leave a usable deep link. */
export const BIND_TOKEN_TTL_MS = 10 * 60 * 1000;

export const BIND_TOKEN_INVALID_ERROR = '绑定链接无效或已失效，请回到网站重新生成';
export const TELEGRAM_TAKEN_ERROR = '该 Telegram 已绑定其他账号';

/** Explicit user-facing failures raised while issuing or consuming a bind link. */
export class TelegramBindError extends PublicError {}

/** 24 random bytes, base64url: safe inside Telegram's `start` payload alphabet. */
export function generateBindToken() {
  return crypto.randomBytes(24).toString('base64url');
}

export function hashBindToken(token: string) {
  return crypto.createHash('sha256').update(`tg-bind:${token}`).digest('hex');
}

export function bindDeepLink(botUsername: string, token: string) {
  return `https://t.me/${botUsername}?start=bind${token}`;
}

export type IssuedBindLink = {
  token: string;
  bind_url: string;
  bot_username: string;
  expires_at: string;
};

/**
 * Issue (replacing any pending one) the deep link for an already-verified user.
 * Callers must gate this behind the security flow; this function only checks
 * that the bot is configured and the account is not bound already.
 */
export async function issueBindToken(userId: number): Promise<IssuedBindLink> {
  const [config, user] = await Promise.all([
    getTelegramConfig(),
    prisma.user.findUnique({ where: { id: userId }, select: { id: true, telegramId: true } }),
  ]);
  if (!user) throw new TelegramBindError('用户不存在', 404);
  const botUsername = safeTelegramBotUsername(config.botUsername);
  if (!botUsername) throw new BotNotConfiguredError();
  if (user.telegramId) throw new TelegramBindError('Telegram 已绑定，请先解绑后再重新添加');

  await prisma.telegramBindToken.deleteMany({
    where: { OR: [{ userId }, { expiresAt: { lt: new Date() } }] },
  });

  const token = generateBindToken();
  const expiresAt = new Date(Date.now() + BIND_TOKEN_TTL_MS);
  await prisma.telegramBindToken.create({
    data: { id: crypto.randomUUID(), userId, tokenHash: hashBindToken(token), expiresAt },
  });

  return {
    token,
    bind_url: bindDeepLink(botUsername, token),
    bot_username: botUsername,
    expires_at: expiresAt.toISOString(),
  };
}

export type BindResult = {
  userId: number;
  username: string;
  chatId: string;
  /** True when this chat was already bound to the same account. */
  alreadyBound: boolean;
};

/**
 * Resolve a deep-link token onto a Telegram chat id and bind the account.
 * Single-use and time-boxed; the row is consumed even on a conflict so the same
 * link can never be retried against another account.
 */
export async function consumeBindToken(rawToken: string, chatId: string | number): Promise<BindResult> {
  const token = String(rawToken || '').trim();
  if (!token) throw new TelegramBindError(BIND_TOKEN_INVALID_ERROR);
  const chat = String(chatId ?? '').trim();
  if (!/^-?\d+$/.test(chat)) throw new TelegramBindError(BIND_TOKEN_INVALID_ERROR);

  const row = await prisma.telegramBindToken.findUnique({ where: { tokenHash: hashBindToken(token) } });
  if (!row || row.consumedAt || row.expiresAt.getTime() < Date.now()) {
    if (row && !row.consumedAt) {
      await prisma.telegramBindToken.delete({ where: { id: row.id } }).catch(() => undefined);
    }
    throw new TelegramBindError(BIND_TOKEN_INVALID_ERROR);
  }

  const user = await prisma.user.findUnique({
    where: { id: row.userId },
    select: { id: true, username: true, telegramId: true },
  });
  if (!user) {
    await prisma.telegramBindToken.delete({ where: { id: row.id } }).catch(() => undefined);
    throw new TelegramBindError(BIND_TOKEN_INVALID_ERROR);
  }

  if (user.telegramId) {
    await prisma.telegramBindToken.update({ where: { id: row.id }, data: { consumedAt: new Date(), chatId: chat } });
    if (user.telegramId === chat) {
      return { userId: user.id, username: user.username, chatId: chat, alreadyBound: true };
    }
    throw new TelegramBindError('该账号已绑定其他 Telegram，请先在网站上解绑');
  }

  const taken = await prisma.user.findFirst({ where: { telegramId: chat, NOT: { id: user.id } }, select: { id: true } });
  await prisma.telegramBindToken.update({ where: { id: row.id }, data: { consumedAt: new Date(), chatId: chat } });
  if (taken) throw new TelegramBindError(TELEGRAM_TAKEN_ERROR);

  await prisma.user.update({ where: { id: user.id }, data: { telegramId: chat } });
  return { userId: user.id, username: user.username, chatId: chat, alreadyBound: false };
}

/** Drop the recovery channel. The chat id is removed, never reused. */
export async function unbindTelegram(userId: number): Promise<{ unbound: boolean }> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, telegramId: true } });
  if (!user) throw new TelegramBindError('用户不存在', 404);
  if (!user.telegramId) return { unbound: false };

  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { telegramId: null } }),
    prisma.telegramBindToken.deleteMany({ where: { userId } }),
  ]);
  return { unbound: true };
}

export type BotReply = { chatId: string; text: string; replyMarkup?: TelegramReplyMarkup } | null;

function withMarkup(chatId: string, text: string, replyMarkup?: TelegramReplyMarkup): BotReply {
  return replyMarkup ? { chatId, text, replyMarkup } : { chatId, text };
}

/**
 * Handle one inbound Bot API update and produce the reply.
 *
 * Order matters: a `bind<token>` deep link and `/unbind` are account operations
 * and win over the configurable commands, then `/info` `/invite` `/website`
 * (see `lib/telegram-bot.ts`), then generic guidance. Only the deep link
 * mutates state - everything else is informational, so a bot that also serves
 * other webhooks can share this route. Unbinding stays on the website because
 * it needs the full security flow.
 */
export async function handleBotUpdate(update: unknown): Promise<BotReply> {
  const updateRecord = update && typeof update === 'object'
    ? update as Record<string, unknown>
    : {};
  const message = (updateRecord.message ?? updateRecord.channel_post ?? null) as {
    chat?: { id?: unknown };
    text?: unknown;
  } | null;
  const chatId = message?.chat?.id;
  if (chatId == null) return null;

  const config = await getTelegramConfig();
  const text = String(message?.text ?? '').trim();
  const chat = String(chatId);

  const bindMatch = text.match(/^\/start(?:@\w+)?\s+bind([A-Za-z0-9_-]{8,64})$/i);
  // A `bind` deep link with a malformed payload still means the user came from a
  // generated link, so answer with the invalid-link error instead of guidance.
  const malformedBind = !bindMatch && /^\/start(?:@\w+)?\s+bind/i.test(text);
  if (malformedBind) {
    return { chatId: chat, text: BIND_TOKEN_INVALID_ERROR };
  }

  if (bindMatch) {
    try {
      const result = await consumeBindToken(bindMatch[1], chat);
      if (result.alreadyBound) {
        return { chatId: chat, text: `你的 Telegram 已经绑定账号 ${result.username}，无需重复绑定。` };
      }
      return {
        chatId: chat,
        text:
          `绑定成功，账号 ${result.username} 已关联此 Telegram。\n` +
          `今后可以用它接收安全验证码和订阅提醒。\n\n` +
          `返回网站刷新页面即可看到绑定状态。`,
      };
    } catch (error) {
      return { chatId: chat, text: safeErrorDetail(error, BIND_TOKEN_INVALID_ERROR) };
    }
  }

  if (/^\/(?:unbind|解绑)(?:@\w+)?$/i.test(text)) {
    return {
      chatId: chat,
      text: '解绑需要在网站上完成：账户安全 → Telegram → 解绑，依次验证当前身份和恢复邮箱。',
    };
  }

  // A pending registration/request flow consumes the next plain text message
  // before command fallback. It is short-lived and scoped to this chat id.
  const conversation = await handleBotConversation(chat, text);
  if (conversation) return withMarkup(chat, conversation.text, conversation.replyMarkup);

  // 命令（含中文菜单按钮回发的文本）优先于兜底引导。
  const command = await handleBotCommand(chat, text);
  if (command) return withMarkup(chat, command.text, command.replyMarkup);

  const [bound, menu] = await Promise.all([
    prisma.user.findFirst({ where: { telegramId: chat }, select: { username: true } }),
    // Telegram 收到新键盘会替换旧的，所以每条引导都带上菜单：全关时为 null，
    // 此时不发键盘，避免把用户屏幕上已停用的按钮留在原地。
    getBotMenuState().then(buildBotMenu),
  ]);
  return withMarkup(
    chat,
    bound
      ? `已绑定账号 ${bound.username}。如需更换，请先在网站上解绑后重新添加。\n发送 /menu 可以打开功能菜单。`
      : `你好，这里是 ${config.siteName}。\n请先在网站的「账户安全 → Telegram → 添加」中生成绑定链接，再回到这里点击链接完成绑定。`,
    menu ?? undefined,
  );
}

/** Log a bot-delivered security code so support can audit delivery. */
export async function logTelegramCode(userId: number, chatId: string, subject: string, body: string, status: string, message?: string) {
  await prisma.notifyLog.create({
    data: {
      userId,
      template: 'security_code',
      channel: 'telegram',
      target: maskTelegramId(chatId),
      subject,
      content: body,
      status,
      message: message ?? null,
    },
  });
}
