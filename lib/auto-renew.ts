import { prisma } from '@/lib/prisma';
import { withWriteRetry } from '@/lib/db-transaction';
import { safeErrorDetail } from '@/lib/safe-error';
import { notifyAdminOrder } from '@/lib/telegram-notify';
import { enqueueSubscriptionDeliveryTask, makeLocalDeliverySnapshot } from '@/lib/upstream-delivery';

const DAY_MS = 86_400_000;

/**
 * Renew subscriptions up to this many days before expiry. One day is enough for
 * an hourly job to catch every due subscription exactly once, because a renewed
 * subscription moves out of the window immediately.
 */
const RENEW_WINDOW_DAYS = 1;

export type AutoRenewalResult = {
  scanned: number;
  renewed: number;
  insufficientBalance: number;
  noActivePlan: number;
  renewedUsers: Array<{ userId: number; username: string; planName: string; amount: number; expireDate: string }>;
  failures: Array<{ userId: number; username: string; reason: string }>;
};

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

async function getSetting(key: string) {
  const setting = await prisma.systemSetting.findUnique({ where: { key } });
  return setting?.value;
}

/**
 * Execute auto-renewal for every opted-in subscription that is due.
 *
 * Deliberately mirrors `POST /api/shop/purchase` so an automatic renewal is
 * indistinguishable from a manual one: same balance gate, same expiry stacking,
 * same `event_renew_subscription` traffic-reset policy, same transactional order
 * record. The only difference is `action: 'auto_renew'` in the order details.
 */
export async function runAutoRenewal(): Promise<AutoRenewalResult> {
  const now = new Date();
  const horizon = new Date(now.getTime() + RENEW_WINDOW_DAYS * DAY_MS);

  const candidates = await prisma.user.findMany({
    where: {
      autoRenew: true,
      // A manual cancellation keeps the plan usable until expiry but must stop
      // the renewal sweep. `autoRenew` alone is not sufficient here.
      cancelledAt: null,
      planId: { not: null },
      expireDate: { not: null, lte: horizon },
    },
    select: { id: true, username: true, planId: true, balance: true, expireDate: true },
  });

  const resetTraffic = (await getSetting('event_renew_subscription')) === 'reset_traffic';

  const result: AutoRenewalResult = {
    scanned: candidates.length,
    renewed: 0,
    insufficientBalance: 0,
    noActivePlan: 0,
    renewedUsers: [],
    failures: [],
  };

  for (const user of candidates) {
    const plan = await prisma.plan.findFirst({ where: { id: user.planId as number, isActive: true } });
    if (!plan) {
      result.noActivePlan += 1;
      result.failures.push({ userId: user.id, username: user.username, reason: '套餐不存在或已下架' });
      continue;
    }

    // Never drive a balance negative: an unfunded auto-renew is skipped, not failed.
    if ((user.balance || 0) < plan.price) {
      result.insufficientBalance += 1;
      continue;
    }

    try {
      const outcome = await withWriteRetry(async (tx) => {
        // The candidate row is only a hint: it may have been changed by the
        // user, an administrator, or another purchase while this sweep was
        // scanning. Re-read both sides of the settlement inside the serialized
        // write transaction and refuse to use any stale value.
        const currentUser = await tx.user.findUnique({ where: { id: user.id } });
        if (!currentUser) {
          return { status: 'skipped' as const, reason: '用户不存在' };
        }
        if (!currentUser.autoRenew) {
          return { status: 'skipped' as const, reason: '自动续费已关闭' };
        }
        if (currentUser.cancelledAt) {
          return { status: 'skipped' as const, reason: '订阅已取消' };
        }
        if (currentUser.planId !== user.planId) {
          return { status: 'skipped' as const, reason: '订阅套餐已变化' };
        }

        const currentPlan = await tx.plan.findUnique({ where: { id: user.planId as number } });
        if (!currentPlan || !currentPlan.isActive) {
          return { status: 'noActivePlan' as const, reason: '套餐不存在或已下架' };
        }
        if (!currentUser.expireDate) {
          return { status: 'skipped' as const, reason: '订阅没有到期时间' };
        }
        if (currentUser.expireDate > horizon) {
          return { status: 'skipped' as const, reason: '已不在续费窗口' };
        }
        if ((currentUser.balance || 0) < currentPlan.price) {
          return { status: 'insufficientBalance' as const };
        }

        const transactionNow = new Date();
        const base = currentUser.expireDate > transactionNow ? currentUser.expireDate : transactionNow;
        const newExpireDate = addDays(base, Math.max(1, currentPlan.duration));

        // Conditional update: if any state that the price/expiry calculation
        // depended on changed after the read above, do not create an order or a
        // charge. The balance predicate also prevents two writers from driving
        // the wallet negative.
        const charged = await tx.user.updateMany({
          where: {
            id: currentUser.id,
            updatedAt: currentUser.updatedAt,
            autoRenew: true,
            cancelledAt: null,
            planId: currentPlan.id,
            balance: { gte: currentPlan.price },
          },
          data: {
            balance: { decrement: currentPlan.price },
            planId: currentPlan.id,
            expireDate: newExpireDate,
            trafficLimit: currentPlan.traffic,
            ...(resetTraffic ? { trafficUsed: 0 } : {}),
          },
        });

        if (charged.count !== 1) {
          const latest = await tx.user.findUnique({ where: { id: currentUser.id } });
          if (!latest) {
            return { status: 'skipped' as const, reason: '用户不存在' };
          }
          if (!latest.autoRenew || latest.cancelledAt) {
            return { status: 'skipped' as const, reason: '自动续费已关闭或订阅已取消' };
          }
          if (latest.planId !== currentPlan.id) {
            return { status: 'skipped' as const, reason: '订阅套餐已变化' };
          }
          if ((latest.balance || 0) < currentPlan.price) {
            return { status: 'insufficientBalance' as const };
          }
          return { status: 'skipped' as const, reason: '账户状态已变化，请重试' };
        }

        const updatedUser = await tx.user.findUniqueOrThrow({ where: { id: currentUser.id } });

        const order = await tx.order.create({
          data: {
            userId: currentUser.id,
            amount: currentPlan.price,
            type: 'plan_purchase',
            status: 'success',
            details: JSON.stringify({
              planId: currentPlan.id,
              planName: currentPlan.name,
              days: currentPlan.duration,
              traffic: currentPlan.traffic,
              action: 'auto_renew',
              resetTraffic,
              expireDate: newExpireDate.toISOString(),
            }),
          },
        });

        // Keep the balance/subscription write and its upstream outbox intent in
        // one transaction. Delivery is intentionally deferred to the worker;
        // an upstream timeout must never cause this renewal to be charged twice.
        await enqueueSubscriptionDeliveryTask({
          db: tx,
          orderId: order.id,
          userId: currentUser.id,
          payload: {
            action: 'auto_renew',
            planId: currentPlan.id,
            planName: currentPlan.name,
            trafficLimit: currentPlan.traffic,
            days: Math.max(1, currentPlan.duration),
            expireDate: newExpireDate.toISOString(),
            upstreamMemberId: currentUser.uhdMemberId,
            localSnapshot: makeLocalDeliverySnapshot({
              orderType: 'plan_purchase',
              userBefore: currentUser,
              userAfter: updatedUser,
            }),
          },
        });

        return {
          status: 'renewed' as const,
          order,
          username: currentUser.username,
          planName: currentPlan.name,
          amount: currentPlan.price,
          expireDate: newExpireDate,
        };
      });

      if (outcome.status === 'noActivePlan') {
        result.noActivePlan += 1;
        result.failures.push({ userId: user.id, username: user.username, reason: outcome.reason });
        continue;
      }
      if (outcome.status === 'insufficientBalance') {
        result.insufficientBalance += 1;
        continue;
      }
      if (outcome.status === 'skipped') {
        result.failures.push({ userId: user.id, username: user.username, reason: outcome.reason });
        continue;
      }

      // Operator alert (「新订单/支付通知」) fires after commit: an auto-renewal
      // is money moving on its own, exactly what an operator wants to see.
      void notifyAdminOrder(outcome.order);

      result.renewed += 1;
      result.renewedUsers.push({
        userId: user.id,
        username: outcome.username,
        planName: outcome.planName,
        amount: outcome.amount,
        expireDate: outcome.expireDate.toISOString(),
      });
    } catch (error) {
      const reason = safeErrorDetail(error, '自动续费失败');
      result.failures.push({ userId: user.id, username: user.username, reason });
      console.error(`[AutoRenew] failed for user ${user.username}:`, error);
    }
  }

  return result;
}

let autoRenewInterval: NodeJS.Timeout | null = null;

/** Hourly sweep; safe to call repeatedly (idempotent by the expiry window). */
export function initAutoRenewService(intervalMs = 60 * 60 * 1000) {
  if (autoRenewInterval) {
    clearInterval(autoRenewInterval);
    autoRenewInterval = null;
  }

  autoRenewInterval = setInterval(() => {
    void runAutoRenewal()
      .then((result) => {
        if (result.scanned > 0) {
          console.log(
            `[AutoRenew] scanned=${result.scanned} renewed=${result.renewed} ` +
            `insufficientBalance=${result.insufficientBalance} noActivePlan=${result.noActivePlan} ` +
            `failures=${result.failures.length}`
          );
        }
      })
      .catch((error) => console.error('[AutoRenew] sweep failed:', error));
  }, intervalMs);

  // Never keep a short-lived process (build, one-off script) alive for this timer.
  autoRenewInterval.unref?.();
  console.log(`[AutoRenew] Scheduled every ${Math.round(intervalMs / 60000)} minutes`);
}
