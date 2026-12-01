import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { agentHasPermission, assertAgentOwner, getAgentScopeIds } from '@/lib/agent-permissions';
import { prisma } from '@/lib/prisma';

async function actor() {
  const session = await getSession() as { id?: number } | null;
  if (session?.id == null) return null;
  return prisma.user.findFirst({ where: { id: session.id, role: 'agent' } });
}

export async function GET() {
  const user = await actor();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const canFinance = await agentHasPermission(user.id, 'finance.read');
  const canTraffic = await agentHasPermission(user.id, 'traffic.read');
  if (!canFinance && !canTraffic) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const scopeIds = canFinance ? await getAgentScopeIds(user.id) : [];
  const entries = canFinance
    ? await prisma.agentWalletEntry.findMany({
      where: { agentId: { in: scopeIds } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { agent: { select: { username: true, role: true } } },
    })
    : [];
  return NextResponse.json({
    balance: canFinance ? user.balance : null,
    trafficPool: canTraffic ? user.agentTrafficPool : null,
    trafficUsed: canTraffic ? user.agentTrafficUsed : null,
    entries,
  });
}

/** Transfer inventory from an agent pool to one of its descendants atomically. */
export async function POST(request: Request) {
  const user = await actor();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!(await agentHasPermission(user.id, 'traffic.allocate'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const targetId = Number(body.targetId);
  const amount = Number(body.trafficGB);
  if (!Number.isSafeInteger(targetId) || targetId <= 0 || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
    return NextResponse.json({ error: '请输入有效的下级用户和流量数量' }, { status: 400 });
  }
  if (!(await assertAgentOwner(user.id, targetId))) return NextResponse.json({ error: '只能操作自己及下级数据' }, { status: 403 });

  try {
    const result = await prisma.$transaction(async (tx) => {
      const source = await tx.user.findUnique({ where: { id: user.id } });
      const target = await tx.user.findUnique({ where: { id: targetId } });
      if (!source || !target) throw new Error('用户不存在');
      if (target.role !== 'user' && target.role !== 'agent') throw new Error('只能分配给下级用户或代理商');
      if ((source.agentTrafficPool || 0) < amount) throw new Error('代理流量池余额不足');
      const sourceWrite = await tx.user.updateMany({
        where: { id: user.id, agentTrafficPool: { gte: amount } },
        data: { agentTrafficPool: { decrement: amount }, agentTrafficUsed: { increment: amount } },
      });
      if (sourceWrite.count !== 1) throw new Error('代理流量池余额不足');
      const updatedSource = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      const updatedTarget = await tx.user.update({
        where: { id: target.id },
        data: target.role === 'agent'
          ? { agentTrafficPool: { increment: amount } }
          : { trafficLimit: { increment: amount } },
      });
      await tx.agentWalletEntry.create({
        data: {
          agentId: user.id, actorId: user.id, kind: 'allocate_traffic', trafficDelta: -amount,
          trafficBefore: source.agentTrafficPool, trafficAfter: updatedSource.agentTrafficPool,
          balanceBefore: source.balance, balanceAfter: source.balance,
          reference: `user:${target.id}`, note: `分配给 ${target.username}`,
        },
      });
      if (target.role === 'agent') {
        await tx.agentWalletEntry.create({
          data: {
            agentId: target.id,
            actorId: user.id,
            kind: 'parent_allocate_traffic',
            trafficDelta: amount,
            trafficBefore: target.agentTrafficPool,
            trafficAfter: updatedTarget.agentTrafficPool,
            balanceBefore: target.balance,
            balanceAfter: target.balance,
            reference: `agent:${user.id}`,
            note: `上级代理 ${user.username} 分配库存`,
          },
        });
      }
      return { source: updatedSource, target: updatedTarget };
    });
    return NextResponse.json({ success: true, trafficPool: result.source.agentTrafficPool, target: { id: result.target.id, trafficLimit: result.target.trafficLimit } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '流量分配失败' }, { status: 400 });
  }
}
