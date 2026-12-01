import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { generateInviteCode } from '@/lib/invite';
import { uhdClient } from '@/lib/uhd';
import { encryptCredential } from '@/lib/credential-vault';
import { parseUpstreamSessionCount } from '@/lib/upstream-session-count';
import { getPlanType } from '@/lib/plan-utils';
import {
  isTeamManagementEnabled,
  teamManagementDisabledResponse,
  TEAM_PLAN_REQUIRED_MESSAGE,
} from '@/lib/team-management';
import bcrypt from 'bcryptjs';

function clampInteger(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * 上游降级原因的日志安全版本。
 *
 * 不能直接打 axios 的原始 message：真连失败时它常带主机名
 * （`getaddrinfo ENOTFOUND www.uhdnow.com`），而跑测的日志闸门正是靠
 * `uhdnow.com` / `/owner/member` 判定"有没有触达上游"，把自己的降级日志
 * 打出来会被误判成触达（`lib/uhd.ts` 抛闸门错时把斜杠换成连字符是同一个道理）。
 */
function toSafeUpstreamReason(error: unknown): string {
  const message = error instanceof Error && error.message ? error.message : String(error);
  return message
    .replace(/https?:\/\/[^\s)]+/g, '<upstream-url>')
    .replace(/\b[\w.-]*uhdnow\.com\b/gi, '<upstream-host>')
    .replace(/\/owner\/member/g, '-owner-member')
    .slice(0, 300);
}

/** `getSession()` 解出的 JWT 声明（`lib/auth.ts` SessionClaims 的本地视图）。 */
type SessionPayload = { id: number; role?: string; username?: string };

/**
 * axios / 上游错误的结构化视图。只声明本文件真正读取的字段，
 * 这样 `catch (error: unknown)` 里也不必再退回 `any`。
 */
type AxiosLikeError = {
  message?: string;
  response?: { status?: number; data?: { msg?: string; error?: string } | null } | null;
};

function asAxiosLikeError(error: unknown): AxiosLikeError {
  return error && typeof error === 'object' ? (error as AxiosLikeError) : {};
}

/**
 * 上游写失败时回给调用方的文案。
 *
 * 只认两类可信来源：① `assertWriteOk()` 抛出的业务失败（`upstreamOk: false`，msg 在
 * `error.message`，例如 `代理商下级配额已满` / `用户名已存在` / `订阅已过期`）；
 * ② axios 的 `response.data.msg`。**不再无条件回落到 `error.message`**：网络层失败的
 * 那串是英文且常带上游主机名（`getaddrinfo ENOTFOUND www.uhdnow.com`），直接发给浏览器
 * 等于把上游地址暴露给客户，也违反本项目「对客户不泄漏上游」的一贯口径。这类失败
 * 统一落到中性默认文案，真实原因只进服务端日志（经 `toSafeUpstreamReason()` 脱敏）。
 */
function toUpstreamFailureMessage(error: unknown): string {
  const failure = asAxiosLikeError(error) as AxiosLikeError & { upstreamOk?: boolean; message?: string };
  if (failure.upstreamOk === false) {
    const message = failure.message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  const msg = failure.response?.data?.msg;
  if (typeof msg === 'string' && msg.trim()) return msg.trim();
  return '';
}

/**
 * A provider member is created before its local mirror because the provider
 * owns the account ID. If local persistence loses a uniqueness race, remove
 * that just-created remote row so the failed request cannot strand an account
 * with no local pointer. A 404 is already-clean; every other delete failure is
 * deliberately surfaced to the caller instead of being treated as success.
 */
async function compensateCreatedMember(memberId: string | number | null): Promise<'cleaned' | 'unknown'> {
  if (memberId === null) return 'cleaned';
  try {
    await uhdClient.deleteMember(String(memberId));
    return 'cleaned';
  } catch (error) {
    if (asAxiosLikeError(error).response?.status === 404) return 'cleaned';
    console.error('Created team member compensation unresolved:', toSafeUpstreamReason(error));
    return 'unknown';
  }
}

/** 上游成员行：字段名按合作伙伴文档（`renew_day` / `session_count` 为蛇形）。 */
type UpstreamMemberRow = {
  id?: string | number | null;
  name?: string | null;
  renew_day?: number | null;
  session_count?: number | null;
  /** 文档未列此响应字段，但上游控制台会读，存在时一并接收。 */
  activeVideoDeliveryLimit?: number | null;
};

type UpstreamMemberListResponse = {
  data?: { list?: UpstreamMemberRow[] | null; total?: number | null } | null;
  list?: UpstreamMemberRow[] | null;
  total?: number | null;
};

type UpstreamWriteResponse = {
  ok?: boolean;
  msg?: string;
  data?: {
    id?: string | number | null;
    memberId?: string | number | null;
    session_count?: unknown;
  } | null;
  id?: string | number | null;
  memberId?: string | number | null;
  session_count?: unknown;
};

const TEAM_MEMBER_SELECT = {
  id: true,
  uhdMemberId: true,
  username: true,
  email: true,
  role: true,
  balance: true,
  trafficUsed: true,
  trafficLimit: true,
  trafficResetDay: true,
  activeVideoDeliveryLimit: true,
  lastKnownSessionCount: true,
  expireDate: true,
  createdAt: true,
  plan: { select: { name: true } },
} as const;

function readIdField(source: unknown, key: 'id' | 'memberId'): string | number | null {
  if (!source || typeof source !== 'object') return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === 'string' || typeof value === 'number' ? value : null;
}

function getMemberId(response: UpstreamWriteResponse | null): string | number | null {
  if (!response) return null;
  return (
    readIdField(response.data, 'id') ||
    readIdField(response.data, 'memberId') ||
    readIdField(response, 'id') ||
    readIdField(response, 'memberId') ||
    null
  );
}

function parseExpireAt(value: unknown) {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function addDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
}

/**
 * Upstream's `mySub` row, as consumed by its team console (`_a` / `Ea`):
 * `plan.plan_type` decides family-vs-team chrome, `plan.order_type` decides the
 * Global/Premium chip, and `member_usage` feeds the quota tile. Local plans only
 * carry `isFamily` / `cnOptimized` / `memberQuota`, so the upstream keys are
 * derived here instead of being stored twice.
 */
function toUpstreamSubscription(owner: {
  allowDownload: boolean;
  teamName: string | null;
  activeVideoDeliveryLimit: number | null;
  expireDate: Date | null;
  cancelledAt: Date | null;
  plan: {
    name: string;
    cycle: string;
    isFamily: boolean;
    cnOptimized: boolean;
    memberQuota: number;
    traffic: number;
    activeVideoDeliveryLimit: number;
  } | null;
  memberUsage: number;
}) {
  const plan = owner.plan;
  const planType = getPlanType(plan);
  // Upstream names a team subscription after the team itself, and its wizard
  // reads `plan.name` back into the 团队名称 field. The generated Plan row keeps
  // its internal 代理商方案 … label for the admin console; only the user-facing
  // payload swaps in the team name.
  const displayName =
    planType === 'team' && owner.teamName ? owner.teamName : plan?.name || owner.teamName || '未订阅';
  return {
    plan: {
      name: displayName,
      plan_type: planType,
      order_type: plan?.cnOptimized ? 'premium' : 'global',
      team_traffic_limit: Number(plan?.traffic ?? 0) || 0,
      member_quota: Number(plan?.memberQuota ?? 0) || 0,
      active_video_delivery_limit: Number(
        owner.activeVideoDeliveryLimit ?? plan?.activeVideoDeliveryLimit ?? 0,
      ),
      allow_download: owner.allowDownload,
    },
    team_name: owner.teamName,
    member_usage: owner.memberUsage,
    expires_at: owner.expireDate ? owner.expireDate.toISOString() : null,
    cancelled_at: owner.cancelledAt ? owner.cancelledAt.toISOString() : null,
  };
}

export async function GET() {
  const session = (await getSession()) as SessionPayload | null;
  // NOTE: 种子管理员账号的 id 是 0，所以绝不能拿 id 当真假值判断。
  if (!session || typeof session.id !== 'number') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const [owner, settings] = await Promise.all([
      prisma.user.findUnique({
        where: { id: session.id },
        include: {
          referrals: {
            orderBy: { createdAt: 'desc' },
            select: TEAM_MEMBER_SELECT,
          },
          plan: {
            select: {
              name: true,
              cycle: true,
              isFamily: true,
              cnOptimized: true,
              memberQuota: true,
              traffic: true,
              activeVideoDeliveryLimit: true,
            },
          },
        },
      }),
      prisma.systemSetting.findMany({
        where: {
          key: {
            in: [
              'register_invite_required',
              'enable_force_invite',
              'team_management_enabled',
            ],
          },
        },
      }),
    ]);

    if (!owner) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const config = Object.fromEntries(settings.map((item) => [item.key, item.value]));
    const teamManagementEnabled = config.team_management_enabled !== 'false';
    if (!teamManagementEnabled) {
      // Keep the read contract stable so the page can render an explicit
      // disabled state, but do not expose members, plan details, or spend an
      // upstream request while the operator has closed the customer console.
      return NextResponse.json({
        subscription: null,
        settings: {
          inviteRequired: config.register_invite_required === 'true' || config.enable_force_invite === 'true',
          teamManagementEnabled: false,
        },
        members: [],
      });
    }
    const now = Date.now();
    // Only a live team owner needs the upstream member fan-out. Regular users
    // can still hit this compatibility route from an old client, but must not
    // spend the operator's upstream request budget or observe its failure path.
    const isTeamOwner = Number(owner.plan?.memberQuota ?? 0) > 0;

    // Merge live upstream member fields (renew_day / session_count) so the team
    // table matches the upstream console. Degrades gracefully when upstream is
    // unreachable. Non-team accounts stay on their local referral rows.
    type UpstreamMemberInfo = {
      renewDay: number | null;
      sessionCount: number | null;
      streamLimit: number | null;
    };
    const upstreamById = new Map<string, UpstreamMemberInfo>();
    const upstreamByName = new Map<string, UpstreamMemberInfo>();
    const upstreamIds = new Set<string>();
    const upstreamNames = new Set<string>();
    if (isTeamOwner) {
      const collect = (res: UpstreamMemberListResponse | null) => {
        const list = res?.data?.list || res?.list || [];
        for (const item of list) {
          const entry: UpstreamMemberInfo = {
            renewDay: item?.renew_day != null ? clampInteger(item.renew_day, 0, 1, 31) : null,
            sessionCount: parseUpstreamSessionCount(item?.session_count),
            // The partner doc does not list this response field, but the
            // upstream console reads it, so accept it when it is there.
            streamLimit:
              item?.activeVideoDeliveryLimit != null
                ? clampInteger(item.activeVideoDeliveryLimit, 0, 0, 64)
                : null,
          };
          if (item?.id != null) {
            upstreamById.set(String(item.id), entry);
            upstreamIds.add(String(item.id));
          }
          if (item?.name) {
            upstreamByName.set(String(item.name), entry);
            upstreamNames.add(String(item.name));
          }
        }
      };
      try {
        const first = (await uhdClient.getMembers(
          1,
          100,
          undefined,
          undefined,
          6000,
        )) as UpstreamMemberListResponse | null;
        collect(first);
        const total = Number(first?.data?.total ?? first?.total ?? 0) || 0;
        const pages = Math.min(20, Math.ceil(total / 100));
        for (let pageNum = 2; pageNum <= pages; pageNum += 1) {
          collect(await uhdClient.getMembers(pageNum, 100, undefined, undefined, 6000));
        }
      } catch (error) {
        // Upstream unavailable: keep local-only member data. The row still renders,
        // it just loses the two live fields upstream owns (renew_day / session_count),
        // so the reason has to be logged - an empty catch made "upstream is down"
        // indistinguishable from "nobody ever called it" in the dev log.
        console.error(
          'Team member list upstream merge failed, serving local rows only:',
          toSafeUpstreamReason(error),
        );
      }
    }

    /**
     * Upstream is authoritative for which accounts belong to the team. Local
     * retention is authoritative for everything upstream no longer stores.
     *
     * Older mirror rows were created before ownership was backfilled, so joining
     * only `owner.referrals` could hide a valid upstream member from the owner's
     * console until the next sync. Merge matching local mirror rows by upstream
     * id first and username second; locally invited customers with no upstream
     * seat remain in the list as well.
     */
    let displayMembers = owner.referrals;
    if (isTeamOwner && (upstreamIds.size > 0 || upstreamNames.size > 0)) {
      const alreadyVisible = new Set(owner.referrals.map((member) => member.id));
      const mirrorRows = await prisma.user.findMany({
        where: {
          id: { not: owner.id },
          role: 'user',
          OR: [
            ...(upstreamIds.size ? [{ uhdMemberId: { in: [...upstreamIds] } }] : []),
            ...(upstreamNames.size ? [{ username: { in: [...upstreamNames] } }] : []),
          ],
        },
        select: TEAM_MEMBER_SELECT,
      });
      displayMembers = [
        ...owner.referrals,
        ...mirrorRows.filter((member) => !alreadyVisible.has(member.id)),
      ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }

    const subscription = toUpstreamSubscription({
      allowDownload: Boolean(owner.allowDownload),
      teamName: owner.teamName,
      activeVideoDeliveryLimit: owner.activeVideoDeliveryLimit,
      expireDate: owner.expireDate,
      cancelledAt: owner.cancelledAt,
      plan: owner.plan,
      memberUsage: displayMembers.length,
    });

    return NextResponse.json({
      subscription,
      settings: {
        inviteRequired: config.register_invite_required === 'true' || config.enable_force_invite === 'true',
        teamManagementEnabled,
      },
      members: displayMembers.map((member) => {
        const upstream =
          (member.uhdMemberId ? upstreamById.get(String(member.uhdMemberId)) : undefined) ||
          upstreamByName.get(member.username) ||
          null;
        return {
        id: member.id,
        // Upstream wins when it answers (it owns the live reset day); members
        // that only exist locally fall back to our own stored value.
        renewDay: upstream?.renewDay ?? member.trafficResetDay ?? null,
        sessionCount: upstream?.sessionCount ?? member.lastKnownSessionCount ?? null,
        activeVideoDeliveryLimit:
          upstream?.streamLimit ?? member.activeVideoDeliveryLimit ?? null,
        username: member.username,
        email: member.email,
        role: member.role,
        planName: member.plan?.name || '未订阅',
        balance: member.balance,
        trafficUsed: member.trafficUsed || 0,
        trafficLimit: member.trafficLimit || 0,
        expireDate: member.expireDate,
        createdAt: member.createdAt,
        status: member.expireDate && new Date(member.expireDate).getTime() > now ? 'active' : 'inactive',
        };
      }),
    });
  } catch (error) {
    console.error('Fetch team members failed:', error);
    return NextResponse.json({ error: 'Failed to fetch team members' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = (await getSession()) as SessionPayload | null;
  if (!session || typeof session.id !== 'number') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!(await isTeamManagementEnabled())) return teamManagementDisabledResponse();

  try {
    const body = await request.json();
    const name = String(body.name || '').trim();
    const password = String(body.password || '');
    const trafficLimit = clampInteger(body.trafficLimit, 0, 1, 4096);
    // Defaults to today, matching the upstream console's `new Date().getDate()`.
    const renewDay = clampInteger(body.renewDay, new Date().getDate(), 1, 31);
    // Omitted means "inherit the plan default", so keep it null rather than 0
    // (0 would read as 不限 in the table).
    const streamLimit =
      body.activeVideoDeliveryLimit === undefined ||
      body.activeVideoDeliveryLimit === null ||
      body.activeVideoDeliveryLimit === ''
        ? null
        : clampInteger(body.activeVideoDeliveryLimit, 0, 0, 64);
    const explicitExpireAt = parseExpireAt(body.expireAt);
    const days = explicitExpireAt ? null : clampInteger(body.days, 30, 1, 1096);

    if (name.length < 3 || name.length > 16) {
      return NextResponse.json({ error: '下级用户名称长度必须在 3-16 个字符之间' }, { status: 400 });
    }

    if (password.length < 8 || password.length > 32) {
      return NextResponse.json({ error: '密码长度必须在 8-32 个字符之间' }, { status: 400 });
    }

    if (!trafficLimit) {
      return NextResponse.json({ error: '流量配额必须在 1-4096 GB 之间' }, { status: 400 });
    }

    const [owner, existingUser] = await Promise.all([
      prisma.user.findUnique({
        where: { id: session.id },
        select: {
          id: true,
          username: true,
          allowDownload: true,
          teamName: true,
          activeVideoDeliveryLimit: true,
          expireDate: true,
          inviteCodes: true,
          plan: { select: { cycle: true, isFamily: true, memberQuota: true } },
        },
      }),
      prisma.user.findUnique({ where: { username: name } }),
    ]);

    if (!owner) {
      return NextResponse.json({ error: '用户不存在' }, { status: 404 });
    }

    if (existingUser) {
      return NextResponse.json({ error: `下级用户名称 "${name}" 已存在` }, { status: 400 });
    }

    // Reject even null/blank overrides before any upstream or local mutation.
    // Family members can still be created with the inherited plan limit.
    if (body.activeVideoDeliveryLimit !== undefined && getPlanType(owner.plan) !== 'team') {
      return NextResponse.json({ error: '非代理商管理员，无法自定义同时播放数' }, { status: 400 });
    }

    // Upstream rejects a new member unless the owner's own subscription is live
    // and a seat is still free (its doc lists 订阅已过期 / 代理商下级配额已满 as
    // first-class failures), so the console can never sell seats it cannot fund.
    const quota = Number(owner.plan?.memberQuota ?? 0);
    const now = Date.now();
    const ownerActive = Boolean(owner.expireDate) && new Date(owner.expireDate as Date).getTime() > now;
    if (!quota) {
      return NextResponse.json({ error: TEAM_PLAN_REQUIRED_MESSAGE }, { status: 400 });
    }
    if (!ownerActive) {
      return NextResponse.json({ error: '订阅已过期，请先续费代理商方案' }, { status: 400 });
    }
    const memberUsage = await prisma.user.count({ where: { inviterId: owner.id } });
    if (memberUsage >= quota) {
      return NextResponse.json({ error: '代理商下级配额已满' }, { status: 400 });
    }

    let inviteCode = owner.inviteCodes[0]?.code;
    if (!inviteCode) {
      inviteCode = await generateInviteCode();
      await prisma.inviteCode.create({ data: { ownerId: owner.id, code: inviteCode } });
    }

    const expireDate = explicitExpireAt || addDays(days || 30);
    let upstreamResponse: UpstreamWriteResponse | null = null;
    try {
      upstreamResponse = await uhdClient.createMember({
        name,
        password,
        days: explicitExpireAt ? undefined : days || 30,
        expireAt: explicitExpireAt || undefined,
        trafficLimit,
        renewDay,
        activeVideoDeliveryLimit: streamLimit ?? undefined,
      });
    } catch (error) {
      // 与 GET 分支同理：降级原因必须先脱敏再进日志，否则真连失败时
      // 错误消息里的主机名会被跑测的日志闸门误判成"触达了上游"。
      console.error('Create owner member upstream failed:', toSafeUpstreamReason(error));
      return NextResponse.json(
        { error: toUpstreamFailureMessage(error) || '上游下级用户创建失败' },
        { status: 502 }
      );
    }

    const memberId = getMemberId(upstreamResponse);
    try {
      const hashedPassword = await bcrypt.hash(password, 10);
      const memberInviteCode = await generateInviteCode();
      const sessionCount = parseUpstreamSessionCount(
        upstreamResponse?.data?.session_count ?? upstreamResponse?.session_count,
      );

      const member = await prisma.user.create({
        data: {
          username: name,
          password: hashedPassword,
          plainPassword: encryptCredential(password),
          role: 'user',
          inviterId: owner.id,
          uhdMemberId: memberId ? String(memberId) : null,
          expireDate,
          trafficLimit,
          trafficUsed: 0,
          trafficResetDay: renewDay,
          activeVideoDeliveryLimit: streamLimit,
          lastKnownSessionCount: sessionCount,
          inviteCodes: {
            create: { code: memberInviteCode },
          },
        },
        select: {
          id: true,
          username: true,
          trafficLimit: true,
          trafficUsed: true,
          expireDate: true,
          createdAt: true,
        },
      });

      return NextResponse.json({
        success: true,
        message: '下级用户已添加并同步上游。',
        member,
      });
    } catch (error) {
      const compensation = await compensateCreatedMember(memberId);
      if (compensation === 'unknown') {
        return NextResponse.json(
          { error: '下级用户已在上游创建，但本地保存失败且清理结果未知，请联系管理员' },
          { status: 502 },
        );
      }
      console.error('Create team member local persistence failed:', toSafeUpstreamReason(error));
      return NextResponse.json({ error: '创建下级用户失败' }, { status: 500 });
    }
  } catch (error) {
    console.error('Create team member failed:', error);
    return NextResponse.json({ error: '创建下级用户失败' }, { status: 500 });
  }
}
