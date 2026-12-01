import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });

/**
 * DELETE /api/admin/media-requests/items/[id]
 * Hard delete: the request item, its handling records (cascade) and the topic
 * are removed when the item was the topic's last one, so empty topics never
 * linger in the plaza.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id } = await params;
  const itemId = String(id || '').trim();
  if (!itemId) return fail('无效参数');

  const item = await prisma.mediaRequestItem.findUnique({ where: { id: itemId } });
  if (!item) return fail('请求项不存在');

  await prisma.mediaRequestItem.delete({ where: { id: itemId } });

  const remaining = await prisma.mediaRequestItem.count({ where: { topicId: item.topicId } });
  if (!remaining) {
    await prisma.mediaRequestTopic.delete({ where: { id: item.topicId } }).catch(() => undefined);
  }

  return NextResponse.json({ ok: true });
}
