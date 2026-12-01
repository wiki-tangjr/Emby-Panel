import { NextResponse } from 'next/server';

import { isRequestType, requireUser, searchMedia } from '@/lib/media-requests';
import { parsePagination } from '@/lib/pagination';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });

/**
 * POST /api/media-requests/search
 * `{ keyword, request_type, page, page_size }` -> `{ ok, data: SearchResult[] }`.
 * Upstream ignores `page` here (the panel shows a single page of 12).
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth) return fail('未登录', 401);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('无效参数');
  }

  const requestType = body.request_type;
  if (!isRequestType(requestType)) return fail('无效参数');

  const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
  if (!keyword) return NextResponse.json({ ok: true, data: [] });
  if (keyword.length > 100) return fail('无效参数');

  const { pageSize } = parsePagination(body.page, body.page_size, {
    fallbackPageSize: 12,
    maxPageSize: 24,
  });
  const data = await searchMedia({
    keyword,
    requestType,
    userName: auth.user.username || '',
    limit: pageSize,
  });

  return NextResponse.json({ ok: true, data });
}
