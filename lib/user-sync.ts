import bcrypt from 'bcryptjs';

import { generateInviteCode } from '@/lib/invite';
import { prisma } from '@/lib/prisma';
import { getUpstreamAccountName, uhdClient } from '@/lib/uhd';
import { parseUpstreamSessionCount } from '@/lib/upstream-session-count';

const ULID_ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Decode the creation timestamp embedded in a 26-char ULID. */
export function getUlidTime(id: string): Date | null {
  if (!id || id.length !== 26) return null;
  const timePart = id.substring(0, 10).toUpperCase();
  let time = 0;

  for (let i = 0; i < 10; i++) {
    const index = ULID_ENCODING.indexOf(timePart.charAt(i));
    if (index === -1) return null;
    time = time * ULID_ENCODING.length + index;
  }

  return new Date(time);
}

export type SyncedMemberSummary = {
  id: number;
  username: string;
  uhdMemberId: string | null;
};

export type SyncResult = {
  created: number;
  updated: number;
  missingUpstream: number;
  missingUpstreamMembers: SyncedMemberSummary[];
  totalUpstreamMembers: number;
  syncedAt: string;
};

/** One entry of `GET /owner/member` -> `data.list`. */
type UpstreamMember = {
  id: string;
  name?: string;
  username?: string;
  expireAt?: string;
  trafficLimit?: number;
  trafficUsed?: number;
  renew_day?: number;
  renewDay?: number;
  session_count?: number;
};

/** Upstream envelopes the payload as `{ ok, data: { list, total } }`; older adapters returned it flat. */
type UpstreamMemberPage = {
  ok?: boolean;
  data?: { list?: UpstreamMember[]; total?: number };
  list?: UpstreamMember[];
  total?: number;
};

type UserMirrorUpdates = {
  uhdMemberId?: string;
  inviterId?: number;
  expireDate?: Date;
  trafficResetDay?: number;
  trafficLimit?: number;
  trafficUsed?: number;
  lastKnownSessionCount?: number;
  lastSyncAt?: Date;
};

function extractMemberList(payload: unknown): UpstreamMember[] {
  if (Array.isArray(payload)) return payload as UpstreamMember[];
  const page = payload as UpstreamMemberPage | null | undefined;
  return page?.data?.list ?? page?.list ?? [];
}

function extractMemberTotal(payload: unknown, fallback: number): number {
  const page = payload as UpstreamMemberPage | null | undefined;
  const total = Number(page?.data?.total ?? page?.total ?? fallback);
  return Number.isFinite(total) && total > 0 ? total : fallback;
}

async function fetchAllUpstreamMembers() {
  const pageSize = 100;
  const firstRes: unknown = await uhdClient.getMembers(1, pageSize);
  const firstList = extractMemberList(firstRes);
  const total = extractMemberTotal(firstRes, firstList.length);

  let allMembers: UpstreamMember[] = firstList;
  if (total > pageSize) {
    const totalPages = Math.min(Math.ceil(total / pageSize), 50);
    const pages: number[] = [];
    for (let p = 2; p <= totalPages; p++) pages.push(p);
    // Fetch sequentially in small batches to avoid hammering the upstream API.
    for (let i = 0; i < pages.length; i += 5) {
      const results = await Promise.all(pages.slice(i, i + 5).map((p) => uhdClient.getMembers(p, pageSize)));
      results.forEach((res) => {
        allMembers = allMembers.concat(extractMemberList(res));
      });
    }
  }

  return { allMembers, total };
}

/** Prefer the upstream `renew_day`, fall back to the ULID creation day. */
function resolveResetDay(member: UpstreamMember, memberId: string): number | null {
  const fromApi = Number(member?.renew_day ?? member?.renewDay);
  if (Number.isInteger(fromApi) && fromApi >= 1 && fromApi <= 31) return fromApi;
  const creationDate = getUlidTime(memberId);
  return creationDate ? creationDate.getDate() : null;
}

/**
 * Read-only helper: every member id currently present upstream.
 * Used by the health check to report how many locally retained customers no
 * longer exist upstream, without performing any write.
 */
export async function listUpstreamMemberIds(): Promise<{ ids: string[]; total: number }> {
  const { allMembers, total } = await fetchAllUpstreamMembers();
  return {
    ids: allMembers.map((member) => String(member.id)).filter(Boolean),
    total,
  };
}

/**
 * Mirror upstream team members into the local database.
 *
 * Upstream no longer retains historical customer data, so the local mirror is the
 * authoritative copy used by backups. Local-only records are never deleted here;
 * members that vanished upstream are reported for deliberate admin review.
 */
export async function syncUpstreamMembers(): Promise<SyncResult> {
  const { allMembers, total } = await fetchAllUpstreamMembers();

  // The upstream team owner is the account used for upstream authentication,
  // not the administrator who happened to click Sync. Scheduled backups call
  // this function without a session, so deriving ownership from a request would
  // silently make those rows disappear from the owner's `/user/team` console.
  const upstreamAccountName = getUpstreamAccountName().toLowerCase();
  const ownerCandidates = upstreamAccountName
    ? await prisma.user.findMany({ select: { id: true, username: true } })
    : [];
  const ownerId =
    ownerCandidates.find((candidate) => candidate.username.toLowerCase() === upstreamAccountName)?.id ??
    null;

  const localUsers = await prisma.user.findMany({
    select: {
      id: true,
      username: true,
      uhdMemberId: true,
      inviterId: true,
      expireDate: true,
      trafficResetDay: true,
      trafficLimit: true,
      trafficUsed: true,
      lastKnownSessionCount: true,
      lastSyncAt: true,
      inviteCodes: { select: { id: true } },
    },
  });

  const localUserMap = new Map(localUsers.map((u) => [u.username.toLowerCase(), u]));
  const localUhdIdMap = new Map(localUsers.filter((u) => u.uhdMemberId).map((u) => [u.uhdMemberId as string, u]));

  const syncedAt = new Date();
  const uhdMemberIds = new Set<string>();
  let createdCount = 0;
  let updatedCount = 0;

  for (const member of allMembers) {
    const memberId = String(member.id);
    uhdMemberIds.add(memberId);

    const username = member.name || member.username;
    if (!username) continue;

    const localUser = localUhdIdMap.get(memberId) || localUserMap.get(username.toLowerCase());

    if (localUser) {
      const updates: UserMirrorUpdates = {};

      if (localUser.uhdMemberId !== memberId) updates.uhdMemberId = memberId;

      // Backfill ownership for mirrors created by older sync versions. Only an
      // unowned row is repaired; an existing local relationship is never
      // overwritten, and the upstream owner is never made its own referral.
      if (ownerId !== null && localUser.id !== ownerId && localUser.inviterId == null) {
        updates.inviterId = ownerId;
      }

      if (member.expireAt) {
        const newDate = new Date(member.expireAt);
        if (!isNaN(newDate.getTime())) {
          // Ignore sub-minute drift so idle syncs stay write-free.
          if (!localUser.expireDate || Math.abs(localUser.expireDate.getTime() - newDate.getTime()) > 60_000) {
            updates.expireDate = newDate;
          }
        }
      }

      const resetDay = resolveResetDay(member, memberId);
      if (resetDay !== null && localUser.trafficResetDay !== resetDay) {
        updates.trafficResetDay = resetDay;
      }

      // Upstream units: trafficLimit in GB, trafficUsed in MB.
      if (member.trafficLimit !== undefined && localUser.trafficLimit !== member.trafficLimit) {
        updates.trafficLimit = member.trafficLimit;
      }
      if (member.trafficUsed !== undefined && localUser.trafficUsed !== member.trafficUsed) {
        updates.trafficUsed = member.trafficUsed;
      }

      // Upstream owns the live value, but does not retain history for us. Only a
      // valid observation replaces the retained value; an absent or malformed
      // field must never erase what we already know.
      const sessionCount = parseUpstreamSessionCount(member.session_count);
      if (sessionCount !== null && localUser.lastKnownSessionCount !== sessionCount) {
        updates.lastKnownSessionCount = sessionCount;
      }

      const hasChanges = Object.keys(updates).length > 0;
      if (hasChanges || !localUser.lastSyncAt) {
        updates.lastSyncAt = syncedAt;
        await prisma.user.update({ where: { id: localUser.id }, data: updates });
        if (hasChanges) updatedCount++;
      }

      if (!localUser.inviteCodes || localUser.inviteCodes.length === 0) {
        const existingCount = await prisma.inviteCode.count({ where: { ownerId: localUser.id } });
        if (existingCount === 0) {
          await prisma.inviteCode.create({
            data: { code: await generateInviteCode(), ownerId: localUser.id },
          });
        }
      }
    } else {
      const randomPassword = Math.random().toString(36).slice(-8);
      const hashedPassword = await bcrypt.hash(randomPassword, 10);
      const inviteCode = await generateInviteCode();

      let expireDate: Date | null = null;
      if (member.expireAt) {
        const parsed = new Date(member.expireAt);
        if (!isNaN(parsed.getTime())) expireDate = parsed;
      }

      try {
        await prisma.user.create({
          data: {
            username,
            password: hashedPassword,
            role: 'user',
            inviterId: ownerId ?? undefined,
            uhdMemberId: memberId,
            expireDate,
            trafficResetDay: resolveResetDay(member, memberId) ?? 1,
            trafficLimit: member.trafficLimit || 0,
            trafficUsed: member.trafficUsed || 0,
            lastKnownSessionCount: parseUpstreamSessionCount(member.session_count),
            lastSyncAt: syncedAt,
            inviteCodes: { create: { code: inviteCode } },
          },
        });
        createdCount++;
      } catch (e) {
        console.error(`[UserSync] Failed to create mirrored user ${username}:`, e);
      }
    }
  }

  // Backfill invite codes for local-only users that the upstream loop never touched.
  for (const user of localUsers) {
    if (user.inviteCodes && user.inviteCodes.length > 0) continue;
    const existingCount = await prisma.inviteCode.count({ where: { ownerId: user.id } });
    if (existingCount === 0) {
      await prisma.inviteCode.create({
        data: { code: await generateInviteCode(), ownerId: user.id },
      });
    }
  }

  const missingUpstreamMembers = localUsers
    .filter((u) => u.uhdMemberId && !uhdMemberIds.has(String(u.uhdMemberId)))
    .map((u) => ({ id: u.id, username: u.username, uhdMemberId: u.uhdMemberId }));

  return {
    created: createdCount,
    updated: updatedCount,
    missingUpstream: missingUpstreamMembers.length,
    missingUpstreamMembers,
    totalUpstreamMembers: total,
    syncedAt: syncedAt.toISOString(),
  };
}
