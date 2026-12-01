import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { PAID_ORDER_STATUSES, getRechargeCreditAmount } from '@/lib/payment/order-types';

/**
 * Invite commission settlement.
 *
 * Design rules (all enforced here so callers stay dumb):
 * - One `CommissionLog` row per order. `orderId` is unique, so a retried
 *   callback, a manual settle and the background sweep can all call
 *   `settleCommissionForOrder` and only the first one pays out.
 * - The base amount is what the invitee really spent: recharge orders use the
 *   principal (fee excluded) via `getRechargeCreditAmount`, everything else uses
 *   the order amount.
 * - `commission_scope` decides whether recharges or service consumption is the
 *   commissionable event. The default is consumption only, because a recharge
 *   credited to balance is later spent through a plan_purchase order and paying
 *   both would commission the same money twice.
 * - The payout target follows `disable_withdraw`: when withdrawals are off the
 *   commission lands directly in the user's balance, otherwise in the separate
 *   rebate wallet (`commissionBalance`).
 */

export const COMMISSION_ORDER_TYPES = {
  recharge: ['recharge'],
  consumption: ['plan_purchase', 'plan_switch', 'traffic'],
} as const;

export type CommissionScope = 'consumption' | 'recharge' | 'both';

export type CommissionConfig = {
  /** Global default percentage. */
  rate: number;
  scope: CommissionScope;
  firstTimeOnly: boolean;
  /** True when payouts are disabled and commission goes straight to balance. */
  withdrawDisabled: boolean;
};

const SETTING_KEYS = [
  'invite_commission_rate',
  'commission_scope',
  'commission_first_time_only',
  'disable_withdraw',
] as const;

function parseRate(value?: string | null): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(100, parsed));
}

function parseScope(value?: string | null): CommissionScope {
  return value === 'recharge' || value === 'both' ? value : 'consumption';
}

export async function getCommissionConfig(): Promise<CommissionConfig> {
  const settings = await prisma.systemSetting.findMany({
    where: { key: { in: [...SETTING_KEYS] } },
  });
  const config = Object.fromEntries(settings.map((item) => [item.key, item.value]));
  return {
    rate: parseRate(config.invite_commission_rate),
    scope: parseScope(config.commission_scope),
    firstTimeOnly: config.commission_first_time_only === 'true',
    withdrawDisabled: config.disable_withdraw === 'true',
  };
}

function commissionableTypes(scope: CommissionScope): string[] {
  if (scope === 'both') return [...COMMISSION_ORDER_TYPES.recharge, ...COMMISSION_ORDER_TYPES.consumption];
  return [...COMMISSION_ORDER_TYPES[scope]];
}

/** Round to cents; sub-cent commissions are dropped instead of accumulating dust. */
function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function baseAmount(order: { amount: number; type: string; details?: string | null }): number {
  if (order.type === 'recharge') return getRechargeCreditAmount(order);
  return Number(order.amount || 0);
}

export type CommissionState =
  | 'settled'
  | 'duplicate'
  | 'missing_order'
  | 'unpaid'
  | 'not_commissionable'
  | 'no_inviter'
  | 'first_time_only'
  | 'zero_rate'
  | 'self_referral';

export type CommissionResult = {
  state: CommissionState;
  amount: number;
  rate: number;
  target: 'balance' | 'commission';
  inviterId?: number;
};

type OrderRow = {
  id: number;
  userId: number;
  amount: number;
  type: string;
  status: string;
  details?: string | null;
};

const skipped = (state: CommissionState): CommissionResult => ({
  state,
  amount: 0,
  rate: 0,
  target: 'commission',
});

/** Effective percentage for one inviter: per-user override wins over global. */
export function effectiveRate(inviter: { commissionRate?: number | null }, config: CommissionConfig): number {
  const override = inviter.commissionRate;
  if (override == null || !Number.isFinite(Number(override))) return config.rate;
  return Math.max(0, Math.min(100, Number(override)));
}

/**
 * Idempotently pay the inviter for one order. Never throws: a commission
 * failure must not roll back an otherwise valid payment settlement.
 */
export async function settleCommissionForOrder(orderId: number): Promise<CommissionResult> {
  try {
    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return skipped('missing_order');
    return await settleCommission(order);
  } catch (error) {
    console.error('[commission] settle failed for order', orderId, error);
    return skipped('duplicate');
  }
}

async function settleCommission(order: OrderRow): Promise<CommissionResult> {
  if (!(PAID_ORDER_STATUSES as readonly string[]).includes(order.status)) return skipped('unpaid');

  const config = await getCommissionConfig();
  if (!commissionableTypes(config.scope).includes(order.type)) return skipped('not_commissionable');

  const invitee = await prisma.user.findUnique({
    where: { id: order.userId },
    select: { id: true, inviterId: true },
  });
  if (!invitee?.inviterId) return skipped('no_inviter');
  if (invitee.inviterId === invitee.id) return skipped('self_referral');

  const inviter = await prisma.user.findUnique({
    where: { id: invitee.inviterId },
    select: { id: true, commissionRate: true },
  });
  if (!inviter) return skipped('no_inviter');

  const rate = effectiveRate(inviter, config);
  if (rate <= 0) return skipped('zero_rate');

  const base = baseAmount(order);
  if (!Number.isFinite(base) || base <= 0) return skipped('not_commissionable');

  if (config.firstTimeOnly) {
    const existing = await prisma.commissionLog.count({ where: { inviteeId: invitee.id, status: 'settled' } });
    if (existing > 0) return skipped('first_time_only');
  }

  const amount = roundCents(base * (rate / 100));
  if (amount <= 0) return skipped('zero_rate');

  const target = config.withdrawDisabled ? 'balance' : 'commission';
  // Explicit branches keep Prisma's field-level typing instead of a computed key.
  const credit = (tx: Prisma.TransactionClient, userId: number, value: number) =>
    target === 'balance'
      ? tx.user.update({ where: { id: userId }, data: { balance: { increment: value } } })
      : tx.user.update({ where: { id: userId }, data: { commissionBalance: { increment: value } } });

  const paid: boolean = await prisma.$transaction(async (tx): Promise<boolean> => {
    // Unique `orderId` is the atomic claim. SQLite has no `skipDuplicates` on
    // createMany, so insert one row and treat a unique violation as "already paid".
    try {
      await tx.commissionLog.create({
        data: {
          orderId: order.id,
          inviterId: inviter.id,
          inviteeId: invitee.id,
          amount,
          rate,
          orderAmount: base,
          target,
          status: 'settled',
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
      throw error;
    }

    await credit(tx, inviter.id, amount);
    return true;
  });

  if (!paid) return { state: 'duplicate', amount: 0, rate, target, inviterId: inviter.id };
  return { state: 'settled', amount, rate, target, inviterId: inviter.id };
}

/**
 * Undo the commission for an order an admin later cancelled/refunded.
 * The inviter's wallet is debited but never pushed below zero.
 */
export async function reverseCommissionForOrder(orderId: number): Promise<{ reversed: boolean; amount: number }> {
  const log = await prisma.commissionLog.findUnique({ where: { orderId } });
  if (!log || log.status === 'reversed') return { reversed: false, amount: 0 };

  const toBalance = log.target === 'balance';
  await prisma.$transaction(async (tx) => {
    const inviter = await tx.user.findUnique({
      where: { id: log.inviterId },
      select: { balance: true, commissionBalance: true },
    });
    const current = Number(toBalance ? inviter?.balance ?? 0 : inviter?.commissionBalance ?? 0);
    const next = Math.max(0, roundCents(current - log.amount));
    await tx.user.update({
      where: { id: log.inviterId },
      data: toBalance ? { balance: next } : { commissionBalance: next },
    });
    await tx.commissionLog.update({ where: { id: log.id }, data: { status: 'reversed' } });
  });

  return { reversed: true, amount: log.amount };
}

/**
 * Safety net for orders that reached a paid status before this feature existed,
 * or where a hook failed. Cheap: only looks at paid orders with no ledger row.
 */
export async function reconcileCommissions(limit = 200): Promise<{ scanned: number; settled: number }> {
  const config = await getCommissionConfig();
  const types = commissionableTypes(config.scope);

  // Anti-join via the ledger: `Order` carries no commission relation, so read the
  // already-booked order ids first and exclude them.
  const booked = await prisma.commissionLog.findMany({ select: { orderId: true }, take: 5000 });
  const settledIds = [...new Set(booked.map((row) => row.orderId))];

  const candidates = await prisma.order.findMany({
    where: {
      status: { in: [...PAID_ORDER_STATUSES] },
      type: { in: types },
      amount: { gt: 0 },
      id: { notIn: settledIds },
    },
    orderBy: { id: 'asc' },
    take: limit,
  });

  let settled = 0;
  for (const order of candidates) {
    const result = await settleCommission(order);
    if (result.state === 'settled') settled += 1;
  }
  return { scanned: candidates.length, settled };
}
