import {
  CircleCheck,
  Globe,
  HouseHeart,
  Star,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import { formatPlanPrice } from '@/lib/plan-utils';
import type { PlanTheme } from './types';

/**
 * Theme + copy helpers transcribed from upstream's subscription-plans chunk:
 * `ir`/`dr`/`lr` (per-plan accent), `fe` (switch-type badge) and the small
 * number formatters `mr`/`pe`/`xr`. Class strings are verbatim so the cards
 * render identically in both themes.
 */

const CHINA_FAMILY_THEME: PlanTheme = {
  gradient: 'from-primary to-primary/70',
  accentText: 'text-primary',
  accentBorder: 'border-primary/30',
  accentGlow: 'hover:shadow-lg hover:shadow-primary/10',
  icon: HouseHeart,
  iconClass: 'fill-primary/30',
  chipClass:
    'border-primary/45 bg-gradient-to-br from-primary/[0.18] to-primary/[0.06] dark:from-primary/[0.26] dark:to-primary/[0.1]',
};

const BASE = {
  gradient: 'from-primary to-primary/70',
  accentText: 'text-primary',
  accentBorder: 'border-primary/30',
  accentGlow: 'hover:shadow-lg hover:shadow-primary/10',
};

const THEME_KEYWORDS: Array<{ keyword: string; theme: PlanTheme }> = [
  { keyword: 'china 家庭', theme: CHINA_FAMILY_THEME },
  { keyword: 'global 家庭', theme: { ...BASE, icon: HouseHeart } },
  { keyword: 'china', theme: { ...BASE, icon: Zap } },
  { keyword: 'global', theme: { ...BASE, icon: Globe } },
  { keyword: 'family', theme: { ...BASE, icon: HouseHeart } },
];

const DEFAULT_THEME: PlanTheme = { ...BASE, icon: Star };

export function planTheme(name: string): PlanTheme {
  const lower = name.toLowerCase();
  for (const { keyword, theme } of THEME_KEYWORDS) {
    if (lower.includes(keyword)) return theme;
  }
  return DEFAULT_THEME;
}

/** Upstream's `fe` map: how the preview step labels the settlement.
 *  Labels live in the subscription copy table, keyed by `labelKey`. */
export const SWITCH_BADGES = {
  new: {
    labelKey: 'sub_badge_new',
    icon: CircleCheck,
    color: 'text-emerald-700 dark:text-emerald-400',
    bg: 'bg-emerald-500/10',
    border: 'border-emerald-500/20',
  },
  upgrade: {
    labelKey: 'sub_badge_upgrade',
    icon: TrendingUp,
    color: 'text-primary',
    bg: 'bg-primary/10',
    border: 'border-primary/20',
  },
  downgrade: {
    labelKey: 'sub_badge_downgrade',
    icon: TrendingDown,
    color: 'text-amber-700 dark:text-amber-400',
    bg: 'bg-amber-500/10',
    border: 'border-amber-500/20',
  },
  lateral: {
    labelKey: 'sub_badge_lateral',
    icon: CircleCheck,
    color: 'text-primary',
    bg: 'bg-primary/10',
    border: 'border-primary/20',
  },
} as const;

export type SwitchBadgeKey = keyof typeof SWITCH_BADGES;

/**
 * Upstream's `mr`, transcribed exactly: >= 1000 GB becomes a 1000-based TB label
 * with trailing zeros stripped (1750 -> "1.75 TB"), anything else stays in GB.
 * Deliberately not `formatPlanTraffic` (the pricing page's 1024-based variant).
 */
export function planTrafficLabel(traffic: number) {
  return traffic >= 1000 ? `${Number((traffic / 1000).toFixed(2))} TB` : `${traffic} GB`;
}

/** Upstream's `pe`: integers plain, everything else one decimal. */
export const planPriceLabel = formatPlanPrice;

/** Upstream's `xr`: rough watch-time estimate shown under the traffic chip. */
export function estimateWatchable(traffic: number) {
  return {
    episodes: Math.round(traffic / 4),
    movies: Math.round(traffic / 18),
  };
}

/** The five feature bullets every upstream card lists (`W`), as copy keys so
 *  the card can render them in the active locale instead of frozen Chinese. */
export const PLAN_FEATURES = [
  'sub_feature_ad_free',
  'sub_feature_quality',
  'sub_feature_sync',
  'sub_feature_devices',
  'sub_feature_community',
] as const;

/** Upstream's inline heroicons, copied path-for-path (its bundle inlines them). */
export const CHIP_PATHS = {
  upload:
    'M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5',
  globe:
    'M12 21a9.004 9.004 0 008.716-6.747M12 21a9.004 9.004 0 01-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 017.843 4.582M12 3a8.997 8.997 0 00-7.843 4.582m15.686 0A11.953 11.953 0 0112 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0121 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0112 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 013 12c0-1.605.42-3.113 1.157-4.418',
  users:
    'M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z',
  monitor:
    'M3.75 3v11.25A2.25 2.25 0 006 16.5h2.25M3.75 3h-1.5m1.5 0h16.5m0 0h1.5m-1.5 0v11.25A2.25 2.25 0 0118 16.5h-2.25m-7.5 0h7.5m-7.5 0l-1 3m8.5-3l1 3m0 0l.5 1.5m-.5-1.5h-9.5m0 0l-.5 1.5',
};
