import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { generateInviteCode } from '@/lib/invite';
import { prisma } from '@/lib/prisma';
import { uhdClient } from '@/lib/uhd';
import { encryptCredential } from '@/lib/credential-vault';
import { parseUpstreamSessionCount } from '@/lib/upstream-session-count';
import type { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';

/**
 * Admin console view over the upstream team members (`GET/POST /owner/member`).
 *
 * Units follow the upstream contract and the local mirror exactly:
 * `trafficLimit` is GB and `trafficUsed` is MB. Never convert them here, the
 * byte conversion belongs to `/api/auth/me` only.
 */

type UpstreamMemberLike = {
  id?: string | number | null;
  name?: string | null;
  expireAt?: string | null;
  trafficLimit?: number | null;
  trafficUsed?: number | null;
  renew_day?: number | null;
  session_count?: number | null;
};

type UpstreamListResponse = {
    data?: {
      list?: UpstreamMemberLike[] | null;
      total?: number | null;
      members?: number | null;
      traffic?: number | string | null;
      limit?: number | string | null;
  } | null;
  list?: UpstreamMemberLike[] | null;
  total?: number | null;
};

type UpstreamWriteResponse = {
  data?: {
    id?: string | number | null;
    memberId?: string | number | null;
    expireAt?: string | null;
    session_count?: unknown;
  } | null;
  id?: string | number | null;
  memberId?: string | number | null;
  expireAt?: string | null;
  session_count?: unknown;
};

type CreatedMember = {
  id: number;
  username: string;
  uhdMemberId: string | null;
  trafficLimit: number | null;
  trafficUsed: number | null;
  expireDate: Date | null;
  createdAt: Date;
};

type AxiosLikeError = {
  message?: string;
  response?: { status?: number; data?: { msg?: string } | null } | null;
};

function asAxiosLikeError(error: unknown): AxiosLikeError {
  return error && typeof error === 'object' ? (error as AxiosLikeError) : {};
}

/**
 * Only explicit upstream business failures may cross the client boundary.
 * Network errors often contain the upstream host and must stay server-side.
 */
function toUpstreamFailureMessage(error: unknown): string {
  const failure = asAxiosLikeError(error) as AxiosLikeError & { upstreamOk?: boolean; message?: string };
  if (failure.upstreamOk === false && typeof failure.message === 'string' && failure.message.trim()) {
    return failure.message.trim();
  }
  const message = failure.response?.data?.msg;
  return typeof message === 'string' ? message.trim() : '';
}

function safeErrorReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message
    .replace(/https?:\/\/[^\s)]+/g, '<upstream-url>')
    .replace(/\b[\w.-]*uhdnow\.com\b/gi, '<upstream-host>')
    .slice(0, 300) || '上游接口不可用';
}

/**
 * A provider member is created before its local retention row because the
 * provider owns the member id. If local hashing, invite-code creation, or the
 * database insert fails, remove the just-created remote row so an admin retry
 * cannot strand an account that has no local owner. A 404 is already-clean;
 * every other delete failure remains an explicit, neutral 502 for follow-up.
 */
async function compensateCreatedMember(memberId: string | null): Promise<'cleaned' | 'unknown'> {
  if (!memberId) return 'cleaned';
  try {
    await uhdClient.deleteMember(memberId);
    return 'cleaned';
  } catch (error) {
    if (asAxiosLikeError(error).response?.status === 404) return 'cleaned';
    console.error('Admin created member compensation unresolved:', safeErrorReason(error));
    return 'unknown';
  }
}

function clampInteger(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * Strict integer validation for create payloads. Unlike `clampInteger` (used for
 * query params, where out-of-range input should degrade gracefully), a create
 * request must reject bad values so the operator sees the real upstream limit
 * instead of silently getting a clamped one.
 */
function strictInteger(value: unknown, field: string, min: number, max: number): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const truncated = Math.trunc(parsed);
  if (truncated < min || truncated > max) return null;
  return truncated;
}

function parseExpireAt(value: unknown): Date | null {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function getUpstreamMemberId(response: UpstreamWriteResponse | null): string | null {
  const raw = response?.data?.id || response?.data?.memberId || response?.id || response?.memberId;
  return raw == null ? null : String(raw);
}

const LOCAL_SELECT = {
  id: true,
  username: true,
  uhdMemberId: true,
  email: true,
  role: true,
  balance: true,
  expireDate: true,
  trafficLimit: true,
  trafficUsed: true,
  trafficResetDay: true,
  lastKnownSessionCount: true,
  createdAt: true,
  note: true,
  inviterId: true,
  plan: { select: { name: true } },
  invitedBy: { select: { username: true } },
} as const;

type LocalRow = {
  id: number;
  username: string;
  uhdMemberId: string | null;
  email: string | null;
  role: string;
  balance: number;
  expireDate: Date | null;
  trafficLimit: number | null;
  trafficUsed: number | null;
  trafficResetDay: number | null;
  lastKnownSessionCount: number | null;
  createdAt: Date;
  note: string | null;
  inviterId: number | null;
  plan: { name: string } | null;
  invitedBy: { username: string } | null;
};

function isExpiredAt(expireAt: Date | string | null, now = Date.now()) {
  if (!expireAt) return false;
  const time = expireAt instanceof Date ? expireAt.getTime() : new Date(expireAt).getTime();
  if (Number.isNaN(time)) return false;
  return time <= now;
}

/** Local rows keyed for enrichment, matched by upstream id first then username. */
async function loadLocalRows(ids: string[], names: string[]) {
  if (ids.length === 0 && names.length === 0) {
    return { byUhdId: new Map<string, LocalRow>(), byName: new Map<string, LocalRow>() };
  }
  const rows = (await prisma.user.findMany({
    where: {
      OR: [
        ...(ids.length ? [{ uhdMemberId: { in: ids } }] : []),
        ...(names.length ? [{ username: { in: names } }] : []),
      ],
    },
    select: LOCAL_SELECT,
  })) as unknown as LocalRow[];

  const byUhdId = new Map<string, LocalRow>();
  const byName = new Map<string, LocalRow>();
  for (const row of rows) {
    if (row.uhdMemberId) byUhdId.set(String(row.uhdMemberId), row);
    byName.set(row.username.toLowerCase(), row);
  }
  return { byUhdId, byName };
}

function toRow(upstream: UpstreamMemberLike | null, local: LocalRow | null) {
  const upstreamId = upstream?.id != null ? String(upstream.id) : null;
  const name = String(upstream?.name ?? local?.username ?? '');
  const expireAt = upstream?.expireAt ? String(upstream.expireAt) : local?.expireDate?.toISOString() ?? null;
  const trafficLimitGb = Number(upstream?.trafficLimit ?? local?.trafficLimit ?? 0) || 0;
  const trafficUsedMb = Number(upstream?.trafficUsed ?? local?.trafficUsed ?? 0) || 0;

  return {
    actionId: upstreamId || (local ? String(local.id) : ''),
    id: upstreamId,
    localId: local?.id ?? null,
    uhdMemberId: upstreamId ?? local?.uhdMemberId ?? null,
    name,
    email: local?.email ?? null,
    role: local?.role ?? null,
    planName: local?.plan?.name ?? null,
    inviterName: local?.invitedBy?.username ?? null,
    note: local?.note ?? null,
    balance: local?.balance ?? null,
    expireAt,
    trafficLimitGb,
    trafficUsedMb,
    renewDay: upstream?.renew_day != null ? clampInteger(upstream.renew_day, 0, 1, 31) : local?.trafficResetDay ?? null,
    sessionCount: parseUpstreamSessionCount(upstream?.session_count) ?? local?.lastKnownSessionCount ?? null,
    expired: isExpiredAt(expireAt),
    mirrored: Boolean(local),
    createdAt: local?.createdAt?.toISOString() ?? null,
  };
}

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(req.url);
  const page = clampInteger(searchParams.get('page'), 1, 1, Number.MAX_SAFE_INTEGER);
  const pageSize = clampInteger(searchParams.get('pageSize'), 20, 1, 100);
  const query = (searchParams.get('query') || '').trim();
  const expiredParam = searchParams.get('expired');
  const expired = expiredParam === 'true' ? true : expiredParam === 'false' ? false : undefined;

  // Stats come from the upstream aggregate so the cards stay authoritative even
  // while the table is filtered. Each probe degrades independently.
  const [trafficStats, expiredTotal] = await Promise.all([
    uhdClient
      .getTeamTraffic()
      .then((res) => ({
        members: Number(res?.data?.members ?? 0) || 0,
        usedMb: Number(res?.data?.traffic ?? 0) || 0,
        totalMb: Number(res?.data?.limit ?? res?.data?.total ?? 0) || 0,
      }))
      .catch(() => null),
    uhdClient
      .getMembers(1, 1, undefined, undefined, 8000, true)
      .then((res: UpstreamListResponse) => Number(res?.data?.total ?? res?.total ?? 0) || 0)
      .catch(() => null),
  ]);

  try {
    const res = (await uhdClient.getMembers(
      page,
      pageSize,
      query || undefined,
      undefined,
      10000,
      expired,
    )) as UpstreamListResponse;
    const list = res?.data?.list || res?.list || [];
    const total = Number(res?.data?.total ?? res?.total ?? list.length) || list.length;

    const { byUhdId, byName } = await loadLocalRows(
      list.map((item) => (item?.id != null ? String(item.id) : '')).filter(Boolean),
      list.map((item) => (item?.name ? String(item.name) : '')).filter(Boolean),
    );

    return NextResponse.json({
      list: list.map((item) => {
        const local =
          (item?.id != null ? byUhdId.get(String(item.id)) : undefined) ||
          (item?.name ? byName.get(String(item.name).toLowerCase()) : undefined) ||
          null;
        return toRow(item, local);
      }),
      page,
      pageSize,
      total,
      stats: {
        members: trafficStats?.members ?? total,
        usedMb: trafficStats?.usedMb ?? null,
        totalMb: trafficStats?.totalMb ?? null,
        expired: expiredTotal,
      },
      degraded: false,
      source: 'upstream',
    });
  } catch (error) {
    // Upstream unreachable: serve the local mirror so the console still works.
    console.error('Admin member list upstream failed, falling back to local mirror:', safeErrorReason(error));

    const where: Prisma.UserWhereInput = { role: 'user' };
    if (query) where.username = { contains: query };
    if (expired === true) where.expireDate = { lt: new Date() };
    if (expired === false) where.expireDate = { gte: new Date() };

    const [total, rows] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        select: LOCAL_SELECT,
        orderBy: { id: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }) as unknown as Promise<LocalRow[]>,
    ]);

    return NextResponse.json({
      list: rows.map((row) => toRow(null, row)),
      page,
      pageSize,
      total,
      stats: {
        members: total,
        usedMb: trafficStats?.usedMb ?? null,
        totalMb: trafficStats?.totalMb ?? null,
        expired: expiredTotal,
      },
      degraded: true,
      degradedReason: '上游下级用户接口暂不可用，当前显示本地留存数据',
      source: 'local',
    });
  }
}

export async function POST(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const body = await req.json().catch(() => ({}));
    const name = String(body?.name || '').trim();
    const password = String(body?.password || '');
    const explicitExpireAt = parseExpireAt(body?.expireAt);
    const trafficLimit = strictInteger(body?.trafficLimit, 'trafficLimit', 1, 4096);

    if (name.length < 3 || name.length > 16) {
      return NextResponse.json({ error: '下级用户名称长度必须在 3-16 个字符之间' }, { status: 400 });
    }
    if (password.length < 8 || password.length > 32) {
      return NextResponse.json({ error: '密码长度必须在 8-32 个字符之间' }, { status: 400 });
    }
    if (trafficLimit === null) {
      return NextResponse.json({ error: '流量配额必须在 1-4096 GB 之间' }, { status: 400 });
    }
    const days = explicitExpireAt ? null : strictInteger(body?.days, 'days', 1, 1096);
    if (!explicitExpireAt && days === null) {
      return NextResponse.json({ error: '有效天数必须在 1-1096 之间，或改为指定到期时间' }, { status: 400 });
    }

    const existingUser = await prisma.user.findUnique({ where: { username: name } });
    if (existingUser) {
      return NextResponse.json({ error: `下级用户名称 "${name}" 已存在` }, { status: 400 });
    }

    let upstreamResponse: UpstreamWriteResponse | null = null;
    try {
      upstreamResponse = (await uhdClient.createMember({
        name,
        password,
        days: explicitExpireAt ? undefined : (days ?? 30),
        expireAt: explicitExpireAt || undefined,
        trafficLimit,
      })) as UpstreamWriteResponse;
    } catch (error) {
      console.error('Admin create member upstream failed:', safeErrorReason(error));
      return NextResponse.json(
        { error: toUpstreamFailureMessage(error) || '上游成员创建失败' },
        { status: 502 },
      );
    }

    // Retention: upstream does not keep customer data for us, so every member we
    // create is mirrored locally with its plain password and invite code.
    const expireDate =
      explicitExpireAt ||
      (() => {
        const date = new Date();
        date.setDate(date.getDate() + (days || 30));
        return date;
      })();
    const upstreamExpireAt = parseExpireAt(upstreamResponse?.data?.expireAt ?? upstreamResponse?.expireAt);

    const hashedPassword = await bcrypt.hash(password, 10);
    const memberInviteCode = await generateInviteCode();
    const memberId = getUpstreamMemberId(upstreamResponse);
    const sessionCount = parseUpstreamSessionCount(
      upstreamResponse?.data?.session_count ?? upstreamResponse?.session_count,
    );

    let member: CreatedMember;
    try {
      member = await prisma.user.create({
        data: {
          username: name,
          password: hashedPassword,
          plainPassword: encryptCredential(password),
          role: 'user',
          inviterId: Number(auth.actor.id),
          uhdMemberId: memberId,
          expireDate: upstreamExpireAt || expireDate,
          trafficLimit,
          trafficUsed: 0,
          trafficResetDay: new Date().getDate(),
          lastKnownSessionCount: sessionCount,
          inviteCodes: { create: { code: memberInviteCode } },
        },
        select: {
          id: true,
          username: true,
          uhdMemberId: true,
          trafficLimit: true,
          trafficUsed: true,
          expireDate: true,
          createdAt: true,
        },
      });
    } catch (error) {
      // The upstream member exists but local retention failed (for example a
      // unique-name race). Compensate before returning so a retry cannot create
      // a second remote account with no local owner.
      const compensation = await compensateCreatedMember(memberId);
      if (compensation === 'unknown') {
        return NextResponse.json(
          {
            error: '上游下级用户已创建，但本地保存失败且清理结果未知，请联系管理员',
            upstreamMemberId: memberId,
          },
          { status: 502 },
        );
      }
      console.error('Admin create member local retention failed:', safeErrorReason(error));
      return NextResponse.json(
        {
          error: '创建下级用户失败',
          upstreamMemberId: memberId,
        },
        { status: 500 },
      );
    }

    return NextResponse.json({
      success: true,
      message: '下级用户已创建并同步上游。',
      member: {
        actionId: member.uhdMemberId || String(member.id),
        id: member.uhdMemberId,
        localId: member.id,
        uhdMemberId: member.uhdMemberId,
        name: member.username,
        expireAt: member.expireDate?.toISOString() ?? null,
        trafficLimitGb: member.trafficLimit ?? trafficLimit,
        trafficUsedMb: member.trafficUsed ?? 0,
        mirrored: true,
      },
    });
  } catch (error) {
    console.error('Admin create member failed:', error);
    return NextResponse.json({ error: '创建下级用户失败' }, { status: 500 });
  }
}
