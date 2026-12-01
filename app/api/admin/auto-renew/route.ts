import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { runAutoRenewal } from '@/lib/auto-renew';

/**
 * Manual lever for the hourly auto-renewal sweep. Lets an operator (or a
 * regression check) run renewals on demand and inspect exactly what happened.
 */
export async function POST() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const result = await runAutoRenewal();
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error('Auto-renew run failed:', error);
    return NextResponse.json({ ok: false, error: '自动续费执行失败' }, { status: 500 });
  }
}

/** Read-only view of subscriptions currently opted into auto-renewal. */
export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const users = await prisma.user.findMany({
      where: { autoRenew: true, cancelledAt: null },
      select: { id: true, username: true, planId: true, balance: true, expireDate: true },
      orderBy: { expireDate: 'asc' },
    });
    return NextResponse.json({ ok: true, count: users.length, users });
  } catch (error) {
    console.error('Failed to list auto-renew subscriptions:', error);
    return NextResponse.json({ ok: false, error: '加载失败' }, { status: 500 });
  }
}
