import { getMediaStateBootstrap } from '@/lib/media-state';

import { expired, ok, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * One-shot hydrate for the media client store.
 *
 * Upstream reads favourites and playback state separately per page; ours folds
 * them into a single call so the shell can paint the library synchronously
 * after login without a request per card.
 */
export async function GET() {
  const user = await requireMediaUser();
  if (!user) return expired();
  try {
    return ok(await getMediaStateBootstrap(user.id));
  } catch (error) {
    console.error('Media state bootstrap failed:', error);
    return ok({ favorites: { movie: [], tv: [], person: [] }, states: [], hidden: [] });
  }
}
