import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

function idOf(value: unknown) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Top up an agent's purchase balance or inventory pool with an audit row. */
export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const agentId = idOf(body.agentId);
  const balance = body.balance === undefined || body.balance === '' ? 0 : Number(body.balance);
  const trafficGB = body.trafficGB === undefined || body.trafficGB === '' ? 0 : Number(body.trafficGB);
  if (!agentId || !Number.isFinite(balance) || !Number.isFinite(trafficGB) || balance < 0 || trafficGB < 0 || (balance === 0 && trafficGB === 0)) {
    return NextResponse.json({ error: '请输入余额或流量池数量' }, { status: 400 });
  }
  const agent = await prisma.user.findFirst({ where: { id: agentId, role: 'agent' } });
  if (!agent) return NextResponse.json({ error: '代理商不存在' }, { status: 404 });
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: agent.id },
      data: {
        ...(balance > 0 ? { balance: { increment: balance } } : {}),
        ...(trafficGB > 0 ? { agentTrafficPool: { increment: trafficGB } } : {}),
      },
    });
    await tx.agentWalletEntry.create({
      data: {
        agentId: agent.id, actorId: auth.actor!.id, kind: 'admin_fund', amount: Math.max(0, balance),
        trafficDelta: Math.max(0, trafficGB), balanceBefore: agent.balance, balanceAfter: updated.balance,
        trafficBefore: agent.agentTrafficPool, trafficAfter: updated.agentTrafficPool,
        reference: String(body.reference || '').trim().slice(0, 120) || null,
        note: String(body.note || '').trim().slice(0, 300) || '管理员补充代理库存',
      },
    });
    return updated;
  });
  return NextResponse.json({ success: true, agent: { id: result.id, balance: result.balance, trafficPool: result.agentTrafficPool } });
}
