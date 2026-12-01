/** Shared money rules for the customer-facing recharge flows. */

/** Default CNY value used to quote one USDT/USDC when no rate is configured. */
export const DEFAULT_CRYPTO_CNY_RATE = 7.2;

/** The minimum wallet principal advertised by `/api/shop/pay-info`. */
export const MIN_RECHARGE_CNY = 1;

/** Keep malformed or accidentally huge requests from creating unusable orders. */
export const MAX_RECHARGE_CNY = 1_000_000;

export function roundCny(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Wallet principal plus the payment-method fee, both expressed in CNY. */
export function fiatRechargeTotal(amountCny: number, feeRate: number, feeFixed = 0): number {
  return roundCny(amountCny + amountCny * feeRate + feeFixed);
}

/** Convert a CNY wallet top-up into the token quantity the payer must send. */
export function cryptoTokenAmountFromCny(amountCny: number, cnyPerToken: number): number {
  if (!Number.isFinite(amountCny) || amountCny <= 0 || !Number.isFinite(cnyPerToken) || cnyPerToken <= 0) {
    return 0;
  }
  return roundCny(amountCny / cnyPerToken);
}

/** Legacy clients submitted a USD principal; convert it to a CNY principal. */
export function legacyUsdToCnyPrincipal(amountUsd: number, usdToCny: number): number {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0 || !Number.isFinite(usdToCny) || usdToCny <= 0) {
    return 0;
  }
  return roundCny(amountUsd * usdToCny);
}
