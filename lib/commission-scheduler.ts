import { reconcileCommissions } from '@/lib/payment/commission';

let commissionInterval: NodeJS.Timeout | null = null;

/**
 * Periodic safety net for invite commission.
 *
 * Every payment path already calls `settleCommissionForOrder` inline, so this
 * sweep only picks up orders that were settled before the feature existed or
 * where the inline hook threw. It is cheap: the anti-join excludes every order
 * that already has a ledger row.
 */
export function initCommissionService(intervalMs = 30 * 60 * 1000) {
  if (commissionInterval) {
    clearInterval(commissionInterval);
    commissionInterval = null;
  }

  commissionInterval = setInterval(() => {
    void reconcileCommissions()
      .then((result) => {
        if (result.settled > 0) {
          console.log(`[Commission] reconcile scanned=${result.scanned} settled=${result.settled}`);
        }
      })
      .catch((error) => console.error('[Commission] reconcile failed:', error));
  }, intervalMs);

  // Never keep a short-lived process (build, one-off script) alive for this timer.
  commissionInterval.unref?.();
  console.log(`[Commission] Scheduled every ${Math.round(intervalMs / 60000)} minutes`);
}
