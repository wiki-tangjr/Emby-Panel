import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { listSpeedLines } from '@/lib/speed-test';

export const dynamic = 'force-dynamic';

/**
 * Testable lines for the /speed picker.
 *
 * Upstream answers this from its subscription's resolved domains. Ours come from
 * the same media-line configuration the stream shell reads, so the picker never
 * advertises an entry the player cannot use. Unlike the public endpoint this one
 * is session-scoped: an expired subscription simply sees no lines.
 */
export async function GET() {
  const session = await getSession();
  if (typeof session?.id !== 'number') {
    return NextResponse.json({ ok: false, msg: '登录已过期，请重新登录' }, { status: 401 });
  }

  try {
    const lines = await listSpeedLines();
    return NextResponse.json({ ok: true, data: { list: lines } });
  } catch (error) {
    console.error('Speed-test line list failed:', error);
    return NextResponse.json({ ok: false, msg: '线路列表加载失败' }, { status: 500 });
  }
}
