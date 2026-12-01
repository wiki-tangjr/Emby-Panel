import { NextResponse } from 'next/server';

import {
  isRequestStatus,
  isRequestType,
  requireUser,
  toMediaPayload,
} from '@/lib/media-requests';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });

/**
 * POST /api/media-requests/mine/list
 * Same filter body as `/topics/list`, but the result is a flat list of the
 * caller's own request items, each carrying its topic id and media payload so
 * the "个人请求" page can render rows without a second request.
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

  const { page, pageSize } = parsePagination(body.page, body.page_size, {
    fallbackPageSize: 20,
    maxPageSize: 50,
  });
  const keyword = typeof body.keyword === 'string' ? body.keyword.trim() : '';
  const requestType = isRequestType(body.request_type) ? body.request_type : null;
  const status = isRequestStatus(body.status) ? body.status : null;
  const direction = body.sort_direction === 'asc' ? 'asc' : 'desc';

  const where = {
    userId: auth.user.id,
    ...(requestType ? { requestType } : {}),
    ...(status ? { status } : {}),
    ...(keyword ? { topic: { title: { contains: keyword } } } : {}),
  };

  const [total, items] = await Promise.all([
    prisma.mediaRequestItem.count({ where }),
    prisma.mediaRequestItem.findMany({
      where,
      orderBy: { createdAt: direction },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { topic: true },
    }),
  ]);

  // Upstream renders flat item rows: media metadata + the item's own fields,
  // plus `topic_id` so clicking a row opens the shared topic drawer.
  const list = items.map((item) => ({
    id: item.id,
    topic_id: item.topicId,
    media: toMediaPayload(item.topic),
    request_type: item.requestType,
    status: item.status,
    content: item.content,
    created_at: item.createdAt.toISOString(),
  }));

  return NextResponse.json({ ok: true, data: { page, page_size: pageSize, total, list } });
}
