import { prisma } from '@/lib/prisma';
import { safeSiteUrl } from '@/lib/safe-link';
import { sendEmail } from '@/lib/mail';
import { sendTelegramMessage } from '@/lib/telegram';

/**
 * Subscription reminder engine.
 *
 * Operators pick a lifecycle segment (e.g. 即将到期) and a channel; this module
 * renders the stored template per user, delivers it, and records every attempt
 * in `NotifyLog`. That log doubles as the de-duplication source, so a re-run
 * never spams the same user inside the quiet window.
 */

export type NotifyTemplateKey = 'expiring' | 'expired' | 'traffic_low';
export type NotifyChannel = 'email' | 'telegram';

export const NOTIFY_TEMPLATE_KEYS: NotifyTemplateKey[] = ['expiring', 'expired', 'traffic_low'];
export const NOTIFY_CHANNELS: NotifyChannel[] = ['email', 'telegram'];

export const TEMPLATE_LABELS: Record<NotifyTemplateKey, string> = {
  expiring: '即将到期提醒',
  expired: '已到期召回',
  traffic_low: '流量不足提醒',
};

export const CHANNEL_LABELS: Record<NotifyChannel, string> = {
  email: '邮件',
  telegram: 'Telegram',
};

/**
 * `NotifyLog.template` 的**全部**取值 -> 中文标签，含事件式通知
 * （lib/telegram-notify.ts 写的 `admin_register` / `user_expiry` …）与
 * 安全流程（lib/security-*.ts 写的 `security_*`）。
 *
 * 为什么需要这张表：后台「发送记录」原先用
 * `row.template === 'expiring' ? '即将到期' : '已到期'` 渲染模板列，
 * 于是所有非 expiring 的行（TG 事件、安全通知、流量提醒）一律显示成
 * 「已到期」——运营者看到的是错误标签，筛选下拉里也根本没有这些值，
 * 等于那些记录无法按模板过滤。未知值回落到原始字符串，不再猜。
 */
export const TEMPLATE_LABELS_ALL: Record<string, string> = {
  ...TEMPLATE_LABELS,
  admin_register: '注册通知（管理员）',
  admin_order: '订单通知（管理员）',
  admin_withdraw: '提现通知（管理员）',
  user_expiry: '到期提醒（Telegram）',
  user_traffic: '流量提醒（Telegram）',
  user_login: '异地登录提醒',
  security_code: '安全验证码',
  security_flow: '安全操作验证',
  telegram_bind: 'Telegram 绑定',
};

/** 模板列 / 筛选下拉统一走这里：查不到就显示原值，绝不编一个标签。 */
export function notifyTemplateLabel(template: string) {
  return TEMPLATE_LABELS_ALL[template] || template;
}

/** Placeholder help shown in the template editor. */
export const TEMPLATE_VARIABLES: Array<{ token: string; label: string }> = [
  { token: '{username}', label: '用户名' },
  { token: '{plan_name}', label: '套餐名称' },
  { token: '{expire_date}', label: '到期时间（YYYY-MM-DD）' },
  { token: '{days_left}', label: '剩余天数（已到期为 0）' },
  { token: '{traffic_used}', label: '本月已用流量' },
  { token: '{traffic_limit}', label: '每月流量上限' },
  { token: '{traffic_remaining}', label: '剩余流量百分比（如 12.3%）' },
  { token: '{reset_day}', label: '流量重置说明（如「每月 1 日重置」）' },
  { token: '{site_name}', label: '站点名称' },
  { token: '{site_url}', label: '站点地址' },
  { token: '{renew_url}', label: '续费地址（站点地址/user/subscription）' },
];

export const DEFAULT_TEMPLATES: Record<NotifyTemplateKey, { subject: string; body: string }> = {
  expiring: {
    subject: '{site_name} 订阅即将到期提醒',
    body: [
      '您好 {username}，',
      '',
      '您的 {site_name} 订阅将于 {expire_date} 到期，剩余 {days_left} 天。',
      '到期后将无法继续观看，请及时续费以免影响使用。',
      '',
      '续费地址：{renew_url}',
      '',
      '{site_name} 代理商',
    ].join('\n'),
  },
  traffic_low: {
    subject: '{site_name} 流量不足提醒',
    body: [
      '您好 {username}，',
      '',
      '您的 {site_name} 套餐「{plan_name}」本月流量已用 {traffic_used} / {traffic_limit}，',
      '仅剩 {traffic_remaining}（{reset_day}）。',
      '流量用尽后播放将受限，可购买流量包或升级套餐。',
      '',
      '前往处理：{renew_url}',
      '',
      '{site_name} 代理商',
    ].join('\n'),
  },
  expired: {
    subject: '{site_name} 订阅已到期',
    body: [
      '您好 {username}，',
      '',
      '您的 {site_name} 订阅已于 {expire_date} 到期，当前已无法观看内容。',
      '续费后即可立即恢复使用。',
      '',
      '续费地址：{renew_url}',
      '',
      '{site_name} 代理商',
    ].join('\n'),
  },
};

export type NotifyTemplate = { subject: string; body: string };

/**
 * 生命周期人群的两个阈值，与后台界面写的承诺逐字对应：
 * 「即将到期（7天内）」与「流量不足（低于20%）」。
 *
 * 放在这里而不是各调用方各写一份，是因为**手动通知（通知中心）与自动提醒
 * （lib/email-alerts.ts）必须选中同一批人** —— 否则运营者预览到的人群和半夜
 * 自动发出去的人群不是一回事，那种偏差比发错文案更难查。
 *
 * 注意与 `lib/telegram-notify.ts` 的 `EXPIRY_REMINDER_DAYS = 3` **不同**：
 * 那是 Telegram 侧界面自己写的「提前3天」，两条是各自独立的承诺，不要统一。
 */
export const LIFECYCLE_EXPIRING_DAYS = 7;
export const LIFECYCLE_TRAFFIC_LOW_RATIO = 0.2;

export type LifecycleUserRow = {
  id: number;
  username: string;
  email: string | null;
  telegramId: string | null;
  expireDate: Date | null;
  planId: number | null;
  trafficUsed: number | null;
  trafficLimit: number | null;
  trafficResetDay: number | null;
  plan?: { name: string | null } | null;
};

const LIFECYCLE_SELECT = {
  id: true, username: true, email: true, telegramId: true, expireDate: true,
  planId: true, trafficUsed: true, trafficLimit: true, trafficResetDay: true,
  plan: { select: { name: true } },
} as const;

/** 已用流量占上限的比例。上游单位：`trafficLimit` 是 GB、`trafficUsed` 是 MB。 */
export function trafficUsedRatio(trafficUsed: number | null, trafficLimit: number | null) {
  const limitMb = (trafficLimit || 0) * 1024;
  if (limitMb <= 0) return 0;
  return Math.min(1, Math.max(0, (trafficUsed || 0) / limitMb));
}

/** 「剩余低于 20%」判定：ratio >= 0.8。与 Telegram 引擎同一算式。 */
export function isTrafficLow(trafficUsed: number | null, trafficLimit: number | null) {
  return trafficUsedRatio(trafficUsed, trafficLimit) >= 1 - LIFECYCLE_TRAFFIC_LOW_RATIO;
}

/**
 * 到期人群：`expired` 取已过期，`expiring` 取 (now, now+days] 窗口内。
 * 管理员一律排除（他们不该收到会员提醒）。
 */
export async function selectExpiringUsers(template: 'expiring' | 'expired', days: number) {
  const now = new Date();
  const where = template === 'expired'
    ? { expireDate: { lt: now } }
    : { expireDate: { gt: now, lte: new Date(now.getTime() + days * 86_400_000) } };
  const users = await prisma.user.findMany({
    where: { ...where, role: { notIn: ['admin'] } },
    select: LIFECYCLE_SELECT,
    orderBy: { expireDate: 'asc' },
  });
  return users as LifecycleUserRow[];
}

/**
 * 流量不足人群。SQLite 表达不了 `trafficUsed / (trafficLimit*1024) >= 0.8`，
 * 所以先用 `trafficLimit > 0` 把无限额 / 未同步的行挡在库侧，再在内存里判比例
 * （与 lib/email-alerts.ts、lib/telegram-notify.ts 同一处理方式）。
 */
export async function selectLowTrafficUsers() {
  const users = await prisma.user.findMany({
    where: { role: { notIn: ['admin'] }, trafficLimit: { gt: 0 } },
    select: LIFECYCLE_SELECT,
  }) as LifecycleUserRow[];
  return users.filter((u) => isTrafficLow(u.trafficUsed, u.trafficLimit));
}


async function getSettings(keys: string[]) {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  return Object.fromEntries(rows.map((row) => [row.key, row.value])) as Record<string, string>;
}

/** Templates come from SystemSetting so operators can edit wording without a deploy. */
export async function getNotifyTemplates(): Promise<Record<NotifyTemplateKey, NotifyTemplate>> {
  const settings = await getSettings(
    NOTIFY_TEMPLATE_KEYS.flatMap((key) => [`notify_${key}_subject`, `notify_${key}_body`])
  );
  const result = {} as Record<NotifyTemplateKey, NotifyTemplate>;
  for (const key of NOTIFY_TEMPLATE_KEYS) {
    const fallback = DEFAULT_TEMPLATES[key];
    const subject = (settings[`notify_${key}_subject`] || '').trim();
    const body = (settings[`notify_${key}_body`] || '').trim();
    result[key] = { subject: subject || fallback.subject, body: body || fallback.body };
  }
  return result;
}

export async function saveNotifyTemplate(key: NotifyTemplateKey, template: NotifyTemplate) {
  for (const [field, value] of Object.entries({ subject: template.subject, body: template.body })) {
    await prisma.systemSetting.upsert({
      where: { key: `notify_${key}_${field}` },
      update: { value: String(value) },
      create: { key: `notify_${key}_${field}`, value: String(value) },
    });
  }
}

/** Quiet window (hours) during which the same template+channel is not re-sent. */
export async function getNotifyDedupHours() {
  const settings = await getSettings(['notify_dedup_hours']);
  const parsed = Number(settings.notify_dedup_hours);
  if (!Number.isFinite(parsed) || parsed < 0) return 24;
  return Math.min(720, Math.trunc(parsed));
}

export function renderTemplate(text: string, vars: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined || value === null ? match : String(value);
  });
}

export function maskEmail(email: string) {
  const [name, domain] = email.split('@');
  if (!domain) return '***';
  const head = name.slice(0, Math.min(2, Math.max(1, name.length - 2)));
  return `${head}***@${domain}`;
}

export function maskTelegramId(id: string) {
  if (id.length <= 4) return '***';
  return `${id.slice(0, 2)}***${id.slice(-2)}`;
}

function formatDate(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatTrafficGB(mb: number) {
  if (!Number.isFinite(mb) || mb <= 0) return '0 MB';
  const gb = mb / 1024;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${Math.round(mb)} MB`;
}

export type NotifyUserRow = {
  id: number;
  username: string;
  email: string | null;
  telegramId: string | null;
  expireDate: Date | null;
  planId: number | null;
  trafficUsed: number | null;
  trafficLimit: number | null;
  trafficResetDay?: number | null;
  plan?: { name: string | null } | null;
  planName?: string | null;
};

/**
 * 模板变量渲染的**唯一**来源。导出是为了让自动邮件提醒（lib/email-alerts.ts）
 * 与后台手动通知、dryRun 预览共用同一套变量语义 —— 同一个 `{traffic_remaining}`
 * 在三处必须算出同一个数，否则运营者预览看到的和自动发出的不是一回事。
 */
export function buildVars(user: NotifyUserRow, siteName: string, siteUrl: string) {
  const now = Date.now();
  const expire = user.expireDate ? user.expireDate.getTime() : null;
  const daysLeft = expire === null ? 0 : Math.max(0, Math.ceil((expire - now) / 86_400_000));
  const renewUrl = safeSiteUrl(siteUrl) ? `${safeSiteUrl(siteUrl)}/user/subscription` : '';
  // 上游单位：trafficLimit 是 GB，trafficUsed 是 MB（与 lib/telegram-notify.ts 一致）。
  const usedMb = user.trafficUsed || 0;
  const limitMb = (user.trafficLimit || 0) * 1024;
  const ratio = limitMb > 0 ? Math.min(1, Math.max(0, usedMb / limitMb)) : 0;
  return {
    username: user.username,
    plan_name: user.planName || '未订阅套餐',
    expire_date: user.expireDate ? formatDate(user.expireDate) : '无到期时间',
    days_left: daysLeft,
    traffic_used: formatTrafficGB(usedMb),
    traffic_limit: user.trafficLimit ? `${user.trafficLimit} GB` : '不限',
    traffic_remaining: limitMb > 0 ? `${((1 - ratio) * 100).toFixed(1)}%` : '不限',
    reset_day: user.trafficResetDay ? `每月 ${user.trafficResetDay} 日重置` : '按月重置',
    site_name: siteName || '视屿影业',
    site_url: siteUrl || '',
    renew_url: renewUrl,
  };
}

export type NotifyAttempt = {
  userId: number;
  username: string;
  channel: NotifyChannel;
  status: 'sent' | 'failed' | 'skipped';
  message: string;
  target?: string | null;
};

export type NotifyRunResult = {
  template: NotifyTemplateKey;
  channels: NotifyChannel[];
  dryRun: boolean;
  matched: number;
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
  attempts: NotifyAttempt[];
  preview?: Array<{ username: string; subject: string; body: string }>;
};

type RunOptions = {
  template: NotifyTemplateKey;
  /** `expiring` | `expired` | explicit user id list. */
  userIds?: number[];
  channels?: NotifyChannel[];
  /** Segment horizon in days; only used when selecting by lifecycle. */
  expiringDays?: number;
  dryRun?: boolean;
  force?: boolean;
  sentBy?: number | null;
  previewCount?: number;
};

/**
 * Reminders ride the same Bot transport as security codes, so the operator's
 * proxy setting (and any future retry policy) applies to both instead of
 * diverging per feature.
 */
async function sendTelegram(chatId: string, text: string) {
  await sendTelegramMessage(chatId, text);
}

/**
 * Deliver one template to a set of users over the requested channels.
 *
 * `dryRun` renders everything and reports who would receive it, without
 * contacting SMTP/Telegram and without writing log rows - that is what the
 * admin preview button uses.
 */
export async function runNotification(options: RunOptions): Promise<NotifyRunResult> {
  const template = NOTIFY_TEMPLATE_KEYS.includes(options.template) ? options.template : 'expiring';
  const requested: NotifyChannel[] = options.channels?.length ? options.channels : ['email'];
  const channels = requested.filter((c) =>
    NOTIFY_CHANNELS.includes(c)
  ) as NotifyChannel[];
  const dryRun = !!options.dryRun;
  const expiringDays = Math.min(90, Math.max(1, Math.trunc(options.expiringDays || 7)));
  const sentBy = options.sentBy ?? null;

  const [templates, settings] = await Promise.all([
    getNotifyTemplates(),
    getSettings(['site_name', 'site_title', 'site_url', 'tg_bot_token']),
  ]);
  const siteName = settings.site_name || settings.site_title || '视屿影业';
  const siteUrl = safeSiteUrl(settings.site_url || '');
  const botToken = (settings.tg_bot_token || '').trim();
  const active = templates[template];

  // Resolve recipients: explicit ids win, otherwise select by lifecycle.
  let users: NotifyUserRow[];
  if (options.userIds?.length) {
    users = await prisma.user.findMany({
      where: { id: { in: options.userIds } },
      select: {
        id: true, username: true, email: true, telegramId: true, expireDate: true,
        planId: true, trafficUsed: true, trafficLimit: true, trafficResetDay: true,
        plan: { select: { name: true } },
      },
    });
  } else if (template === 'traffic_low') {
    // 流量提醒的人群与到期窗口无关：按已用比例选。
    // 少了这个分支，选到的是「7 天内到期的人」，却给他们发流量文案 —— 人群和文案
    // 各说各话，而且运营者在界面上完全看不出来（预览也会跟着错，错得一致）。
    users = await selectLowTrafficUsers();
  } else {
    users = await selectExpiringUsers(template, expiringDays);
  }
  users = users.map((u) => ({ ...u, planName: u.plan?.name ?? null }));

  const result: NotifyRunResult = {
    template,
    channels,
    dryRun,
    matched: users.length,
    attempted: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    attempts: [],
  };

  if (dryRun) {
    result.preview = users.slice(0, Math.min(5, options.previewCount || 5)).map((u) => {
      const vars = buildVars(u, siteName, siteUrl);
      return {
        username: u.username,
        subject: renderTemplate(active.subject, vars),
        body: renderTemplate(active.body, vars),
      };
    });
    result.attempted = users.length;
    result.skipped = users.length;
    return result;
  }

  const dedupHours = await getNotifyDedupHours();
  const since = new Date(Date.now() - dedupHours * 3_600_000);
  const recent = options.force || dedupHours === 0
    ? []
    : await prisma.notifyLog.findMany({
        where: {
          userId: { in: users.map((u) => u.id) },
          template,
          channel: { in: channels },
          status: 'sent',
          createdAt: { gte: since },
        },
        select: { userId: true, channel: true },
      });
  const recentKeys = new Set(recent.map((r) => `${r.userId}:${r.channel}`));

  for (const user of users) {
    const vars = buildVars(user, siteName, siteUrl);
    const subject = renderTemplate(active.subject, vars);
    const body = renderTemplate(active.body, vars);

    for (const channel of channels) {
      const attempt: NotifyAttempt = {
        userId: user.id,
        username: user.username,
        channel,
        status: 'skipped',
        message: '',
      };

      if (recentKeys.has(`${user.id}:${channel}`)) {
        attempt.status = 'skipped';
        attempt.message = `${dedupHours} 小时内已发送过，自动跳过`;
      } else if (channel === 'email') {
        const to = (user.email || '').trim().toLowerCase();
        if (!to) {
          attempt.status = 'skipped';
          attempt.message = '用户未绑定邮箱';
        } else {
          attempt.target = maskEmail(to);
          try {
            await sendEmail(to, subject, `<pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(body)}</pre>`);
            attempt.status = 'sent';
            attempt.message = 'ok';
          } catch (error) {
            console.error(`Notification email delivery failed for ${user.username}:`, error);
            attempt.status = 'failed';
            attempt.message = '邮件发送失败';
          }
        }
      } else {
        const chatId = (user.telegramId || '').trim();
        if (!chatId) {
          attempt.status = 'skipped';
          attempt.message = '用户未绑定 Telegram';
        } else if (!botToken) {
          attempt.status = 'skipped';
          attempt.message = '未配置 Telegram Bot Token';
        } else {
          attempt.target = maskTelegramId(chatId);
          try {
            await sendTelegram(chatId, `${subject}\n\n${body}`);
            attempt.status = 'sent';
            attempt.message = 'ok';
          } catch (error) {
            console.error(`Notification Telegram delivery failed for ${user.username}:`, error);
            attempt.status = 'failed';
            attempt.message = 'Telegram 发送失败';
          }
        }
      }

      result.attempted += 1;
      if (attempt.status === 'sent') result.sent += 1;
      else if (attempt.status === 'failed') result.failed += 1;
      else result.skipped += 1;
      result.attempts.push(attempt);

      await prisma.notifyLog.create({
        data: {
          userId: user.id,
          template,
          channel,
          target: attempt.target ?? null,
          subject,
          content: body,
          status: attempt.status,
          message: attempt.message,
          sentBy,
        },
      });
    }
  }

  return result;
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
