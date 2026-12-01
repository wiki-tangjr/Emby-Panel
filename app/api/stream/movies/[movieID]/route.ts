import { getMedia } from '@/lib/media/catalog';
import { decorateWithState } from '@/lib/media/state-overlay';

import { catalogUser, expired, notFound, ok } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/movies/:movieID`
 *
 * The full detail payload: credits, genres, artwork and the signed-in member's
 * `user_state` baked in, exactly like upstream's `ie(id)`. An id that is not a
 * movie (including a series id) is a business failure, so pasting a wrong link
 * shows the page's "找不到" state instead of another title's data.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ movieID: string }> }
) {
  const user = await catalogUser();
  if (!user) return expired();

  const { movieID } = await params;
  const id = decodeURIComponent(movieID);

  try {
    const item = await getMedia(id, 'movie');
    if (!item) return notFound();
    return ok(decorateWithState(item, user.overlay));
  } catch (error) {
    console.error('Movie read failed:', error);
    return notFound();
  }
}
