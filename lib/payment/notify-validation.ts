/**
 * Settlement-bound checks shared by live gateway notifications and the admin
 * callback replay.
 *
 * Signature verification proves a payload came from the gateway. It does not
 * prove which order, merchant or amount the gateway is reporting, so every
 * callback must also be bound to the locally-created order before settlement.
 */

export type NotifyBindingFailure = {
  ok: false;
  event: 'order_mismatch' | 'merchant_mismatch' | 'amount_mismatch' | 'currency_mismatch';
  message: string;
};

export type NotifyBindingResult =
  | { ok: true; tradeNo: string | null }
  | NotifyBindingFailure;

export type CoinbaseNotifyEvent = {
  type?: unknown;
  data?: {
    id?: unknown;
    code?: unknown;
    metadata?: { order_id?: unknown };
    pricing?: { local?: { amount?: unknown; currency?: unknown } };
  };
};

type OrderIdentity = { id: number; amount: number };

/** Parse a money value without binary floating-point rounding surprises. */
function moneyToCents(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;

  const fraction = match[3] ?? '';
  // Fiat gateways report cents. Extra zeroes are harmless, extra precision is
  // not silently rounded because that could hide a fraudulent amount.
  if (fraction.length > 2 && /[1-9]/.test(fraction.slice(2))) return null;

  const whole = Number(match[2]);
  const cents = whole * 100 + Number((fraction + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return match[1] === '-' ? -cents : cents;
}

function sameIdentifier(actual: unknown, expected: unknown): boolean {
  if (expected === null || expected === undefined || String(expected).trim() === '') return false;
  return String(actual ?? '').trim() === String(expected).trim();
}

function sameAmount(actual: unknown, expected: number): boolean {
  const actualCents = moneyToCents(actual);
  const expectedCents = moneyToCents(expected);
  return actualCents !== null && expectedCents !== null && actualCents === expectedCents;
}

function sameCurrency(actual: unknown, expected: unknown): boolean {
  if (expected === null || expected === undefined || String(expected).trim() === '') return false;
  return String(actual ?? '').trim().toUpperCase() === String(expected).trim().toUpperCase();
}

function tradeNo(...values: unknown[]): string | null {
  for (const value of values) {
    if (value !== null && value !== undefined && String(value).trim() !== '') return String(value);
  }
  return null;
}

export function validateEPayNotify(
  params: Record<string, unknown>,
  order: OrderIdentity,
  config: Record<string, unknown>
): NotifyBindingResult {
  if (!sameIdentifier(params.out_trade_no, order.id)) {
    return { ok: false, event: 'order_mismatch', message: '回调订单号与本地订单不一致' };
  }
  if (!sameIdentifier(params.pid, config.pid)) {
    return { ok: false, event: 'merchant_mismatch', message: '回调商户号与支付方式配置不一致' };
  }
  if (!sameAmount(params.money, order.amount)) {
    return { ok: false, event: 'amount_mismatch', message: '回调金额与订单金额不一致' };
  }
  return { ok: true, tradeNo: tradeNo(params.trade_no, params.transaction_id) };
}

export function validateMGateNotify(
  params: Record<string, unknown>,
  order: OrderIdentity,
  config: Record<string, unknown>
): NotifyBindingResult {
  if (!sameIdentifier(params.order_id, order.id)) {
    return { ok: false, event: 'order_mismatch', message: '回调订单号与本地订单不一致' };
  }
  if (!sameIdentifier(params.appid, config.app_id)) {
    return { ok: false, event: 'merchant_mismatch', message: '回调应用 ID 与支付方式配置不一致' };
  }
  if (!sameAmount(params.amount, order.amount)) {
    return { ok: false, event: 'amount_mismatch', message: '回调金额与订单金额不一致' };
  }
  if (!sameCurrency(params.currency, config.source_currency || 'CNY')) {
    return { ok: false, event: 'currency_mismatch', message: '回调币种与订单币种不一致' };
  }
  return { ok: true, tradeNo: tradeNo(params.trade_no, params.transaction_id) };
}

export function validateCoinbaseNotify(
  event: CoinbaseNotifyEvent,
  order: OrderIdentity
): NotifyBindingResult {
  const metadataOrderId = event?.data?.metadata?.order_id;
  if (!sameIdentifier(metadataOrderId, order.id)) {
    return { ok: false, event: 'order_mismatch', message: '回调订单号与本地订单不一致' };
  }

  const local = event?.data?.pricing?.local;
  if (!sameAmount(local?.amount, order.amount)) {
    return { ok: false, event: 'amount_mismatch', message: '回调金额与订单金额不一致' };
  }
  if (!sameCurrency(local?.currency, 'CNY')) {
    return { ok: false, event: 'currency_mismatch', message: 'Coinbase 回调币种不是 CNY' };
  }
  return { ok: true, tradeNo: tradeNo(event?.data?.id, event?.data?.code) };
}
