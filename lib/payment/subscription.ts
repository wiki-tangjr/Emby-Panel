import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import { BusinessError } from '@/lib/business-error';

/**
 * Shared subscription math for the upstream-style checkout.
 *
 * `POST /api/shop/purchase` (new/renew) and `POST /api/shop/switch` (change plan)
 * both price a plan the same way: a months slider, an optional percentage coupon
 * and a prorated credit for the unused part of the current plan. Keeping it in
 * one place means the dialog preview and the committed charge can never disagree.
 */

export const MIN_MONTHS = 1;
export const MAX_MONTHS = 12;

/** Switch kinds upstream's badge map (`fe`) renders, plus our own renew/new. */
export type SubscriptionSwitchType = 'new' | 'upgrade' | 'downgrade' | 'lateral';

/**
 * Direction implied by the two plans' own prices.
 *
 * Used when 「开启折抵方案」 is off: with no credit there is nothing to net, so the
 * money-based rule below would label *every* switch 「升级套餐」, including a move
 * to a cheaper plan. The badge has to describe the plan change, not the invoice.
 */
export function planPriceDirection(fromPrice: number, toPrice: number): SubscriptionSwitchType {
  if (toPrice > fromPrice) return 'upgrade';
  if (toPrice < fromPrice) return 'downgrade';
  return 'lateral';
}

export type PricedPlan = {
  id: number;
  name: string;
  price: number;
  yearlyPrice: number | null;
  duration: number;
  traffic: number;
};

export type CouponRow = {
  id: number;
  code: string;
  discountPercent: number;
  totalCount: number;
  usedCount: number;
  isActive: boolean;
  applicablePlanIds: string;
};

export type Settlement = {
  /** Money owed for the new plan after the coupon. */
  newTotalAmount: number;
  /** Portion of the old plan credited back against the charge. */
  refundAmount: number;
  /** What the wallet actually pays (never negative). */
  payableAmount: number;
  /** Overpayment returned to the balance when switching down. */
  refundableAmount: number;
  switchType: SubscriptionSwitchType;
  couponCode: string | null;
  couponDiscount: number;
  months: number;
  days: number;
};

export function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function clampMonths(value: unknown): number {
  const months = Number(value);
  if (!Number.isFinite(months)) return 1;
  return Math.min(MAX_MONTHS, Math.max(MIN_MONTHS, Math.round(months)));
}

/**
 * Days bought for `months`. A full year is a real year (365d) so the 年付 price
 * buys what its label promises; anything else stacks the plan's own cycle.
 */
export function daysForMonths(plan: PricedPlan, months: number): number {
  const base = plan.duration > 0 ? plan.duration : 30;
  if (months % 12 === 0) return (months / 12) * 365;
  return base * months;
}

/** Monthly price, or the discounted yearly price when 12 months is selected. */
export function listAmount(plan: PricedPlan, months: number): number {
  if (months === 12 && plan.yearlyPrice && plan.yearlyPrice > 0) {
    return round2(plan.yearlyPrice);
  }
  return round2(plan.price * months);
}

export function parseApplicablePlanIds(raw: string): number[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  } catch {
    return [];
  }
}

export type CouponLookup =
  | { ok: true; coupon: CouponRow; discountPercent: number }
  | { ok: false; msg: string };

/**
 * Resolve a coupon code for a plan. Upstream stores `discount_percent` as the
 * percent taken OFF (25.5 → 打 74.5 折) and rejects inactive, exhausted or
 * plan-restricted codes with a `msg` the dialog can show verbatim.
 */
export async function resolveCoupon(code: unknown, planId: number): Promise<CouponLookup> {
  const trimmed = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!trimmed) return { ok: false, msg: '优惠码不能为空' };

  const coupon = await prisma.coupon.findUnique({ where: { code: trimmed } });
  if (!coupon) return { ok: false, msg: '优惠码不存在' };
  if (!coupon.isActive) return { ok: false, msg: '优惠码已禁用' };

  const remaining = coupon.totalCount - coupon.usedCount;
  if (remaining <= 0) return { ok: false, msg: '优惠码已被用完' };

  const allowed = parseApplicablePlanIds(coupon.applicablePlanIds);
  if (allowed.length > 0 && !allowed.includes(planId)) {
    return { ok: false, msg: '该优惠码不适用于此套餐' };
  }

  const percent = Number(coupon.discountPercent);
  if (!Number.isFinite(percent) || percent <= 0) {
    return { ok: false, msg: '优惠码配置有误' };
  }

  return { ok: true, coupon, discountPercent: Math.min(100, percent) };
}

/**
 * Atomically reserve one coupon use inside the caller's write transaction.
 *
 * `resolveCoupon` is still used for previews and for returning friendly errors,
 * but its remaining-count check is only a snapshot. The conditional increment
 * below is the authoritative guard: concurrent checkouts can never push
 * `usedCount` past `totalCount`, and the caller's transaction rolls back the
 * charge if the reservation fails.
 */
export async function reserveCoupon(
  tx: Prisma.TransactionClient,
  code: string,
  planId: number,
  expected?: { totalCount: number; discountPercent: number },
): Promise<CouponRow> {
  const coupon = await tx.coupon.findUnique({ where: { code } });
  if (!coupon) throw new BusinessError('优惠码不存在');
  if (!coupon.isActive) throw new BusinessError('优惠码已禁用');
  if (expected && coupon.totalCount !== expected.totalCount) {
    throw new BusinessError('优惠码配置已变化，请刷新后重试');
  }
  if (expected && coupon.discountPercent !== expected.discountPercent) {
    throw new BusinessError('优惠码配置已变化，请刷新后重试');
  }

  const claimed = await tx.coupon.updateMany({
    where: {
      id: coupon.id,
      code,
      totalCount: coupon.totalCount,
      isActive: true,
      usedCount: { lt: coupon.totalCount },
    },
    data: { usedCount: { increment: 1 } },
  });

  if (claimed.count !== 1) throw new BusinessError('优惠码已被用完');

  const allowed = parseApplicablePlanIds(coupon.applicablePlanIds);
  if (allowed.length > 0 && !allowed.includes(planId)) {
    throw new BusinessError('该优惠码不适用于此套餐');
  }
  return coupon;
}

export type SettleInput = {
  plan: PricedPlan;
  months: number;
  /** Already-resolved percent OFF, or null when no coupon applies. */
  discountPercent: number | null;
  couponCode?: string | null;
  /** Unused value of the current subscription, already prorated and capped. */
  credit?: number;
  /** True when the current active plan is the same one being bought (续费). */
  isRenew?: boolean;
  hasActivePlan?: boolean;
  /**
   * Caller-computed direction. Only set when the money-based rule cannot apply
   * (see `planPriceDirection`), so the default behaviour never shifts.
   */
  switchTypeOverride?: SubscriptionSwitchType;
};

export function settle(input: SettleInput): Settlement {
  const list = listAmount(input.plan, input.months);
  const discountPercent = input.discountPercent ?? 0;
  const couponDiscount = discountPercent > 0 ? round2((list * discountPercent) / 100) : 0;
  const newTotalAmount = round2(list - couponDiscount);
  const credit = round2(Math.max(0, input.credit ?? 0));
  const net = round2(newTotalAmount - credit);

  const switchType: SubscriptionSwitchType = input.isRenew || !input.hasActivePlan
    ? 'new'
    : (input.switchTypeOverride ??
      (net > 0 ? 'upgrade' : net < 0 ? 'downgrade' : 'lateral'));

  return {
    newTotalAmount,
    refundAmount: credit,
    payableAmount: Math.max(0, net),
    refundableAmount: net < 0 ? round2(-net) : 0,
    switchType,
    couponCode: couponDiscount > 0 ? input.couponCode ?? null : null,
    couponDiscount,
    months: input.months,
    days: daysForMonths(input.plan, input.months),
  };
}

/** Upstream-shaped JSON body the dialog renders (`x.new_total_amount` etc.). */
export type ApiSettlement = {
  switch_type: SubscriptionSwitchType;
  new_total_amount: number;
  payable_amount: number;
  refund_amount: number;
  refundable_amount: number;
  coupon_code: string | null;
  coupon_discount: number;
  months: number;
  days: number;
};

export function toApiSettlement<T extends Record<string, unknown>>(
  settlement: Settlement,
  extra?: T,
): ApiSettlement & T {
  return {
    switch_type: settlement.switchType,
    new_total_amount: settlement.newTotalAmount,
    payable_amount: settlement.payableAmount,
    refund_amount: settlement.refundAmount,
    refundable_amount: settlement.refundableAmount,
    coupon_code: settlement.couponCode,
    coupon_discount: settlement.couponDiscount,
    months: settlement.months,
    days: settlement.days,
    ...(extra ?? ({} as T)),
  };
}
