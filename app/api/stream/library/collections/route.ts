import { listCollections } from '@/lib/media/catalog';

import { catalogUnavailable, expired, ok, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/library/collections` -> `{ items }`.
 *
 * Upstream ships every shelf in one response and lets the page filter by
 * `media_type` itself (its `de()` just sorts by `ord`), so the list is returned
 * whole and pre-sorted; the optional `?media_type=` filter is accepted for the
 * library pages that only want one kind.
 */
export async function GET(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const url = new URL(req.url);
  const rawType = url.searchParams.get('media_type');
  const mediaType = rawType === 'movie' || rawType === 'tv' ? rawType : undefined;

  try {
    const items = await listCollections(mediaType);
    return ok({ items });
  } catch (error) {
    console.error('Collections read failed:', error);
    return catalogUnavailable();
  }
}
