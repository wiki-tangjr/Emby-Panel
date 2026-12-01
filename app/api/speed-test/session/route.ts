import { NextResponse } from 'next/server';
import { headers } from 'next/headers';

import { getSession } from '@/lib/auth';
import { clientIp } from '@/lib/sessions';
import {
  checkSpeedAccess,
  LOCAL_LINE_ID,
  listSpeedLines,
  mintSpeedSession,
  SPEED_SIZES_MIB,
} from '@/lib/speed-test';

export const dynamic = 'force-dynamic';

/** Upstream caps the picker at 100 MiB; anything larger is rejected outright. */
const MAX_SIZE_MIB = 4096;

/**
 * Mints a one-shot test session.
 *
 * The subscription check happens here rather than on the download so an
 * unentitled caller never gets a stream opened against it, and the granted file
 * size is bound to the session row instead of being re-read from the query
 * string on every request.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (typeof session?.id !== 'number') {
    return NextResponse.json({ ok: false, msg: '登录已过期，请重新登录' }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    parent_domain_id?: unknown;
    line_id?: unknown;
    size_mib?: unknown;
  };

  const sizeMib = Number(body.size_mib);
  if (!Number.isFinite(sizeMib) || sizeMib < 1 || sizeMib > MAX_SIZE_MIB) {
    return NextResponse.json({ ok: false, msg: '测速会话创建失败' }, { status: 400 });
  }
  if (!SPEED_SIZES_MIB.includes(Math.round(sizeMib) as (typeof SPEED_SIZES_MIB)[number])) {
    return NextResponse.json({ ok: false, msg: '测速会话创建失败' }, { status: 400 });
  }

  const access = await checkSpeedAccess(session.id, sizeMib);
  if (!access.ok) {
    return NextResponse.json({ ok: false, msg: access.msg }, { status: access.status });
  }

  try {
    const store = await headers();
    const lineId = String(body.line_id ?? body.parent_domain_id ?? LOCAL_LINE_ID) || LOCAL_LINE_ID;
    const lines = await listSpeedLines();
    if (!lines.some((line) => line.id === lineId && line.enabled !== false)) {
      return NextResponse.json({ ok: false, msg: '测速会话创建失败' }, { status: 400 });
    }
    const minted = await mintSpeedSession({
      userId: session.id,
      lineId,
      sizeMib: Math.round(sizeMib),
      ip: clientIp({ headers: store }),
      userAgent: store.get('user-agent'),
    });
    return NextResponse.json({ ok: true, data: minted });
  } catch (error) {
    console.error('Speed-test session mint failed:', error);
    return NextResponse.json({ ok: false, msg: '测速会话创建失败' }, { status: 500 });
  }
}
