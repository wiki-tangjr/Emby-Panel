export type PublicPlan = {
  id: number;
  name: string;
  price: number;
  cycle?: string | null;
  duration: number;
  traffic: number;
  features?: string | null;
  isPopular?: boolean;
  sortOrder?: number;
  isActive?: boolean;
  // Plan tier metadata mirrored from the upstream pricing page.
  yearlyPrice?: number | null;
  summary?: string | null;
  cnOptimized?: boolean;
  isFamily?: boolean;
  memberQuota?: number;
  // Upstream's plan cards advertise a concurrent-stream cap (0 = 不限) and a
  // login-device cap, so both are surfaced to the subscription page verbatim.
  activeVideoDeliveryLimit?: number;
  loginDeviceLimit?: number;
};

/**
 * Generated teams have an explicit cycle marker. Older team rows used an
 * ordinary billing cycle with non-family seats; retain that representation,
 * while family seats must never grant team-only controls.
 */
export function getPlanType(plan?: Pick<PublicPlan, 'cycle' | 'isFamily' | 'memberQuota'> | null): 'team' | 'family' | 'personal' {
  if (!plan) return 'personal';
  if (plan.cycle === 'team') return 'team';
  if (plan.isFamily) return 'family';
  return Number(plan.memberQuota ?? 0) > 0 ? 'team' : 'personal';
}

export const fallbackPlans: PublicPlan[] = [
  {
    id: -1,
    name: 'Global 国际版',
    price: 1.2,
    yearlyPrice: 13.2,
    cycle: 'month',
    duration: 30,
    traffic: 500,
    isPopular: false,
    sortOrder: 10,
    isActive: true,
    summary: '轻量入门，随时灵活订阅',
    cnOptimized: false,
    isFamily: false,
    memberQuota: 0,
    activeVideoDeliveryLimit: 0,
    loginDeviceLimit: 10,
    features: JSON.stringify(['全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持']),
  },
  {
    id: -2,
    name: 'China 优化版',
    price: 4,
    yearlyPrice: 44,
    cycle: 'month',
    duration: 30,
    traffic: 700,
    isPopular: true,
    sortOrder: 20,
    isActive: true,
    summary: '国内优化 + 国际双线路，大陆直连更稳定',
    cnOptimized: true,
    isFamily: false,
    memberQuota: 0,
    activeVideoDeliveryLimit: 0,
    loginDeviceLimit: 10,
    features: JSON.stringify(['全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持']),
  },
  {
    id: -3,
    name: 'Global 代理商版',
    price: 3.6,
    yearlyPrice: 39.6,
    cycle: 'month',
    duration: 30,
    traffic: 1500,
    isPopular: false,
    sortOrder: 30,
    isActive: true,
    summary: '代理商流量池，可开 2 个下级账号，共 3 个业务席位',
    cnOptimized: false,
    isFamily: true,
    memberQuota: 2,
    activeVideoDeliveryLimit: 0,
    loginDeviceLimit: 10,
    features: JSON.stringify(['可开 2 个下级账号，共 3 个业务席位', '全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持']),
  },
  {
    id: -4,
    name: 'China 代理商版',
    price: 9.9,
    yearlyPrice: 108.9,
    cycle: 'month',
    duration: 30,
    traffic: 1750,
    isPopular: false,
    sortOrder: 40,
    isActive: true,
    summary: '国内优化 + 国际双线路，代理商流量池支持 2 个下级账号',
    cnOptimized: true,
    isFamily: true,
    memberQuota: 2,
    activeVideoDeliveryLimit: 0,
    loginDeviceLimit: 10,
    features: JSON.stringify(['可开 2 个下级账号，共 3 个业务席位', '全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持']),
  },
];

export function parsePlanFeatures(value?: string | null) {
  if (!value) return [];

  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item).trim()).filter(Boolean);
    }
  } catch {
    // Fall through to line/comma parsing.
  }

  return value
    .split(/\n|,|，/)
    .map((item) => item.replace(/^[-✅✔\s]+/, '').trim())
    .filter(Boolean);
}

export function formatTrafficGB(value: number) {
  if (!value || value <= 0) return '不限量';
  if (value >= 1024) {
    const tb = value / 1024;
    return `${tb % 1 === 0 ? tb.toFixed(0) : tb.toFixed(1)} TB`;
  }
  return `${value} GB`;
}

export function getDurationLabel(days: number, locale = 'zh') {
  const labels = {
    zh: { permanent: '长期', year: '年', month: '个月', day: '天' },
    'zh-TW': { permanent: '長期', year: '年', month: '個月', day: '天' },
    en: { permanent: 'Ongoing', year: 'year', month: 'month', day: 'day' },
    ko: { permanent: '상시', year: '년', month: '개월', day: '일' },
    ja: { permanent: '無期限', year: '年', month: 'か月', day: '日' },
  }[locale] || { permanent: '长期', year: '年', month: '个月', day: '天' };

  const format = (value: number, unit: string) => (
    locale === 'en' && value !== 1 ? `${value} ${unit}s` : `${value} ${unit}`
  );

  if (!days || days <= 0) return labels.permanent;
  if (days % 365 === 0) return format(days / 365, labels.year);
  if (days % 30 === 0) return format(days / 30, labels.month);
  return format(days, labels.day);
}

export function estimateUsage(traffic: number) {
  if (!traffic || traffic <= 0) {
    return { episodes: '不限', movies: '不限' };
  }
  return {
    episodes: String(Math.max(1, Math.round(traffic / 4))),
    movies: String(Math.max(1, Math.round(traffic / 18))),
  };
}

/**
 * Pricing-page price formatter matching upstream exactly: integers render with no
 * decimals, everything else with one (not two). Kept separate from
 * `formatWalletAmount` (lib/currency.ts), which always shows cents because that
 * one formats ledger money rather than a marketing price.
 */
export function formatPlanPrice(value: number) {
  const safe = Number.isFinite(value) ? value : 0;
  return safe % 1 === 0 ? safe.toFixed(0) : safe.toFixed(1);
}

/**
 * Pricing-page traffic label matching upstream: >= 1000 GB converts to TB using a
 * 1000 divisor with up to 2 decimals and trailing zeros stripped (1750 -> "1.75 TB").
 * `formatTrafficGB` uses a 1024 divisor and is intentionally left alone.
 */
export function formatPlanTraffic(traffic: number) {
  if (!traffic || traffic <= 0) return '';
  if (traffic >= 1000) return `${Number((traffic / 1000).toFixed(2))} TB`;
  return `${traffic} GB`;
}

/** Raw shape of a plan row as returned by the public/admin plan APIs. */
type RawPlan = {
  id?: unknown;
  name?: unknown;
  price?: unknown;
  cycle?: unknown;
  duration?: unknown;
  traffic?: unknown;
  features?: unknown;
  isPopular?: unknown;
  sortOrder?: unknown;
  isActive?: unknown;
  yearlyPrice?: unknown;
  summary?: unknown;
  cnOptimized?: unknown;
  isFamily?: unknown;
  memberQuota?: unknown;
  activeVideoDeliveryLimit?: unknown;
  loginDeviceLimit?: unknown;
};

export function normalizePlans(plans: unknown): PublicPlan[] {
  if (!Array.isArray(plans)) return fallbackPlans;

  const normalized = plans
    .map((raw: RawPlan) => ({
      id: Number(raw.id),
      name: String(raw.name ?? '').trim(),
      price: Number(raw.price ?? 0),
      cycle: typeof raw.cycle === 'string' ? raw.cycle : null,
      duration: Number(raw.duration ?? 0),
      traffic: Number(raw.traffic ?? 0),
      features: typeof raw.features === 'string' ? raw.features : '',
      isPopular: Boolean(raw.isPopular),
      sortOrder: Number(raw.sortOrder ?? 0),
      isActive: raw.isActive !== false,
      yearlyPrice: raw.yearlyPrice == null ? null : Number(raw.yearlyPrice),
      summary: raw.summary == null ? null : String(raw.summary),
      cnOptimized: Boolean(raw.cnOptimized),
      isFamily: Boolean(raw.isFamily),
      memberQuota: Number(raw.memberQuota ?? 0),
      activeVideoDeliveryLimit: Number(raw.activeVideoDeliveryLimit ?? 0),
      loginDeviceLimit: Number(raw.loginDeviceLimit ?? 10),
    }))
    .filter((item) => Number.isFinite(item.id) && item.name && item.isActive);

  return normalized.length > 0 ? normalized : fallbackPlans;
}
