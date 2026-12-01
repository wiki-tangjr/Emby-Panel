import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { isRequestStatus } from '@/lib/media-requests';
import { prisma } from '@/lib/prisma';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });

/**
 * POST /api/admin/media-requests/items/[id]/status
 * `{ status, reason, auto_complete? }` -> `{ ok: true }`.
 *
 * Upstream sends `auto_complete: false` from the "入库后保留当前状态" switch so
 * that ingesting the media later does not silently close this request. The item
 * update and its handling record are written in one transaction so the timeline
 * can never disagree with the status.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { id } = await params;
  const itemId = String(id || '').trim();
  if (!itemId) return fail('无效参数');

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('无效参数');
  }

  const status = body.status;
  if (!isRequestStatus(status)) return fail('无效参数');

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return fail('请填写具体说明');
  if (reason.length > 2000) return fail('具体说明不能超过 2000 字');

  const item = await prisma.mediaRequestItem.findUnique({ where: { id: itemId } });
  if (!item) return fail('请求项不存在');

  const autoComplete = body.auto_complete === false ? false : item.autoComplete;

  await prisma.$transaction([
    prisma.mediaRequestItem.update({
      where: { id: itemId },
      data: { status, autoComplete },
    }),
    prisma.mediaRequestHandlingRecord.create({
      data: {
        id: randomUUID(),
        itemId,
        actorName: auth.actor.username || 'admin',
        toStatus: status,
        reason,
      },
    }),
  ]);

  return NextResponse.json({ ok: true });
}
