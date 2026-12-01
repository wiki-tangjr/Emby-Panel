import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { generateInviteCode } from '@/lib/invite';
import { prisma } from '@/lib/prisma';
import { safeSiteUrl } from '@/lib/safe-link';

/**
 * Everything `/user/invite` renders, and nothing else.
 *
 * This used to be bolted onto `GET /api/team/members`, which meant the invite
 * page paid for the team console's upstream member fan-out and a 100-row order
 * scan it never displayed (its 返利明细 tab reads `/api/user/commissions`). Split
 * out so each endpoint serves exactly one page.
 */
export async function GET() {
  const session = (await getSession()) as { id: number; role?: string } | null;
  if (session?.id == null) return NextResponse.json({ error: '请先登录' }, { status: 401 });

  try {
    const [owner, settings] = await Promise.all([
      prisma.user.findUnique({
        where: { id: session.id },
        select: {
          id: true,
          commissionRate: true,
          inviteCodes: { select: { code: true }, take: 1 },
          referrals: {
            orderBy: { createdAt: 'desc' },
            select: { id: true, username: true, createdAt: true, expireDate: true },
          },
        },
      }),
      prisma.systemSetting.findMany({
        where: { key: { in: ['site_url', 'invite_commission_rate'] } },
        select: { key: true, value: true },
      }),
    ]);

    if (!owner) return NextResponse.json({ error: '用户不存在' }, { status: 404 });

    let inviteCode = owner.inviteCodes[0]?.code;
    if (!inviteCode) {
      inviteCode = await generateInviteCode();
      await prisma.inviteCode.create({ data: { ownerId: owner.id, code: inviteCode } });
    }

    const config = Object.fromEntries(settings.map((item) => [item.key, item.value]));
    // The inviter's own override wins over the global rate, matching what the
    // settlement engine actually pays out.
    const globalRate = parseRate(config.invite_commission_rate);
    const commissionRate =
      owner.commissionRate != null && Number.isFinite(Number(owner.commissionRate))
        ? Math.max(0, Math.min(100, Number(owner.commissionRate)))
        : globalRate;
    const now = Date.now();

    return NextResponse.json({
      inviteCode,
      inviteLinkPath: `/signup?invite=${inviteCode}`,
      settings: {
        siteUrl: safeSiteUrl(config.site_url || ''),
        commissionRate,
      },
      stats: {
        totalMembers: owner.referrals.length,
        activeMembers: owner.referrals.filter(
          (member) => member.expireDate && new Date(member.expireDate).getTime() > now,
        ).length,
      },
      members: owner.referrals.map((member) => ({
        id: member.id,
        username: member.username,
        createdAt: member.createdAt,
        status:
          member.expireDate && new Date(member.expireDate).getTime() > now ? 'active' : 'inactive',
      })),
    });
  } catch (error) {
    console.error('Fetch invite data failed:', error);
    return NextResponse.json({ error: '获取邀请数据失败' }, { status: 500 });
  }
}

function parseRate(value?: string | null) {
  const parsed = Number(value || 0);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(100, parsed));
}
