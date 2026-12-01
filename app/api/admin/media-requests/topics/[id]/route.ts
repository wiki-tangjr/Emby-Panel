import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });

/**
 * DELETE /api/admin/media-requests/topics/[id]
 * Deletes the whole topic: every request item under it and their handling
 * records go with it (schema cascades on `topicId`).
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id } = await params;
  const topicId = String(id || '').trim();
  if (!topicId) return fail('无效参数');

  const topic = await prisma.mediaRequestTopic.findUnique({ where: { id: topicId } });
  if (!topic) return fail('媒体议题不存在');

  await prisma.mediaRequestTopic.delete({ where: { id: topicId } });
  return NextResponse.json({ ok: true });
}
