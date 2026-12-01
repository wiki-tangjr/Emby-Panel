import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { getBackupConfig } from '@/lib/backup-config';
import { listDatabaseBackups } from '@/lib/database-backup';
import { prisma } from '@/lib/prisma';
import { uhdClient } from '@/lib/uhd';
import { listUpstreamMemberIds } from '@/lib/user-sync';

export const dynamic = 'force-dynamic';

type CheckStatus = 'ok' | 'warn' | 'fail';

type Check = {
  status: CheckStatus;
  detail: string;
  [key: string]: unknown;
};

const HOUR_MS = 60 * 60 * 1000;

async function run(name: string, fn: () => Promise<Check>): Promise<[string, Check]> {
  try {
    return [name, await fn()];
  } catch (error: unknown) {
    console.error(`Health check failed [${name}]:`, error);
    return [name, { status: 'fail', detail: `${name} check failed` }];
  }
}

async function checkDatabase(): Promise<Check> {
  const [users, orders, tickets, notices, plans] = await Promise.all([
    prisma.user.count(),
    prisma.order.count(),
    prisma.ticket.count(),
    prisma.notice.count(),
    prisma.plan.count(),
  ]);
  return {
    status: 'ok',
    detail: `database reachable (${users} users, ${orders} orders, ${tickets} tickets)`,
    users,
    orders,
    tickets,
    notices,
    plans,
  };
}

async function checkUpstream(): Promise<Check> {
  const started = Date.now();
  await uhdClient.warmUpToken();
  const loginMs = Date.now() - started;

  const listStarted = Date.now();
  const page = (await uhdClient.getMembers(1, 1)) as { ok?: boolean; data?: { total?: number } };
  const listMs = Date.now() - listStarted;

  if (page && page.ok === false) {
    return { status: 'fail', detail: 'upstream rejected the member list request', loginMs, listMs };
  }

  return {
    status: 'ok',
    detail: `upstream reachable (login ${loginMs}ms, member list ${listMs}ms)`,
    loginMs,
    listMs,
    upstreamTotal: Number(page?.data?.total ?? 0) || null,
  };
}

async function checkTeamTraffic(): Promise<Check> {
  const started = Date.now();
  const result = (await uhdClient.getTeamTraffic()) as {
    ok?: boolean;
    data?: { traffic?: string; total?: string; members?: number; source?: string };
  };
  const data = result?.data;
  const usedMb = Number(data?.traffic ?? NaN);
  const totalMb = Number(data?.total ?? NaN);

  if (!Number.isFinite(usedMb) || !Number.isFinite(totalMb) || totalMb <= 0) {
    return { status: 'fail', detail: 'team traffic aggregate unavailable', raw: data ?? null };
  }

  const usedPct = (usedMb / totalMb) * 100;
  return {
    // Crossing 90% of the pooled quota deserves attention before it becomes an outage.
    status: usedPct >= 90 ? 'warn' : 'ok',
    detail: `team traffic ${(usedMb / 1024).toFixed(1)} GB of ${(totalMb / 1024).toFixed(1)} GB (${usedPct.toFixed(1)}%)`,
    usedMb,
    totalMb,
    usedPct: Number(usedPct.toFixed(2)),
    members: Number(data?.members ?? 0) || 0,
    source: data?.source ?? 'unknown',
    elapsedMs: Date.now() - started,
  };
}

async function checkBackups(): Promise<Check> {
  const config = getBackupConfig();
  const backups = listDatabaseBackups();
  const newest = backups[0];

  if (!config.enabled) {
    return {
      status: 'warn',
      detail: 'scheduled backups are disabled; only manual snapshots are being taken',
      enabled: false,
      count: backups.length,
    };
  }

  if (!newest) {
    return { status: 'fail', detail: 'backups are enabled but no snapshot exists', enabled: true, count: 0 };
  }

  const ageHours = (Date.now() - new Date(newest.createdAt).getTime()) / HOUR_MS;
  // Two missed intervals means the scheduler is not actually running.
  const staleAfterHours = config.intervalHours * 2;
  const status: CheckStatus = newest.integrity && newest.integrity !== 'ok'
    ? 'fail'
    : ageHours > staleAfterHours
      ? 'warn'
      : 'ok';

  return {
    status,
    detail:
      status === 'ok'
        ? `newest backup ${newest.name} is ${ageHours.toFixed(1)}h old and verified`
        : `newest backup ${newest.name} is ${ageHours.toFixed(1)}h old (interval ${config.intervalHours}h)`,
    enabled: true,
    count: backups.length,
    maxBackups: config.maxBackups,
    intervalHours: config.intervalHours,
    newest: newest.name,
    newestAgeHours: Number(ageHours.toFixed(2)),
    integrity: newest.integrity ?? 'unknown',
    hasChecksum: Boolean(newest.checksum),
  };
}

async function checkCustomerMirror(): Promise<Check> {
  const [mirrored, total, latest] = await Promise.all([
    prisma.user.count({ where: { uhdMemberId: { not: null } } }),
    prisma.user.count(),
    prisma.user.aggregate({ _max: { lastSyncAt: true } }),
  ]);

  const lastSyncAt = latest._max.lastSyncAt;
  const localOnlyAccounts = total - mirrored;

  // The retention risk is not "accounts without an upstream id" - it is mirrored
  // customers whose upstream record has disappeared. Upstream does not keep
  // history, so these rows exist only here and must never be cascade-deleted.
  const { ids: upstreamIds, total: upstreamTotal } = await listUpstreamMemberIds();
  const upstreamSet = new Set(upstreamIds);
  const mirroredIds = await prisma.user.findMany({
    where: { uhdMemberId: { not: null } },
    select: { uhdMemberId: true },
  });
  const detachedFromUpstream = mirroredIds.filter(
    (user) => user.uhdMemberId && !upstreamSet.has(user.uhdMemberId)
  ).length;

  if (!lastSyncAt) {
    return {
      status: 'warn',
      detail: 'no upstream member sync has recorded a timestamp yet',
      mirrored,
      total,
      localOnlyAccounts,
      detachedFromUpstream,
      upstreamTotal,
    };
  }

  const ageHours = (Date.now() - lastSyncAt.getTime()) / HOUR_MS;
  return {
    // Upstream does not retain customer history, so a stale mirror is the real risk.
    status: ageHours > 48 ? 'warn' : 'ok',
    detail:
      `${mirrored} mirrored customers, ${detachedFromUpstream} retained locally after upstream deletion, ` +
      `${localOnlyAccounts} local-only accounts, last sync ${ageHours.toFixed(1)}h ago`,
    mirrored,
    total,
    localOnlyAccounts,
    detachedFromUpstream,
    upstreamTotal,
    lastSyncAt: lastSyncAt.toISOString(),
    lastSyncAgeHours: Number(ageHours.toFixed(2)),
  };
}

/**
 * Deep self-check used by the regression harness and the admin console.
 * Aggregates database, upstream, traffic, backup and customer-mirror health so a
 * single call proves the retention pipeline is actually working.
 */
export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const entries = await Promise.all([
    run('database', checkDatabase),
    run('upstream', checkUpstream),
    run('teamTraffic', checkTeamTraffic),
    run('backups', checkBackups),
    run('customerMirror', checkCustomerMirror),
  ]);

  const checks = Object.fromEntries(entries) as Record<string, Check>;
  const failures = Object.entries(checks).filter(([, c]) => c.status === 'fail').map(([k]) => k);
  const warnings = Object.entries(checks).filter(([, c]) => c.status === 'warn').map(([k]) => k);

  return NextResponse.json({
    ok: failures.length === 0,
    generatedAt: new Date().toISOString(),
    failures,
    warnings,
    checks,
  });
}
