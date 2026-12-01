import type { UpstreamDeliveryTask } from '@prisma/client';

import { prisma } from '@/lib/prisma';
import { withWriteRetry } from '@/lib/db-transaction';
import { reverseCommissionForOrder } from '@/lib/payment/commission';
import { recordPaymentLog } from '@/lib/payment/settlement';
import {
  DELIVERY_COMPENSATION_STATUS,
  DELIVERY_STATUS,
  snapshotCodeState,
  snapshotUserState,
  type LocalDeliveryCodeSnapshot,
  type LocalDeliverySnapshot,
  type LocalDeliveryUserSnapshot,
} from '@/lib/upstream-delivery';

export type DeliveryCompensationState =
  | 'authorized'
  | 'applied'
  | 'blocked'
  | 'missing'
  | 'not_eligible'
  | 'already_applied'
  | 'snapshot_missing';

export type DeliveryCompensationResult = {
  state: DeliveryCompensationState;
  task: UpstreamDeliveryTask | null;
  message: string;
  mismatches: string[];
  reversedCommission: number;
};

type SnapshotEnvelope = {
  localSnapshot?: unknown;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isUserSnapshot(value: unknown): value is LocalDeliveryUserSnapshot {
  if (!isObject(value)) return false;
  return Number.isInteger(value.id)
    && typeof value.balance === 'number'
    && (value.planId === null || typeof value.planId === 'number')
    && (value.uhdMemberId === null || typeof value.uhdMemberId === 'string')
    && (value.trafficUsed === null || typeof value.trafficUsed === 'number')
    && (value.trafficLimit === null || typeof value.trafficLimit === 'number')
    && (value.expireDate === null || typeof value.expireDate === 'string')
    && (value.cancelledAt === null || typeof value.cancelledAt === 'string')
    && (value.teamName === null || typeof value.teamName === 'string')
    && (value.activeVideoDeliveryLimit === null || typeof value.activeVideoDeliveryLimit === 'number');
}

function isCodeSnapshot(value: unknown): value is LocalDeliveryCodeSnapshot {
  if (!isObject(value)) return false;
  return Number.isInteger(value.id)
    && typeof value.isUsed === 'boolean'
    && (value.usedBy === null || typeof value.usedBy === 'number')
    && (value.usedAt === null || typeof value.usedAt === 'string')
    && (value.orderId === null || typeof value.orderId === 'number');
}

function parseSnapshot(payload: string): LocalDeliverySnapshot | null {
  try {
    const root = JSON.parse(payload) as SnapshotEnvelope;
    const raw = root?.localSnapshot;
    if (!isObject(raw) || raw.version !== 1 || typeof raw.orderType !== 'string') return null;
    if (!isUserSnapshot(raw.userBefore) || !isUserSnapshot(raw.userAfter)) return null;
    const membersBefore = raw.membersBefore;
    const membersAfter = raw.membersAfter;
    if (membersBefore !== undefined && (!Array.isArray(membersBefore) || !membersBefore.every(isUserSnapshot))) return null;
    if (membersAfter !== undefined && (!Array.isArray(membersAfter) || !membersAfter.every(isUserSnapshot))) return null;
    if (raw.redeemCodeBefore !== undefined && !isCodeSnapshot(raw.redeemCodeBefore)) return null;
    if (raw.redeemCodeAfter !== undefined && !isCodeSnapshot(raw.redeemCodeAfter)) return null;
    return raw as unknown as LocalDeliverySnapshot;
  } catch {
    return null;
  }
}

function sameDate(left: string | null, right: string | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  return Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs === rightMs;
}

function sameNumber(left: number | null, right: number | null): boolean {
  if (left === null || right === null) return left === right;
  return Object.is(left, right) || Math.abs(left - right) < 0.000001;
}

function compareUser(actual: LocalDeliveryUserSnapshot, expected: LocalDeliveryUserSnapshot, label: string) {
  const mismatches: string[] = [];
  if (actual.id !== expected.id) mismatches.push(`${label}.id`);
  if (!sameNumber(actual.balance, expected.balance)) mismatches.push(`${label}.balance`);
  if (actual.planId !== expected.planId) mismatches.push(`${label}.planId`);
  if (actual.uhdMemberId !== expected.uhdMemberId) mismatches.push(`${label}.uhdMemberId`);
  if (!sameNumber(actual.trafficUsed, expected.trafficUsed)) mismatches.push(`${label}.trafficUsed`);
  if (!sameNumber(actual.trafficLimit, expected.trafficLimit)) mismatches.push(`${label}.trafficLimit`);
  if (!sameDate(actual.expireDate, expected.expireDate)) mismatches.push(`${label}.expireDate`);
  if (!sameDate(actual.cancelledAt, expected.cancelledAt)) mismatches.push(`${label}.cancelledAt`);
  if (actual.teamName !== expected.teamName) mismatches.push(`${label}.teamName`);
  if (!sameNumber(actual.activeVideoDeliveryLimit, expected.activeVideoDeliveryLimit)) {
    mismatches.push(`${label}.activeVideoDeliveryLimit`);
  }
  return mismatches;
}

function compareCode(actual: LocalDeliveryCodeSnapshot, expected: LocalDeliveryCodeSnapshot, label: string) {
  const mismatches: string[] = [];
  if (actual.id !== expected.id) mismatches.push(`${label}.id`);
  if (actual.isUsed !== expected.isUsed) mismatches.push(`${label}.isUsed`);
  if (actual.usedBy !== expected.usedBy) mismatches.push(`${label}.usedBy`);
  if (!sameDate(actual.usedAt, expected.usedAt)) mismatches.push(`${label}.usedAt`);
  if (actual.orderId !== expected.orderId) mismatches.push(`${label}.orderId`);
  return mismatches;
}

function restoreUserData(snapshot: LocalDeliveryUserSnapshot) {
  return {
    balance: snapshot.balance,
    planId: snapshot.planId,
    uhdMemberId: snapshot.uhdMemberId,
    trafficUsed: snapshot.trafficUsed,
    trafficLimit: snapshot.trafficLimit,
    expireDate: snapshot.expireDate ? new Date(snapshot.expireDate) : null,
    cancelledAt: snapshot.cancelledAt ? new Date(snapshot.cancelledAt) : null,
    teamName: snapshot.teamName,
    activeVideoDeliveryLimit: snapshot.activeVideoDeliveryLimit,
  };
}

function restoreCodeData(snapshot: LocalDeliveryCodeSnapshot) {
  return {
    isUsed: snapshot.isUsed,
    usedBy: snapshot.usedBy,
    usedAt: snapshot.usedAt ? new Date(snapshot.usedAt) : null,
    orderId: snapshot.orderId,
  };
}

function taskResult(
  state: DeliveryCompensationState,
  task: UpstreamDeliveryTask | null,
  message: string,
  mismatches: string[] = [],
  reversedCommission = 0,
): DeliveryCompensationResult {
  return { state, task, message, mismatches, reversedCommission };
}

/**
 * An operator explicitly confirms that an unknown remote outcome was rejected
 * upstream. This does not mutate the account; it only unlocks the same guarded
 * compare-and-set compensation used for known 4xx failures.
 */
export async function authorizeUpstreamDeliveryCompensation(taskId: string, note: string) {
  const normalized = note.trim().slice(0, 500);
  if (normalized.length < 8) {
    throw new Error('请填写至少 8 个字符的上游拒绝确认说明');
  }
  const changed = await prisma.upstreamDeliveryTask.updateMany({
    where: {
      id: taskId,
      status: DELIVERY_STATUS.NEEDS_RECONCILE,
      compensationStatus: DELIVERY_COMPENSATION_STATUS.NONE,
    },
    data: {
      compensationStatus: DELIVERY_COMPENSATION_STATUS.ELIGIBLE,
      compensationNote: `已确认上游未生效：${normalized}`,
    },
  });
  if (changed.count !== 1) {
    const task = await prisma.upstreamDeliveryTask.findUnique({ where: { id: taskId } });
    return taskResult(
      task?.compensationStatus === DELIVERY_COMPENSATION_STATUS.ELIGIBLE ? 'already_applied' : 'not_eligible',
      task,
      task ? '任务状态已变化，请刷新后重试' : '交付任务不存在',
    );
  }
  const task = await prisma.upstreamDeliveryTask.findUnique({ where: { id: taskId } });
  return taskResult('authorized', task, '已记录上游未生效确认，可执行本地补偿');
}

/**
 * Restore the exact local state captured with a delivery task. Every affected
 * row is compared against its post-order snapshot inside one write transaction;
 * a later purchase, redemption, wallet movement, or member edit therefore
 * blocks the operation instead of being overwritten.
 */
export async function compensateUpstreamDeliveryTask(input: {
  taskId: string;
  actorId: number;
  note: string;
}): Promise<DeliveryCompensationResult> {
  const note = input.note.trim().slice(0, 500);
  if (note.length < 3) throw new Error('请填写补偿处理备注');

  const task = await prisma.upstreamDeliveryTask.findUnique({ where: { id: input.taskId } });
  if (!task) return taskResult('missing', null, '交付任务不存在');
  if (task.compensationStatus === DELIVERY_COMPENSATION_STATUS.APPLIED) {
    return taskResult('already_applied', task, '该交付任务已经完成本地补偿');
  }
  if (task.compensationStatus !== DELIVERY_COMPENSATION_STATUS.ELIGIBLE) {
    return taskResult('not_eligible', task, '任务尚未获得补偿资格，请先确认上游未生效');
  }

  const snapshot = parseSnapshot(task.payload);
  if (!snapshot) {
    return taskResult('snapshot_missing', task, '任务缺少完整的本地状态快照，无法安全补偿');
  }
  if (task.status === DELIVERY_STATUS.NEEDS_RECONCILE && task.upstreamMemberId && !snapshot.userBefore.uhdMemberId) {
    return taskResult(
      'blocked',
      task,
      '任务曾创建或捕获上游下级用户身份，不能自动清除本地状态；请先人工处理该下级用户',
      ['user.uhdMemberId'],
    );
  }
  if (task.status !== DELIVERY_STATUS.FAILED && task.status !== DELIVERY_STATUS.NEEDS_RECONCILE) {
    return taskResult('not_eligible', task, '只有失败或待人工核对的交付任务可以补偿');
  }

  let applied = false;
  let blockedMismatches: string[] = [];
  const resultTask = await withWriteRetry(async (tx) => {
    const currentTask = await tx.upstreamDeliveryTask.findUnique({ where: { id: input.taskId } });
    if (!currentTask) return null;
    if (currentTask.compensationStatus === DELIVERY_COMPENSATION_STATUS.APPLIED) return currentTask;
    if (currentTask.compensationStatus !== DELIVERY_COMPENSATION_STATUS.ELIGIBLE) return currentTask;
    if (currentTask.status !== DELIVERY_STATUS.FAILED && currentTask.status !== DELIVERY_STATUS.NEEDS_RECONCILE) {
      return currentTask;
    }

    const currentUser = await tx.user.findUnique({ where: { id: currentTask.userId } });
    if (!currentUser) {
      blockedMismatches = ['user.missing'];
      return tx.upstreamDeliveryTask.update({
        where: { id: currentTask.id },
        data: {
          compensationStatus: DELIVERY_COMPENSATION_STATUS.BLOCKED,
          compensationNote: '本地用户不存在，无法安全恢复',
        },
      });
    }

    const mismatches = compareUser(snapshotUserState(currentUser), snapshot.userAfter, 'user');
    const memberAfter = snapshot.membersAfter ?? [];
    const memberBefore = snapshot.membersBefore ?? [];
    const memberBeforeById = new Map(memberBefore.map((member) => [member.id, member]));
    const memberRows = memberAfter.length
      ? await tx.user.findMany({ where: { id: { in: memberAfter.map((member) => member.id) } } })
      : [];
    const memberRowsById = new Map(memberRows.map((member) => [member.id, member]));
    for (const expected of memberAfter) {
      const member = memberRowsById.get(expected.id);
      if (!member) {
        mismatches.push(`member.${expected.id}.missing`);
        continue;
      }
      mismatches.push(...compareUser(snapshotUserState(member), expected, `member.${expected.id}`));
    }

    if (snapshot.redeemCodeAfter) {
      const code = await tx.redeemCode.findUnique({ where: { id: snapshot.redeemCodeAfter.id } });
      if (!code) mismatches.push(`redeemCode.${snapshot.redeemCodeAfter.id}.missing`);
      else mismatches.push(...compareCode(snapshotCodeState(code), snapshot.redeemCodeAfter, 'redeemCode'));
    }

    if (mismatches.length) {
      blockedMismatches = mismatches;
      return tx.upstreamDeliveryTask.update({
        where: { id: currentTask.id },
        data: {
          compensationStatus: DELIVERY_COMPENSATION_STATUS.BLOCKED,
          compensationNote: `检测到后续状态变化：${mismatches.slice(0, 12).join(', ')}`,
        },
      });
    }

    await tx.user.update({ where: { id: currentUser.id }, data: restoreUserData(snapshot.userBefore) });
    for (const expected of memberAfter) {
      const before = memberBeforeById.get(expected.id);
      if (before) {
        await tx.user.update({ where: { id: expected.id }, data: restoreUserData(before) });
      }
    }
    if (snapshot.redeemCodeBefore) {
      await tx.redeemCode.update({
        where: { id: snapshot.redeemCodeBefore.id },
        data: restoreCodeData(snapshot.redeemCodeBefore),
      });
    }
    await tx.order.update({
      where: { id: currentTask.orderId },
      data: {
        status: 'failed',
        statusNote: note,
        handledBy: input.actorId,
        handledAt: new Date(),
      },
    });
    applied = true;
    return tx.upstreamDeliveryTask.update({
      where: { id: currentTask.id },
      data: {
        compensationStatus: DELIVERY_COMPENSATION_STATUS.APPLIED,
        compensationNote: note,
        compensatedAt: new Date(),
      },
    });
  });

  if (!resultTask) return taskResult('missing', null, '交付任务不存在');
  if (blockedMismatches.length) {
    await recordPaymentLog({
      orderId: resultTask.orderId,
      gateway: 'manual',
      event: 'delivery_compensation',
      result: 'failed',
      payload: { state: 'blocked', mismatches: blockedMismatches, note },
      message: '检测到后续本地状态变化，已阻止自动补偿',
    });
    return taskResult('blocked', resultTask, '检测到后续订单或状态变化，已阻止自动补偿', blockedMismatches);
  }
  if (!applied) {
    return taskResult(
      resultTask.compensationStatus === DELIVERY_COMPENSATION_STATUS.APPLIED ? 'already_applied' : 'not_eligible',
      resultTask,
      resultTask.compensationStatus === DELIVERY_COMPENSATION_STATUS.APPLIED
        ? '该交付任务已经完成本地补偿'
        : '任务状态已变化，请刷新后重试',
    );
  }

  const commission = await reverseCommissionForOrder(resultTask.orderId);
  await recordPaymentLog({
    orderId: resultTask.orderId,
    gateway: 'manual',
    event: 'delivery_compensation',
    result: 'manual',
    payload: { state: 'applied', note, reversedCommission: commission.amount },
    message: commission.amount > 0
      ? `已恢复本地权益并冲销佣金 ${commission.amount.toFixed(2)}`
      : '已恢复本地权益、余额与兑换状态',
  });
  return taskResult('applied', resultTask, '已完成本地权益补偿', [], commission.amount);
}

/** Exported for focused unit/e2e fixtures without exposing task secrets. */
export function readLocalDeliverySnapshot(payload: string): LocalDeliverySnapshot | null {
  return parseSnapshot(payload);
}
