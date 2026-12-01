import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';
import type { PagedPayload, TitleBlockPayload } from '@/lib/media-requests-types';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });

/**
 * POST /api/admin/media-requests/title-blocks/list
 * `{ page, page_size, tmdb_id? }` -> `{ ok, data: PagedPayload<TitleBlockPayload> }`.
 *
 * Upstream filters by an exact TMDB id (the field is numeric-only in its UI),
 * and rows key on `(media_type, tmdb_id)`.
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
  const tmdbId = typeof body.tmdb_id === 'number' ? String(body.tmdb_id)
    : typeof body.tmdb_id === 'string' ? body.tmdb_id.trim() : '';

  const where = { kind: 'title', ...(tmdbId ? { tmdbId } : {}) };

  const [total, rows] = await Promise.all([
    prisma.mediaRequestRestriction.count({ where }),
    prisma.mediaRequestRestriction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const list: TitleBlockPayload[] = rows.map((row) => ({
    media_type: row.mediaType === 'tv' ? 'tv' : 'movie',
    tmdb_id: row.tmdbId ?? '',
    title: row.title,
    original_title: row.originalTitle,
    reason: row.reason,
    expires_at: row.expiresAt ? row.expiresAt.toISOString() : null,
  }));

  const data: PagedPayload<TitleBlockPayload> = { page, page_size: pageSize, total, list };
  return NextResponse.json({ ok: true, data });
}
