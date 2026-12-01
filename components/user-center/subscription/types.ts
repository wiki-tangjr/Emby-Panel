import type { LucideIcon } from 'lucide-react';
import type { PublicPlan } from '@/lib/plan-utils';

/**
 * Upstream's subscription-plan API row (`$e()` → `/api/v1/subscriptions/plans`).
 * The page renders these exact keys, so our `/api/public/plans` rows are mapped
 * into this shape instead of being read directly.
 */
export type UpPlan = {
  id: number;
  name: string;
  plan_type: 'personal' | 'family' | 'team';
  monthly_price: number;
  yearly_price: number;
  traffic_limit: number;
  team_traffic_limit?: number | null;
  member_quota?: number;
  order_type?: 'premium' | 'standard' | null;
  active_video_delivery_limit: number;
  login_device_limit: number;
  is_active: boolean;
};

/** Settlement object both `POST /api/shop/purchase` and `/api/shop/switch` return. */
export type SettlementData = {
  switch_type: 'new' | 'upgrade' | 'downgrade' | 'lateral';
  new_total_amount: number;
  payable_amount: number;
  refund_amount: number;
  refundable_amount: number;
  coupon_code: string | null;
  coupon_discount: number;
  months: number;
  days: number;
  plan_id?: number;
  plan_name?: string;
  list_amount?: number;
  balance_before?: number;
  balance_after?: number;
  expire_after?: string;
  is_renew?: boolean;
  order_id?: number;
};

export type PlanTheme = {
  gradient: string;
  accentText: string;
  accentBorder: string;
  accentGlow: string;
  icon: LucideIcon;
  iconClass?: string;
  chipClass?: string;
};

/**
 * Local plans only carry `isFamily` / `cnOptimized`, so upstream's `plan_type`
 * and `order_type` are derived from them here once and never re-guessed.
 */
export function toUpPlan(plan: PublicPlan): UpPlan {
  return {
    id: plan.id,
    name: plan.name,
    plan_type: plan.isFamily ? 'family' : 'personal',
    monthly_price: Number(plan.price) || 0,
    yearly_price: Number(plan.yearlyPrice ?? 0) || 0,
    traffic_limit: Number(plan.traffic) || 0,
    team_traffic_limit: null,
    member_quota: Number(plan.memberQuota ?? 0) || 0,
    order_type: plan.cnOptimized ? 'premium' : 'standard',
    active_video_delivery_limit: Number(plan.activeVideoDeliveryLimit ?? 0) || 0,
    login_device_limit: Number(plan.loginDeviceLimit ?? 10) || 10,
    is_active: plan.isActive !== false,
  };
}

/** Upstream's `hr()` ordering: personal plans first, then cheapest first. */
export function sortUpPlans(plans: UpPlan[]) {
  return [...plans].sort((a, b) =>
    a.plan_type === 'personal' && b.plan_type !== 'personal'
      ? -1
      : a.plan_type !== 'personal' && b.plan_type === 'personal'
        ? 1
        : a.monthly_price - b.monthly_price,
  );
}

/**
 * Upstream's `cr()`: a mainland, non-family plan is what the 推荐 badge points
 * at when no personal plan costs exactly $4.
 */
export function isCnPersonal(name: string) {
  const lower = name.toLowerCase();
  return lower.includes('china') && !lower.includes('family');
}

/** Index of the recommended card (`M` in `hr()`), including its fallbacks. */
export function recommendedIndex(plans: UpPlan[]) {
  const exact = plans.findIndex((plan) => plan.plan_type === 'personal' && plan.monthly_price === 4);
  if (exact !== -1) return exact;
  const cn = plans.findIndex((plan) => isCnPersonal(plan.name));
  return cn !== -1 ? cn : Math.floor((plans.length - 1) / 2);
}
