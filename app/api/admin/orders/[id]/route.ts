import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import {
  getRechargeCreditAmount,
  PAID_ORDER_STATUSES,
  recordPaymentLog,
  settleOrder,
} from '@/lib/payment/settlement';
import { getCurrencyDisplay } from '@/lib/currency-server';
import { reverseCommissionForOrder } from '@/lib/payment/commission';
import { prisma } from '@/lib/prisma';

/**
 * Admin order detail + manual handling.
 *
 * Manual settlement deliberately reuses `settleOrder`, the same path the
 * gateway callbacks take, so a hand-marked order credits the identical amount
 * and is protected by the same idempotency guard.
 */

/** Statuses an admin may move an order into by hand. */
const MANUAL_STATUSES = ['completed', 'failed', 'cancelled'] as const;

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id >= 0 ? id : null;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;
  const admin = auth.actor;

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (id === null) return NextResponse.json({ error: '无效参数' }, { status: 400 });

  try {
    const [order, logs] = await Promise.all([
      prisma.order.findUnique({
        where: { id },
        include: {
          user: { select: { id: true, username: true, email: true } },
          upstreamDeliveryTasks: {
            select: {
              id: true,
              kind: true,
              status: true,
              compensationStatus: true,
              compensationNote: true,
              compensatedAt: true,
              attempts: true,
              lastError: true,
              upstreamMemberId: true,
              lastAttemptAt: true,
              completedAt: true,
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      }),
      prisma.paymentLog.findMany({
        where: { orderId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);

    if (!order) return NextResponse.json({ error: '订单不存在' }, { status: 404 });

    const adminUser = order.handledBy != null
      ? await prisma.user.findUnique({
          where: { id: order.handledBy },
          select: { id: true, username: true },
        })
      : null;

    return NextResponse.json({
      order: { ...order, handledByName: adminUser?.username ?? null },
      logs,
    });
  } catch (error) {
    console.error('Failed to load order:', error);
    return NextResponse.json({ error: '订单加载失败' }, { status: 500 });
  }
}

/** Manual settlement messages describe wallet credit, so they use the wallet label. */
function creditSymbol(order: { details?: string | null }, wallet: string): string {
  void order;
  return wallet;
}

type PutBody = { status?: unknown; note?: unknown };

class WalletClawbackError extends Error {
  readonly code = 'WALLET_CLAWBACK_INSUFFICIENT';
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;
  const admin = auth.actor;

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (id === null) return NextResponse.json({ error: '无效参数' }, { status: 400 });

  let body: PutBody;
  try {
    body = (await request.json()) as PutBody;
  } catch {
    return NextResponse.json({ error: '请求体格式错误' }, { status: 400 });
  }

  const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
  if (!MANUAL_STATUSES.includes(status as (typeof MANUAL_STATUSES)[number])) {
    return NextResponse.json({ error: '不支持的目标状态' }, { status: 400 });
  }

  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
  if (!note) {
    return NextResponse.json({ error: '请填写处理备注，便于后续追溯' }, { status: 400 });
  }

  try {
    const order = await prisma.order.findUnique({
      where: { id },
      include: { user: { select: { id: true, username: true, balance: true } } },
    });
    if (!order) return NextResponse.json({ error: '订单不存在' }, { status: 404 });

    const alreadyPaid = (PAID_ORDER_STATUSES as readonly string[]).includes(order.status);

    // Marking a paid order as paid again would double-credit, so only allow it
    // when the order is still unpaid.
    if (status === 'completed') {
      if (alreadyPaid) {
        return NextResponse.json({ error: '该订单已结算，不能重复确认到账' }, { status: 409 });
      }
      const result = await settleOrder({
        orderId: id,
        gateway: 'manual',
        actorId: admin.id,
        note,
      });
      if (!result.ok) {
        return NextResponse.json(
          { error: result.state === 'not_recharge' ? '仅充值订单支持手动确认到账' : '订单不存在' },
          { status: 400 }
        );
      }
      if (result.state === 'duplicate') {
        return NextResponse.json({ error: '该订单已结算，不能重复确认到账' }, { status: 409 });
      }
      const { symbol: wallet } = await getCurrencyDisplay();
      return NextResponse.json({
        ok: true,
        credited: result.credited,
        order: result.order,
        message: `已确认到账，入账 ${creditSymbol(order, wallet)}${result.credited.toFixed(2)}`,
      });
    }

    // Moving away from a paid status is a refund-style correction: undo the
    // credit in the same transaction so balance and status stay consistent.
    const wasPaid = alreadyPaid;
    const reverting = wasPaid && status !== 'completed';

    // A recharge is the only order that settles by crediting the wallet.  Plan,
    // traffic, team and redeem orders consume wallet funds while granting an
    // entitlement (or issuing a code); treating those rows as wallet credits
    // would deduct the same purchase a second time.  Their compensation must
    // be handled by an entitlement-aware flow that can restore the exact order
    // state, so the generic admin status endpoint refuses the unsafe rollback.
    if (reverting && order.type !== 'recharge') {
      const errorMessage = '仅充值订单支持手动撤销到账；套餐、流量和兑换订单需要使用对应的补偿流程';
      await recordPaymentLog({
        orderId: id,
        gateway: 'manual',
        event: 'manual_status',
        result: 'failed',
        payload: {
          from: order.status,
          to: status,
          note,
          blocked: true,
          reason: 'non_recharge_compensation_required',
          orderType: order.type,
        },
        message: errorMessage,
      });
      return NextResponse.json(
        { ok: false, error: errorMessage, code: 'ORDER_COMPENSATION_REQUIRED', orderType: order.type },
        { status: 409 },
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (reverting) {
        const credited = getRechargeCreditAmount(order);
        // The credited wallet amount may already have been spent.  A generic
        // rollback must be all-or-nothing: silently clamping to zero would
        // mark the order cancelled while only clawing back part of the credit.
        const debited = await tx.user.updateMany({
          where: { id: order.userId, balance: { gte: credited } },
          data: { balance: { decrement: credited } },
        });
        if (debited.count !== 1) {
          throw new WalletClawbackError('用户余额不足，无法完整撤销充值到账；订单仍保持已结算');
        }
      }

      return tx.order.update({
        where: { id },
        data: {
          status,
          statusNote: note,
          handledBy: admin.id,
          handledAt: new Date(),
          ...(reverting ? { paidAt: null } : {}),
        },
      });
    });

    // An order that leaves a paid state must also give back any commission it
    // already paid the inviter, otherwise cancelling a purchase keeps the rebate.
    const commissionReversal = reverting ? await reverseCommissionForOrder(id) : { reversed: false, amount: 0 };

    // 佣金按钱包单位计（lib/payment/commission.ts 从订单本金派生），符号跟随设置。
    // 提前到审计日志之前解析：同一笔冲销在日志与响应 toast 里必须是同一个符号，
    // 否则事后对账会以为是两笔钱。
    const { symbol: walletSym } = await getCurrencyDisplay();

    await recordPaymentLog({
      orderId: id,
      gateway: 'manual',
      event: 'manual_status',
      result: 'manual',
      payload: {
        from: order.status,
        to: status,
        note,
        revertedCredit: reverting,
        reversedCommission: commissionReversal.amount || 0,
      },
      message: commissionReversal.reversed
        ? `管理员手动改为 ${status}，已冲销佣金 ${walletSym}${commissionReversal.amount.toFixed(2)}`
        : `管理员手动改为 ${status}`,
    });
    return NextResponse.json({
      ok: true,
      order: updated,
      reversedCommission: commissionReversal.amount,
      message: reverting
        ? commissionReversal.reversed
          ? `已撤销结算、扣回入账金额并冲销佣金 ${walletSym}${commissionReversal.amount.toFixed(2)}`
          : '已撤销结算并扣回入账金额'
        : '订单状态已更新',
    });
  } catch (error) {
    if (error instanceof WalletClawbackError) {
      const errorMessage = error.message;
      await recordPaymentLog({
        orderId: id,
        gateway: 'manual',
        event: 'manual_status',
        result: 'failed',
        payload: {
          from: 'paid',
          to: status,
          note,
          blocked: true,
          reason: error.code,
          orderType: 'recharge',
        },
        message: errorMessage,
      });
      return NextResponse.json(
        { ok: false, error: errorMessage, code: error.code },
        { status: 409 },
      );
    }
    console.error('Failed to update order status:', error);
    return NextResponse.json({ error: '订单处理失败' }, { status: 500 });
  }
}
