import type { Prisma, UpstreamDeliveryTask } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { uhdClient } from '@/lib/uhd';
import { decryptCredential } from '@/lib/credential-vault';

/**
 * Durable delivery states. `needs_reconcile` is deliberately terminal: a
 * request that timed out may already have reached upstream, so replaying it
 * without an operator checking the member would risk a second mutation.
 */
export const DELIVERY_STATUS = {
  PENDING: 'pending',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  NEEDS_RECONCILE: 'needs_reconcile',
} as const;

export const DELIVERY_COMPENSATION_STATUS = {
  NONE: 'none',
  ELIGIBLE: 'eligible',
  APPLIED: 'applied',
  BLOCKED: 'blocked',
} as const;

export type DeliveryCompensationStatus =
  (typeof DELIVERY_COMPENSATION_STATUS)[keyof typeof DELIVERY_COMPENSATION_STATUS];

/**
 * Local state is captured with the outbox row. Compensation can then use
 * compare-and-set semantics instead of overwriting a newer order.
 */
export type LocalDeliveryUserSnapshot = {
  id: number;
  balance: number;
  planId: number | null;
  uhdMemberId: string | null;
  trafficUsed: number | null;
  trafficLimit: number | null;
  expireDate: string | null;
  cancelledAt: string | null;
  teamName: string | null;
  activeVideoDeliveryLimit: number | null;
};

export type LocalDeliveryCodeSnapshot = {
  id: number;
  isUsed: boolean;
  usedBy: number | null;
  usedAt: string | null;
  orderId: number | null;
};

export type LocalDeliverySnapshot = {
  version: 1;
  orderType: string;
  userBefore: LocalDeliveryUserSnapshot;
  userAfter: LocalDeliveryUserSnapshot;
  membersBefore?: LocalDeliveryUserSnapshot[];
  membersAfter?: LocalDeliveryUserSnapshot[];
  redeemCodeBefore?: LocalDeliveryCodeSnapshot;
  redeemCodeAfter?: LocalDeliveryCodeSnapshot;
};

type SnapshotDate = Date | string | null | undefined;
type SnapshotUserLike = {
  id: number;
  balance?: number | null;
  planId?: number | null;
  uhdMemberId?: string | null;
  trafficUsed?: number | null;
  trafficLimit?: number | null;
  expireDate?: SnapshotDate;
  cancelledAt?: SnapshotDate;
  teamName?: string | null;
  activeVideoDeliveryLimit?: number | null;
};

function snapshotIso(value: SnapshotDate): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function snapshotNumber(value: number | null | undefined): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function snapshotUserState(user: SnapshotUserLike): LocalDeliveryUserSnapshot {
  return {
    id: user.id,
    balance: Number.isFinite(Number(user.balance)) ? Number(user.balance) : 0,
    planId: user.planId == null ? null : Number(user.planId),
    uhdMemberId: user.uhdMemberId ?? null,
    trafficUsed: snapshotNumber(user.trafficUsed),
    trafficLimit: snapshotNumber(user.trafficLimit),
    expireDate: snapshotIso(user.expireDate),
    cancelledAt: snapshotIso(user.cancelledAt),
    teamName: user.teamName ?? null,
    activeVideoDeliveryLimit: snapshotNumber(user.activeVideoDeliveryLimit),
  };
}

export function snapshotCodeState(code: {
  id: number;
  isUsed: boolean;
  usedBy?: number | null;
  usedAt?: SnapshotDate;
  orderId?: number | null;
}): LocalDeliveryCodeSnapshot {
  return {
    id: code.id,
    isUsed: Boolean(code.isUsed),
    usedBy: code.usedBy == null ? null : Number(code.usedBy),
    usedAt: snapshotIso(code.usedAt),
    orderId: code.orderId == null ? null : Number(code.orderId),
  };
}

export function makeLocalDeliverySnapshot(input: {
  orderType: string;
  userBefore: SnapshotUserLike;
  userAfter: SnapshotUserLike;
  membersBefore?: SnapshotUserLike[];
  membersAfter?: SnapshotUserLike[];
  redeemCodeBefore?: LocalDeliveryCodeSnapshot;
  redeemCodeAfter?: LocalDeliveryCodeSnapshot;
}): LocalDeliverySnapshot {
  return {
    version: 1,
    orderType: input.orderType,
    userBefore: snapshotUserState(input.userBefore),
    userAfter: snapshotUserState(input.userAfter),
    ...(input.membersBefore ? { membersBefore: input.membersBefore.map(snapshotUserState) } : {}),
    ...(input.membersAfter ? { membersAfter: input.membersAfter.map(snapshotUserState) } : {}),
    ...(input.redeemCodeBefore ? { redeemCodeBefore: input.redeemCodeBefore } : {}),
    ...(input.redeemCodeAfter ? { redeemCodeAfter: input.redeemCodeAfter } : {}),
  };
}

/**
 * A running task may still have a network request in flight.  Only an
 * explicitly stale attempt can be moved to manual reconciliation; recovering
 * a fresh attempt would allow a second write while the original request may
 * still commit remotely.
 */
export const DELIVERY_RUNNING_STALE_AFTER_MS = 15 * 60 * 1000;

const DELIVERY_SWEEP_MAX_LIMIT = 100;

export type DeliveryStatus = (typeof DELIVERY_STATUS)[keyof typeof DELIVERY_STATUS];

export type SubscriptionDeliveryPayload = {
  action: 'new' | 'renew' | 'auto_renew' | 'switch';
  planId: number;
  planName: string;
  trafficLimit: number;
  days: number;
  expireDate: string;
  /** Set when local state already mirrors a known upstream member. */
  upstreamMemberId?: string | null;
  localSnapshot?: LocalDeliverySnapshot;
};

/**
 * A team settlement changes the owner subscription and the shared concurrent
 * stream cap for any members that already exist upstream.  The member IDs are
 * captured in the local settlement transaction so a later worker run does not
 * accidentally target a newly-created member with an old plan change.
 */
export type TeamSettlementDeliveryPayload = {
  action: 'team_settlement';
  planId: number;
  planName: string;
  trafficLimit: number;
  days: number;
  expireDate: string;
  activeVideoDeliveryLimit: number;
  upstreamMemberId?: string | null;
  memberUpstreamIds?: string[];
  localSnapshot?: LocalDeliverySnapshot;
};

/**
 * A traffic/day redemption or traffic-pack conversion changes the member's
 * absolute entitlement values.  Absolute snapshots are intentional: replaying
 * a task after a local retry must never apply an increment twice.
 *
 * `trafficLimit` may be null when an upstream member already exists.  A
 * missing member needs the limit and expiry in order for the worker to create
 * a usable upstream member; enqueue helpers reject that case before commit.
 */
export type EntitlementDeliveryPayload = {
  action: 'traffic_recharge' | 'traffic_redeem' | 'days_redeem';
  trafficLimit: number | null;
  trafficUsedMB: number;
  expireDate: string | null;
  upstreamMemberId?: string | null;
  changesExpiry?: boolean;
  localSnapshot?: LocalDeliverySnapshot;
};

type DbClient = Prisma.TransactionClient | typeof prisma;

type EnqueueInput = {
  db: DbClient;
  orderId: number;
  userId: number;
  kind: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
};

/**
 * Add one outbox row inside the caller's local transaction. `upsert` makes a
 * retried HTTP request safe: it cannot create a second task for one order.
 */
export async function enqueueUpstreamDeliveryTask(input: EnqueueInput) {
  const idempotencyKey = input.idempotencyKey ?? `${input.kind}:${input.orderId}`;
  return input.db.upstreamDeliveryTask.upsert({
    where: { idempotencyKey },
    create: {
      orderId: input.orderId,
      userId: input.userId,
      kind: input.kind,
      payload: JSON.stringify(input.payload),
      idempotencyKey,
      status: DELIVERY_STATUS.PENDING,
      nextAttemptAt: new Date(),
    },
    // A committed task is immutable input. Never reset a failed/reconcile
    // result just because a caller retried the local purchase request.
    update: {},
  });
}

export async function enqueueSubscriptionDeliveryTask(input: {
  db: DbClient;
  orderId: number;
  userId: number;
  payload: SubscriptionDeliveryPayload;
}) {
  const kind = input.payload.action === 'renew' || input.payload.action === 'auto_renew'
    ? 'subscription.renew'
    : input.payload.action === 'switch'
      ? 'subscription.switch'
      : 'subscription.purchase';
  return enqueueUpstreamDeliveryTask({
    ...input,
    kind,
    payload: {
      ...input.payload,
      // Never put local credentials in the task snapshot. The worker decrypts
      // the credential only at the moment it has to create a missing member.
      upstreamMemberId: input.payload.upstreamMemberId ?? null,
    },
    idempotencyKey: `${kind}:${input.orderId}`,
  });
}

export async function enqueueTeamSettlementDeliveryTask(input: {
  db: DbClient;
  orderId: number;
  userId: number;
  payload: TeamSettlementDeliveryPayload;
}) {
  return enqueueUpstreamDeliveryTask({
    ...input,
    kind: 'team.settlement',
    payload: {
      ...input.payload,
      upstreamMemberId: input.payload.upstreamMemberId ?? null,
      memberUpstreamIds: input.payload.memberUpstreamIds ?? [],
    },
    idempotencyKey: `team.settlement:${input.orderId}`,
  });
}

export async function enqueueEntitlementDeliveryTask(input: {
  db: DbClient;
  orderId: number;
  userId: number;
  payload: EntitlementDeliveryPayload;
}) {
  const kind = input.payload.action === 'traffic_recharge'
    ? 'traffic.recharge'
    : input.payload.action === 'traffic_redeem'
      ? 'redeem.traffic'
      : 'redeem.days';
  const upstreamMemberId = input.payload.upstreamMemberId ?? null;
  if (!upstreamMemberId) {
    if (
      !Number.isInteger(input.payload.trafficLimit)
      || Number(input.payload.trafficLimit) < 1
      || Number(input.payload.trafficLimit) > 4096
      || typeof input.payload.expireDate !== 'string'
      || !Number.isFinite(Date.parse(input.payload.expireDate))
    ) {
      throw new DeliveryBusinessError('当前账号缺少可交付的上游套餐状态');
    }
  }
  return enqueueUpstreamDeliveryTask({
    ...input,
    kind,
    payload: {
      ...input.payload,
      upstreamMemberId,
    },
    idempotencyKey: `${kind}:${input.orderId}`,
  });
}

type ParsedSubscriptionPayload = SubscriptionDeliveryPayload;
type ParsedTeamSettlementPayload = TeamSettlementDeliveryPayload;
type ParsedEntitlementPayload = EntitlementDeliveryPayload;

function parsePayload(raw: string, kind: string): ParsedSubscriptionPayload | ParsedTeamSettlementPayload | ParsedEntitlementPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DeliveryBusinessError('上游交付任务数据损坏');
  }
  if (!parsed || typeof parsed !== 'object') throw new DeliveryBusinessError('上游交付任务数据损坏');
  const value = parsed as Record<string, unknown>;
  const action = value.action;
  const planId = Number(value.planId);
  const trafficLimit = Number(value.trafficLimit);
  const days = Number(value.days);
  if (kind === 'traffic.recharge' || kind === 'redeem.traffic' || kind === 'redeem.days') {
    const action = value.action;
    const hasMemberId = typeof value.upstreamMemberId === 'string' && value.upstreamMemberId.length > 0;
    const rawTrafficLimit = value.trafficLimit;
    const parsedTrafficLimit = rawTrafficLimit === null || rawTrafficLimit === undefined
      ? null
      : Number(rawTrafficLimit);
    const trafficUsedMB = Number(value.trafficUsedMB);
    const expireDate = value.expireDate === null || value.expireDate === undefined
      ? null
      : value.expireDate;
    const changesExpiry = value.changesExpiry;
    if (
      (kind === 'traffic.recharge' && action !== 'traffic_recharge')
      || (kind === 'redeem.traffic' && action !== 'traffic_redeem')
      || (kind === 'redeem.days' && action !== 'days_redeem')
      || (parsedTrafficLimit !== null
        && (!Number.isInteger(parsedTrafficLimit) || parsedTrafficLimit < 1 || parsedTrafficLimit > 4096))
      || !Number.isInteger(trafficUsedMB) || trafficUsedMB < 0 || trafficUsedMB > 4096000
      || (expireDate !== null && (typeof expireDate !== 'string' || !Number.isFinite(Date.parse(expireDate))))
      || (changesExpiry !== undefined && typeof changesExpiry !== 'boolean')
      || (!hasMemberId && parsedTrafficLimit === null)
      || (!hasMemberId && expireDate === null)
    ) {
      throw new DeliveryBusinessError('上游权益交付任务参数无效');
    }
    return {
      action: action as EntitlementDeliveryPayload['action'],
      trafficLimit: parsedTrafficLimit,
      trafficUsedMB,
      expireDate: expireDate as string | null,
      upstreamMemberId: hasMemberId ? String(value.upstreamMemberId) : null,
      changesExpiry: changesExpiry === true,
    };
  }
  if (kind === 'team.settlement') {
    const streamLimit = Number(value.activeVideoDeliveryLimit);
    const memberUpstreamIds = Array.isArray(value.memberUpstreamIds)
      ? value.memberUpstreamIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    if (
      action !== 'team_settlement'
      || !Number.isInteger(planId) || planId <= 0
      || !Number.isInteger(trafficLimit) || trafficLimit < 1
      || !Number.isInteger(days) || days < 1
      || !Number.isInteger(streamLimit) || streamLimit < 0 || streamLimit > 64
      || typeof value.planName !== 'string'
      || typeof value.expireDate !== 'string'
      || !Number.isFinite(Date.parse(value.expireDate))
    ) {
      throw new DeliveryBusinessError('上游代理商交付任务参数无效');
    }
    return {
      action,
      planId,
      planName: value.planName,
      trafficLimit,
      days,
      expireDate: value.expireDate,
      activeVideoDeliveryLimit: streamLimit,
      upstreamMemberId: typeof value.upstreamMemberId === 'string' ? value.upstreamMemberId : null,
      memberUpstreamIds,
    };
  }
  if (
    (action !== 'new' && action !== 'renew' && action !== 'auto_renew' && action !== 'switch')
    || !Number.isInteger(planId) || planId <= 0
    || !Number.isInteger(trafficLimit) || trafficLimit < 1
    || !Number.isInteger(days) || days < 1
    || typeof value.planName !== 'string'
    || typeof value.expireDate !== 'string'
    || !Number.isFinite(Date.parse(value.expireDate))
  ) {
    throw new DeliveryBusinessError('上游交付任务参数无效');
  }
  return {
    action,
    planId,
    planName: value.planName,
    trafficLimit,
    days,
    expireDate: value.expireDate,
    upstreamMemberId: typeof value.upstreamMemberId === 'string' ? value.upstreamMemberId : null,
  };
}

class DeliveryBusinessError extends Error {
  readonly deliveryKind = 'business';
}

/**
 * The provider may have created a member even when the local identity write
 * fails. Keep that remote ID on the error so the worker can park it on the
 * task row without issuing a second create; reconciliation can then inspect
 * the exact member and fill the local user pointer later.
 */
class CreatedMemberIdentityError extends Error {
  readonly upstreamMemberId: string;

  constructor(upstreamMemberId: string, cause: unknown) {
    super('上游下级用户身份保存失败，需人工核对');
    this.name = 'CreatedMemberIdentityError';
    this.upstreamMemberId = upstreamMemberId;
    this.cause = cause;
  }
}

async function persistCreatedMemberIdentity(task: UpstreamDeliveryTask, createdId: string) {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.user.updateMany({
        where: { id: task.userId, uhdMemberId: null },
        data: { uhdMemberId: createdId },
      });
      await tx.upstreamDeliveryTask.update({
        where: { id: task.id },
        data: { upstreamMemberId: createdId },
      });
    });
  } catch (error) {
    throw new CreatedMemberIdentityError(createdId, error);
  }
}

function isKnownBusinessError(error: unknown): boolean {
  if (error instanceof DeliveryBusinessError) return true;
  const candidate = error as {
    upstreamOk?: unknown;
    response?: { status?: unknown };
    code?: unknown;
  } | null;
  if (candidate?.upstreamOk === false) return true;
  const status = Number(candidate?.response?.status);
  // 4xx is a known rejection (bad member/credentials/payload). A 5xx may
  // have applied the write before its response was lost and is therefore
  // treated as an unknown outcome below.
  return Number.isInteger(status) && status >= 400 && status < 500;
}

function safeDeliveryError(error: unknown): string {
  if (error instanceof DeliveryBusinessError) return error.message;
  const candidate = error as { upstreamOk?: unknown; message?: unknown; response?: { status?: unknown } } | null;
  if (candidate?.upstreamOk === false && typeof candidate.message === 'string') {
    return candidate.message.slice(0, 500);
  }
  const status = Number(candidate?.response?.status);
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return `上游拒绝请求（HTTP ${status}）`;
  }
  return '上游响应未知，需人工核对后重试';
}

function extractUpstreamMemberId(response: unknown): string | null {
  if (!response || typeof response !== 'object') return null;
  const root = response as Record<string, unknown>;
  const candidates = [
    root.id,
    (root.data as Record<string, unknown> | null)?.id,
    ((root.data as Record<string, unknown> | null)?.member as Record<string, unknown> | null)?.id,
    (root.member as Record<string, unknown> | null)?.id,
  ];
  const id = candidates.find((candidate) => typeof candidate === 'string' || typeof candidate === 'number');
  return id === undefined || id === null ? null : String(id);
}

async function claimTask(taskId: string): Promise<UpstreamDeliveryTask | null> {
  const now = new Date();
  // Claim only pending tasks. The sweep filters `nextAttemptAt` before it gets
  // here; an explicit task-id run is an operator action and may intentionally
  // process a task whose due timestamp was written by an older SQLite client.
  // A crashed `running` task is not replayed because its prior network request
  // may have committed remotely; an operator can explicitly reconcile it.
  const claimed = await prisma.upstreamDeliveryTask.updateMany({
    where: {
      id: taskId,
      status: DELIVERY_STATUS.PENDING,
    },
    data: {
      status: DELIVERY_STATUS.RUNNING,
      attempts: { increment: 1 },
      lastAttemptAt: now,
      lastError: null,
    },
  });
  if (claimed.count !== 1) return null;
  return prisma.upstreamDeliveryTask.findUnique({ where: { id: taskId } });
}

async function deliverToUpstream(task: UpstreamDeliveryTask): Promise<string | null> {
  const payload = parsePayload(task.payload, task.kind);
  const user = await prisma.user.findUnique({
    where: { id: task.userId },
    select: { id: true, username: true, plainPassword: true, uhdMemberId: true },
  });
  if (!user) throw new DeliveryBusinessError('本地用户不存在');

  const memberId = payload.upstreamMemberId || user.uhdMemberId;
  if (task.kind === 'team.settlement') {
    const teamPayload = payload as ParsedTeamSettlementPayload;
    if (memberId) {
      await uhdClient.updateMember(memberId, {
        expireAt: teamPayload.expireDate,
        trafficLimit: teamPayload.trafficLimit,
        activeVideoDeliveryLimit: teamPayload.activeVideoDeliveryLimit,
      });
    } else {
      const password = decryptCredential(user.plainPassword);
      if (!password) throw new DeliveryBusinessError('缺少可恢复凭据，无法创建上游下级用户');
      const response = await uhdClient.createMember({
        name: user.username,
        password,
        expireAt: teamPayload.expireDate,
        trafficLimit: teamPayload.trafficLimit,
        activeVideoDeliveryLimit: teamPayload.activeVideoDeliveryLimit,
      });
      const createdId = extractUpstreamMemberId(response);
      if (!createdId) throw new DeliveryBusinessError('上游创建成功但未返回下级用户 ID，需人工核对');
      // Persist the remote identity before fan-out. The owner create has
      // already committed remotely at this point; a later member update may
      // fail or time out. Keeping both pointers lets an operator reconcile the
      // exact created owner and prevents a retry from creating a duplicate.
      await persistCreatedMemberIdentity(task, createdId);
      // Continue below and fan out the shared stream cap to captured members.
      await Promise.all(
        (teamPayload.memberUpstreamIds ?? []).map((id) =>
          uhdClient.updateMember(id, { activeVideoDeliveryLimit: teamPayload.activeVideoDeliveryLimit }),
        ),
      );
      return createdId;
    }
    await Promise.all(
      (teamPayload.memberUpstreamIds ?? []).map((id) =>
        uhdClient.updateMember(id, { activeVideoDeliveryLimit: teamPayload.activeVideoDeliveryLimit }),
      ),
    );
    return memberId;
  }
  if (task.kind === 'traffic.recharge' || task.kind === 'redeem.traffic' || task.kind === 'redeem.days') {
    const entitlementPayload = payload as ParsedEntitlementPayload;
    const updateInput = {
      ...((entitlementPayload.action === 'days_redeem' || entitlementPayload.changesExpiry)
        && entitlementPayload.expireDate ? { expireAt: entitlementPayload.expireDate } : {}),
      ...(entitlementPayload.action === 'traffic_redeem' && entitlementPayload.trafficLimit !== null
        ? { trafficLimit: entitlementPayload.trafficLimit } : {}),
      ...(entitlementPayload.action === 'traffic_recharge'
        ? { trafficUsed: entitlementPayload.trafficUsedMB } : {}),
    };
    if (memberId) {
      await uhdClient.updateMember(memberId, updateInput);
      return memberId;
    }

    const password = decryptCredential(user.plainPassword);
    if (!password) throw new DeliveryBusinessError('缺少可恢复凭据，无法创建上游下级用户');
    // parsePayload has already required a valid limit + expiry for this branch.
    const response = await uhdClient.createMember({
      name: user.username,
      password,
      expireAt: entitlementPayload.expireDate,
      trafficLimit: entitlementPayload.trafficLimit as number,
    });
    const createdId = extractUpstreamMemberId(response);
    if (!createdId) throw new Error('上游创建成功但未返回下级用户 ID，需人工核对');
    // Persist the remote identity before the follow-up usage write. If the
    // second request fails, a retry updates this member instead of creating a
    // duplicate upstream account.
    await persistCreatedMemberIdentity(task, createdId);
    // createMember cannot set an existing usage counter; apply the absolute
    // counter immediately after creation and park unknown failures for manual
    // reconciliation, rather than retrying a possible duplicate create.
    if (entitlementPayload.trafficUsedMB > 0) {
      await uhdClient.updateMember(createdId, { trafficUsed: entitlementPayload.trafficUsedMB });
    }
    return createdId;
  }
  const subscriptionPayload = payload as ParsedSubscriptionPayload;
  if (memberId) {
    await uhdClient.updateMember(memberId, {
      expireAt: subscriptionPayload.expireDate,
      trafficLimit: subscriptionPayload.trafficLimit,
    });
    return memberId;
  }

  // Creating a member requires the recoverable local password. The encrypted
  // value is decrypted in memory only and never persisted in the task/log.
  const password = decryptCredential(user.plainPassword);
  if (!password) throw new DeliveryBusinessError('缺少可恢复凭据，无法创建上游下级用户');
  const response = await uhdClient.createMember({
    name: user.username,
    password,
    expireAt: subscriptionPayload.expireDate,
    trafficLimit: subscriptionPayload.trafficLimit,
  });
  const createdId = extractUpstreamMemberId(response);
  if (!createdId) throw new DeliveryBusinessError('上游创建成功但未返回下级用户 ID，需人工核对');
  // Persist the remote identity before the worker's terminal transaction. If
  // that later transaction fails after the provider accepted the create, the
  // task can still be reconciled by member ID and a retry cannot create a
  // duplicate upstream account.
  await persistCreatedMemberIdentity(task, createdId);
  return createdId;
}

/** Deliver one task. Returns null when the task was already claimed/terminal. */
export async function deliverUpstreamDeliveryTask(taskId: string) {
  const task = await claimTask(taskId);
  if (!task) return null;

  try {
    const upstreamMemberId = await deliverToUpstream(task);
    // Persist the task terminal state and a newly-created member pointer in
    // one local transaction. A successful remote create must never leave a
    // succeeded task with no local identity to reconcile later.
    const completed = await prisma.$transaction(async (tx) => {
      const row = await tx.upstreamDeliveryTask.update({
        where: { id: task.id },
        data: {
          status: DELIVERY_STATUS.SUCCEEDED,
          compensationStatus: DELIVERY_COMPENSATION_STATUS.NONE,
          compensationNote: null,
          compensatedAt: null,
          upstreamMemberId,
          completedAt: new Date(),
          lastError: null,
        },
      });
      if (upstreamMemberId) {
        await tx.user.updateMany({
          where: { id: task.userId, uhdMemberId: null },
          data: { uhdMemberId: upstreamMemberId },
        });
      }
      return row;
    });
    return completed;
  } catch (error) {
    const knownBusiness = isKnownBusinessError(error);
    const status = knownBusiness ? DELIVERY_STATUS.FAILED : DELIVERY_STATUS.NEEDS_RECONCILE;
    const createdMemberId = error instanceof CreatedMemberIdentityError
      ? error.upstreamMemberId
      : null;
    return prisma.upstreamDeliveryTask.update({
      where: { id: task.id },
      data: {
        status,
        compensationStatus: knownBusiness
          ? DELIVERY_COMPENSATION_STATUS.ELIGIBLE
          : DELIVERY_COMPENSATION_STATUS.NONE,
        compensationNote: null,
        compensatedAt: null,
        lastError: safeDeliveryError(error),
        completedAt: knownBusiness ? new Date() : null,
        ...(createdMemberId ? { upstreamMemberId: createdMemberId } : {}),
      },
    });
  }
}

/** Explicit operator retry for a known upstream rejection. Unknown outcomes
 * stay parked until the operator reconciles the remote member first. */
export async function requeueFailedUpstreamDeliveryTask(taskId: string) {
  const result = await prisma.upstreamDeliveryTask.updateMany({
    where: { id: taskId, status: DELIVERY_STATUS.FAILED },
    data: {
      status: DELIVERY_STATUS.PENDING,
      compensationStatus: DELIVERY_COMPENSATION_STATUS.NONE,
      compensationNote: null,
      compensatedAt: null,
      nextAttemptAt: new Date(),
      lastError: null,
      completedAt: null,
    },
  });
  return result.count === 1;
}

export type RunningDeliveryRecoveryResult = {
  state: 'recovered' | 'missing' | 'not_running' | 'too_soon';
  task: UpstreamDeliveryTask | null;
  ageMs: number | null;
  retryAfterMs?: number;
};

/**
 * Recover a task whose worker disappeared after claiming it.
 *
 * `claimTask()` intentionally never replays `running` rows because the remote
 * mutation may already have been accepted.  Without an operator action, a
 * process crash therefore leaves the row permanently stuck.  This transition
 * is deliberately conservative: it requires a last attempt older than the
 * stale window, then parks the row in `needs_reconcile` so the existing
 * read-only member comparison remains the only next step.
 */
export async function recoverStaleUpstreamDeliveryTask(
  taskId: string,
  now = new Date(),
): Promise<RunningDeliveryRecoveryResult> {
  const task = await prisma.upstreamDeliveryTask.findUnique({ where: { id: taskId } });
  if (!task) return { state: 'missing', task: null, ageMs: null };
  if (task.status !== DELIVERY_STATUS.RUNNING) {
    return { state: 'not_running', task, ageMs: null };
  }

  const attemptMs = task.lastAttemptAt?.getTime();
  if (!Number.isFinite(attemptMs)) {
    return {
      state: 'too_soon',
      task,
      ageMs: null,
      retryAfterMs: DELIVERY_RUNNING_STALE_AFTER_MS,
    };
  }

  const ageMs = now.getTime() - Number(attemptMs);
  if (ageMs < DELIVERY_RUNNING_STALE_AFTER_MS) {
    return {
      state: 'too_soon',
      task,
      ageMs,
      retryAfterMs: DELIVERY_RUNNING_STALE_AFTER_MS - Math.max(0, ageMs),
    };
  }

  const cutoff = new Date(now.getTime() - DELIVERY_RUNNING_STALE_AFTER_MS);
  const moved = await prisma.upstreamDeliveryTask.updateMany({
    where: {
      id: task.id,
      status: DELIVERY_STATUS.RUNNING,
      lastAttemptAt: { lte: cutoff },
    },
    data: {
      status: DELIVERY_STATUS.NEEDS_RECONCILE,
      compensationStatus: DELIVERY_COMPENSATION_STATUS.NONE,
      compensationNote: null,
      compensatedAt: null,
      lastError: '执行进程中断，需人工核对',
      completedAt: null,
    },
  });
  const latest = await prisma.upstreamDeliveryTask.findUnique({ where: { id: task.id } });
  if (moved.count !== 1 || !latest) {
    return {
      state: latest?.status === DELIVERY_STATUS.RUNNING ? 'too_soon' : 'not_running',
      task: latest,
      ageMs,
      retryAfterMs: latest?.status === DELIVERY_STATUS.RUNNING ? DELIVERY_RUNNING_STALE_AFTER_MS : undefined,
    };
  }
  return { state: 'recovered', task: latest, ageMs };
}

export type DeliverySweepResult = {
  scanned: number;
  recovered: number;
  succeeded: number;
  failed: number;
  needsReconcile: number;
  skipped: number;
};

export type DeliveryReconcileState = 'matched' | 'mismatch' | 'unresolved';

export type DeliveryReconcileResult = {
  state: DeliveryReconcileState;
  task: UpstreamDeliveryTask;
  message: string;
  mismatches: string[];
};

type UpstreamMemberSnapshot = Record<string, unknown>;

function memberList(response: unknown): UpstreamMemberSnapshot[] {
  if (!response || typeof response !== 'object') return [];
  const root = response as Record<string, unknown>;
  const data = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : null;
  const list = data?.list ?? root.list;
  return Array.isArray(list)
    ? list.filter((item): item is UpstreamMemberSnapshot => Boolean(item && typeof item === 'object'))
    : [];
}

function memberFieldNumber(member: UpstreamMemberSnapshot, field: string): number | null {
  const value = Number(member[field]);
  return Number.isFinite(value) ? value : null;
}

function datesMatch(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string' && !(actual instanceof Date)) return false;
  const expectedMs = Date.parse(expected);
  const actualMs = Date.parse(actual instanceof Date ? actual.toISOString() : actual);
  return Number.isFinite(expectedMs) && Number.isFinite(actualMs) && Math.abs(expectedMs - actualMs) <= 1000;
}

function memberIdentity(member: UpstreamMemberSnapshot, expectedId: string) {
  return String(member.id ?? '') === expectedId;
}

function compareMember(member: UpstreamMemberSnapshot, expectedId: string, expected: Record<string, unknown>) {
  const mismatches: string[] = [];
  if (!memberIdentity(member, expectedId)) mismatches.push(`${expectedId}.id`);
  if (expected.trafficLimit !== undefined
    && memberFieldNumber(member, 'trafficLimit') !== Number(expected.trafficLimit)) {
    mismatches.push(`${expectedId}.trafficLimit`);
  }
  if (expected.trafficUsed !== undefined
    && memberFieldNumber(member, 'trafficUsed') !== Number(expected.trafficUsed)) {
    mismatches.push(`${expectedId}.trafficUsed`);
  }
  if (expected.activeVideoDeliveryLimit !== undefined
    && memberFieldNumber(member, 'activeVideoDeliveryLimit') !== Number(expected.activeVideoDeliveryLimit)) {
    mismatches.push(`${expectedId}.activeVideoDeliveryLimit`);
  }
  if (typeof expected.expireAt === 'string' && !datesMatch(expected.expireAt, member.expireAt)) {
    mismatches.push(`${expectedId}.expireAt`);
  }
  return mismatches;
}

function expectedFields(payload: ParsedSubscriptionPayload | ParsedTeamSettlementPayload | ParsedEntitlementPayload, kind: string) {
  if (kind === 'team.settlement') {
    const team = payload as ParsedTeamSettlementPayload;
    return {
      trafficLimit: team.trafficLimit,
      expireAt: team.expireDate,
      activeVideoDeliveryLimit: team.activeVideoDeliveryLimit,
    };
  }
  if (kind === 'traffic.recharge' || kind === 'redeem.traffic' || kind === 'redeem.days') {
    const entitlement = payload as ParsedEntitlementPayload;
    return {
      ...(entitlement.action === 'traffic_recharge' ? { trafficUsed: entitlement.trafficUsedMB } : {}),
      ...(entitlement.action === 'traffic_redeem' && entitlement.trafficLimit !== null
        ? { trafficLimit: entitlement.trafficLimit } : {}),
      ...((entitlement.action === 'days_redeem' || entitlement.changesExpiry) && entitlement.expireDate
        ? { expireAt: entitlement.expireDate } : {}),
    };
  }
  const subscription = payload as ParsedSubscriptionPayload;
  return { trafficLimit: subscription.trafficLimit, expireAt: subscription.expireDate };
}

/**
 * Inspect a task parked in `needs_reconcile` without replaying its write.
 * A mismatch does not prove a retry is safe: usage can change after delivery,
 * and a later order may have superseded this snapshot.
 */
export async function reconcileUpstreamDeliveryTask(taskId: string): Promise<DeliveryReconcileResult | null> {
  const task = await prisma.upstreamDeliveryTask.findUnique({ where: { id: taskId } });
  if (!task) return null;
  if (task.status !== DELIVERY_STATUS.NEEDS_RECONCILE) {
    throw new DeliveryBusinessError('只有需要人工核对的任务可以执行核对');
  }

  const payload = parsePayload(task.payload, task.kind);
  const user = await prisma.user.findUnique({
    where: { id: task.userId },
    select: { uhdMemberId: true },
  });
  const ownerId = payload.upstreamMemberId || task.upstreamMemberId || user?.uhdMemberId || null;
  if (!ownerId) {
    return {
      state: 'unresolved',
      task,
      message: '未找到可核对的上游下级用户身份',
      mismatches: [],
    };
  }

  const expectedOwner = expectedFields(payload, task.kind);
  const memberChecks: Array<{ id: string; expected: Record<string, unknown> }> = [
    { id: ownerId, expected: expectedOwner },
  ];
  if (task.kind === 'team.settlement') {
    const streamLimit = (payload as ParsedTeamSettlementPayload).activeVideoDeliveryLimit;
    for (const id of (payload as ParsedTeamSettlementPayload).memberUpstreamIds ?? []) {
      memberChecks.push({ id, expected: { activeVideoDeliveryLimit: streamLimit } });
    }
  }

  const mismatches: string[] = [];
  for (const check of memberChecks) {
    let response: unknown;
    try {
      response = await uhdClient.getMembers(1, 100, undefined, check.id, 6000);
    } catch {
      return {
        state: 'unresolved',
        task,
        message: '上游下级用户查询失败，任务仍需人工核对',
        mismatches: [],
      };
    }
    const member = memberList(response).find((item) => memberIdentity(item, check.id));
    if (!member) {
      return {
        state: 'unresolved',
        task,
        message: `上游下级用户 ${check.id} 不存在，任务仍需人工核对`,
        mismatches: [],
      };
    }
    mismatches.push(...compareMember(member, check.id, check.expected));
  }

  if (mismatches.length > 0) {
    return {
      state: 'mismatch',
      task,
      message: '上游状态与任务快照不一致，需人工确认后续订单与流量变化',
      mismatches,
    };
  }

  const completed = await prisma.$transaction(async (tx) => {
    const transition = await tx.upstreamDeliveryTask.updateMany({
      where: { id: task.id, status: DELIVERY_STATUS.NEEDS_RECONCILE },
      data: {
        status: DELIVERY_STATUS.SUCCEEDED,
        upstreamMemberId: ownerId,
        lastError: null,
        completedAt: new Date(),
      },
    });
    if (transition.count !== 1) return null;
    await tx.user.updateMany({
      where: { id: task.userId, uhdMemberId: null },
      data: { uhdMemberId: ownerId },
    });
    return tx.upstreamDeliveryTask.findUnique({ where: { id: task.id } });
  });
  if (!completed) {
    return {
      state: 'unresolved',
      task: (await prisma.upstreamDeliveryTask.findUnique({ where: { id: task.id } })) ?? task,
      message: '任务状态已变化，请刷新后重新核对',
      mismatches: [],
    };
  }
  return {
    state: 'matched',
    task: completed,
    message: '上游状态与任务快照一致，已确认交付完成',
    mismatches: [],
  };
}

/** Move stale claims to the existing manual-reconciliation state. */
async function recoverStaleDeliveryTasks(limit: number): Promise<number> {
  const cutoff = new Date(Date.now() - DELIVERY_RUNNING_STALE_AFTER_MS);
  const stale = await prisma.upstreamDeliveryTask.findMany({
    where: {
      status: DELIVERY_STATUS.RUNNING,
      lastAttemptAt: { lte: cutoff },
    },
    orderBy: { lastAttemptAt: 'asc' },
    take: Math.min(DELIVERY_SWEEP_MAX_LIMIT, Math.max(1, limit)),
    select: { id: true },
  });

  let recovered = 0;
  for (const row of stale) {
    const result = await recoverStaleUpstreamDeliveryTask(row.id);
    if (result.state === 'recovered') recovered += 1;
  }
  return recovered;
}

async function runUpstreamDeliverySweepOnce(limit: number): Promise<DeliverySweepResult> {
  const recovered = await recoverStaleDeliveryTasks(limit);
  const tasks = await prisma.upstreamDeliveryTask.findMany({
    where: { status: DELIVERY_STATUS.PENDING, nextAttemptAt: { lte: new Date() } },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  const result: DeliverySweepResult = {
    scanned: tasks.length,
    recovered,
    succeeded: 0,
    failed: 0,
    needsReconcile: 0,
    skipped: 0,
  };
  for (const row of tasks) {
    const delivered = await deliverUpstreamDeliveryTask(row.id);
    if (!delivered) {
      result.skipped += 1;
    } else if (delivered.status === DELIVERY_STATUS.SUCCEEDED) {
      result.succeeded += 1;
    } else if (delivered.status === DELIVERY_STATUS.FAILED) {
      result.failed += 1;
    } else if (delivered.status === DELIVERY_STATUS.NEEDS_RECONCILE) {
      result.needsReconcile += 1;
    }
  }
  return result;
}

let activeDeliverySweep: Promise<DeliverySweepResult> | null = null;

/**
 * Run one bounded sweep. Timer ticks and admin requests share this promise so
 * a slow provider call cannot cause two in-process sweeps to compete for the
 * same queue. `claimTask` remains the cross-process guard.
 */
export function runUpstreamDeliverySweep(limit = 25): Promise<DeliverySweepResult> {
  const requested = Number.isFinite(limit) ? Math.floor(limit) : 25;
  const take = Math.max(1, Math.min(DELIVERY_SWEEP_MAX_LIMIT, requested));
  if (activeDeliverySweep) return activeDeliverySweep;

  const tracked = runUpstreamDeliverySweepOnce(take).finally(() => {
    if (activeDeliverySweep === tracked) activeDeliverySweep = null;
  });
  activeDeliverySweep = tracked;
  return tracked;
}

let deliveryInterval: NodeJS.Timeout | null = null;

function logDeliverySweep(result: DeliverySweepResult) {
  if (result.scanned > 0 || result.recovered > 0) {
    console.log(
      `[UpstreamDelivery] scanned=${result.scanned} recovered=${result.recovered} ` +
      `succeeded=${result.succeeded} failed=${result.failed} ` +
      `needsReconcile=${result.needsReconcile} skipped=${result.skipped}`,
    );
  }
}

/** Optional process service. It is opt-in so tests and local development never
 * accidentally send an old pending task to a real upstream account. */
export function initUpstreamDeliveryService(intervalMs = 5 * 60 * 1000) {
  if (deliveryInterval) clearInterval(deliveryInterval);

  // Do not wait for the first interval after a deploy. A committed local order
  // should become visible to the provider as soon as the worker is enabled.
  void runUpstreamDeliverySweep()
    .then(logDeliverySweep)
    .catch((error) => console.error('[UpstreamDelivery] startup sweep failed:', error));

  deliveryInterval = setInterval(() => {
    void runUpstreamDeliverySweep()
      .then(logDeliverySweep)
      .catch((error) => console.error('[UpstreamDelivery] sweep failed:', error));
  }, intervalMs);
  deliveryInterval.unref?.();
}
