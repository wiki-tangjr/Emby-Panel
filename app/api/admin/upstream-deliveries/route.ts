import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';
import {
  DELIVERY_STATUS,
  deliverUpstreamDeliveryTask,
  recoverStaleUpstreamDeliveryTask,
  reconcileUpstreamDeliveryTask,
  requeueFailedUpstreamDeliveryTask,
  runUpstreamDeliverySweep,
} from '@/lib/upstream-delivery';
import {
  authorizeUpstreamDeliveryCompensation,
  compensateUpstreamDeliveryTask,
} from '@/lib/upstream-delivery-compensation';

export const dynamic = 'force-dynamic';

const PUBLIC_TASK_FIELDS = {
  id: true,
  orderId: true,
  userId: true,
  kind: true,
  idempotencyKey: true,
  status: true,
  compensationStatus: true,
  compensationNote: true,
  compensatedAt: true,
  attempts: true,
  nextAttemptAt: true,
  lastError: true,
  upstreamMemberId: true,
  lastAttemptAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { username: true } },
} as const;

/** Read the durable upstream delivery queue without exposing its payload snapshot. */
export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const url = new URL(req.url);
  const { page, pageSize } = parsePagination(
    url.searchParams.get('page'),
    url.searchParams.get('pageSize'),
    { fallbackPageSize: 20, maxPageSize: 100 },
  );
  const status = url.searchParams.get('status')?.trim() || '';
  const where = status ? { status } : {};

  try {
    const [list, total] = await Promise.all([
      prisma.upstreamDeliveryTask.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: PUBLIC_TASK_FIELDS,
      }),
      prisma.upstreamDeliveryTask.count({ where }),
    ]);
    return NextResponse.json({ ok: true, list, total, page, pageSize });
  } catch (error) {
    console.error('Failed to list upstream delivery tasks:', error);
    return NextResponse.json({ ok: false, msg: '上游交付任务加载失败' }, { status: 500 });
  }
}

/**
 * Run only due pending tasks. A `needs_reconcile` task is never replayed by
 * this endpoint: a timeout may have applied remotely, so an operator must
 * inspect the member with `action=reconcile` before any future retry.
 */
export async function POST(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const body = await req.json().catch(() => ({})) as {
    taskId?: unknown;
    limit?: unknown;
    action?: unknown;
    note?: unknown;
  };
  try {
    if (typeof body.taskId === 'string' && body.taskId.trim()) {
      const task = await prisma.upstreamDeliveryTask.findUnique({ where: { id: body.taskId.trim() } });
      if (!task) return NextResponse.json({ ok: false, msg: '交付任务不存在' }, { status: 404 });
      if (body.action === 'authorize_compensation') {
        if (task.status !== DELIVERY_STATUS.NEEDS_RECONCILE) {
          return NextResponse.json({ ok: false, msg: '只有待人工核对的任务可以确认补偿' }, { status: 409 });
        }
        const result = await authorizeUpstreamDeliveryCompensation(
          task.id,
          typeof body.note === 'string' ? body.note : '',
        );
        return NextResponse.json(
          { ok: result.state === 'authorized' || result.state === 'already_applied', action: 'authorize_compensation', ...result },
          { status: result.state === 'authorized' || result.state === 'already_applied' ? 200 : 409 },
        );
      }
      if (body.action === 'compensate') {
        const result = await compensateUpstreamDeliveryTask({
          taskId: task.id,
          actorId: auth.actor.id,
          note: typeof body.note === 'string' ? body.note : '',
        });
        const ok = result.state === 'applied' || result.state === 'already_applied';
        return NextResponse.json(
          { ok, action: 'compensate', ...result },
          { status: ok ? 200 : result.state === 'missing' ? 404 : 409 },
        );
      }
      if (body.action === 'recover') {
        const result = await recoverStaleUpstreamDeliveryTask(task.id);
        if (result.state === 'recovered') {
          return NextResponse.json({
            ok: true,
            action: 'recover',
            task: result.task,
            message: '任务已转入人工核对，请先核对上游状态再决定是否重试',
          });
        }
        if (result.state === 'too_soon') {
          const retryAfterSeconds = result.retryAfterMs == null
            ? 900
            : Math.max(1, Math.ceil(result.retryAfterMs / 1000));
          return NextResponse.json(
            {
              ok: false,
              msg: '任务仍可能在执行，请等待后再恢复',
              retryAfterSeconds,
            },
            { status: 409 },
          );
        }
        if (result.state === 'not_running') {
          return NextResponse.json({ ok: false, msg: '只有执行中的任务可以恢复' }, { status: 409 });
        }
        return NextResponse.json({ ok: false, msg: '交付任务不存在' }, { status: 404 });
        }
      if (task.status === DELIVERY_STATUS.RUNNING) {
        return NextResponse.json(
          { ok: false, msg: '任务仍在执行或需要恢复，请先使用恢复人工核对' },
          { status: 409 },
        );
      }
      if (body.action === 'reconcile') {
        if (task.status !== 'needs_reconcile') {
          return NextResponse.json({ ok: false, msg: '只有需要人工核对的任务可以执行核对' }, { status: 409 });
        }
        const result = await reconcileUpstreamDeliveryTask(task.id);
        return NextResponse.json({ ok: true, action: 'reconcile', ...result });
      }
      if (task.status === 'needs_reconcile') {
        return NextResponse.json({ ok: false, msg: '任务需要人工核对后才能处理' }, { status: 409 });
      }
      if (body.action === 'retry') {
        if (task.status !== 'failed') {
          return NextResponse.json({ ok: false, msg: '只有已知业务失败的任务可以重试' }, { status: 409 });
        }
        const requeued = await requeueFailedUpstreamDeliveryTask(task.id);
        if (!requeued) return NextResponse.json({ ok: false, msg: '任务状态已变化，请刷新后重试' }, { status: 409 });
      }
      const result = await deliverUpstreamDeliveryTask(task.id);
      return NextResponse.json({ ok: true, task: result });
    }

    const limit = typeof body.limit === 'number' ? body.limit : 25;
    const result = await runUpstreamDeliverySweep(limit);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error('Upstream delivery run failed:', error);
    return NextResponse.json({ ok: false, msg: '上游交付执行失败' }, { status: 500 });
  }
}
