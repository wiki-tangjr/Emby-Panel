import { reportPlayback, type PlaybackReportInput } from '@/lib/media-state';

import { expired, fail, ok, readJson, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/stream/playback/stopped` - same payload as progress, including
 * the monotonic `report_seq` used to ignore delayed older reports.
 *
 * Fired on pause/exit, including through `pagehide` where the browser may only
 * keep the request alive long enough to land the write.
 */
export async function POST(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const body = (await readJson(req)) as PlaybackReportInput;
  try {
    const result = await reportPlayback(user.id, 'stopped', body);
    return result.ok ? ok(result.data) : fail(result);
  } catch (error) {
    console.error('Playback stopped report failed:', error);
    return fail({ ok: false, status: 400, msg: '进度上报失败' });
  }
}
