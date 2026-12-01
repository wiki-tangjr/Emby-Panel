import { EMPTY_FEED, listPlaybackFeed } from '@/lib/media/feed';

import { expired, ok, readPaging, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/me/playback-states?page_size=12`
 *
 * Upstream answers with two grouped arrays rather than a flat row list:
 * `{ resume: [...], next_up: [...] }`, each entry `{ media_id, title, resume,
 * next_up }`, which is exactly what the home page's two 16:9 rows consume. The
 * default page size stays 12 because the carousel never asks for the whole
 * history.
 */
export async function GET(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const url = new URL(req.url);
  const { pageSize } = readPaging(url, 12, 200);
  try {
    return ok(await listPlaybackFeed(user.id, pageSize));
  } catch (error) {
    console.error('Playback states read failed:', error);
    return ok(EMPTY_FEED);
  }
}
