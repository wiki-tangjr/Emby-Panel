import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { withWriteRetry } from '@/lib/db-transaction';
import { prisma } from '@/lib/prisma';
import { agentHasPermission } from '@/lib/agent-permissions';

const SETTING_KEY = 'agent_restock_price_cny_per_gb';
const DEFAULT_UNIT_PRICE_CNY = 0.1;
const MIN_TRAFFIC_GB = 1;
const MAX_TRAFFIC_GB = 1_000_000;

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function parseUnitPrice(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000_000) return DEFAULT_UNIT_PRICE_CNY;
  return roundMoney(parsed);
}

async function getUnitPriceCny() {
  const setting = await prisma.systemSetting.findUnique({ where: { key: SETTING_KEY }, select: { value: true } });
  return parseUnitPrice(setting?.value);
}

async function getActor() {
  const session = await getSession() as { id?: number } | null;
  if (session?.id == null) return null;
  return prisma.user.findFirst({
    where: { id: session.id, role: 'agent' },
    select: { id: true, username: true, balance: true, agentTrafficPool: true, agentTrafficUsed: true },
  });
}

function json(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', 'no-store');
  return NextResponse.json(body, { ...init, headers });
}

function unauthorized() {
  return json({ error: 'Unauthorized' }, { status: 401 });
}

function forbidden() {
  return json({ error: '没有代理进货权限' }, { status: 403 });
}

export async function GET() {
  const actor = await getActor();
  if (!actor) return unauthorized();
  if (!(await agentHasPermission(actor.id, 'finance.recharge'))) return forbidden();

  const unitPriceCny = await getUnitPriceCny();
  return json({
    currency: 'CNY',
    currencyLabel: '人民币',
    unitPriceCny,
    minTrafficGB: MIN_TRAFFIC_GB,
    maxTrafficGB: MAX_TRAFFIC_GB,
    stepTrafficGB: 1,
    balance: actor.balance,
    trafficPool: actor.agentTrafficPool,
    trafficUsed: actor.agentTrafficUsed,
  });
}

export async function POST(request: Request) {
  const actor = await getActor();
  if (!actor) return unauthorized();
  if (!(await agentHasPermission(actor.id, 'finance.recharge'))) return forbidden();

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const trafficGB = Number(body.trafficGB);
  if (!Number.isSafeInteger(trafficGB) || trafficGB < MIN_TRAFFIC_GB || trafficGB > MAX_TRAFFIC_GB) {
    return json({ error: `流量数量必须是 ${MIN_TRAFFIC_GB} 至 ${MAX_TRAFFIC_GB} GB 的整数` }, { status: 400 });
  }

  const unitPriceCny = await getUnitPriceCny();
  const amount = roundMoney(trafficGB * unitPriceCny);
  if (!Number.isFinite(amount) || amount <= 0) {
    return json({ error: '进货金额计算失败' }, { status: 400 });
  }

  try {
    const result = await withWriteRetry(async (tx) => {
      const current = await tx.user.findUnique({
        where: { id: actor.id },
        select: { id: true, username: true, role: true, balance: true, agentTrafficPool: true, agentTrafficUsed: true },
      });
      if (!current || current.role !== 'agent') throw new Error('代理商不存在');

      const balanceBefore = roundMoney(current.balance || 0);
      const trafficBefore = Number(current.agentTrafficPool || 0);
      const balanceWrite = await tx.user.updateMany({
        where: { id: current.id, role: 'agent', balance: { gte: amount } },
        data: {
          balance: { decrement: amount },
          agentTrafficPool: { increment: trafficGB },
        },
      });
      if (balanceWrite.count !== 1) throw new Error('余额不足，无法完成进货');

      const updated = await tx.user.findUniqueOrThrow({
        where: { id: current.id },
        select: { id: true, username: true, balance: true, agentTrafficPool: true, agentTrafficUsed: true },
      });
      const balanceAfter = roundMoney(updated.balance || 0);
      const trafficAfter = Number(updated.agentTrafficPool || 0);
      const order = await tx.order.create({
        data: {
          userId: current.id,
          amount,
          type: 'agent_restock',
          status: 'success',
          paidAt: new Date(),
          details: JSON.stringify({
            source: 'agent_console',
            currency: 'CNY',
            currencyLabel: '人民币',
            trafficGB,
            unitPriceCny,
            totalAmountCny: amount,
            balanceBefore,
            balanceAfter,
            trafficPoolBefore: trafficBefore,
            trafficPoolAfter: trafficAfter,
            upstreamDelivery: false,
          }),
        },
        select: { id: true, amount: true, type: true, status: true, createdAt: true, details: true },
      });
      await tx.agentWalletEntry.create({
        data: {
          agentId: current.id,
          actorId: current.id,
          kind: 'agent_restock',
          amount: -amount,
          trafficDelta: trafficGB,
          balanceBefore,
          balanceAfter,
          trafficBefore,
          trafficAfter,
          reference: `order:${order.id}`,
          note: `代理商进货 ${trafficGB} GB`,
        },
      });

      return { order, balance: balanceAfter, trafficPool: trafficAfter, trafficUsed: Number(updated.agentTrafficUsed || 0) };
    });

    return json({ success: true, ...result }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : '进货失败';
    const status = message === '余额不足，无法完成进货' ? 409 : 400;
    return json({ error: message }, { status });
  }
}
