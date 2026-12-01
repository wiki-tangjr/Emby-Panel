import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { BusinessError } from '@/lib/business-error';
import { withWriteRetry } from '@/lib/db-transaction';
import { prisma } from '@/lib/prisma';
import { settleCommissionForOrder } from '@/lib/payment/commission';
import { notifyAdminOrder } from '@/lib/telegram-notify';
import { enqueueSubscriptionDeliveryTask, makeLocalDeliverySnapshot } from '@/lib/upstream-delivery';
import {
  addDays,
  clampMonths,
  listAmount,
  reserveCoupon,
  resolveCoupon,
  round2,
  settle,
  toApiSettlement,
} from '@/lib/payment/subscription';
import {
  getSubscriptionPolicy,
  MSG_SUBSCRIPTION_CHANGE_DISABLED,
} from '@/lib/payment/subscription-policy';

async function getSetting(key: string) {
  const setting = await prisma.systemSetting.findUnique({ where: { key } });
  return setting?.value;
}

type PurchasePayload = {
  planId?: unknown;
  plan_id?: unknown;
  months?: unknown;
  coupon_code?: unknown;
  couponCode?: unknown;
  commit?: unknown;
};

/**
 * Buy or renew a subscription.
 *
 * Mirrors upstream's `POST /api/v1/subscriptions/subscribe`: the caller sends
 * `{plan_id, months, coupon_code}` and gets back a settlement object whose keys
 * (`new_total_amount`, `payable_amount`, `refundable_amount`, `switch_type`) are
 * what the checkout dialog renders. `commit: false` returns that preview without
 * touching the wallet, which is how the dialog's 预览结算 step works.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session || (session as { id?: unknown }).id == null) {
    return NextResponse.json({ ok: false, msg: 'Unauthorized', error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const payload = (await req.json().catch(() => ({}))) as PurchasePayload;
    const commit = payload.commit !== false;
    const id = Number(payload.planId ?? payload.plan_id);
    const months = clampMonths(payload.months);
    const couponInput = payload.coupon_code ?? payload.couponCode;

    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ ok: false, msg: '请选择有效套餐', error: '请选择有效套餐' }, { status: 400 });
    }

    const [plan, user] = await Promise.all([
      prisma.plan.findFirst({ where: { id, isActive: true } }),
      prisma.user.findUnique({ where: { id: (session as { id: number }).id } }),
    ]);

    if (!plan) {
      return NextResponse.json({ ok: false, msg: '套餐不存在或已下架', error: '套餐不存在或已下架' }, { status: 404 });
    }
    if (!user) {
      return NextResponse.json({ ok: false, msg: '用户不存在', error: '用户不存在' }, { status: 404 });
    }

    // Coupon codes are validated against the plan before any money moves, so the
    // dialog can surface upstream's exact `msg` (优惠码不存在 / 已被用完 / 不适用).
    let discountPercent: number | null = null;
    let couponCode: string | null = null;
    let couponSnapshot: { totalCount: number; discountPercent: number } | null = null;
    if (typeof couponInput === 'string' && couponInput.trim()) {
      const found = await resolveCoupon(couponInput, plan.id);
      if (!found.ok) {
        return NextResponse.json({ ok: false, msg: found.msg, error: found.msg }, { status: 400 });
      }
      discountPercent = found.discountPercent;
      couponCode = found.coupon.code;
      couponSnapshot = {
        totalCount: found.coupon.totalCount,
        discountPercent: found.coupon.discountPercent,
      };
    }

    const now = new Date();
    const hasActivePlan = Boolean(user.planId && user.expireDate && user.expireDate > now);
    const isRenew = hasActivePlan && user.planId === plan.id;

    // 「允许用户更改订阅」关掉后，这个端点也不能变成换套餐的后门：带着生效订阅买
    // **另一个**套餐在这里同样会改写 planId（而且不折抵、照收全款）。续费与新购不受
    // 影响 —— 前端换套餐走 `/api/shop/switch`，那条路已经先被拦下，这里补的是
    // 直接打 API 的那条路。
    if (hasActivePlan && !isRenew) {
      const { allowChange } = await getSubscriptionPolicy();
      if (!allowChange) {
        return NextResponse.json(
          { ok: false, msg: MSG_SUBSCRIPTION_CHANGE_DISABLED, error: MSG_SUBSCRIPTION_CHANGE_DISABLED },
          { status: 403 },
        );
      }
    }

    const pricedPlan = {
      id: plan.id,
      name: plan.name,
      price: plan.price,
      yearlyPrice: plan.yearlyPrice,
      duration: plan.duration,
      traffic: plan.traffic,
    };

    const settlement = settle({
      plan: pricedPlan,
      months,
      discountPercent,
      couponCode,
      isRenew,
      hasActivePlan,
    });

    const snapshotBalanceBefore = round2(user.balance || 0);
    const snapshotBalanceAfter = round2(snapshotBalanceBefore - settlement.payableAmount);
    const baseExpireDate = user.expireDate && user.expireDate > now ? user.expireDate : now;
    const newExpireDate = addDays(baseExpireDate, settlement.days);

    const data = toApiSettlement(settlement, {
      plan_id: plan.id,
      plan_name: plan.name,
      list_amount: listAmount(pricedPlan, months),
      balance_before: snapshotBalanceBefore,
      balance_after: snapshotBalanceAfter,
      expire_after: newExpireDate.toISOString(),
      is_renew: isRenew,
      // Legacy aliases kept for callers written against the old shape.
      amount: settlement.payableAmount,
      due: settlement.payableAmount,
    });

    if (!commit) return NextResponse.json({ ok: true, preview: true, data });

    const eventKey = isRenew ? 'event_renew_subscription' : hasActivePlan ? 'event_change_subscription' : 'event_new_subscription';
    const shouldResetTraffic = (await getSetting(eventKey)) === 'reset_traffic';

    const result = await withWriteRetry(async (tx) => {
      // Read the wallet inside the serialized transaction so two concurrent
      // purchases cannot both spend the same balance snapshot.
      const currentUser = await tx.user.findUnique({ where: { id: user.id } });
      if (!currentUser) throw new BusinessError('用户不存在', 404);

      const balanceBefore = round2(currentUser.balance || 0);
      const balanceAfter = round2(balanceBefore - settlement.payableAmount);
      if (balanceAfter < 0) throw new BusinessError('余额不足，请先充值后再购买');

      const currentHasActivePlan = Boolean(
        currentUser.planId && currentUser.expireDate && currentUser.expireDate > now,
      );
      const currentPlanMatches = currentHasActivePlan && currentUser.planId === plan.id;

      // A burst of identical purchases is valid: the first one creates the
      // subscription and every later request extends that same plan. Only a
      // different active plan means another request changed the account state
      // underneath us, which must not be overwritten from a stale settlement.
      if (currentHasActivePlan && !currentPlanMatches) {
        throw new BusinessError('订阅状态已变化，请刷新后重试');
      }

      const effectiveIsRenew = currentPlanMatches;
      const effectiveAction = effectiveIsRenew
        ? 'renew'
        : currentHasActivePlan
          ? 'change'
          : 'new';

      const baseExpireDate = currentUser.expireDate && currentUser.expireDate > now
        ? currentUser.expireDate
        : now;
      const committedExpireDate = addDays(baseExpireDate, settlement.days);

      const charged = await tx.user.updateMany({
        where: {
          id: user.id,
          updatedAt: currentUser.updatedAt,
          balance: { gte: settlement.payableAmount },
        },
        data: {
          balance: { decrement: settlement.payableAmount },
          planId: plan.id,
          expireDate: committedExpireDate,
          // Buying or renewing starts a fresh subscription and clears the
          // upstream-compatible manual-cancellation marker.
          cancelledAt: null,
          trafficLimit: plan.traffic,
          ...(shouldResetTraffic ? { trafficUsed: 0 } : {}),
        },
      });
      if (charged.count !== 1) {
        const latest = await tx.user.findUnique({ where: { id: user.id } });
        if (!latest || latest.balance < settlement.payableAmount) {
          throw new BusinessError('余额不足，请先充值后再购买');
        }
        throw new BusinessError('账户状态已变化，请刷新后重试');
      }

      const updatedUser = await tx.user.findUniqueOrThrow({ where: { id: user.id } });

      const order = await tx.order.create({
        data: {
          userId: user.id,
          amount: settlement.payableAmount,
          type: 'plan_purchase',
          status: 'success',
          details: JSON.stringify({
            planId: plan.id,
            planName: plan.name,
            months,
            days: settlement.days,
            traffic: plan.traffic,
            action: effectiveAction,
            listAmount: data.list_amount,
            couponCode: settlement.couponCode,
            couponDiscount: settlement.couponDiscount,
            payableAmount: settlement.payableAmount,
            balanceBefore,
            balanceAfter: updatedUser.balance,
            resetTraffic: shouldResetTraffic,
            expireDate: committedExpireDate.toISOString(),
          }),
        },
      });

      // Consume the coupon exactly once, inside the same transaction as the charge.
      if (settlement.couponCode && discountPercent && couponCode && couponSnapshot) {
        const coupon = await reserveCoupon(tx, couponCode, plan.id, couponSnapshot);
        {
          await tx.couponUsage.create({
            data: {
              couponId: coupon.id,
              couponCode: coupon.code,
              userId: user.id,
              userName: user.username,
              orderId: order.id,
              originalAmount: data.list_amount as number,
              discountPercent: coupon.discountPercent,
              discountAmount: settlement.couponDiscount,
              payableAmount: settlement.payableAmount,
              planId: plan.id,
              planName: plan.name,
            },
          });
        }
      }

      // Commit the local wallet/subscription and its durable upstream outbox
      // row atomically. The worker runs after this transaction; a temporary
      // upstream outage therefore never rolls back or repeats the local charge.
      await enqueueSubscriptionDeliveryTask({
        db: tx,
        orderId: order.id,
        userId: user.id,
        payload: {
          action: effectiveAction === 'renew' ? 'renew' : 'new',
          planId: plan.id,
          planName: plan.name,
          trafficLimit: plan.traffic,
          days: settlement.days,
          expireDate: committedExpireDate.toISOString(),
          upstreamMemberId: currentUser.uhdMemberId,
          localSnapshot: makeLocalDeliverySnapshot({
            orderType: 'plan_purchase',
            userBefore: currentUser,
            userAfter: updatedUser,
          }),
        },
      });

      return {
        updatedUser,
        order,
        balanceBefore,
        committedExpireDate,
        effectiveIsRenew,
      };
    });

    // Balance-paid consumption is commissionable for the buyer's inviter.
    await settleCommissionForOrder(result.order.id);

    // Operator alert (「新订单/支付通知」). Fire-and-forget: the order is already
    // committed, so a dead bot must not fail the purchase.
    void notifyAdminOrder(result.order);


    return NextResponse.json({
      ok: true,
      success: true,
      preview: false,
      data: {
        ...data,
        is_renew: result.effectiveIsRenew,
        balance_before: result.balanceBefore,
        balance_after: result.updatedUser.balance,
        expire_after: result.committedExpireDate.toISOString(),
        order_id: result.order.id,
      },
      message: shouldResetTraffic ? '购买成功，套餐权益与流量已重置。' : '购买成功，套餐权益已更新。',
      orderId: result.order.id,
      user: {
        id: result.updatedUser.id,
        balance: result.updatedUser.balance,
        planId: result.updatedUser.planId,
        expireDate: result.updatedUser.expireDate,
        trafficLimit: result.updatedUser.trafficLimit,
        trafficUsed: result.updatedUser.trafficUsed,
      },
    });
  } catch (error: unknown) {
    if (error instanceof BusinessError) {
      return NextResponse.json(
        { ok: false, msg: error.message, error: error.message },
        { status: error.status },
      );
    }
    const message = '购买失败';
    console.error('Purchase failed:', error);
    return NextResponse.json({ ok: false, msg: message, error: message }, { status: 500 });
  }
}
