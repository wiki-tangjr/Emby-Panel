import { reportPlayback, type PlaybackReportInput } from '@/lib/media-state';

import { expired, fail, ok, readJson, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/stream/playback/progress { item_type, item_id, asset_id, position_ticks, report_seq }`
 *
 * Throttled heartbeat while a title plays. `position_ticks` is Emby's 100 ns
 * unit (`ms * 1e4`), stored verbatim so the player can resume from the exact
 * frame the account left off on. `report_seq` is a decimal monotonic client
 * sequence; an older in-flight heartbeat is acknowledged but ignored.
 */
export async function POST(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const body = (await readJson(req)) as PlaybackReportInput;
  try {
    const result = await reportPlayback(user.id, 'progress', body);
    return result.ok ? ok(result.data) : fail(result);
  } catch (error) {
    console.error('Playback progress report failed:', error);
    return fail({ ok: false, status: 400, msg: '进度上报失败' });
  }
}
