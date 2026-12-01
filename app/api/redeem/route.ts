import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { BusinessError } from '@/lib/business-error';
import { withWriteRetry } from '@/lib/db-transaction';
import {
  enqueueEntitlementDeliveryTask,
  makeLocalDeliverySnapshot,
  snapshotCodeState,
} from '@/lib/upstream-delivery';

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const codeValue = String(body.code || '').trim().toUpperCase();

    if (!codeValue) {
      return NextResponse.json({ error: '请输入兑换码' }, { status: 400 });
    }

    const now = new Date();
    const result = await withWriteRetry(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: Number(session.id) } });
      if (!user) throw new BusinessError('用户不存在', 404);
      const redeemCodeBefore = await tx.redeemCode.findUnique({ where: { code: codeValue } });

      // Atomic claim: only the first concurrent request can flip this code from
      // unused to used. The winner then credits the account in the same
      // transaction, so a loser can never duplicate the value.
      const claimed = await tx.redeemCode.updateMany({
        where: { code: codeValue, isUsed: false, isDisabled: false },
        data: { isUsed: true, usedBy: user.id, usedAt: now },
      });

      if (claimed.count !== 1) {
        const existing = await tx.redeemCode.findUnique({ where: { code: codeValue } });
        if (existing?.isDisabled) throw new BusinessError('该兑换码已被禁用，请联系客服');
        throw new BusinessError('兑换码无效或已被使用');
      }

      const redeemCode = await tx.redeemCode.findUnique({ where: { code: codeValue } });
      if (!redeemCode) throw new BusinessError('兑换码无效或已被使用');

      const value = Number(redeemCode.value || 0);
      let text = '';
      let updatedUserForSnapshot = user;
      let delivery: {
        action: 'traffic_redeem' | 'days_redeem';
        trafficLimit: number | null;
        trafficUsedMB: number;
        expireDate: string | null;
        upstreamMemberId: string | null;
      } | null = null;

      if (redeemCode.type === 'balance') {
        updatedUserForSnapshot = await tx.user.update({ where: { id: user.id }, data: { balance: { increment: value } } });
        text = `余额 +${value}`;
      } else if (redeemCode.type === 'traffic') {
        const currentTrafficLimit = Number(user.trafficLimit ?? 0);
        const nextTrafficLimit = currentTrafficLimit + value;
        if (
          !Number.isInteger(value)
          || !Number.isInteger(currentTrafficLimit)
          || !Number.isInteger(nextTrafficLimit)
          || nextTrafficLimit < 1
          || nextTrafficLimit > 4096
        ) {
          throw new BusinessError('兑换后的流量上限必须在 1 到 4096 GB 之间');
        }
        const updatedUser = await tx.user.update({
          where: { id: user.id },
          data: { trafficLimit: nextTrafficLimit },
        });
        updatedUserForSnapshot = updatedUser;
        const trafficUsedMB = Number(updatedUser.trafficUsed ?? 0);
        if (!Number.isInteger(trafficUsedMB) || trafficUsedMB < 0 || trafficUsedMB > 4096000) {
          throw new BusinessError('当前流量使用量无法同步到上游');
        }
        if (!updatedUser.uhdMemberId && !updatedUser.expireDate) {
          throw new BusinessError('当前账号尚未绑定可交付的上游套餐');
        }
        delivery = {
          action: 'traffic_redeem',
          trafficLimit: nextTrafficLimit,
          trafficUsedMB,
          expireDate: updatedUser.expireDate?.toISOString() ?? null,
          upstreamMemberId: updatedUser.uhdMemberId,
        };
        text = `流量配额 +${value} GB`;
      } else if (redeemCode.type === 'days') {
        // Read the expiry inside the write transaction so two different day
        // codes cannot overwrite each other's extension.
        if (!Number.isInteger(value) || value <= 0 || value > 1096) {
          throw new BusinessError('兑换码有效期必须在 1 到 1096 天之间');
        }
        const fresh = await tx.user.findUnique({ where: { id: user.id }, select: { expireDate: true } });
        const base = fresh?.expireDate && fresh.expireDate > now ? fresh.expireDate : now;
        const updatedUser = await tx.user.update({
          where: { id: user.id },
          data: { expireDate: addDays(base, value) },
        });
        updatedUserForSnapshot = updatedUser;
        const trafficUsedMB = Number(updatedUser.trafficUsed ?? 0);
        if (!Number.isInteger(trafficUsedMB) || trafficUsedMB < 0 || trafficUsedMB > 4096000) {
          throw new BusinessError('当前流量使用量无法同步到上游');
        }
        const trafficLimit = Number(updatedUser.trafficLimit ?? 0);
        if (!updatedUser.uhdMemberId && (
          !Number.isInteger(trafficLimit) || trafficLimit < 1 || trafficLimit > 4096
        )) {
          throw new BusinessError('当前账号尚未绑定可交付的上游套餐');
        }
        delivery = {
          action: 'days_redeem',
          trafficLimit: updatedUser.uhdMemberId ? (Number.isInteger(trafficLimit) && trafficLimit >= 1 && trafficLimit <= 4096 ? trafficLimit : null) : trafficLimit,
          trafficUsedMB,
          expireDate: updatedUser.expireDate?.toISOString() ?? null,
          upstreamMemberId: updatedUser.uhdMemberId,
        };
        text = `有效期 +${value} 天`;
      } else {
        throw new BusinessError('不支持的兑换码类型');
      }

      // Interactive form (not an array) so the created order's id can be stored
      // on the code: that is the 「关联流水 ID」 the admin 兑换记录 table filters by.
      const order = await tx.order.create({
        data: {
          userId: user.id,
          amount: 0,
          type: 'activation',
          status: 'success',
          details: JSON.stringify({
            code: redeemCode.code,
            type: redeemCode.type,
            value,
            description: text,
          }),
        },
      });

      const redeemCodeAfter = await tx.redeemCode.update({
        where: { id: redeemCode.id },
        data: { orderId: order.id },
      });
      if (delivery) {
        await enqueueEntitlementDeliveryTask({
          db: tx,
          orderId: order.id,
          userId: user.id,
          payload: {
            ...delivery,
            localSnapshot: makeLocalDeliverySnapshot({
              orderType: 'activation',
              userBefore: user,
              userAfter: updatedUserForSnapshot,
              redeemCodeBefore: snapshotCodeState(redeemCodeBefore ?? redeemCode),
              redeemCodeAfter: snapshotCodeState(redeemCodeAfter),
            }),
          },
        });
      }
      return { description: text, delivery };
    });

    return NextResponse.json({ success: true, message: `兑换成功：${result.description}` });
  } catch (error: unknown) {
    if (error instanceof BusinessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Redeem failed:', error);
    return NextResponse.json({ error: '兑换失败' }, { status: 500 });
  }
}
