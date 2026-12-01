import { getMedia, getTvPlaybackState } from '@/lib/media/catalog';
import { decorateWithState } from '@/lib/media/state-overlay';

import { catalogUser, expired, notFound, ok } from '../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/tv/:tvID/playback-state` -> `{ resume, next_up }`.
 *
 * Upstream's `ue(id)` drives the hero pill and the play button: `resume` is the
 * first partly watched episode, `next_up` the first untouched one. Both are
 * picked *after* the account's own rows are layered over the seeded state, so a
 * member who finished episode three resumes on four.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ tvID: string }> }
) {
  const user = await catalogUser();
  if (!user) return expired();

  const { tvID } = await params;
  const id = decodeURIComponent(tvID);

  try {
    if (!(await getMedia(id, 'tv'))) return notFound();
    const state = await getTvPlaybackState(id, (episode) =>
      decorateWithState(episode, user.overlay)
    );
    return ok(state);
  } catch (error) {
    console.error('Series playback state read failed:', error);
    return notFound();
  }
}
