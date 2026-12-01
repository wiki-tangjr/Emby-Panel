import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { normalizeSessionName, renameSession, revokeSession } from '@/lib/sessions';

type Params = { params: Promise<{ id: string }> };

async function requireUser() {
  const session = (await getSession()) as { id: number } | null;
  if (!session || session.id == null) return null;
  return session;
}

/**
 * Rename a credential, mirroring upstream `PATCH /users/me/devices/:id`
 * with body `{ name }`. Names are display-only, so no permission is touched.
 */
export async function PATCH(request: Request, { params }: Params) {
  const session = await requireUser();
  if (!session) return NextResponse.json({ error: '请先登录' }, { status: 401 });

  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as { name?: string; device_name?: string };
  const name = normalizeSessionName(body.name ?? body.device_name);
  if (!name) return NextResponse.json({ error: '请输入会话名称' }, { status: 400 });

  const updated = await renameSession(session.id, id, name);
  if (!updated) return NextResponse.json({ error: '会话不存在' }, { status: 404 });
  return NextResponse.json({ ok: true, data: updated });
}

/**
 * Revoke a credential, mirroring upstream `DELETE /users/me/devices/:id`.
 * The Session row is deleted, so the token stops validating on the next request.
 */
export async function DELETE(_request: Request, { params }: Params) {
  const session = await requireUser();
  if (!session) return NextResponse.json({ error: '请先登录' }, { status: 401 });

  const { id } = await params;
  const revoked = await revokeSession(session.id, id);
  if (!revoked) return NextResponse.json({ error: '会话不存在' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
