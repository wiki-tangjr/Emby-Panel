import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { recordSpeedReport, type SpeedReportInput } from '@/lib/speed-test';

export const dynamic = 'force-dynamic';

/**
 * Stores the finished test.
 *
 * The token is consumed on write, so a replay lands on upstream's 「测速上报已失效」
 * instead of double-billing the transfer. Reported throughput is kept for
 * auditing; the billed byte count comes from the server's own tally.
 */
export async function POST(req: Request) {
  const session = await getSession();
  if (typeof session?.id !== 'number') {
    return NextResponse.json({ ok: false, msg: '登录已过期，请重新登录' }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as SpeedReportInput;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ ok: false, msg: '测速上报失败' }, { status: 400 });
  }

  try {
    const result = await recordSpeedReport(body, session.id);
    if (!result.ok) {
      const msg = result.status === 401 ? '登录已过期，请重新登录' : '测速上报已失效';
      return NextResponse.json({ ok: false, msg }, { status: result.status });
    }
    return NextResponse.json({ ok: true, data: {} });
  } catch (error) {
    console.error('Speed-test report failed:', error);
    return NextResponse.json({ ok: false, msg: '测速上报失败' }, { status: 500 });
  }
}
