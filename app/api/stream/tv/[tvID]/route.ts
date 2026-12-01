import { getMedia } from '@/lib/media/catalog';
import { decorateWithState } from '@/lib/media/state-overlay';

import { catalogUser, expired, notFound, ok } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/tv/:tvID` - upstream's `oe(id)`, series variant.
 *
 * `total_seasons` rides along because the detail header's "共 N 季" line reads
 * it before the season list has arrived.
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
    const item = await getMedia(id, 'tv');
    if (!item) return notFound();
    return ok(decorateWithState(item, user.overlay));
  } catch (error) {
    console.error('Series read failed:', error);
    return notFound();
  }
}
