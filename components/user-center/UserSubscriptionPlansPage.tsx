'use client';

import { PlansPage } from './subscription/PlansPage';

/**
 * Entry point kept for the two routes that render the 订阅服务 screen
 * (`/user/subscription/plans` and `/dashboard/service-subscription`). The
 * page itself lives in `subscription/PlansPage` so the checkout dialog, balance
 * slab and recharge flow stay co-located with their helpers.
 */
export default function UserSubscriptionPlansPage() {
  return <PlansPage />;
}
