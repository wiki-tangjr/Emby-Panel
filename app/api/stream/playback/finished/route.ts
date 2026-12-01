import { reportPlayback, type PlaybackReportInput } from '@/lib/media-state';

import { expired, fail, ok, readJson, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/stream/playback/finished` - same payload as progress, including
 * the monotonic `report_seq` used to preserve a newer finished state.
 *
 * Marks the title watched and pins the position at the end, which is what drops
 * it from "继续观看" and advances "下一集" on the next read.
 */
export async function POST(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const body = (await readJson(req)) as PlaybackReportInput;
  try {
    const result = await reportPlayback(user.id, 'finished', body);
    return result.ok ? ok(result.data) : fail(result);
  } catch (error) {
    console.error('Playback finished report failed:', error);
    return fail({ ok: false, status: 400, msg: '进度上报失败' });
  }
}
