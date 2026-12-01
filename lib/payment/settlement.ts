import { prisma } from '@/lib/prisma';
import { getRechargeCreditAmount, PAID_ORDER_STATUSES } from '@/lib/payment/order-types';
import { settleCommissionForOrder } from '@/lib/payment/commission';
import { notifyAdminOrder } from '@/lib/telegram-notify';

// Re-exported so existing callers keep importing these from `settlement`.
export { getRechargeCreditAmount, PAID_ORDER_STATUSES };

/**
 * Single source of truth for turning a paid recharge order into user balance.
 *
 * Both the gateway callbacks and the admin "manually mark as paid" action go
 * through here, so there is exactly one crediting rule and one idempotency
 * guard. Anything else (raw `balance.increment` in a route handler) will drift.
 */


export type PaymentLogInput = {
  orderId?: number | null;
  gateway: string;
  event: string;
  result: 'settled' | 'duplicate' | 'failed' | 'ignored' | 'manual';
  payload: unknown;
  message?: string | null;
  remoteAddr?: string | null;
};

/** Truncate huge payloads so a misbehaving gateway cannot bloat the table. */
const MAX_PAYLOAD_CHARS = 8000;

function serializePayload(payload: unknown): string {
  let text: string;
  if (typeof payload === 'string') {
    text = payload;
  } else {
    try {
      text = JSON.stringify(payload);
    } catch {
      text = String(payload);
    }
  }
  if (text === undefined || text === null) text = '';
  return text.length > MAX_PAYLOAD_CHARS ? `${text.slice(0, MAX_PAYLOAD_CHARS)}…[truncated]` : text;
}

/**
 * Persist the raw inbound callback. Never throws: a logging failure must not
 * break an otherwise valid settlement, or the gateway would keep retrying.
 */
export async function recordPaymentLog(input: PaymentLogInput): Promise<void> {
  try {
    await prisma.paymentLog.create({
      data: {
        orderId: input.orderId ?? null,
        gateway: input.gateway,
        event: input.event,
        result: input.result,
        payload: serializePayload(input.payload),
        message: input.message ? String(input.message).slice(0, 500) : null,
        remoteAddr: input.remoteAddr ? String(input.remoteAddr).slice(0, 64) : null,
      },
    });
  } catch (error) {
    console.error('[payment] failed to record payment log:', error);
  }
}

export type SettleResult =
  | { ok: true; state: 'settled'; credited: number; order: any }
  | { ok: true; state: 'duplicate'; credited: 0; order: any }
  | { ok: false; state: 'missing' | 'not_recharge' };

export type SettleOptions = {
  orderId: number;
  gateway: string;
  tradeNo?: string | null;
  /** Admin id when the settlement was triggered by hand from the console. */
  actorId?: number | null;
  note?: string | null;
  /** Skip the recharge-only guard, e.g. for manual handling of other types. */
  allowAnyType?: boolean;
  /** Callback source IP, recorded for audit on gateway notifications. */
  remoteAddr?: string | null;
};

/**
 * Idempotently settle one order: flip it to `completed` and credit the balance.
 *
 * The status flip uses `updateMany` with a `status notIn` guard inside a
 * transaction, so two simultaneous callbacks for the same order can never both
 * credit the user. The caller that loses the race gets `state: 'duplicate'`.
 */
export async function settleOrder(options: SettleOptions): Promise<SettleResult> {
  const order = await prisma.order.findUnique({ where: { id: options.orderId } });
  if (!order) return { ok: false, state: 'missing' };
  if (!options.allowAnyType && order.type !== 'recharge') return { ok: false, state: 'not_recharge' };

  const now = new Date();
  const manual = options.actorId != null;

  const settled = await prisma.$transaction(async (tx) => {
    // Atomic claim: only rows that are not already paid can transition.
    const claimed = await tx.order.updateMany({
      where: { id: order.id, status: { notIn: [...PAID_ORDER_STATUSES] } },
      data: {
        status: 'completed',
        paidAt: now,
        handledAt: now,
        ...(options.tradeNo ? { gatewayTradeNo: String(options.tradeNo).slice(0, 120) } : {}),
        ...(manual ? { handledBy: options.actorId } : {}),
        ...(options.note ? { statusNote: String(options.note).slice(0, 500) } : {}),
      },
    });

    if (claimed.count === 0) return { claimed: false, credited: 0 };

    const credited = getRechargeCreditAmount(order);
    await tx.user.update({
      where: { id: order.userId },
      data: { balance: { increment: credited } },
    });
    return { claimed: true, credited };
  });

  if (!settled.claimed) return { ok: true, state: 'duplicate', credited: 0, order };

  const fresh = await prisma.order.findUnique({ where: { id: order.id } });

  await recordPaymentLog({
    orderId: order.id,
    gateway: options.gateway,
    event: manual ? 'manual_settle' : 'notify',
    result: 'settled',
    payload: {
      orderId: order.id,
      userId: order.userId,
      amount: order.amount,
      credited: settled.credited,
      tradeNo: options.tradeNo ?? null,
      note: options.note ?? null,
      actorId: options.actorId ?? null,
    },
    message: manual ? '管理员手动确认到账' : null,
    remoteAddr: options.remoteAddr ?? null,
  });

  // Commission is idempotent per order and never throws, so a commission failure
  // cannot roll back a settlement that already credited the user.
  await settleCommissionForOrder(order.id);

  // Operator alert (「新订单/支付通知」). This is the single choke point for every
  // gateway callback plus the admin's manual settle, and the atomic claim above
  // guarantees it fires exactly once per order. Fire-and-forget: the money has
  // already been credited, so a dead bot must not 500 the gateway callback
  // (which would make the gateway retry and risk a duplicate credit attempt).
  if (fresh) void notifyAdminOrder(fresh);

  return { ok: true, state: 'settled', credited: settled.credited, order: fresh };
}

/**
 * Log a callback that was rejected or ignored without touching the order.
 * Kept separate so the failure reason is always discoverable from the console.
 */
export async function recordRejectedNotify(
  input: Omit<PaymentLogInput, 'result'> & { result?: PaymentLogInput['result'] }
): Promise<void> {
  await recordPaymentLog({ ...input, result: input.result ?? 'failed' });
}
