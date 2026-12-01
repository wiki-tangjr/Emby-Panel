import { prisma } from '@/lib/prisma';
import { EPay } from '@/lib/payment/epay';
import { MGate } from '@/lib/payment/mgate';
import { validateEPayNotify, validateMGateNotify } from '@/lib/payment/notify-validation';
import { settleOrder, recordPaymentLog } from '@/lib/payment/settlement';
import { getCurrencyDisplay } from '@/lib/currency-server';

/**
 * Replay a stored gateway callback (`PaymentLog`) on demand.
 *
 * Used by the admin "retry failed callback" action. It deliberately re-runs the
 * SAME verification the live notify handler does, using the order's current
 * payment-method config, then settles through the idempotent `settleOrder`.
 * This means a retry can now succeed when the original failure was caused by a
 * since-fixed config (wrong key, missing payment method), while a genuinely bad
 * signature still fails. It never bypasses verification to credit an order.
 *
 * epay/mgate store their complete signed params in `payload`, so they are fully
 * replayable. coinbase verifies an HMAC over the exact raw body, which is not
 * retained, so coinbase callbacks cannot be safely replayed and must use the
 * manual "确认到账" path instead.
 */

export type ReplayOutcome =
  | { ok: true; state: 'settled' | 'duplicate'; credited: number; message: string }
  | { ok: false; status: number; message: string };

const REPLAYABLE_GATEWAYS = ['epay', 'mgate'] as const;

function parsePayload(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function replayPaymentLog(
  log: { id: number; orderId: number | null; gateway: string; payload: string; result: string },
  actorId: number
): Promise<ReplayOutcome> {
  const gateway = log.gateway;

  if (!REPLAYABLE_GATEWAYS.includes(gateway as (typeof REPLAYABLE_GATEWAYS)[number])) {
    return {
      ok: false,
      status: 422,
      message:
        gateway === 'coinbase'
          ? 'Coinbase 回调按原始报文做 HMAC 验签，系统未留存可逐字节重放的原文，请改用「确认到账」人工补单。'
          : `网关 ${gateway} 的回调不支持一键重放，请改用「确认到账」人工补单。`,
    };
  }

  if (log.orderId == null) {
    return { ok: false, status: 422, message: '该回调没有关联订单，无法重放。' };
  }

  const order = await prisma.order.findUnique({ where: { id: log.orderId } });
  if (!order) {
    return { ok: false, status: 404, message: '关联订单不存在，无法重放。' };
  }

  let details: any = {};
  try {
    details = order.details ? JSON.parse(order.details) : {};
  } catch {
    details = {};
  }
  const paymentMethod = await prisma.paymentMethod.findUnique({
    where: { id: details.payment_method_id ?? details.paymentMethodId },
  });
  if (!paymentMethod) {
    return { ok: false, status: 422, message: '订单关联的支付方式配置已不存在，无法重放验签。' };
  }

  const params = parsePayload(log.payload);
  if (!params || typeof params !== 'object') {
    return { ok: false, status: 422, message: '回调原文已损坏或被截断，无法重放。' };
  }

  let config: any;
  try {
    config = JSON.parse(paymentMethod.config);
  } catch {
    return { ok: false, status: 422, message: '支付方式配置不是合法 JSON，无法验签。' };
  }

  const p = params as Record<string, any>;

  // Re-verify the stored params against the CURRENT config.
  const verified =
    gateway === 'epay' ? new EPay(config).verify(p) : new MGate(config).verify(p);

  if (!verified) {
    await recordPaymentLog({
      orderId: order.id,
      gateway,
      event: 'retry',
      result: 'failed',
      payload: { sourceLogId: log.id, params },
      message: '一键重试：签名校验仍未通过',
    });
    return { ok: false, status: 422, message: '重放后签名校验仍失败，请核对支付方式密钥配置。' };
  }

  // A valid signature only proves the gateway sent the payload. The retry path
  // must enforce the same order/merchant/amount/currency binding as live
  // callbacks, otherwise an operator click could bypass those checks.
  const binding = gateway === 'epay'
    ? validateEPayNotify(p, order, config)
    : validateMGateNotify(p, order, config);

  if (!binding.ok) {
    await recordPaymentLog({
      orderId: order.id,
      gateway,
      event: 'retry',
      result: 'failed',
      payload: { sourceLogId: log.id, params },
      message: `一键重试：${binding.message}`,
    });
    return { ok: false, status: 422, message: `重放后${binding.message}，已拒绝结算。` };
  }

  const result = await settleOrder({
    orderId: order.id,
    gateway,
    tradeNo: binding.tradeNo,
    actorId,
    note: `一键重试回调 #${log.id}`,
  });

  if (!result.ok) {
    return {
      ok: false,
      status: result.state === 'not_recharge' ? 422 : 404,
      message: result.state === 'not_recharge' ? '订单类型不是充值，无法结算。' : '订单不存在。',
    };
  }

  // 入账金额是钱包单位（settleOrder 走 getRechargeCreditAmount），符号跟随设置。
  const { symbol } = await getCurrencyDisplay();
  return {
    ok: true,
    state: result.state,
    credited: result.credited,
    message:
      result.state === 'settled'
        ? `重试成功，已入账 ${symbol}${result.credited.toFixed(2)}。`
        : '该订单此前已结算，重试未重复入账。',
  };
}
