import { NextResponse } from 'next/server';

import { loadTopicPayload, requireUser } from '@/lib/media-requests';

/**
 * GET /api/media-requests/topics/[topicID] -> full topic payload with items and
 * their handling records. Signed-in users only (the plaza is not public).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ topicID: string }> },
) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ ok: false, msg: '未登录' }, { status: 401 });

  const { topicID } = await params;
  const id = String(topicID || '').trim();
  if (!id) return NextResponse.json({ ok: false, msg: '无效参数' });

  const payload = await loadTopicPayload(id, { includeItems: true });
  if (!payload) return NextResponse.json({ ok: false, msg: '媒体议题不存在' });

  return NextResponse.json({ ok: true, data: payload });
}
