import { NextResponse } from 'next/server';
import type { User } from '@prisma/client';
import { getSession } from '@/lib/auth';
import { BusinessError } from '@/lib/business-error';
import { withWriteRetry } from '@/lib/db-transaction';
import { prisma } from '@/lib/prisma';
import { settleCommissionForOrder } from '@/lib/payment/commission';
import { notifyAdminOrder } from '@/lib/telegram-notify';
import { enqueueEntitlementDeliveryTask, makeLocalDeliverySnapshot } from '@/lib/upstream-delivery';

const MB_PER_GB = 1024;
const TRAFFIC_PRICE_PER_100_GB = 1;

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

type RechargePayload = {
  method?: unknown;
  option?: unknown;
  traffic_gb?: unknown;
  commit?: unknown;
};

function withoutCommitFields<T extends { trafficUsedMB: number; expireDate: Date }>(preview: T) {
  const data = { ...preview };
  delete (data as Partial<T>).trafficUsedMB;
  delete (data as Partial<T>).expireDate;
  return data;
}

function calculatePreview(user: User, payload: RechargePayload, commit = false) {
  const now = new Date();
  const expiresAtBefore = user.expireDate || now;
  const usedBefore = Math.max(0, Number(user.trafficUsed || 0));
  const balanceBefore = Number(user.balance || 0);
  const trafficLimitGB = Math.max(0, Number(user.trafficLimit || 0));

  if (payload.method === 'time') {
    const option = typeof payload.option === 'string' ? payload.option : '';
    if (!['15d_half', '30d_full'].includes(option)) {
      throw new BusinessError('请选择有效的时间换流量包');
    }

    const days = option === '15d_half' ? 15 : 30;
    const trafficGB = Math.max(1, Math.round(trafficLimitGB * (option === '15d_half' ? 0.5 : 1)));
    const trafficMB = trafficGB * MB_PER_GB;
    const usedAfter = Math.max(0, usedBefore - trafficMB);
    const expiresAtAfter = addDays(expiresAtBefore, -days);

    if (commit && expiresAtAfter <= now) {
      throw new BusinessError('剩余有效期不足，无法使用时间换流量');
    }

    return {
      method: 'time',
      traffic_gb: trafficGB,
      days,
      used_bytes_before: usedBefore * 1024 * 1024,
      used_bytes_after: usedAfter * 1024 * 1024,
      expires_at_before: expiresAtBefore.toISOString(),
      expires_at_after: expiresAtAfter.toISOString(),
      balance_before: balanceBefore,
      balance_after: balanceBefore,
      trafficUsedMB: usedAfter,
      expireDate: expiresAtAfter,
      amount: 0,
    };
  }

  if (payload.method === 'balance') {
    // Keep the historical minimum/100-GB rounding for finite inputs, but reject
    // non-numeric values before NaN/Infinity can poison the wallet arithmetic.
    // Without this guard `balanceAfter < 0` is false for NaN and Prisma receives
    // an invalid decrement, turning malformed client input into a 500 response.
    const requestedInput = Number(payload.traffic_gb || 0);
    if (!Number.isFinite(requestedInput)) {
      throw new BusinessError('请选择有效的流量包');
    }
    const requestedGB = Math.max(100, Math.round(requestedInput / 100) * 100);
    const trafficMB = requestedGB * MB_PER_GB;
    const amount = (requestedGB / 100) * TRAFFIC_PRICE_PER_100_GB;
    const balanceAfter = balanceBefore - amount;

    if (balanceAfter < 0) {
      throw new BusinessError('余额不足，无法购买流量包');
    }

    const usedAfter = Math.max(0, usedBefore - trafficMB);

    return {
      method: 'balance',
      traffic_gb: requestedGB,
      amount,
      balance_before: balanceBefore,
      balance_after: balanceAfter,
      used_bytes_before: usedBefore * 1024 * 1024,
      used_bytes_after: usedAfter * 1024 * 1024,
      expires_at_before: expiresAtBefore.toISOString(),
      expires_at_after: expiresAtBefore.toISOString(),
      trafficUsedMB: usedAfter,
      expireDate: expiresAtBefore,
    };
  }

  throw new BusinessError('不支持的流量包方式');
}

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const payload = (await req.json()) as RechargePayload;
    const commit = payload.commit === true;
    const user = await prisma.user.findUnique({ where: { id: Number(session.id) } });

    if (!user) {
      return NextResponse.json({ error: '用户不存在' }, { status: 404 });
    }

    const preview = calculatePreview(user, payload, commit);

    if (!commit) {
      const data = withoutCommitFields(preview);
      return NextResponse.json({ ok: true, preview: true, data });
    }

    const { orderRow, committedPreview } = await withWriteRetry(async (tx) => {
      // Recalculate from the wallet read inside the serialized transaction.
      // This is the authoritative balance check for a balance-funded pack.
      const currentUser = await tx.user.findUnique({ where: { id: user.id } });
      if (!currentUser) throw new BusinessError('用户不存在', 404);

      const currentPreview = calculatePreview(currentUser, payload, true);
      if (
        !Number.isInteger(currentPreview.trafficUsedMB)
        || currentPreview.trafficUsedMB < 0
        || currentPreview.trafficUsedMB > 4096000
      ) {
        throw new BusinessError('当前流量使用量无法同步到上游');
      }
      const currentTrafficLimit = Number(currentUser.trafficLimit ?? 0);
      const hasValidTrafficLimit = Number.isInteger(currentTrafficLimit)
        && currentTrafficLimit >= 1
        && currentTrafficLimit <= 4096;
      // A local recharge with no upstream member would otherwise enqueue a
      // task that cannot create one (the upstream API requires a plan limit
      // and expiry). Keep the local transaction atomic and user-actionable.
      if (!currentUser.uhdMemberId && !hasValidTrafficLimit) {
        throw new BusinessError('当前账号尚未绑定可交付的上游套餐');
      }
      if (currentPreview.method === 'balance') {
        const charged = await tx.user.updateMany({
          where: {
            id: user.id,
            updatedAt: currentUser.updatedAt,
            balance: { gte: currentPreview.amount },
          },
          data: {
            balance: { decrement: currentPreview.amount },
            trafficUsed: currentPreview.trafficUsedMB,
            expireDate: currentPreview.expireDate,
          },
        });
        if (charged.count !== 1) {
          const latest = await tx.user.findUnique({ where: { id: user.id } });
          if (!latest || latest.balance < currentPreview.amount) {
            throw new BusinessError('余额不足，无法购买流量包');
          }
          throw new BusinessError('账户状态已变化，请刷新后重试');
        }
      } else {
        const converted = await tx.user.updateMany({
          where: { id: user.id, updatedAt: currentUser.updatedAt },
          data: {
            trafficUsed: currentPreview.trafficUsedMB,
            expireDate: currentPreview.expireDate,
          },
        });
        if (converted.count !== 1) {
          throw new BusinessError('账户状态已变化，请刷新后重试');
        }
      }

      const updatedUser = await tx.user.findUniqueOrThrow({ where: { id: currentUser.id } });

      const order = await tx.order.create({
        data: {
          userId: user.id,
          amount: currentPreview.amount || 0,
          type: 'traffic',
          status: 'success',
          details: JSON.stringify({
            method: currentPreview.method,
            trafficGB: currentPreview.traffic_gb,
            days: 'days' in currentPreview ? currentPreview.days : undefined,
            balanceBefore: currentPreview.balance_before,
            balanceAfter: currentPreview.balance_after,
            expireDate: currentPreview.expires_at_after,
          }),
        },
      });

      await enqueueEntitlementDeliveryTask({
        db: tx,
        orderId: order.id,
        userId: user.id,
        payload: {
          action: 'traffic_recharge',
          changesExpiry: currentPreview.method === 'time',
          trafficLimit: hasValidTrafficLimit ? currentTrafficLimit : null,
          trafficUsedMB: currentPreview.trafficUsedMB,
          expireDate: currentPreview.expireDate.toISOString(),
          upstreamMemberId: currentUser.uhdMemberId,
          localSnapshot: makeLocalDeliverySnapshot({
            orderType: 'traffic',
            userBefore: currentUser,
            userAfter: updatedUser,
          }),
        },
      });

      return { orderRow: order, committedPreview: currentPreview };
    });

    // Traffic packs bought with balance count as commissionable consumption.
    if (orderRow) await settleCommissionForOrder(orderRow.id);

    // Operator alert (「新订单/支付通知」); a failed send never rolls back the pack.
    if (orderRow) void notifyAdminOrder(orderRow);

    const data = withoutCommitFields(committedPreview);
    return NextResponse.json({ ok: true, preview: false, data, message: '流量包购买成功' });
  } catch (error: unknown) {
    if (error instanceof BusinessError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    console.error('Traffic recharge failed:', error);
    return NextResponse.json({ ok: false, error: '流量包处理失败' }, { status: 500 });
  }
}
