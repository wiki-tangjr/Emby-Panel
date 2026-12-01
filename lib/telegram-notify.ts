import { prisma } from '@/lib/prisma';
import { safeSiteUrl } from '@/lib/safe-link';
import { getTelegramConfig, sendTelegramMessage } from '@/lib/telegram';
import { formatTrafficGB, maskEmail, maskTelegramId } from '@/lib/notify';
import { orderAmountSymbol, walletSymbol } from '@/lib/currency';

/**
 * Event-driven Telegram notifications (the 「通知推送设置」 switches).
 *
 * Two hard rules shape this module:
 *
 * 1. **A notification must never break the action that triggered it.** Every
 *    entry point is fire-and-forget with its own `catch`; a dead bot, a blocked
 *    `api.telegram.org` or a missing chat id can lose the message, never the
 *    registration / order / withdrawal.
 * 2. **The admin panel's rendering is the specification.** The `tg_notify_*`
 *    switches render as `settings[k] !== 'false'`, i.e. an *unsaved* key shows
 *    as ON. So ON is the effective default here. This is deliberately the
 *    opposite of the register-security switches (`=== 'true'`, unsaved = OFF) -
 *    matching each group's own UI is what keeps a switch from being a lie. Do
 *    not "unify" them without changing the panel too.
 *
 * Being ON is not sufficient to deliver: with no bot token or no admin chat id
 * there is nowhere to send, so those paths skip silently. That is a
 * configuration gap, not a swallowed error.
 */

export type AdminEventKind = 'admin_register' | 'admin_order' | 'admin_withdraw';
export type UserEventKind = 'user_expiry' | 'user_traffic' | 'user_login';

/** `NotifyLog.template` values written by this module (also the dedup key). */
export const TELEGRAM_EVENT_TEMPLATES: Array<AdminEventKind | UserEventKind> = [
  'admin_register',
  'admin_order',
  'admin_withdraw',
  'user_expiry',
  'user_traffic',
  'user_login',
];

const ADMIN_KEYS: Record<AdminEventKind, string> = {
  admin_register: 'tg_notify_admin_register',
  admin_order: 'tg_notify_admin_order',
  admin_withdraw: 'tg_notify_admin_withdraw',
};

async function getSettings(keys: string[]) {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  return Object.fromEntries(rows.map((row) => [row.key, (row.value ?? '').trim()])) as Record<string, string>;
}

/** Panel renders `!== 'false'`: unset means ON (see the module header). */
function switchOn(settings: Record<string, string>, key: string) {
  return settings[key] !== 'false';
}

function formatDate(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Mask a payout account so an audit line cannot leak a wallet address. */
export function maskAccount(account: string) {
  const value = account.trim();
  if (value.length <= 6) return '***';
  return `${value.slice(0, 3)}***${value.slice(-3)}`;
}

type Delivery = { sent: boolean; skipped: string | null };

/**
 * Deliver one event message and record it in `NotifyLog`.
 *
 * The log row doubles as the audit trail and the de-duplication source, which is
 * why admin events are logged against the *subject* user (the new registrant,
 * the buyer, the requester) rather than dropped: an operator investigating
 * "did we ever notify about order 123" needs it tied to a user.
 */
async function deliver(
  template: AdminEventKind | UserEventKind,
  chatId: string,
  text: string,
  userId: number,
): Promise<Delivery> {
  try {
    await sendTelegramMessage(chatId, text);
    await logEvent(userId, template, chatId, text, 'sent', 'ok');
    return { sent: true, skipped: null };
  } catch (error) {
    console.error(`[TelegramNotify] ${template} delivery failed:`, error);
    const message = 'Telegram 发送失败';
    await logEvent(userId, template, chatId, text, 'failed', message);
    return { sent: false, skipped: message };
  }
}

async function logEvent(
  userId: number,
  template: string,
  chatId: string,
  content: string,
  status: 'sent' | 'failed' | 'skipped',
  message: string,
) {
  try {
    await prisma.notifyLog.create({
      data: {
        userId,
        template,
        channel: 'telegram',
        target: maskTelegramId(chatId),
        subject: null,
        content: content.slice(0, 2000),
        status,
        message,
      },
    });
  } catch {
    // Losing the audit row must not cost the caller its notification result.
  }
}

export type AdminEventPayload =
  | { kind: 'admin_register'; userId: number; username: string; email?: string | null; ip?: string | null; inviterName?: string | null }
  | { kind: 'admin_order'; userId: number; username: string; orderId: number; orderType: string; amount: number; status: string; orderDetails?: string | null }
  | { kind: 'admin_withdraw'; userId: number; username: string; requestId: number; amount: number; method: string; account: string };

const ORDER_TYPE_LABELS: Record<string, string> = {
  plan_purchase: '套餐购买',
  plan_interest: '套餐意向',
  traffic: '流量包',
  recharge: '账户充值',
  redeem: '兑换码',
  team_settlement: '代理商结算',
};

function orderTypeLabel(type: string) {
  return ORDER_TYPE_LABELS[type] || type;
}

/**
 * Notify the operator about a business event. Returns a delivery record purely
 * so tests and callers can assert behaviour; never throws.
 */
export async function notifyAdminEvent(payload: AdminEventPayload): Promise<Delivery> {
  try {
    const key = ADMIN_KEYS[payload.kind];
    const [settings, config] = await Promise.all([
      getSettings([key, 'tg_admin_chat_id', 'tg_bot_token', 'site_name', 'site_title', 'currency_symbol']),
      getTelegramConfig(),
    ]);
    if (!switchOn(settings, key)) return { sent: false, skipped: 'switch_off' };
    if (!config.botToken) return { sent: false, skipped: 'bot_not_configured' };
    const chatId = (settings.tg_admin_chat_id || '').trim();
    if (!chatId) return { sent: false, skipped: 'admin_chat_id_missing' };

    const siteName = settings.site_name || settings.site_title || '视屿影业';
    const now = formatDate(new Date());
    // 后台「货币设置」改了符号，运营者收到的钱包金额也必须跟着改。
    const wallet = walletSymbol(settings);
    let text: string;

    if (payload.kind === 'admin_register') {
      text = [
        `🆕 新用户注册 · ${siteName}`,
        `用户名：${payload.username}`,
        `邮箱：${payload.email ? maskEmail(payload.email) : '未填写'}`,
        payload.inviterName ? `邀请人：${payload.inviterName}` : null,
        payload.ip ? `IP：${payload.ip}` : null,
        `时间：${now}`,
      ].filter(Boolean).join('\n');
    } else if (payload.kind === 'admin_order') {
      text = [
        `💰 新订单 · ${siteName}`,
        `用户：${payload.username}`,
        `类型：${orderTypeLabel(payload.orderType)}`,
        `金额：${orderAmountSymbol({ type: payload.orderType, details: payload.orderDetails }, wallet)}${payload.amount.toFixed(2)}`,
        `状态：${payload.status}`,
        `订单号：#${payload.orderId}`,
        `时间：${now}`,
      ].join('\n');
    } else {
      text = [
        `🏦 提现申请 · ${siteName}`,
        `用户：${payload.username}`,
        `金额：${wallet}${payload.amount.toFixed(2)}`,
        `方式：${payload.method}`,
        `收款账号：${maskAccount(payload.account)}`,
        `单号：#${payload.requestId}`,
        `时间：${now}`,
      ].join('\n');
    }

    return await deliver(payload.kind, chatId, text, payload.userId);
  } catch (error) {
    console.error('[TelegramNotify] admin event failed:', error);
    return { sent: false, skipped: 'internal_error' };
  }
}

/**
 * Convenience wrapper for the six routes that create a paid order.
 *
 * Keeps every call site one line (and therefore impossible to half-wire): pass
 * the order row, and the username lookup, switch check and "bot not configured"
 * skip all happen here. Balance-paid orders and gateway settlements share it, so
 * a new payment route cannot silently miss the operator notification.
 */
export async function notifyAdminOrder(order: {
  id: number;
  userId: number;
  type: string;
  amount: number;
  status: string;
  details?: string | null;
}): Promise<Delivery> {
  const user = await prisma.user
    .findUnique({ where: { id: order.userId }, select: { username: true } })
    .catch(() => null);
  return notifyAdminEvent({
    kind: 'admin_order',
    userId: order.userId,
    username: user?.username || `#${order.userId}`,
    orderId: order.id,
    orderType: order.type,
    amount: order.amount,
    status: order.status,
    orderDetails: order.details,
  });
}

export type UserLoginEvent = {
  userId: number;
  username: string;
  ip: string | null;
  deviceName: string;
  /**
   * The `Session.id` being created by this very sign-in. Must be excluded from
   * the history lookup: callers create the session row *before* alerting, so
   * without this the current IP always appears "seen" and no alert ever fires.
   */
  excludeSessionId?: string | null;
};

/**
 * Alert a member about a sign-in from an IP their other sessions have never
 * used. "异地" here means *unseen* rather than geolocated: we have no GeoIP
 * dependency and inventing one would be a new failure mode.
 *
 * Each new IP alerts at most once ever (the previous IP is recorded in the log
 * row's `message`), so a member who travels daily is not spammed, while a
 * genuinely new location still surfaces.
 */
export async function notifyUserLogin(event: UserLoginEvent): Promise<Delivery> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: event.userId },
      select: { telegramId: true },
    });
    const chatId = (user?.telegramId || '').trim();
    if (!chatId) return { sent: false, skipped: 'user_not_bound' };

    const [settings, config] = await Promise.all([
      getSettings(['tg_notify_user_login', 'tg_bot_token', 'site_name', 'site_title']),
      getTelegramConfig(),
    ]);
    if (!switchOn(settings, 'tg_notify_user_login')) return { sent: false, skipped: 'switch_off' };
    if (!config.botToken) return { sent: false, skipped: 'bot_not_configured' };

    const ip = event.ip || '';
    if (!ip) return { sent: false, skipped: 'no_ip' };

    // Only judge "unseen" once the account has history; the very first session
    // has nothing to compare against and alerting on it would be pure noise.
    const previousIps = await prisma.session.findMany({
      where: {
        userId: event.userId,
        credentialType: 'platform',
        ip: { not: null },
        ...(event.excludeSessionId ? { id: { not: event.excludeSessionId } } : {}),
      },
      select: { ip: true },
      take: 50,
      orderBy: { createdAt: 'desc' },
    });
    const seen = new Set(previousIps.map((row) => row.ip).filter(Boolean) as string[]);
    if (seen.size === 0) return { sent: false, skipped: 'first_session' };
    if (seen.has(ip)) return { sent: false, skipped: 'known_ip' };

    const alerted = await prisma.notifyLog.findFirst({
      where: { userId: event.userId, template: 'user_login', status: 'sent', message: `ip=${ip}` },
      select: { id: true },
    });
    if (alerted) return { sent: false, skipped: 'already_alerted' };

    const siteName = settings.site_name || settings.site_title || '视屿影业';
    const text = [
      `🔐 异地登录提醒 · ${siteName}`,
      `账号：${event.username}`,
      `IP：${ip}`,
      `设备：${event.deviceName || '未知设备'}`,
      `时间：${formatDate(new Date())}`,
      '',
      '如果这不是你本人的操作，请立即修改密码并在「账户安全 → 登录设备」中下线其他会话。',
    ].join('\n');

    try {
      await sendTelegramMessage(chatId, text);
      await logEvent(event.userId, 'user_login', chatId, text, 'sent', `ip=${ip}`);
      return { sent: true, skipped: null };
    } catch (error) {
      console.error('[TelegramNotify] user login delivery failed:', error);
      const message = 'Telegram 发送失败';
      await logEvent(event.userId, 'user_login', chatId, text, 'failed', message);
      return { sent: false, skipped: message };
    }
  } catch (error) {
    console.error('[TelegramNotify] user login event failed:', error);
    return { sent: false, skipped: 'internal_error' };
  }
}

export type TelegramSweepResult = {
  scanned: number;
  expirySent: number;
  trafficSent: number;
  /** 扫到了、但没有任何可投递地址（telegramId 是空白）的成员数。 */
  skipped: number;
  failures: number;
};

/** Days before expiry at which the panel promises a reminder (提前3天). */
export const EXPIRY_REMINDER_DAYS = 3;
/** Remaining-quota share at which the panel promises a reminder (低于20%). */
export const TRAFFIC_LOW_RATIO = 0.2;

/** Quiet window reused from the template engine so both engines agree on spam. */
async function dedupHours() {
  const settings = await getSettings(['notify_dedup_hours']);
  const parsed = Number(settings.notify_dedup_hours);
  if (!Number.isFinite(parsed) || parsed < 0) return 24;
  return Math.min(720, Math.trunc(parsed));
}

async function alreadySent(userId: number, template: string, hours: number) {
  if (hours <= 0) return false;
  const since = new Date(Date.now() - hours * 3_600_000);
  const row = await prisma.notifyLog.findFirst({
    where: { userId, template, channel: 'telegram', status: 'sent', createdAt: { gte: since } },
    select: { id: true },
  });
  return Boolean(row);
}

/**
 * Sweep bound members for the two lifecycle reminders the panel promises:
 * expiring within 3 days, and traffic below 20% of the quota.
 *
 * Safe to call repeatedly: `NotifyLog` inside the shared quiet window is the
 * de-dup source, so an hourly job never double-sends.
 */
export async function runTelegramUserSweep(): Promise<TelegramSweepResult> {
  const result: TelegramSweepResult = { scanned: 0, expirySent: 0, trafficSent: 0, skipped: 0, failures: 0 };
  try {
    const [settings, config] = await Promise.all([
      getSettings([
        'tg_notify_user_expiry',
        'tg_notify_user_traffic',
        'tg_bot_token',
        'site_name',
        'site_title',
        'site_url',
      ]),
      getTelegramConfig(),
    ]);
    const expiryOn = switchOn(settings, 'tg_notify_user_expiry');
    const trafficOn = switchOn(settings, 'tg_notify_user_traffic');
    if ((!expiryOn && !trafficOn) || !config.botToken) return result;

    const siteName = settings.site_name || settings.site_title || '视屿影业';
    const siteUrl = safeSiteUrl(settings.site_url || '');
    const renewUrl = siteUrl ? `${siteUrl}/user/subscription` : '';
    const hours = await dedupHours();
    const now = Date.now();
    const horizon = new Date(now + EXPIRY_REMINDER_DAYS * 86_400_000);

    const users = await prisma.user.findMany({
      where: {
        telegramId: { not: null },
        role: { notIn: ['admin'] },
        OR: [
          ...(expiryOn ? [{ expireDate: { gt: new Date(now), lte: horizon } }] : []),
          ...(trafficOn ? [{ trafficLimit: { gt: 0 } }] : []),
        ],
      },
      select: {
        id: true,
        username: true,
        telegramId: true,
        expireDate: true,
        trafficUsed: true,
        trafficLimit: true,
        trafficResetDay: true,
        plan: { select: { name: true } },
      },
    });
    result.scanned = users.length;

    for (const user of users) {
      const chatId = (user.telegramId || '').trim();
      // `telegramId: { not: null }` 会捞到空字符串行（历史数据 / 解绑竞态），
      // 这类成员两条提醒都无处可投，计入 skipped 好让运营者看出脏数据规模。
      if (!chatId) {
        result.skipped += 1;
        continue;
      }

      if (expiryOn && user.expireDate) {
        const daysLeft = Math.max(0, Math.ceil((user.expireDate.getTime() - now) / 86_400_000));
        if (daysLeft <= EXPIRY_REMINDER_DAYS && !(await alreadySent(user.id, 'user_expiry', hours))) {
          const text = [
            `⏰ 订阅即将到期 · ${siteName}`,
            `账号：${user.username}`,
            `套餐：${user.plan?.name || '未订阅套餐'}`,
            `到期时间：${formatDate(user.expireDate)}（剩余 ${daysLeft} 天）`,
            '',
            '到期后将无法继续观看，请及时续费。',
            renewUrl ? `续费地址：${renewUrl}` : null,
          ].filter(Boolean).join('\n');
          const outcome = await deliver('user_expiry', chatId, text, user.id);
          if (outcome.sent) result.expirySent += 1;
          else if (outcome.skipped) result.failures += 1;
        }
      }

      if (trafficOn && user.trafficLimit && user.trafficLimit > 0) {
        // Upstream units: `trafficLimit` is GB, `trafficUsed` is MB.
        const usedMb = user.trafficUsed || 0;
        const limitMb = user.trafficLimit * 1024;
        const ratio = limitMb > 0 ? usedMb / limitMb : 0;
        if (ratio >= 1 - TRAFFIC_LOW_RATIO && !(await alreadySent(user.id, 'user_traffic', hours))) {
          const resetDay = user.trafficResetDay
            ? `每月 ${user.trafficResetDay} 日重置`
            : '按月重置';
          const text = [
            `📉 流量不足提醒 · ${siteName}`,
            `账号：${user.username}`,
            `已用：${formatTrafficGB(usedMb)} / ${user.trafficLimit} GB`,
            `剩余：${(Math.max(0, 1 - ratio) * 100).toFixed(1)}%（${resetDay}）`,
            '',
            '流量用尽后播放将受限，可购买流量包或升级套餐。',
            renewUrl ? `前往处理：${renewUrl}` : null,
          ].filter(Boolean).join('\n');
          const outcome = await deliver('user_traffic', chatId, text, user.id);
          if (outcome.sent) result.trafficSent += 1;
          else if (outcome.skipped) result.failures += 1;
        }
      }
    }
    return result;
  } catch (error) {
    console.error('[TelegramNotify] user sweep failed:', error);
    result.failures += 1;
    return result;
  }
}

let sweepInterval: NodeJS.Timeout | null = null;

/** Hourly sweep, mirroring `initAutoRenewService`'s lifecycle rules. */
export function initTelegramNotifyService(intervalMs = 60 * 60 * 1000) {
  if (sweepInterval) {
    clearInterval(sweepInterval);
    sweepInterval = null;
  }
  sweepInterval = setInterval(() => {
    void runTelegramUserSweep()
      .then((result) => {
        if (result.scanned > 0) {
          console.log(
            `[TelegramNotify] scanned=${result.scanned} expirySent=${result.expirySent} ` +
            `trafficSent=${result.trafficSent} failures=${result.failures}`
          );
        }
      })
      .catch((error) => console.error('[TelegramNotify] sweep failed:', error));
  }, intervalMs);
  // Never keep a short-lived process (build, one-off script) alive for this timer.
  sweepInterval.unref?.();
  console.log(`[TelegramNotify] Scheduled every ${Math.round(intervalMs / 60000)} minutes`);
}
