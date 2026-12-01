import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { getCurrencyDisplay } from '@/lib/currency-server';

/**
 * Approve (money already left the platform) or reject a payout request.
 *
 * The wallet was debited when the user submitted, so approving only flips the
 * status while rejecting refunds the reserved amount.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;
  const admin = auth.actor;

  const { id: idParam } = await params;
  const id = Number(idParam);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: '无效的提现单' }, { status: 400 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '').trim();
    const note = body.note ? String(body.note).slice(0, 500) : null;

    if (action !== 'approve' && action !== 'reject') {
      return NextResponse.json({ error: 'action 必须是 approve 或 reject' }, { status: 400 });
    }

    const existing = await prisma.withdrawRequest.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: '提现单不存在' }, { status: 404 });
    if (existing.status !== 'pending') {
      return NextResponse.json({ error: '该提现单已处理，不能重复操作' }, { status: 409 });
    }

    const nextStatus = action === 'approve' ? 'approved' : 'rejected';
    const handled = await prisma.$transaction(async (tx) => {
      // Claim the pending row before refunding its reservation. Otherwise a
      // concurrent reject can refund first, lose the status race, and still
      // commit a second wallet credit after this transaction returns null.
      const claimed = await tx.withdrawRequest.updateMany({
        where: { id, status: 'pending' },
        data: { status: nextStatus, note, handledBy: admin.id, handledAt: new Date() },
      });
      if (claimed.count === 0) return null;

      if (nextStatus === 'rejected') {
        await tx.user.update({
          where: { id: existing.userId },
          data: { commissionBalance: { increment: existing.amount } },
        });
      }

      return tx.withdrawRequest.findUnique({ where: { id } });
    });

    if (!handled) {
      return NextResponse.json({ error: '该提现单已处理，不能重复操作' }, { status: 409 });
    }

    // 提现单金额来自佣金钱包，与 /api/user/withdraw 的门槛同一单位。
    const { symbol } = await getCurrencyDisplay();
    return NextResponse.json({
      ok: true,
      request: handled,
      message: nextStatus === 'approved'
        ? `已核销提现 ${symbol}${existing.amount.toFixed(2)}`
        : `已驳回提现，${symbol}${existing.amount.toFixed(2)} 已退回佣金余额`,
    });
  } catch (error) {
    console.error('Handle withdraw request failed:', error);
    return NextResponse.json({ error: '提现单处理失败' }, { status: 500 });
  }
}
