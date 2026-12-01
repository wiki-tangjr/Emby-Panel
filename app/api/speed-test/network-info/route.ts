import { NextResponse } from 'next/server';
import { headers } from 'next/headers';

import { getSession } from '@/lib/auth';
import { clientIp, normalizeIp } from '@/lib/sessions';
import { describeNetwork } from '@/lib/speed-test';

export const dynamic = 'force-dynamic';

/**
 * `clientIp` covers `x-forwarded-for` / `x-real-ip`; the other headers here are
 * what Cloudflare and a few other edges send instead. Tried in order so a
 * deployment behind any of them reports the visitor's address rather than `--`.
 */
function requestIp(req: Request): string | null {
  const store = req.headers;
  const direct = clientIp({ headers: store });
  if (direct) return direct;

  for (const header of ['cf-connecting-ip', 'x-client-ip', 'true-client-ip', 'x-forwarded']) {
    const raw = store.get(header)?.trim();
    if (raw) return normalizeIp(raw.split(',')[0]?.trim() || raw);
  }
  return null;
}

/**
 * Address, region and ISP for the network-info card.
 *
 * The IP is read off the request, so the value the card shows is the one this
 * line was actually reached through - that is the whole point of the proxy-rule
 * hint beside it. Region and ISP stay null until a GeoIP source is wired up;
 * the card renders `--` rather than a guessed city.
 */
export async function GET(req: Request) {
  const session = await getSession();
  if (typeof session?.id !== 'number') {
    return NextResponse.json({ ok: false, msg: '登录已过期，请重新登录' }, { status: 401 });
  }

  try {
    const info = describeNetwork(requestIp(req));
    return NextResponse.json({ ok: true, data: info });
  } catch (error) {
    console.error('Speed-test network info failed:', error);
    return NextResponse.json({ ok: false, msg: '线路网络信息获取失败' }, { status: 500 });
  }
}
