import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { uhdClient } from '@/lib/uhd';
import { getPlanType } from '@/lib/plan-utils';
import { whiteLabelText } from '@/lib/white-label-text';
import {
  isTeamManagementEnabled,
  teamManagementDisabledResponse,
  TEAM_PLAN_REQUIRED_MESSAGE,
} from '@/lib/team-management';

/** `getSession()` 解出的会话声明（只取本路由用到的字段）。 */
type SessionPayload = { id: number };

/** 本路由接受的团队设置请求体。 */
type TeamSettingsBody = {
  allowDownload?: unknown;
  teamName?: unknown;
  activeVideoDeliveryLimit?: unknown;
};

/**
 * 一个成员写失败的可读原因（会回给浏览器，因此必须脱敏）。
 *
 * `assertWriteOk()` 把上游业务失败（HTTP 200 + `ok:false`，例如 `成员不存在` /
 * `订阅已过期`）抛成普通 Error，msg 在 `error.message` 上并带 `upstreamOk: false` 标记；
 * 只有这个明确信号才允许透传。网络层失败那串是 axios 英文，常带上游主机名
 * （`getaddrinfo ENOTFOUND www.uhdnow.com`），直接发给客户等于暴露上游地址。
 */
function upstreamFailureReason(error: unknown): string {
  const candidate = error && typeof error === 'object'
    ? (error as {
      upstreamOk?: boolean;
      message?: string;
      response?: { data?: { msg?: string; error?: string } | null } | null;
    })
    : {};
  if (candidate.upstreamOk === false) {
    const message = typeof candidate.message === 'string' ? candidate.message.trim() : '';
    if (message) {
      const clean = customerFailureMessage(message);
      if (clean) return clean;
    }
  }
  const body = candidate.response?.data;
  if (typeof body?.msg === 'string' && body.msg.trim()) {
    const clean = customerFailureMessage(body.msg);
    if (clean) return clean;
  }
  if (typeof body?.error === 'string' && body.error.trim()) {
    const clean = customerFailureMessage(body.error);
    if (clean) return clean;
  }
  return '上游同步失败';
}

/**
 * Keep useful business rejection text while removing transport details and
 * upstream route fingerprints before this reason reaches a customer browser.
 */
function customerFailureMessage(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = whiteLabelText(value)
    .replace(/https?:\/\/[^\s<>"')\]]+/gi, '')
    .replace(/\/owner\/member(?:[/?#\s]|$)[^\s]*/gi, '')
    .replace(/\b(?:getaddrinfo|enotfound|econn(?:refused|reset|aborted)|etimedout|axios|fetch failed)\b[^;，,)]*/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return cleaned.slice(0, 180);
}

/**
 * Owner-level team settings from upstream's team console:
 *  - `allowDownload` backs the 允许影片下载 switch (team plans only).
 *  - `teamName` backs the 团队名称 field.
 *  - `activeVideoDeliveryLimit` backs 修改团队同时播放数, which upstream applies
 *    to the plan *and* every member at once (its toast says 套餐及全部成员的
 *    同时播放数已更新), so the write fans out to members too.
 */
export async function PUT(request: Request) {
  const session = (await getSession()) as SessionPayload | null;
  if (session?.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!(await isTeamManagementEnabled())) return teamManagementDisabledResponse();

  let body: TeamSettingsBody;
  try {
    body = (await request.json()) as TeamSettingsBody;
  } catch {
    return NextResponse.json({ error: '无效参数' }, { status: 400 });
  }

  const owner = await prisma.user.findUnique({
    where: { id: session.id },
    select: { id: true, plan: { select: { cycle: true, memberQuota: true, isFamily: true } } },
  });
  if (!owner) {
    return NextResponse.json({ error: '用户不存在' }, { status: 404 });
  }

  const isTeamPlan = getPlanType(owner.plan) === 'team';
  const hasTeamManagementPlan = getPlanType(owner.plan) !== 'personal';
  const update: { allowDownload?: boolean; teamName?: string | null; activeVideoDeliveryLimit?: number } = {};

  if (body.allowDownload !== undefined) {
    if (!isTeamPlan) {
      // Upstream hides the switch entirely for family plans, so honour that here.
      return NextResponse.json({ error: '代理商套餐的下载权限由套餐统一配置。' }, { status: 400 });
    }
    update.allowDownload = Boolean(body.allowDownload);
  }

  if (body.teamName !== undefined) {
    if (!hasTeamManagementPlan) {
      return NextResponse.json({ error: TEAM_PLAN_REQUIRED_MESSAGE }, { status: 400 });
    }
    const name = String(body.teamName ?? '').trim();
    if (!name) {
      return NextResponse.json({ error: '请输入代理商名称' }, { status: 400 });
    }
    if (name.length > 32) {
      return NextResponse.json({ error: '代理商名称最多 32 个字符' }, { status: 400 });
    }
    update.teamName = name;
  }

  let streamLimit: number | null = null;
  if (body.activeVideoDeliveryLimit !== undefined && !isTeamPlan) {
    return NextResponse.json({ error: '非代理商管理员，无法自定义同时播放数' }, { status: 400 });
  }
  if (body.activeVideoDeliveryLimit !== undefined && body.activeVideoDeliveryLimit !== '') {
    const parsed = Number(body.activeVideoDeliveryLimit);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 64) {
      return NextResponse.json({ error: '同时播放数必须在 0 到 64 之间' }, { status: 400 });
    }
    streamLimit = parsed;
    update.activeVideoDeliveryLimit = parsed;
  }

  try {
    if (streamLimit !== null) {
      const members = await prisma.user.findMany({
        where: { inviterId: session.id },
        select: { id: true, username: true, uhdMemberId: true },
        orderBy: { id: 'asc' },
      });


      // Upstream is the authority for the members that exist there. Write it
      // first and only commit the local mirror once every upstream write has
      // succeeded. The previous implementation updated local rows first and
      // swallowed upstream failures with allSettled(), so the console could
      // report the new limit while upstream still enforced the old one.
      const failedMembers: Array<{ id: number; username: string; reason: string }> = [];
      for (const member of members) {
        if (!member.uhdMemberId) continue;
        try {
          await uhdClient.updateMember(String(member.uhdMemberId), {
            activeVideoDeliveryLimit: streamLimit,
          });
        } catch (error) {
          failedMembers.push({
            id: member.id,
            username: member.username,
            reason: upstreamFailureReason(error),
          });
        }
      }

      if (failedMembers.length > 0) {
        const names = failedMembers.map((member) => member.username).join('、');
        const reasons = [...new Set(failedMembers.map((member) => member.reason))].join('；');
        const suffix = failedMembers.length < members.filter((member) => member.uhdMemberId).length
          ? '；已同步的下级用户会在本次操作中保留新值，但本地镜像未提交。'
          : '';
        return NextResponse.json(
          {
            error: `有 ${failedMembers.length} 位下级用户未能同步到上游：${names}（${reasons}）${suffix}`,
            failedMembers,
          },
          { status: 502 },
        );
      }
    }

    const saved = await prisma.$transaction(async (tx) => {
      const ownerSaved = await tx.user.update({
        where: { id: session.id },
        data: update,
        select: { allowDownload: true, teamName: true, activeVideoDeliveryLimit: true },
      });

      if (streamLimit !== null) {
        await tx.user.updateMany({
          where: { inviterId: session.id },
          data: { activeVideoDeliveryLimit: streamLimit },
        });
      }

      return ownerSaved;
    });

    return NextResponse.json({ ok: true, data: saved });
  } catch (error: unknown) {
    console.error('Update team settings failed:', error);
    return NextResponse.json({ error: '更新代理商设置失败' }, { status: 500 });
  }
}
