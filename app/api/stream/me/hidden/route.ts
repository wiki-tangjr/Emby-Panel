import { hidePlayback } from '@/lib/media-state';

import { expired, fail, ok, readJson, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/stream/me/hidden { media_id }`
 *
 * Our own extension, not an upstream endpoint: the "remove from 继续观看"
 * button has to survive a re-login, and since upstream does not retain customer
 * data for us the flag belongs in our database alongside the rest.
 */
export async function POST(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const body = await readJson(req);
  const mediaId = typeof body.media_id === 'string' ? body.media_id : '';
  if (!mediaId) return fail({ ok: false, status: 400, msg: '无效参数' });

  try {
    const result = await hidePlayback(user.id, mediaId);
    return result.ok ? ok(result.data) : fail(result);
  } catch (error) {
    console.error('Hide playback failed:', error);
    return fail({ ok: false, status: 400, msg: '操作失败' });
  }
}
