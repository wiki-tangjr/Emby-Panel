import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';

import {
  findActiveRestriction,
  findOrCreateTopic,
  isRequestType,
  loadTopicPayload,
  requireUser,
  hasActiveSubscription,
  resolveMedia,
  TERMINAL_STATUSES,
} from '@/lib/media-requests';
import { prisma } from '@/lib/prisma';

const MAX_CONTENT = 2000;

function envelope(data: unknown) {
  return NextResponse.json({ ok: true, data });
}

function fail(msg: string, status = 200) {
  return NextResponse.json({ ok: false, msg }, { status });
}

/**
 * Backwards-compatible summary of the caller's own requests. The topic-based
 * list endpoints (`/topics/list`, `/mine/list`) are what the UI uses; this GET
 * exists so monitoring and old clients keep working.
 */
export async function GET() {
  const auth = await requireUser();
  if (!auth) return fail('未登录', 401);

  const items = await prisma.mediaRequestItem.findMany({
    where: { userId: auth.user.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      id: true,
      requestType: true,
      status: true,
      content: true,
      createdAt: true,
      topic: { select: { id: true, title: true, mediaType: true, tmdbId: true, posterPath: true } },
    },
  });

  return envelope({
    items: items.map((item) => ({
      id: item.id,
      request_type: item.requestType,
      status: item.status,
      content: item.content,
      created_at: item.createdAt.toISOString(),
      topic_id: item.topic.id,
      media: {
        title: item.topic.title,
        media_type: item.topic.mediaType,
        tmdb_id: item.topic.tmdbId,
        poster_path: item.topic.posterPath,
      },
    })),
    total: items.length,
  });
}

/** Create a request item under its media topic. */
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

  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!content) return fail('请填写具体说明');
  if (content.length > MAX_CONTENT) return fail(`具体说明不能超过 ${MAX_CONTENT} 字`);

  if (!(await hasActiveSubscription(auth.user.id))) {
    return fail('订阅已过期，请先续订套餐');
  }

  const userBlock = await findActiveRestriction('user', auth.user.username || '');
  if (userBlock) {
    return fail(userBlock.reason || '你已被限制提交请求');
  }

  const media = await resolveMedia({
    media_type: String(body.media_type || 'movie'),
    tmdb_id: String(body.tmdb_id || ''),
    title: body.title,
    original_title: body.original_title,
    year: body.year,
    poster_path: body.poster_path,
  });
  if (!media) return fail('无效参数');

  if (requestType === 'missing') {
    if (media.libraryMediaId) return fail('库内已有该资源，请直接搜索观看');
    const titleBlock = await findActiveRestriction('title', media.tmdbId);
    if (titleBlock) return fail(titleBlock.reason || '该影片暂不接受求片');
  } else if (!media.libraryMediaId) {
    return fail('媒体库暂无该内容，请使用求片');
  }

  const topic = await findOrCreateTopic(media);

  const duplicate = await prisma.mediaRequestItem.findFirst({
    where: {
      topicId: topic.id,
      userId: auth.user.id,
      requestType,
      status: { notIn: TERMINAL_STATUSES },
    },
    select: { id: true },
  });
  if (duplicate) return fail('已有未完成的同类请求，请先查看处理进度');

  const item = await prisma.mediaRequestItem.create({
    data: {
      id: randomUUID(),
      topicId: topic.id,
      userId: auth.user.id,
      userName: auth.user.username || `user-${auth.user.id}`,
      requestType,
      content,
      status: 'pending',
    },
    select: { id: true, createdAt: true },
  });

  const payload = await loadTopicPayload(topic.id);
  return envelope({ topic_id: topic.id, item_id: item.id, topic: payload });
}
