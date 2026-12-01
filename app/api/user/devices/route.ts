import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { listSessions, pruneExpiredSessions } from '@/lib/sessions';

/**
 * The signed-in user's live credentials, mirroring upstream `GET /users/me/devices`.
 *
 * Rows are returned newest-activity-first so the security page can render the
 * list without sorting, and the row backing the caller's own cookie is flagged
 * `is_current` so revoking it can prompt a re-login instead of silently failing.
 */
export async function GET() {
  const session = (await getSession()) as { id: number; jti?: string } | null;
  if (!session || session.id == null) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  try {
    await pruneExpiredSessions();
    const devices = await listSessions(session.id, session.jti ?? null);
    return NextResponse.json({ ok: true, data: devices });
  } catch (error) {
    console.error('Device list failed:', error);
    return NextResponse.json({ error: '设备加载失败' }, { status: 500 });
  }
}
