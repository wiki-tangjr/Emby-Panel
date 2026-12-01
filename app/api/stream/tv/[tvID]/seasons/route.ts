import { getMedia, listSeasons } from '@/lib/media/catalog';

import { catalogUser, expired, notFound, ok } from '../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/tv/:tvID/seasons` -> `{ items }`.
 *
 * Upstream returns the whole season list unsorted and sorts by `season_number`
 * in the browser (`ce()`); the catalogue already reads them in that order, so
 * the response is stable for either consumer.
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
    return ok({ items: await listSeasons(id) });
  } catch (error) {
    console.error('Seasons read failed:', error);
    return notFound();
  }
}
