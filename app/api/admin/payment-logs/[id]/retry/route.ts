import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { replayPaymentLog } from '@/lib/payment/replay';

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * One-click retry of a stored gateway callback. Replays the original payload
 * through the same verification + idempotent settlement the live handler uses.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;
  const admin = auth.actor;

  const { id: rawId } = await params;
  const id = parseId(rawId);
  if (id === null) return NextResponse.json({ error: '无效参数' }, { status: 400 });

  try {
    const log = await prisma.paymentLog.findUnique({ where: { id } });
    if (!log) return NextResponse.json({ error: '回调记录不存在' }, { status: 404 });

    const outcome = await replayPaymentLog(log, admin.id);
    if (!outcome.ok) {
      return NextResponse.json({ error: outcome.message }, { status: outcome.status });
    }
    return NextResponse.json({ ok: true, state: outcome.state, credited: outcome.credited, message: outcome.message });
  } catch (error) {
    console.error('Failed to replay payment log:', error);
    return NextResponse.json({ error: '重试失败' }, { status: 500 });
  }
}
