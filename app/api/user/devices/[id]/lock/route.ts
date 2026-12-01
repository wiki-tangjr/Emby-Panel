import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { setSessionLocked } from '@/lib/sessions';

type Params = { params: Promise<{ id: string }> };

/**
 * Lock or unlock a session, mirroring upstream `PATCH /users/me/devices/:id/lock`
 * with body `{ locked }`. Locked sessions are never evicted by a new login.
 */
export async function PATCH(request: Request, { params }: Params) {
  const session = (await getSession()) as { id: number } | null;
  if (!session || session.id == null) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as { locked?: unknown };
  if (typeof body.locked !== 'boolean') {
    return NextResponse.json({ error: '无效参数' }, { status: 400 });
  }

  const updated = await setSessionLocked(session.id, id, body.locked);
  if (!updated) return NextResponse.json({ error: '会话不存在' }, { status: 404 });
  return NextResponse.json({ ok: true, data: updated });
}
