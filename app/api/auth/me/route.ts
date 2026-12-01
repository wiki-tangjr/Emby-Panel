import { NextResponse } from 'next/server';
import { getSessionOrApiKey } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { countPasskeys } from '@/lib/webauthn';

/**
 * The session/profile endpoint is consumed by both the public user center and
 * the admin shell.  Keep this projection deliberately explicit: spreading a
 * Prisma `User` row here would expose partner identifiers and operational
 * fields (for example `uhdMemberId`, sync timestamps, or commission policy)
 * to a customer's browser.
 */
const AUTH_ME_SELECT = {
  id: true,
  username: true,
  email: true,
  telegramId: true,
  role: true,
  isDisabled: true,
  adminRole: true,
  balance: true,
  autoRenew: true,
  cancelledAt: true,
  trafficUsed: true,
  trafficLimit: true,
  expireDate: true,
  trafficResetDay: true,
  planId: true,
  activeVideoDeliveryLimit: true,
  inviterId: true,
  totpEnabledAt: true,
  inviteCodes: { select: { code: true }, take: 1 },
  plan: {
    select: {
      name: true,
      price: true,
      traffic: true,
      isFamily: true,
      memberQuota: true,
      loginDeviceLimit: true,
      activeVideoDeliveryLimit: true,
    },
  },
} as const;

export async function GET() {
  try {
    // Cookie session or platform API key: upstream lets a long-lived key read
    // the same profile payload, so automation can verify a key end-to-end.
    const session = await getSessionOrApiKey();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Fetch fresh user data
    let user = await prisma.user.findUnique({
      where: { id: session.id },
      // The dashboard's "devices & playback" block needs the plan's device /
      // concurrent-stream caps, so ship the plan metadata with the profile
      // instead of making the client guess or issue a second round-trip.
      select: AUTH_ME_SELECT,
    });

    if (!user) {
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Generate invite code if none exists
    let inviteCodeStr: string | undefined = user.inviteCodes?.[0]?.code;

    if (!inviteCodeStr) {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        let code = '';
        let isUnique = false;
        
        // Retry loop to ensure uniqueness
        while (!isUnique) {
            code = '';
            for (let i = 0; i < 6; i++) {
                code += chars.charAt(Math.floor(Math.random() * chars.length));
            }
            
            const existing = await prisma.inviteCode.findUnique({ where: { code } });
            if (!existing) isUnique = true;
        }

        // Create the code
        await prisma.inviteCode.create({
            data: {
                code,
                ownerId: user.id
            }
        });

        // Refetch user with new code
        user = await prisma.user.findUnique({
          where: { id: user.id },
            select: AUTH_ME_SELECT,
        });
        if (!user) {
            return NextResponse.json({ error: 'User not found after update' }, { status: 404 });
        }
        inviteCodeStr = user.inviteCodes?.[0]?.code ?? undefined;
    }

    const now = new Date();
    const trafficUsed = (user.trafficUsed || 0) * 1024 * 1024;
    const trafficLimit = (user.trafficLimit || 0) * 1024 * 1024 * 1024;
    const extraInfo = {
        trafficUsed,
        trafficLimit,
        expireTime: user.expireDate,
        // Upstream returns RFC3339 or null. The overview uses this exact field
        // to switch to the 已退订/已取消 branch, so never derive it from
        // `autoRenew` being false.
        cancelled_at: user.cancelledAt?.toISOString() ?? null,
        status: user.expireDate && new Date(user.expireDate) > now ? 'active' : 'expired',
        trafficResetDay: user.trafficResetDay,
        isLocalOnly: true
    };

    // Do not spread the Prisma row: the select above is a server-side boundary,
    // while this mapping documents the exact public contract and keeps future
    // schema additions private by default.
    const safeUser = {
      id: user.id,
      username: user.username,
      email: user.email,
      telegramId: user.telegramId,
      role: user.role,
      isDisabled: user.isDisabled,
      adminRole: user.adminRole,
      balance: user.balance,
      autoRenew: user.autoRenew,
      cancelledAt: user.cancelledAt,
      trafficUsed: user.trafficUsed,
      trafficLimit: user.trafficLimit,
      expireDate: user.expireDate,
      trafficResetDay: user.trafficResetDay,
      planId: user.planId,
      activeVideoDeliveryLimit: user.activeVideoDeliveryLimit,
      inviterId: user.inviterId,
      plan: user.plan,
    };

    return NextResponse.json({
        user: {
            ...safeUser,
            ...extraInfo,
            inviteCode: inviteCodeStr,
            // Upstream's security screen keys off `totp_enabled`; the secret is
            // never sent to the client.
            totp_enabled: Boolean(user.totpEnabledAt),
            hasPasskey: (await countPasskeys(user.id)) > 0,
            // Upstream lists every channel that can deliver a recovery code;
            // a bound Telegram chat counts once the bot webhook is configured.
            recovery_channels: [
              user.email ? 'email' : null,
              user.telegramId ? 'telegram' : null,
            ].filter(Boolean),
        }
    });
  } catch (error: unknown) {
    console.error('Error fetching user:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
