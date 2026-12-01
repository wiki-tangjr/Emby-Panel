import { NextResponse } from 'next/server';

import { buildTopicPayload, isRequestStatus, isRequestType, requireUser, TERMINAL_STATUSES, type RequestStatus } from '@/lib/media-requests';
import { parsePagination } from '@/lib/pagination';
import { prisma } from '@/lib/prisma';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });

/**
 * POST /api/media-requests/topics/list
 * `{ page, page_size, keyword?, request_type?, status?, sort_direction }`
 * -> `{ ok, data: { page, page_size, total, list: TopicPayload[] } }`.
 *
 * A topic matches `status` when any of its items is in that status, and
 * matches `request_type` when any item is of that type -- both mirror
 * upstream's plaza filters.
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

  // Filter by item attributes first, then page over the resulting topics.
  const topicIds = requestType || status
    ? (await prisma.mediaRequestItem.findMany({
        where: {
          ...(requestType ? { requestType } : {}),
          ...(status ? { status } : {}),
        },
        select: { topicId: true },
        distinct: ['topicId'],
      })).map((item) => item.topicId)
    : null;

  if (topicIds && !topicIds.length) {
    return NextResponse.json({ ok: true, data: { page, page_size: pageSize, total: 0, list: [] } });
  }

  const where = {
    ...(topicIds ? { id: { in: topicIds } } : {}),
    ...(keyword ? { title: { contains: keyword } } : {}),
  };

  const [total, topics] = await Promise.all([
    prisma.mediaRequestTopic.count({ where }),
    prisma.mediaRequestTopic.findMany({
      where,
      orderBy: { createdAt: direction },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { items: { select: { id: true, requestType: true, status: true, content: true, userName: true, autoComplete: true, createdAt: true } } },
    }),
  ]);

  // Topics keep their newest item first, exactly like the detail payload.
  const list = topics.map((topic) =>
    buildTopicPayload(
      topic,
      [...topic.items]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((item) => ({ ...item, records: [] })),
    ),
  );

  return NextResponse.json({ ok: true, data: { page, page_size: pageSize, total, list } });
}
