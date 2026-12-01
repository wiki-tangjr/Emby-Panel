import { NextResponse } from 'next/server';

import { ADMIN_FORBIDDEN, requireAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

/**
 * Audit trail behind the emergency panel, so an operator can answer
 * 「谁改了什么、为什么」 without leaving the user drawer.
 *
 * `GET /api/admin/security-events?userId=&page=&pageSize=`
 */
export async function GET(request: Request) {
  const admin = await requireAdminActor();
  if (!admin) return ADMIN_FORBIDDEN;

  const { searchParams } = new URL(request.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 20 },
  );

  const where: Record<string, unknown> = {};
  const userIdRaw = searchParams.get('userId');
  if (userIdRaw !== null && userIdRaw !== '') {
    const userId = Number(userIdRaw);
    if (!Number.isInteger(userId) || userId <= 0) {
      return NextResponse.json({ ok: false, error: '无效参数', msg: '无效参数' }, { status: 400 });
    }
    where.userId = userId;
  }

  const [total, rows] = await Promise.all([
    prisma.securityEvent.count({ where }),
    prisma.securityEvent.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  // The actor's name is resolved here rather than by a relation so a deleted
  // operator still shows up as an id instead of vanishing from the trail.
  const actorIds = [...new Set(rows.map((row) => row.actorId).filter((id): id is number => id != null))];
  const actors = actorIds.length
    ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, username: true } })
    : [];
  const actorNames = new Map(actors.map((actor) => [actor.id, actor.username]));

  return NextResponse.json({
    ok: true,
    data: {
      page,
      page_size: pageSize,
      total,
      list: rows.map((row) => ({
        id: row.id,
        user_id: row.userId,
        actor_id: row.actorId,
        actor_name: row.actorId != null ? actorNames.get(row.actorId) ?? String(row.actorId) : null,
        actor_kind: row.actorKind,
        action: row.action,
        reason: row.reason,
        detail: row.detail,
        ip: row.ip,
        status: row.status,
        created_at: row.createdAt.toISOString(),
      })),
    },
  });
}

export const dynamic = 'force-dynamic';
