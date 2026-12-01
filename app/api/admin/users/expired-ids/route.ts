import { NextResponse } from 'next/server';

import { ADMIN_FORBIDDEN, ADMIN_UNAUTHORIZED, requireAdminActor } from '@/lib/admin-security';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

/**
 * Lightweight source for 后台 → 用户管理 → 「确认清空已到期用户」.
 *
 * The bulk-delete dialog used to call the full user list with
 * `pageSize=10000` and map the complete rows down to IDs in the browser. That
 * made every identity field leave the server for a delete preview and left the
 * pagination endpoint effectively unbounded. This route returns only the
 * primary keys of expired non-admin accounts, still under the super-admin
 * boundary used by the actual DELETE handler.
 */
export async function GET() {
  // Distinguish the two authorization failures without exposing whether a
  // session belongs to an administrator: no session -> 401, any non-super
  // session -> 403. The actual role check remains the shared super-admin guard.
  const session = await getSession();
  if (!session) return ADMIN_UNAUTHORIZED;

  const admin = await requireAdminActor();
  if (!admin) return ADMIN_FORBIDDEN;

  try {
    const users = await prisma.user.findMany({
      where: {
        expireDate: { lt: new Date() },
        role: { not: 'admin' },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    return NextResponse.json({ ok: true, ids: users.map((user) => user.id), count: users.length });
  } catch (error) {
    console.error('[AdminUsers] failed to list expired user ids:', error);
    return NextResponse.json({ ok: false, error: '获取过期用户列表失败' }, { status: 500 });
  }
}
