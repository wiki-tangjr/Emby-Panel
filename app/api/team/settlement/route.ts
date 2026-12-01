import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { BusinessError } from '@/lib/business-error';
import { withWriteRetry } from '@/lib/db-transaction';
import { prisma } from '@/lib/prisma';
import { settleCommissionForOrder } from '@/lib/payment/commission';
import { notifyAdminOrder } from '@/lib/telegram-notify';
import {
  enqueueTeamSettlementDeliveryTask,
  makeLocalDeliverySnapshot,
} from '@/lib/upstream-delivery';
import { listAmount, round2, type SubscriptionSwitchType } from '@/lib/payment/subscription';
import {
  getSubscriptionPolicy,
  MSG_SUBSCRIPTION_CHANGE_DISABLED,
  type SubscriptionPolicy,
} from '@/lib/payment/subscription-policy';
import {
  TEAM_DEFAULT_STREAM_LIMIT,
  TEAM_MAX_STREAM_LIMIT,
  TEAM_MAX_TRAFFIC_GB,
  TEAM_MIN_TRAFFIC_GB,
  TEAM_PLAN_CYCLE,
  TEAM_PRICING_SETTING_KEY,
  clampMonths,
  isTeamOrderType,
  parseTeamPricingConfig,
  teamDaysForMonths,
  teamMemberQuota,
  teamMonthlyAmount,
  teamPlanName,
  type TeamOrderType,
  type TeamPricingConfig,
} from '@/lib/payment/team';
import { isTeamManagementEnabled, teamManagementDisabledResponse } from '@/lib/team-management';

type SessionPayload = { id: number; role?: string };
type SettlementPayload = {
  commit?: unknown;
  order_type?: unknown;
  orderType?: unknown;
  team_traffic_gb?: unknown;
  teamTrafficGb?: unknown;
  months?: unknown;
  name?: unknown;
  active_video_delivery_limit?: unknown;
  activeVideoDeliveryLimit?: unknown;
};

const DAY_MS = 86_400_000;

async function getSetting(key: string) {
  const setting = await prisma.systemSetting.findUnique({ where: { key } });
  return setting?.value;
}

async function getSettingInTransaction(
  tx: Parameters<Parameters<typeof withWriteRetry>[0]>[0],
  key: string,
) {
  const setting = await tx.systemSetting.findUnique({ where: { key } });
  return setting?.value;
}

function toTeamPreview(
  preview: ReturnType<typeof priceTeamSettlement>,
  input: {
    orderType: TeamOrderType;
    trafficGB: number;
    months: number;
    streamLimit: number;
  },
): TeamPreview {
  return {
    ...preview,
    order_type: input.orderType,
    team_traffic_gb: input.trafficGB,
    months: input.months,
    days: preview.days,
    active_video_delivery_limit: input.streamLimit,
    balance_before: preview.balance_before,
    balance_after: preview.balance_after,
    expire_after: preview.expire_after,
    is_renew: preview.switch_type === 'lateral',
    from_plan: preview.from_plan,
  };
}

/** Upstream's preview body (`d` in its settlement step `us`). */
type TeamPreview = {
  switch_type: SubscriptionSwitchType;
  new_total_amount: number;
  /** Credit from the current subscription, already net of any downgrade fee. */
  refund_amount: number;
  /** Fraction withheld on a downgrade; 0 when no fee was applied. */
  fee_rate: number;
  net_amount: number;
  payable_amount: number;
  refundable_amount: number;
  member_quota: number;
  member_usage: number;
  order_type: TeamOrderType;
  team_traffic_gb: number;
  months: number;
  days: number;
  active_video_delivery_limit: number;
  balance_before: number;
  balance_after: number;
  expire_after: string;
  is_renew: boolean;
  from_plan: { id: number; name: string | null; days_left: number } | null;
};

function fail(msg: string, status: number) {
  return NextResponse.json({ ok: false, msg, error: msg }, { status });
}

/**
 * Price a team subscription and - with `commit: true` - buy it.
 *
 * Upstream's wizard (`fs` in assets/team-*.js) calls
 * `POST /subscriptions/team/settlement-preview` for the numbers and then reuses
 * `POST /subscriptions/subscribe` to pay. We keep both steps on one route, the
 * same preview/commit split as `/api/shop/switch`, and return upstream's exact
 * preview keys (`new_total_amount`, `refund_amount`, `fee_rate`, `net_amount`,
 * `member_quota`, `payable_amount`, `refundable_amount`, `switch_type`) so the
 * ported dialog renders without translation.
 *
 * A team subscription is stored as a generated `Plan` row (`cycle: 'team'`,
 * `isActive: false` so it never reaches the catalogue) plus the owner's
 * `teamName` / stream limit, which is what `GET /api/team/members`'s
 * `toUpstreamSubscription()` already derives `mySub` from.
 */
export async function POST(req: Request) {
  const session = (await getSession()) as SessionPayload | null;
  // The seeded admin account has id 0, so never test `id` for truthiness.
  if (!session || session.id == null) return fail('Unauthorized', 401);

  if (!(await isTeamManagementEnabled())) return teamManagementDisabledResponse();

  try {
    const payload = (await req.json().catch(() => ({}))) as SettlementPayload;
    const commit = payload.commit === true;

    const orderTypeRaw = payload.order_type ?? payload.orderType;
    if (!isTeamOrderType(orderTypeRaw)) return fail('无效参数', 400);
    const orderType: TeamOrderType = orderTypeRaw;

    const months = clampMonths(payload.months);

    const trafficRaw = Number(payload.team_traffic_gb ?? payload.teamTrafficGb);
    if (!Number.isFinite(trafficRaw)) return fail('无效参数', 400);
    const trafficGB = Math.trunc(trafficRaw);
    const minTraffic = TEAM_MIN_TRAFFIC_GB[orderType];
    // The wizard blocks this client-side; the server must not trust it.
    if (trafficGB < minTraffic) return fail(`起订流量最低为 ${minTraffic.toLocaleString()} GB`, 400);
    if (trafficGB > TEAM_MAX_TRAFFIC_GB) {
      return fail(`代理商流量池最高为 ${TEAM_MAX_TRAFFIC_GB.toLocaleString()} GB`, 400);
    }

    const streamRaw = payload.active_video_delivery_limit ?? payload.activeVideoDeliveryLimit;
    const streamLimit =
      streamRaw === undefined || streamRaw === null || streamRaw === ''
        ? TEAM_DEFAULT_STREAM_LIMIT
        : Number(streamRaw);
    if (
      !Number.isInteger(streamLimit) ||
      streamLimit < 0 ||
      streamLimit > TEAM_MAX_STREAM_LIMIT
    ) {
      return fail(`同时播放数必须在 0 到 ${TEAM_MAX_STREAM_LIMIT} 之间`, 400);
    }

    const teamName = String(payload.name ?? '').trim();
    if (commit) {
      if (!teamName) return fail('请输入代理商名称', 400);
      if (teamName.length > 32) return fail('代理商名称最多 32 个字符', 400);
    }

    const user = await prisma.user.findUnique({
      where: { id: session.id },
      include: { plan: true },
    });
    if (!user) return fail('用户不存在', 404);

    const [config, policy] = await Promise.all([
      parseTeamPricingConfig(await getSetting(TEAM_PRICING_SETTING_KEY)),
      getSubscriptionPolicy(),
    ]);
    const now = new Date();
    const memberUsage = await prisma.user.count({ where: { inviterId: user.id } });

    const preview = priceTeamSettlement({
      user,
      orderType,
      trafficGB,
      months,
      streamLimit,
      memberUsage,
      config,
      policy,
      now,
    });

    // 「允许用户更改订阅」关掉 = 代理商结算的换套餐路径一起关。两条豁免，都必须在
    // 算完 preview 之后才判（口径要与 priceTeamSettlement 完全一致，不能另写一份）：
    //   - `from_plan === null`：本来就没有生效订阅，这是**新购**不是变更；
    //   - `switch_type === 'lateral'`：续费（同样的流量/线路），停掉它等于替运营者
    //     把老客户的续费也一起关了，那不是这个开关承诺的事。
    if (!policy.allowChange && preview.from_plan !== null && preview.switch_type !== 'lateral') {
      return fail(MSG_SUBSCRIPTION_CHANGE_DISABLED, 403);
    }

    const data: TeamPreview = {
      ...preview,
      order_type: orderType,
      team_traffic_gb: trafficGB,
      months,
      days: preview.days,
      active_video_delivery_limit: streamLimit,
      balance_before: preview.balance_before,
      balance_after: preview.balance_after,
      expire_after: preview.expire_after,
      is_renew: preview.switch_type === 'lateral',
      from_plan: preview.from_plan,
    };

    if (!commit) return NextResponse.json({ ok: true, preview: true, data });

    const planName = teamPlanName(trafficGB, orderType);
    const monthlyAmount = teamMonthlyAmount(trafficGB, orderType, config);
    const memberQuota = data.member_quota;
    const isPremium = orderType === 'premium';

    const result = await withWriteRetry(async (tx) => {
      // Re-read the wallet and subscription under the write lock. Two concurrent
      // settlements must not both credit the same old plan or spend one snapshot.
      const lockedUser = await tx.user.findUnique({
        where: { id: user.id },
        include: { plan: true },
      });
      if (!lockedUser) throw new BusinessError('用户不存在', 404);
      if (lockedUser.planId !== user.planId) {
        throw new BusinessError('订阅已发生变化，请刷新后重试');
      }

      const lockedMembers = await tx.user.findMany({ where: { inviterId: user.id } });
      const lockedMemberUsage = lockedMembers.length;
      const lockedPreview = priceTeamSettlement({
        user: lockedUser,
        orderType,
        trafficGB,
        months,
        streamLimit,
        memberUsage: lockedMemberUsage,
        config,
        policy,
        now,
      });
      if (
        !policy.allowChange
        && lockedPreview.from_plan !== null
        && lockedPreview.switch_type !== 'lateral'
      ) {
        throw new BusinessError(MSG_SUBSCRIPTION_CHANGE_DISABLED, 403);
      }

      const lockedData = toTeamPreview(lockedPreview, {
        orderType,
        trafficGB,
        months,
        streamLimit,
      });
      if (lockedData.balance_after < 0) {
        throw new BusinessError('余额不足，请先充值后再结算');
      }

      const resetTraffic =
        (await getSettingInTransaction(
          tx,
          lockedData.switch_type === 'lateral' ? 'event_renew_subscription' : 'event_change_subscription',
        )) === 'reset_traffic';

      // Reuse an identical generated plan instead of growing the table with one
      // row per purchase; anything that differs (price, seats, line) gets its own.
      const existing = await tx.plan.findFirst({
        where: {
          cycle: TEAM_PLAN_CYCLE,
          name: planName,
          traffic: trafficGB,
          price: monthlyAmount,
          memberQuota,
          cnOptimized: isPremium,
          activeVideoDeliveryLimit: streamLimit,
        },
      });

      const planData = {
        name: planName,
        price: monthlyAmount,
        cycle: TEAM_PLAN_CYCLE,
        duration: 30,
        traffic: trafficGB,
        features: JSON.stringify([
          isPremium ? 'Premium 高级线路' : 'Global 常规线路',
          `代理商流量池 ${trafficGB.toLocaleString('en-US')} GB`,
          `下级账号上限 ${memberQuota} 个`,
          streamLimit > 0 ? `同时播放 ${streamLimit} 路` : '同时播放不限',
        ]),
        summary: `代理商方案：${trafficGB.toLocaleString('en-US')} GB / ${memberQuota} 个下级账号`,
        isPopular: false,
        sortOrder: 0,
        // Generated rows stay out of the catalogue but remain admin-visible.
        isActive: false,
        yearlyPrice: null,
        cnOptimized: isPremium,
        isFamily: false,
        memberQuota,
        activeVideoDeliveryLimit: streamLimit,
      };

      const plan = existing
        ? await tx.plan.update({ where: { id: existing.id }, data: planData })
        : await tx.plan.create({ data: planData });

      const settled = await tx.user.updateMany({
        where: {
          id: user.id,
          planId: user.planId,
          updatedAt: lockedUser.updatedAt,
          balance: { gte: lockedData.payable_amount },
        },
        data: {
          balance: { increment: lockedData.refundable_amount - lockedData.payable_amount },
          planId: plan.id,
          expireDate: new Date(lockedData.expire_after),
          cancelledAt: null,
          trafficLimit: trafficGB,
          teamName,
          activeVideoDeliveryLimit: streamLimit,
          ...(resetTraffic ? { trafficUsed: 0 } : {}),
        },
      });
      if (settled.count !== 1) {
        throw new BusinessError('订阅或余额已发生变化，请刷新后重试');
      }
      const updatedUser = await tx.user.findUniqueOrThrow({ where: { id: user.id } });

      // Upstream's 同时播放 block says the value is 团队通用值，修改时同步现有成员.
      if (lockedMemberUsage > 0) {
        await tx.user.updateMany({
          where: { inviterId: user.id },
          data: { activeVideoDeliveryLimit: streamLimit },
        });
      }
      const updatedMembers = lockedMemberUsage > 0
        ? await tx.user.findMany({ where: { inviterId: user.id } })
        : [];

      const order = await tx.order.create({
        data: {
          userId: user.id,
          amount: lockedData.payable_amount,
          type: 'team_settlement',
          status: 'success',
          paidAt: now,
          details: JSON.stringify({
            action: 'team_settlement',
            switchType: lockedData.switch_type,
            orderType,
            teamTrafficGb: trafficGB,
            months,
            days: lockedData.days,
            memberQuota,
            activeVideoDeliveryLimit: streamLimit,
            teamName,
            listAmount: lockedData.new_total_amount,
            credit: lockedData.refund_amount,
            feeRate: lockedData.fee_rate,
            netAmount: lockedData.net_amount,
            due: lockedData.payable_amount,
            refundToBalance: lockedData.refundable_amount,
            balanceBefore: lockedData.balance_before,
            balanceAfter: updatedUser.balance,
            resetTraffic,
            fromPlanId: lockedUser.planId,
            fromPlanName: lockedUser.plan?.name ?? null,
            planId: plan.id,
            planName: plan.name,
            expireDate: lockedData.expire_after,
          }),
        },
      });

      // Capture the remote member identities while the settlement transaction
      // is still authoritative. The outbox worker updates the owner entitlement
      // and fans out the shared stream cap to this exact member set later,
      // without coupling the local wallet commit to upstream availability.
      const memberUpstreamIds = updatedMembers
        .map((member) => member.uhdMemberId)
        .filter((memberId): memberId is string => Boolean(memberId));
      await enqueueTeamSettlementDeliveryTask({
        db: tx,
        orderId: order.id,
        userId: user.id,
        payload: {
          action: 'team_settlement',
          planId: plan.id,
          planName: plan.name,
          trafficLimit: trafficGB,
          days: lockedData.days,
          expireDate: lockedData.expire_after,
          activeVideoDeliveryLimit: streamLimit,
          upstreamMemberId: lockedUser.uhdMemberId,
          memberUpstreamIds,
          localSnapshot: makeLocalDeliverySnapshot({
            orderType: 'team_settlement',
            userBefore: lockedUser,
            userAfter: updatedUser,
            membersBefore: lockedMembers,
            membersAfter: updatedMembers,
          }),
        },
      });

      return { updatedUser, order, plan, settledData: lockedData };
    });

    // Only the amount actually charged earns commission; a pure-refund
    // settlement produces a zero order and is skipped inside the ledger.
    await settleCommissionForOrder(result.order.id);

    // Operator alert (「新订单/支付通知」). Fire-and-forget: the order is already
    // committed, so a dead bot must not fail the purchase.
    void notifyAdminOrder(result.order);


    return NextResponse.json({
      ok: true,
      preview: false,
      data: {
        ...result.settledData,
        order_id: result.order.id,
        plan_id: result.plan.id,
      },
      message: '订购成功！',
      user: {
        id: result.updatedUser.id,
        balance: result.updatedUser.balance,
        planId: result.updatedUser.planId,
        expireDate: result.updatedUser.expireDate,
        trafficLimit: result.updatedUser.trafficLimit,
        teamName: result.updatedUser.teamName,
      },
    });
  } catch (error) {
    if (error instanceof BusinessError) {
      return fail(error.message, error.status);
    }
    console.error('Team settlement failed:', error);
    return fail('订购失败', 500);
  }
}

type PriceInput = {
  user: {
    balance: number;
    planId: number | null;
    expireDate: Date | null;
    plan: {
      id: number;
      name: string;
      price: number;
      duration: number;
      traffic: number;
      cnOptimized: boolean;
      memberQuota: number;
      cycle: string;
    } | null;
  };
  orderType: TeamOrderType;
  trafficGB: number;
  months: number;
  streamLimit: number;
  memberUsage: number;
  config: TeamPricingConfig;
  policy: SubscriptionPolicy;
  now: Date;
};

/**
 * Upstream's settlement numbers, minus its unknown server-side formula.
 *
 * `switch_type` is decided from the *gross* credit so the badge and the fee note
 * agree about the direction of the change; the fee is then taken out of the
 * credit, which can legitimately leave a small `payable_amount` on a downgrade.
 * 续费 (`lateral`) stacks the new days onto the current expiry and forgoes the
 * credit entirely - the subscriber keeps what they already paid for.
 */
function priceTeamSettlement(input: PriceInput) {
  const { user, orderType, trafficGB, months, memberUsage, config, policy, now } = input;

  const pricedPlan = {
    id: 0,
    name: teamPlanName(trafficGB, orderType),
    price: teamMonthlyAmount(trafficGB, orderType, config),
    yearlyPrice: null,
    duration: 30,
    traffic: trafficGB,
  };
  const newTotalAmount = listAmount(pricedPlan, months);
  const days = teamDaysForMonths(months);

  const current = user.plan;
  const daysLeft = user.expireDate
    ? Math.ceil((user.expireDate.getTime() - now.getTime()) / DAY_MS)
    : 0;
  const hasActivePlan = Boolean(current && user.expireDate && daysLeft > 0);

  const isTeamRenewal =
    hasActivePlan &&
    current!.cycle === TEAM_PLAN_CYCLE &&
    current!.traffic === trafficGB &&
    current!.cnOptimized === (orderType === 'premium');

  // Unused value of the current subscription, prorated and capped at one month's
  // price per remaining cycle day, exactly like `/api/shop/switch`.
  // 「开启折抵方案」关掉时不折抵：按新方案原价全额结算，降级也就不再产生手续费
  // （手续费是从抵扣额里扣的，抵扣为 0 时无从扣起）。
  const grossCredit = hasActivePlan && !isTeamRenewal && policy.proration
    ? round2(
        current!.price * Math.min(1, Math.max(0, daysLeft / Math.max(1, current!.duration))),
      )
    : 0;

  const isDowngrade = grossCredit > newTotalAmount;
  const feeRate = isDowngrade ? config.feeRate : 0;
  const refundAmount = isDowngrade ? round2(grossCredit * (1 - config.feeRate)) : grossCredit;
  const netAmount = round2(newTotalAmount - refundAmount);

  // 关折抵时 netAmount 恒为正（没有抵扣可净额化），按钱判方向会把每一次换套餐
  // 都标成「升级」。改成按两个方案自身的月价关系判，与 /api/shop/switch 一致。
  const directionByPrice: SubscriptionSwitchType = !current
    ? 'new'
    : teamMonthlyAmount(trafficGB, orderType, config) > current.price
      ? 'upgrade'
      : teamMonthlyAmount(trafficGB, orderType, config) < current.price
        ? 'downgrade'
        : 'lateral';
  const switchType: SubscriptionSwitchType = !hasActivePlan
    ? 'new'
    : isTeamRenewal
      ? 'lateral'
      : policy.proration
        ? netAmount > 0
          ? 'upgrade'
          : netAmount < 0
            ? 'downgrade'
            : 'lateral'
        : directionByPrice;

  const balanceBefore = round2(user.balance || 0);
  const payableAmount = Math.max(0, netAmount);
  const refundableAmount = netAmount < 0 ? round2(-netAmount) : 0;
  const balanceAfter = round2(balanceBefore - payableAmount + refundableAmount);

  // 续费 extends from the current expiry; everything else starts now.
  const base = isTeamRenewal && user.expireDate && user.expireDate > now ? user.expireDate : now;
  const expireAfter = new Date(base.getTime() + days * DAY_MS);

  return {
    switch_type: switchType,
    new_total_amount: newTotalAmount,
    refund_amount: refundAmount,
    fee_rate: feeRate,
    net_amount: netAmount,
    payable_amount: payableAmount,
    refundable_amount: refundableAmount,
    member_quota: teamMemberQuota(trafficGB, config),
    member_usage: memberUsage,
    days,
    balance_before: balanceBefore,
    balance_after: balanceAfter,
    expire_after: expireAfter.toISOString(),
    from_plan: hasActivePlan
      ? { id: current!.id, name: current!.name, days_left: daysLeft }
      : null,
  };
}
