import { NextResponse } from 'next/server';

import { requireContentAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { readJsonBody } from '@/lib/request-json';

export const dynamic = 'force-dynamic';

/** Recent per-target Telegram release delivery audit. */
export async function GET(request: Request) {
  if (!(await requireContentAdminActor())) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const url = new URL(request.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 50)));
  const status = url.searchParams.get('status')?.trim();
  const rows = await prisma.telegramBroadcastDelivery.findMany({
    where: status ? { status } : undefined,
    orderBy: { createdAt: 'desc' },
    take: Number.isFinite(limit) ? limit : 50,
    select: {
      id: true,
      releaseKey: true,
      targetKey: true,
      chatId: true,
      threadId: true,
      targetLabel: true,
      title: true,
      text: true,
      photoUrl: true,
      status: true,
      attempts: true,
      nextAttemptAt: true,
      lastError: true,
      sentAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return NextResponse.json({ deliveries: rows });
}

/** Re-queue failed deliveries after an operator fixes the target or Bot rights. */
export async function POST(request: Request) {
  if (!(await requireContentAdminActor())) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body as Record<string, unknown>;
  const ids = Array.isArray(body.ids) ? body.ids.map((value) => String(value).trim()).filter(Boolean).slice(0, 100) : [];
  const releaseKeys = Array.isArray(body.releaseKeys) ? body.releaseKeys.map((value) => String(value).trim()).filter(Boolean).slice(0, 100) : [];
  if (!ids.length && !releaseKeys.length) return NextResponse.json({ error: '请提供 ids 或 releaseKeys' }, { status: 400 });
  const where = ids.length ? { id: { in: ids }, status: 'failed' } : { releaseKey: { in: releaseKeys }, status: 'failed' };
  const result = await prisma.telegramBroadcastDelivery.updateMany({
    where,
    data: { status: 'pending', attempts: 0, nextAttemptAt: null, lockedUntil: null, lastError: null },
  });
  return NextResponse.json({ success: true, requeued: result.count });
}
