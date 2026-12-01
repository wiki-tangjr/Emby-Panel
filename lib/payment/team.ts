import { clampMonths, round2 } from '@/lib/payment/subscription';

/**
 * Team-plan pricing, quotas and validation limits.
 *
 * Upstream exposes the numbers its settlement wizard needs (`team_traffic_gb`,
 * `months`, `active_video_delivery_limit`) but never its pricing formula - the
 * `member_quota` and every amount in the preview come from its backend. We own
 * that backend, so the formula lives here and is admin-tunable through the
 * `team_pricing_config` SystemSetting; the constants below are the defaults used
 * when the setting is missing or partially malformed.
 *
 * The traffic/limits constants are verbatim from upstream's bundle
 * (`ht`/`ls`/`nt`/`_t`/`ds` in assets/team-*.js) because they drive copy the
 * wizard shows: 最低起订 10 TB / 5 TB, slider bounds, 同时播放 0-64.
 *
 * This module is deliberately prisma-free so the wizard component can import the
 * same bounds it validates against; reading the setting lives in the route.
 */

export type TeamOrderType = 'global' | 'premium';

/** Upstream `ht`: minimum orderable traffic per line, in GB. */
export const TEAM_MIN_TRAFFIC_GB: Record<TeamOrderType, number> = {
  global: 10_000,
  premium: 5_000,
};
/** Upstream `ls`: the slider's default value. */
export const TEAM_DEFAULT_TRAFFIC_GB = 10_000;
/** Upstream `nt`: slider maximum. */
export const TEAM_MAX_TRAFFIC_GB = 1_000_000;
/** Upstream `_t`: slider step. */
export const TEAM_TRAFFIC_STEP_GB = 1_000;
/** Upstream `ds`: 0 means unlimited concurrent streams. */
export const TEAM_DEFAULT_STREAM_LIMIT = 0;
export const TEAM_MAX_STREAM_LIMIT = 64;

/**
 * `Plan.cycle` marker for generated team rows. Catalogue queries never select on
 * it (they filter `isActive`), but the settlement route does, to tell a team
 * renewal apart from a switch to a different team size.
 */
export const TEAM_PLAN_CYCLE = 'team';

/** Team plans have no stored cycle, so months are the same 1-12 slider. */
export { clampMonths };

export const TEAM_PRICING_SETTING_KEY = 'team_pricing_config';

export type TeamPricingConfig = {
  /** Wallet-currency price per GB per month, per line. */
  pricePerGbPerMonth: Record<TeamOrderType, number>;
  /** Fraction withheld from the prorated credit when downgrading (0.1 = 10%). */
  feeRate: number;
  /** How many GB of team traffic buy one member seat. */
  quota: { gbPerMember: number; min: number; max: number };
};

export const DEFAULT_TEAM_PRICING: TeamPricingConfig = {
  pricePerGbPerMonth: { global: 0.006, premium: 0.012 },
  feeRate: 0.1,
  quota: { gbPerMember: 2_000, min: 1, max: 100 },
};

function positiveNumber(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeNumber(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Merge the stored JSON over the defaults field by field, so a half-filled
 * setting (an admin editing only `feeRate`) can never produce a NaN price.
 */
export function parseTeamPricingConfig(raw: string | null | undefined): TeamPricingConfig {
  const defaults = DEFAULT_TEAM_PRICING;
  if (!raw) return defaults;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaults;
  }
  if (!parsed || typeof parsed !== 'object') return defaults;
  const source = parsed as Record<string, unknown>;
  const rates = (source.pricePerGbPerMonth ?? {}) as Record<string, unknown>;
  const quota = (source.quota ?? {}) as Record<string, unknown>;
  const feeRate = Math.min(0.95, nonNegativeNumber(source.feeRate, defaults.feeRate));

  return {
    pricePerGbPerMonth: {
      global: positiveNumber(rates.global, defaults.pricePerGbPerMonth.global),
      premium: positiveNumber(rates.premium, defaults.pricePerGbPerMonth.premium),
    },
    feeRate,
    quota: {
      gbPerMember: positiveNumber(quota.gbPerMember, defaults.quota.gbPerMember),
      min: Math.max(1, Math.trunc(positiveNumber(quota.min, defaults.quota.min))),
      max: Math.max(1, Math.trunc(positiveNumber(quota.max, defaults.quota.max))),
    },
  };
}

export function isTeamOrderType(value: unknown): value is TeamOrderType {
  return value === 'global' || value === 'premium';
}

/**
 * Upstream `st(value, orderType)`: the wizard's traffic value, never below the
 * line's minimum order. Used both to seed the slider and to re-clamp when the
 * user flips Global -> Premium (whose floor is lower, so it never forces a jump).
 */
export function teamMinTraffic(value: unknown, orderType: TeamOrderType) {
  const parsed = Number(value);
  const traffic = Number.isFinite(parsed) ? Math.trunc(parsed) : TEAM_DEFAULT_TRAFFIC_GB;
  return Math.min(TEAM_MAX_TRAFFIC_GB, Math.max(traffic, TEAM_MIN_TRAFFIC_GB[orderType]));
}

/** Upstream's `member_quota`, which its backend computes and we must derive. */
export function teamMemberQuota(trafficGB: number, config: TeamPricingConfig) {
  const { gbPerMember, min, max } = config.quota;
  const seats = Math.floor(Math.max(0, trafficGB) / gbPerMember);
  return Math.min(max, Math.max(min, seats));
}

/** Monthly list price for a team line of `trafficGB`. */
export function teamMonthlyAmount(trafficGB: number, orderType: TeamOrderType, config: TeamPricingConfig) {
  return round2(trafficGB * config.pricePerGbPerMonth[orderType]);
}

/**
 * Days bought for `months`, on the same rule as `daysForMonths` for personal
 * plans: a whole year is a real year, anything else stacks 30-day months. Team
 * plans have no stored cycle, so the base is the 30-day default.
 */
export function teamDaysForMonths(months: number) {
  if (months % 12 === 0) return (months / 12) * 365;
  return 30 * months;
}

/**
 * The dynamic `Plan` row a team subscription points at. `isActive: false` keeps
 * these generated rows out of every catalogue query (`/api/public/plans`,
 * register, purchase, switch all filter on it) while leaving them visible and
 * editable in the admin 产品管理 console.
 */
export function teamPlanName(trafficGB: number, orderType: TeamOrderType) {
  const line = orderType === 'premium' ? 'Premium' : 'Global';
  return `代理商方案 ${line} ${trafficGB.toLocaleString('en-US')} GB`;
}
