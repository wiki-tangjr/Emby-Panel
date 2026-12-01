import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parseServerDateTime } from '@/lib/media-requests';
import { prisma } from '@/lib/prisma';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });
const MAX_REASON = 200;

/**
 * PUT|DELETE /api/admin/media-requests/title-blocks
 * Body `{ media_type, tmdb_id, title?, original_title?, reason, expires_at? }`.
 * Blocks only 求片 for that TMDB id; omitting `expires_at` makes it permanent.
 * Both verbs key on `(media_type, tmdb_id)` so delete needs the same body.
 */
export async function PUT(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('无效参数');
  }

  const mediaType = body.media_type === 'tv' ? 'tv' : 'movie';
  const tmdbId = typeof body.tmdb_id === 'string' ? body.tmdb_id.trim() : '';
  if (!tmdbId) return fail('请填写 TMDB ID');

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return fail('请填写限制原因');
  if (reason.length > MAX_REASON) return fail(`限制原因不能超过 ${MAX_REASON} 字`);

  const expiresAt = parseServerDateTime(body.expires_at);
  if (body.expires_at !== undefined && body.expires_at !== null && !expiresAt) {
    return fail('无效参数');
  }
  if (expiresAt && expiresAt.getTime() <= Date.now()) return fail('到期时间必须晚于当前时间');

  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) || null : null;
  const originalTitle =
    typeof body.original_title === 'string' ? body.original_title.trim().slice(0, 160) || null : null;

  await prisma.mediaRequestRestriction.deleteMany({ where: { kind: 'title', tmdbId } });

  const record = await prisma.mediaRequestRestriction.create({
    data: {
      kind: 'title',
      tmdbId,
      mediaType,
      title,
      originalTitle,
      reason,
      expiresAt,
      createdBy: auth.actor.id,
    },
    select: { id: true, expiresAt: true },
  });

  return NextResponse.json({
    ok: true,
    data: {
      id: record.id,
      media_type: mediaType,
      tmdb_id: tmdbId,
      title,
      original_title: originalTitle,
      reason,
      expires_at: record.expiresAt ? record.expiresAt.toISOString() : null,
    },
  });
}

export async function DELETE(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('无效参数');
  }

  const tmdbId = typeof body.tmdb_id === 'string' ? body.tmdb_id.trim() : '';
  if (!tmdbId) return fail('无效参数');

  const deleted = await prisma.mediaRequestRestriction.deleteMany({
    where: { kind: 'title', tmdbId },
  });
  if (!deleted.count) return fail('限制记录不存在');

  return NextResponse.json({ ok: true });
}
