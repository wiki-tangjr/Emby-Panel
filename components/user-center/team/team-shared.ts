/**
 * Shared helpers for the team console port of upstream's `team-*.js` bundle.
 *
 * Field names follow upstream's `mySub` / `owner/member` payloads (snake_case
 * for the subscription blob, camelCase for members), so the JSX can be copied
 * across without renaming anything.
 */

import { passwordByteLength } from '@/lib/password-policy';
import { teamDictionary, type TeamDictionary } from '@/locales/team';
import { extractApiMessage } from '@/lib/localized-api-error';

export type UpstreamPlanType = 'team' | 'family' | 'personal';

export type TeamPlan = {
  name: string;
  plan_type: UpstreamPlanType;
  /** Upstream's `order_type`: `premium` is the CN-optimised line. */
  order_type?: 'global' | 'premium' | null;
  team_traffic_limit?: number | null;
  member_quota?: number | null;
  active_video_delivery_limit?: number | null;
  allow_download?: boolean | null;
};

export type TeamSubscription = {
  plan: TeamPlan;
  team_name?: string | null;
  member_usage?: number | null;
  expires_at?: string | null;
  cancelled_at?: string | null;
};

export type TeamMember = {
  id: number;
  username: string;
  email?: string | null;
  role?: string | null;
  planName?: string | null;
  balance?: number;
  /** GB */
  trafficLimit: number;
  /** MB */
  trafficUsed: number;
  expireDate?: string | null;
  createdAt?: string;
  status: 'active' | 'inactive';
  renewDay?: number | null;
  sessionCount?: number | null;
  activeVideoDeliveryLimit?: number | null;
};

/** Upstream `Ht`: 0 means unlimited streams, formatted in the active locale. */
export function streamLabel(limit: number | null | undefined, t: TeamDictionary) {
  const value = Number(limit ?? 0);
  return value === 0 ? t.tm_unlimited : t.tm_stream_count.replace('{count}', String(value));
}

/** Upstream `Dt` / `Uo` in assets/utils-*.js: byte formatter with 2 decimals. */
export function formatBytes(bytes: number, decimals = 2) {
  if (!Number(bytes)) return '0 Bytes';
  const base = 1024;
  const precision = decimals < 0 ? 0 : decimals;
  const units = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(base)));
  return `${parseFloat((bytes / Math.pow(base, index)).toFixed(precision))} ${units[index]}`;
}

/** Upstream `jr`: used MB + limit GB rendered as one `x / y` string. */
export function formatTraffic(usedMb?: number | null, limitGb?: number | null) {
  return `${formatBytes(Number(usedMb ?? 0) * 1024 ** 2)} / ${formatBytes(Number(limitGb ?? 0) * 1024 ** 3)}`;
}

function pad(value: number) {
  return String(value).padStart(2, '0');
}

/** Upstream `X(value, 'yyyy-MM-dd')` and friends from assets/format-*.js. */
export function formatDatePart(value: Date | string | null | undefined, withTime = false) {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (!withTime) return day;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatTimePart(value: Date | string | null | undefined, seconds = false) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return seconds ? `${time}:${pad(date.getSeconds())}` : time;
}

/** Upstream `Ge`: `yyyy-MM-dd'T'HH:mm`, used as the date-picker's value. */
export function toExpireAtInput(value: Date | string | null | undefined) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${formatDatePart(date)}T${formatTimePart(date)}`;
}

/** Upstream `kr`: picker value -> API `YYYY-MM-DD HH:mm:ss`. */
export function toExpireAtParam(value: string) {
  const text = String(value ?? '').trim().replace('T', ' ');
  return text.length === 16 ? `${text}:00` : text;
}

/** Upstream `Da`: the picker value's date half as a `Date`. */
export function toDateFromInput(value: string) {
  const day = String(value ?? '').split('T')[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const date = new Date(`${day}T00:00:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Upstream's password zod schema (`_e` in assets/auth-*.js) counts UTF-8
 * bytes, so the toast text says 字节 rather than 字符.
 */
export function validateTeamPassword(value: string) {
  const bytes = passwordByteLength(value);
  if (bytes < 8) return 'too_short' as const;
  if (bytes > 64) return 'too_long' as const;
  return null;
}

/** Map `validateTeamPassword`'s code to the active locale. */
export function teamPasswordError(
  code: ReturnType<typeof validateTeamPassword>,
  t: TeamDictionary,
) {
  if (code === 'too_short') return t.tm_password_too_short;
  if (code === 'too_long') return t.tm_password_too_long;
  return '';
}

/**
 * Translate an API failure without ever leaking upstream's Chinese message into
 * a non-Chinese locale. HTTP 200 + `ok:false` is handled the same as an HTTP
 * error because the upstream member API uses that shape for business failures.
 */
export function translateTeamError(error: unknown, t: TeamDictionary, fallback: string) {
  const message = extractApiMessage(error);
  if (!message) return fallback;

  if (message.includes('代理商下级配额已满') || message.includes('团队成员配额已满') || message.includes('成员配额已满')) return t.tm_error_quota_full;
  if (message.includes('用户名已存在')) return t.tm_error_username_exists;
  if (message.includes('订阅已过期')) return t.tm_error_subscription_expired;
  if (message.includes('成员不存在')) return t.tm_error_member_missing;
  if (message.includes('无效参数')) return t.tm_error_invalid_params;
  if (message.includes('非代理商管理员') || message.includes('非团队管理员')) return t.tm_error_not_team_admin;
  if (message.includes('invalid or expired token') || message.includes('登录已过期')) return t.tm_error_token_expired;
  if (message.includes('余额不足')) return t.tm_error_insufficient_balance_with_name;

  // Unknown server errors are safe to surface only in Chinese; other locales
  // must use a translated generic fallback instead of leaking zh text.
  return t === teamDictionary.zh ? message : fallback;
}

/** Upstream `Oa`: expiry drives the 有效/已过期 badge. */
export function isMemberExpired(expireAt?: string | null, now = Date.now()) {
  if (!expireAt) return false;
  const time = new Date(expireAt).getTime();
  return Number.isNaN(time) ? false : time < now;
}
