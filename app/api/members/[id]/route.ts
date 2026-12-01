
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { uhdClient } from '@/lib/uhd';
import { prisma } from '@/lib/prisma';
import { encryptCredential } from '@/lib/credential-vault';
import { deleteUserWithRetention } from '@/lib/user-retention';
import { resolveAdminAccessRole } from '@/lib/admin-permissions';
import { getPlanType } from '@/lib/plan-utils';
import {
  isTeamManagementEnabled,
  teamManagementDisabledResponse,
  teamPlanRequiredResponse,
} from '@/lib/team-management';
import bcrypt from 'bcryptjs';

function parseNullableDate(value: unknown) {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Resolve the path segment to a local numeric user id.
 * Returns -1 (matches nothing) when the segment is not numeric. Note that a
 * legitimate local id can be 0, so truthiness checks must not be used here.
 */
function toLocalId(id: string): number {
  const parsed = Number(id);
  return Number.isFinite(parsed) ? parsed : -1;
}

function addDaysToBase(base: Date, days: number) {
  const date = new Date(base);
  date.setDate(date.getDate() + days);
  return date;
}

/**
 * Resolve team-member management scope from the database on every request.
 *
 * A JWT can outlive an account's role change. Trusting `session.role` here
 * would let a demoted administrator keep global member access until the token
 * expires, so only the current database role may grant the cross-team branch.
 */
async function resolveMemberActor(session: { id: number } | null | undefined) {
  if (session?.id == null) return null;
  const actor = await prisma.user.findUnique({
    where: { id: session.id },
    select: {
      id: true,
      role: true,
      adminRole: true,
      plan: { select: { cycle: true, isFamily: true, memberQuota: true } },
    },
  });
  if (!actor) return null;
  return {
    id: actor.id,
    canManageAll: resolveAdminAccessRole(actor) === 'super',
    canManageTeam: getPlanType(actor.plan) !== 'personal',
    canCustomizeStreamLimit: getPlanType(actor.plan) === 'team',
  };
}

function memberScope(actor: { id: number; canManageAll: boolean }, id: string) {
  return actor.canManageAll
    ? { OR: [{ uhdMemberId: id }, { id: toLocalId(id) }] }
    : { inviterId: actor.id, OR: [{ uhdMemberId: id }, { id: toLocalId(id) }] };
}

/**
 * 回给调用方的失败文案。
 *
 * `lib/uhd.ts` 的 `assertWriteOk()` 把上游的业务失败（HTTP 200 + `ok:false`，例如
 * `成员不存在` / `订阅已过期` / `代理商下级配额已满`）抛成一个**普通 Error**，
 * msg 在 `error.message` 上，并打上 `upstreamOk: false` 标记——它没有
 * `error.response`。原先这里只读 `error.response?.data?.msg`，于是上游给出的中文
 * 原因**全被吞掉**，用户只看到 `Failed to update member`，无法知道下一步该做什么。
 *
 * 但绝不能无条件透传 `error.message`：真连失败时它是 axios 的英文串，常带上游
 * 主机名（`getaddrinfo ENOTFOUND www.uhdnow.com`），既泄漏上游地址又会命中跑测的
 * 日志闸门。所以只认 `upstreamOk === false` 这个明确信号，其余照旧走
 * `response.data.msg`，最后才落到默认文案。
 */
function toMemberFailureMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const candidate = error as {
      upstreamOk?: boolean;
      message?: string;
      response?: { data?: { msg?: string; error?: string } | null } | null;
    };
    if (candidate.upstreamOk === false && typeof candidate.message === 'string' && candidate.message.trim()) {
      return candidate.message.trim();
    }
    const body = candidate.response?.data;
    if (typeof body?.msg === 'string' && body.msg.trim()) return body.msg.trim();
    if (typeof body?.error === 'string' && body.error.trim()) return body.error.trim();
  }
  return fallback;
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (session?.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const actor = await resolveMemberActor(session);
    if (!actor) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!actor.canManageAll) {
      if (!(await isTeamManagementEnabled())) return teamManagementDisabledResponse();
      if (!actor.canManageTeam) return teamPlanRequiredResponse();
    }
    const { id } = await params;
    const body = await request.json();

    const member = await prisma.user.findFirst({
      where: memberScope(actor, id),
    });

    if (!member) {
      return NextResponse.json({ error: '下级用户不存在或无权操作' }, { status: 404 });
    }

    // Authorize the raw field before forwarding the body: null/blank could
    // otherwise reset the upstream limit even when no local update is made.
    if (body.activeVideoDeliveryLimit !== undefined && !actor.canManageAll && !actor.canCustomizeStreamLimit) {
      return NextResponse.json({ error: '非代理商管理员，无法自定义同时播放数' }, { status: 400 });
    }

    const data = member.uhdMemberId
      ? await uhdClient.updateMember(member.uhdMemberId, body)
      : { skippedUpstream: true };
    const updateData: Record<string, string | number | Date> = {};

    if (body.password) {
      updateData.password = await bcrypt.hash(String(body.password), 10);
      updateData.plainPassword = encryptCredential(String(body.password));
    }

    if (body.trafficLimit !== undefined && body.trafficLimit !== null && body.trafficLimit !== '') {
      const limit = Math.min(4096, Math.max(1, Math.trunc(Number(body.trafficLimit))));
      if (Number.isFinite(limit)) updateData.trafficLimit = limit;
    }

    if (body.trafficUsed !== undefined && body.trafficUsed !== null && body.trafficUsed !== '') {
      const usedMb = Math.min(4096000, Math.max(0, Math.trunc(Number(body.trafficUsed))));
      if (Number.isFinite(usedMb)) updateData.trafficUsed = usedMb;
    }

    // Upstream's console edits the monthly reset day from the same drawer (its
    // API doc lists `renew_day` as response-only). Mirror it locally so the
    // member row keeps showing the value the owner just saved.
    if (body.renewDay !== undefined && body.renewDay !== null && body.renewDay !== '') {
      const renewDay = Math.min(31, Math.max(1, Math.trunc(Number(body.renewDay))));
      if (Number.isFinite(renewDay)) updateData.trafficResetDay = renewDay;
    }

    if (
      body.activeVideoDeliveryLimit !== undefined &&
      body.activeVideoDeliveryLimit !== null &&
      body.activeVideoDeliveryLimit !== ''
    ) {
      const streamLimit = Math.min(64, Math.max(0, Math.trunc(Number(body.activeVideoDeliveryLimit))));
      if (Number.isFinite(streamLimit)) updateData.activeVideoDeliveryLimit = streamLimit;
    }

    const explicitExpireAt = parseNullableDate(body.expireAt || body.expireDate);
    if (explicitExpireAt) {
      updateData.expireDate = explicitExpireAt;
    } else if (body.days !== undefined && body.days !== null && body.days !== '') {
      const days = Math.max(-1096, Math.min(1096, Math.trunc(Number(body.days))));
      if (Number.isFinite(days)) {
        const base = member.expireDate && member.expireDate.getTime() > Date.now() ? member.expireDate : new Date();
        updateData.expireDate = addDaysToBase(base, days);
      }
    }

    if (Object.keys(updateData).length > 0) {
      await prisma.user.update({ where: { id: member.id }, data: updateData });
    }

    return NextResponse.json({ success: true, data });
  } catch (error: unknown) {
    console.error('Update member failed:', toMemberFailureMessage(error, error instanceof Error ? error.message : String(error)));
    // 502：上游明确拒绝了这次写入（配额已满 / 成员不存在 / 订阅已过期），
    // 不是本地服务故障。前端 axios 拦截器按状态码报错，文案由 body 承载。
    const upstreamRefused = Boolean(error && typeof error === 'object' && 'upstreamOk' in error && error.upstreamOk === false);
    return NextResponse.json(
      { error: toMemberFailureMessage(error, 'Failed to update member') },
      { status: upstreamRefused ? 502 : 500 },
    );
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (session?.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const actor = await resolveMemberActor(session);
    if (!actor) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!actor.canManageAll) {
      if (!(await isTeamManagementEnabled())) return teamManagementDisabledResponse();
      if (!actor.canManageTeam) return teamPlanRequiredResponse();
    }
    const { id } = await params;
    const member = await prisma.user.findFirst({
      where: memberScope(actor, id),
    });

    if (!member) {
      return NextResponse.json({ error: '下级用户不存在或无权操作' }, { status: 404 });
    }

    await deleteUserWithRetention({
      userId: member.id,
      actorId: actor.id,
      reason: 'team_member_delete',
      /**
       * The local row is our only pointer to the upstream account. If upstream
       * refuses the delete (e.g. `非代理商管理员`, or the member belongs to
       * another team) we must keep both the row and report 502 -- deleting the
       * mirror anyway would strand a live upstream member with no way to reach
       * it from the panel.
       */
      strictUpstream: true,
      upstreamDelete: member.uhdMemberId
        ? async () => {
            try {
              await uhdClient.deleteMember(member.uhdMemberId!);
            } catch (error: unknown) {
              const failure = error as { response?: { status?: number } } | null;
              if (failure?.response?.status !== 404) throw error;
            }
          }
        : undefined,
    });

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error('Delete member failed:', toMemberFailureMessage(error, error instanceof Error ? error.message : String(error)));
    const upstreamRefused = Boolean(error && typeof error === 'object' && 'upstreamOk' in error && error.upstreamOk === false);
    return NextResponse.json(
      { error: toMemberFailureMessage(error, 'Failed to delete member') },
      { status: upstreamRefused ? 502 : 500 },
    );
  }
}
