import { getEpisodes, getMedia, listSeasons } from '@/lib/media/catalog';
import { decorateEpisodes } from '@/lib/media/state-overlay';

import { catalogUser, expired, notFound, ok, readPaging } from '../../../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/tv/:tvID/seasons/:seasonID/episodes?page=&page_size=50`
 *
 * The detail page mirrors upstream's descending episode grid by paging from the
 * end, so the season must belong to the series in the URL - a mismatched pair
 * is a business failure rather than an empty list.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ tvID: string; seasonID: string }> }
) {
  const user = await catalogUser();
  if (!user) return expired();

  const { tvID, seasonID } = await params;
  const id = decodeURIComponent(tvID);
  const season = decodeURIComponent(seasonID);
  const url = new URL(req.url);
  const { page, pageSize } = readPaging(url, 50, 200);

  try {
    // One pair of reads settles both the series and the season: the season list
    // is small, and it proves the season belongs to *this* series, which is what
    // turns a mismatched pair into upstream's "媒体不存在" instead of an empty grid.
    const [series, seasons] = await Promise.all([getMedia(id, 'tv'), listSeasons(id)]);
    if (!series || !seasons.some((entry) => entry.id === season)) return notFound();

    const result = await getEpisodes(id, season, page, pageSize);
    return ok({ ...result, items: decorateEpisodes(result.items, user.overlay) });
  } catch (error) {
    console.error('Episodes read failed:', error);
    return notFound();
  }
}
