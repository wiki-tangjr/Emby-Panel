import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';
import type { PagedPayload, UserRestrictionPayload } from '@/lib/media-requests-types';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });

/**
 * POST /api/admin/media-requests/user-restrictions/list
 * `{ page, page_size, user_name? }` -> `{ ok, data: PagedPayload<UserRestrictionPayload> }`.
 *
 * `user_id` is the identifier the write routes accept (`PUT|DELETE
 * /user-restrictions/:userID`), which resolves either a numeric id or a
 * username, so the list can expose both without breaking either caller.
 */
export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('无效参数');
  }

  const { page, pageSize } = parsePagination(body.page, body.page_size, {
    fallbackPageSize: 20,
  });
  const userName = typeof body.user_name === 'string' ? body.user_name.trim() : '';

  const where = { kind: 'user', ...(userName ? { userName: { contains: userName } } : {}) };

  const [total, rows] = await Promise.all([
    prisma.mediaRequestRestriction.count({ where }),
    prisma.mediaRequestRestriction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const ids = rows.map((row) => row.userName).filter((name): name is string => Boolean(name));
  const users = ids.length
    ? await prisma.user.findMany({ where: { username: { in: ids } }, select: { id: true, username: true } })
    : [];
  const idByName = new Map(users.map((user) => [user.username, String(user.id)]));

  const list: UserRestrictionPayload[] = rows.map((row) => ({
    user_id: idByName.get(row.userName ?? '') ?? row.userName ?? '',
    user_name: row.userName ?? '',
    reason: row.reason,
    expires_at: row.expiresAt ? row.expiresAt.toISOString() : null,
  }));

  const data: PagedPayload<UserRestrictionPayload> = { page, page_size: pageSize, total, list };
  return NextResponse.json({ ok: true, data });
}
