/**
 * Shared order semantics used by both payment settlement and commission.
 *
 * Lives on its own so `settlement.ts` and `commission.ts` can depend on these
 * constants without importing each other.
 */

/** Statuses that mean the money already arrived. Kept as a list because older
 * rows used `success`/`paid` while callbacks write `completed`. */
export const PAID_ORDER_STATUSES = ['completed', 'success', 'paid'] as const;

/** Amount credited to the user is the principal, not the fee-inclusive total. */
export function getRechargeCreditAmount(order: { amount: number; details?: string | null }): number {
  if (!order.details) return order.amount;
  try {
    const details = JSON.parse(order.details);
    const base = Number(details.baseAmount);
    return Number.isFinite(base) && base > 0 ? base : order.amount;
  } catch {
    return order.amount;
  }
}
