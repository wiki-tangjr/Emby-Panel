import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

type SessionPayload = { id: number; role?: string };

/**
 * Toggle the caller's own auto-renew flag. Request/response follow upstream's
 * contract: body `{ auto_renew: boolean }`, envelope `{ ok, msg }`.
 */
export async function POST(request: Request) {
  const session = (await getSession()) as SessionPayload | null;
  // The seeded admin account has id 0, so never test `id` for truthiness.
  if (!session || session.id == null) {
    return NextResponse.json({ ok: false, msg: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as { auto_renew?: unknown };
    if (typeof body.auto_renew !== 'boolean') {
      return NextResponse.json({ ok: false, msg: '无效参数' }, { status: 400 });
    }

    const user = await prisma.user.update({
      where: { id: session.id },
      data: { autoRenew: body.auto_renew },
      select: { autoRenew: true },
    });

    return NextResponse.json({ ok: true, data: { auto_renew: user.autoRenew } });
  } catch (error) {
    console.error('Failed to update auto-renew:', error);
    return NextResponse.json({ ok: false, msg: '操作失败' }, { status: 500 });
  }
}
