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
  planPriceDirection,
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

type SessionPayload = { id: number; role?: string };
type SwitchPayload = {
  planId?: unknown;
  plan_id?: unknown;
  months?: unknown;
  coupon_code?: unknown;
  couponCode?: unknown;
  commit?: unknown;
};

const DAY_MS = 86_400_000;

async function getSetting(key: string) {
  const setting = await prisma.systemSetting.findUnique({ where: { key } });
  return setting?.value;
}

/**
 * Switch the active subscription to another plan, crediting the unused portion
 * of the current one. Mirrors upstream's 升级套餐 / 降级套餐 / 同级切换 flow: the
 * checkout dialog calls `settlement-preview` with `{plan_id, months, coupon_code}`
 * and renders `new_total_amount`, `refund_amount`, `payable_amount` and
 * `refundable_amount`, so those exact keys are returned here.
 *
 * Charging the full new price without this credit (what a plain purchase does
 * when it sees a different planId) overcharges anyone who switches early.
 */
export async function POST(req: Request) {
  const session = (await getSession()) as SessionPayload | null;
  // The seeded admin account has id 0, so never test `id` for truthiness.
  if (!session || session.id == null) {
    return NextResponse.json({ ok: false, msg: 'Unauthorized', error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const payload = (await req.json().catch(() => ({}))) as SwitchPayload;
    const commit = payload.commit === true;
    const targetId = Number(payload.planId ?? payload.plan_id);
    const months = clampMonths(payload.months);
    const couponInput = payload.coupon_code ?? payload.couponCode;

    // 「允许用户更改订阅」关掉后试算与提交一起拒：也拿不到一份永远不会兑现的报价。
    // 403 与 `stop_registration` 的政策性关闭同口径。
    // 注意前端**不**隐藏入口（全仓没有任何代码读这个键），用户点进弹窗会看到
    // `PlanCard` 的 previewError 分支把这里的 msg 原样渲染出来 —— 是明确的拒绝，
    // 不是静默失败的按钮。要做"隐藏入口"得另加一条配置通道。
    const policy = await getSubscriptionPolicy();
    if (!policy.allowChange) {
      return NextResponse.json(
        { ok: false, msg: MSG_SUBSCRIPTION_CHANGE_DISABLED, error: MSG_SUBSCRIPTION_CHANGE_DISABLED },
        { status: 403 },
      );
    }

    if (!Number.isInteger(targetId) || targetId <= 0) {
      return NextResponse.json({ ok: false, msg: '请选择有效套餐', error: '请选择有效套餐' }, { status: 400 });
    }

    const [user, target] = await Promise.all([
      prisma.user.findUnique({ where: { id: session.id } }),
      prisma.plan.findFirst({ where: { id: targetId, isActive: true } }),
    ]);

    if (!user) return NextResponse.json({ ok: false, msg: '用户不存在', error: '用户不存在' }, { status: 404 });
    if (!target) return NextResponse.json({ ok: false, msg: '套餐不存在或已下架', error: '套餐不存在或已下架' }, { status: 404 });

    const now = new Date();
    const current = user.planId ? await prisma.plan.findUnique({ where: { id: user.planId } }) : null;
    const daysLeft = user.expireDate ? Math.ceil((user.expireDate.getTime() - now.getTime()) / DAY_MS) : 0;

    // Switching requires a live subscription; otherwise this is a fresh purchase.
    if (!current || !user.expireDate || daysLeft <= 0) {
      const msg = '当前没有生效中的订阅，请直接购买套餐';
      return NextResponse.json({ ok: false, msg, error: msg }, { status: 400 });
    }

    if (current.id === target.id) {
      const msg = '已经在使用该套餐，请选择续费';
      return NextResponse.json({ ok: false, msg, error: msg }, { status: 400 });
    }

    let discountPercent: number | null = null;
    let couponCode: string | null = null;
    let couponSnapshot: { totalCount: number; discountPercent: number } | null = null;
    if (typeof couponInput === 'string' && couponInput.trim()) {
      const found = await resolveCoupon(couponInput, target.id);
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

    // Unused value of the current plan, prorated by remaining days and capped so a
    // mid-cycle switch can never credit more than was actually paid.
    // 「开启折抵方案」关掉 = 不折抵（credit 0，按新套餐原价全额结算）；开关只改这一处，
    // 于是预览与落库、订单快照里的 credit 三者永远一致。
    const remainingRatio = Math.min(1, Math.max(0, daysLeft / Math.max(1, current.duration)));
    const credit = policy.proration ? round2(current.price * remainingRatio) : 0;

    const pricedPlan = {
      id: target.id,
      name: target.name,
      price: target.price,
      yearlyPrice: target.yearlyPrice,
      duration: target.duration,
      traffic: target.traffic,
    };

    const settlement = settle({
      plan: pricedPlan,
      months,
      discountPercent,
      couponCode,
      credit,
      isRenew: false,
      hasActivePlan: true,
      // 关折抵时没有可净额化的抵扣，方向按两个套餐自身的价格关系判。
      switchTypeOverride: policy.proration ? undefined : planPriceDirection(current.price, target.price),
    });

    const snapshotBalanceBefore = round2(user.balance || 0);
    const snapshotBalanceAfter = round2(snapshotBalanceBefore - settlement.payableAmount + settlement.refundableAmount);
    const expireAfter = addDays(now, settlement.days);

    const data = toApiSettlement(settlement, {
      from_plan: { id: current.id, name: current.name, price: current.price, days_left: daysLeft },
      to_plan: {
        id: target.id,
        name: target.name,
        price: target.price,
        duration: target.duration,
        traffic: target.traffic,
      },
      plan_id: target.id,
      plan_name: target.name,
      list_amount: listAmount(pricedPlan, months),
      balance_before: snapshotBalanceBefore,
      balance_after: snapshotBalanceAfter,
      expire_after: expireAfter.toISOString(),
      // Legacy aliases for callers written against the original preview shape.
      new_plan_amount: settlement.newTotalAmount,
      credit: settlement.refundAmount,
      due: settlement.payableAmount,
      refund_to_balance: settlement.refundableAmount,
    });

    if (!commit) return NextResponse.json({ ok: true, preview: true, data });

    const resetTraffic = (await getSetting('event_change_subscription')) === 'reset_traffic';

    const result = await withWriteRetry(async (tx) => {
      // Re-read and update under the same write lock. Two concurrent switches
      // must not both credit the old plan or spend one balance snapshot twice.
      const currentUser = await tx.user.findUnique({ where: { id: user.id } });
      if (!currentUser) throw new BusinessError('用户不存在', 404);
      if (currentUser.planId !== current.id) {
        throw new BusinessError('订阅已发生变化，请刷新后重试');
      }

      const balanceBefore = round2(currentUser.balance || 0);
      const balanceAfter = round2(balanceBefore - settlement.payableAmount + settlement.refundableAmount);
      if (balanceAfter < 0) throw new BusinessError('余额不足，请先充值后再切换');

      const switched = await tx.user.updateMany({
        where: {
          id: user.id,
          planId: current.id,
          updatedAt: currentUser.updatedAt,
          balance: { gte: settlement.payableAmount },
        },
        data: {
          balance: { increment: settlement.refundableAmount - settlement.payableAmount },
          planId: target.id,
          expireDate: expireAfter,
          cancelledAt: null,
          trafficLimit: target.traffic,
          ...(resetTraffic ? { trafficUsed: 0 } : {}),
        },
      });
      if (switched.count !== 1) {
        throw new BusinessError('订阅已发生变化，请刷新后重试');
      }

      const updatedUser = await tx.user.findUniqueOrThrow({ where: { id: user.id } });

      const order = await tx.order.create({
        data: {
          userId: user.id,
          amount: settlement.payableAmount,
          type: 'plan_switch',
          status: 'success',
          details: JSON.stringify({
            action: 'switch',
            switchType: settlement.switchType,
            fromPlanId: current.id,
            fromPlanName: current.name,
            toPlanId: target.id,
            toPlanName: target.name,
            daysLeft,
            months,
            days: settlement.days,
            // 关折抵时 credit 必然是 0；留下标记才能事后分清「没折抵」与「折抵算成 0」。
            prorationEnabled: policy.proration,
            credit: settlement.refundAmount,
            listAmount: data.list_amount,
            couponCode: settlement.couponCode,
            couponDiscount: settlement.couponDiscount,
            newAmount: settlement.newTotalAmount,
            due: settlement.payableAmount,
            refundToBalance: settlement.refundableAmount,
            balanceBefore,
            balanceAfter,
            resetTraffic,
            expireDate: expireAfter.toISOString(),
          }),
        },
      });

      if (settlement.couponCode && discountPercent && couponCode && couponSnapshot) {
        const coupon = await reserveCoupon(tx, couponCode, target.id, couponSnapshot);
        {
          await tx.couponUsage.create({
            data: {
              couponId: coupon.id,
              couponCode: coupon.code,
              userId: user.id,
              userName: user.username,
              orderId: order.id,
              originalAmount: data.list_amount,
              discountPercent: coupon.discountPercent,
              discountAmount: settlement.couponDiscount,
              payableAmount: settlement.payableAmount,
              planId: target.id,
              planName: target.name,
            },
          });
        }
      }

      // The wallet/subscription mutation and the corresponding upstream
      // entitlement update are one local transaction. Delivery runs later from
      // the durable outbox so a remote timeout never causes a second charge.
      await enqueueSubscriptionDeliveryTask({
        db: tx,
        orderId: order.id,
        userId: user.id,
        payload: {
          action: 'switch',
          planId: target.id,
          planName: target.name,
          trafficLimit: target.traffic,
          days: settlement.days,
          expireDate: expireAfter.toISOString(),
          upstreamMemberId: currentUser.uhdMemberId,
          localSnapshot: makeLocalDeliverySnapshot({
            orderType: 'plan_switch',
            userBefore: currentUser,
            userAfter: updatedUser,
          }),
        },
      });

      return { updatedUser, order, balanceBefore, balanceAfter };
    });

    // Only the amount actually charged earns commission; a pure refund switch
    // produces a zero/negative order and is skipped inside the ledger.
    await settleCommissionForOrder(result.order.id);

    // Operator alert (「新订单/支付通知」). Fire-and-forget: the order is already
    // committed, so a dead bot must not fail the purchase.
    void notifyAdminOrder(result.order);


    return NextResponse.json({
      ok: true,
      preview: false,
      data: {
        ...data,
        balance_before: result.balanceBefore,
        balance_after: result.balanceAfter,
        order_id: result.order.id,
      },
      orderId: result.order.id,
      user: {
        id: result.updatedUser.id,
        balance: result.updatedUser.balance,
        planId: result.updatedUser.planId,
        expireDate: result.updatedUser.expireDate,
        trafficLimit: result.updatedUser.trafficLimit,
      },
      message: settlement.refundableAmount > 0 ? '切换成功，差额已退款至余额。' : '切换成功，套餐权益已更新。',
    });
  } catch (error) {
    if (error instanceof BusinessError) {
      return NextResponse.json(
        { ok: false, msg: error.message, error: error.message },
        { status: error.status },
      );
    }
    const message = '切换失败';
    console.error('Plan switch failed:', error);
    return NextResponse.json({ ok: false, msg: message, error: message }, { status: 500 });
  }
}
