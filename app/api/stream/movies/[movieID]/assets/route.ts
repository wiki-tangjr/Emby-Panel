import { demoAssetName, demoAssets } from '@/lib/media/assets';
import { readMediaAssets } from '@/lib/media/assets-server';
import { getMedia } from '@/lib/media/catalog';
import { hasMediaAccess } from '@/lib/media/access';
import { prisma } from '@/lib/prisma';

import { catalogUser, expired, mediaAccessDenied, notFound, ok } from '../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/movies/:movieID/assets` -> `{ videos, subtitles }`.
 *
 * Real versions are read from `MediaAsset`; rows that have not been configured
 * yet keep the bundled preview so the catalogue never dead-ends.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ movieID: string }> }
) {
  const user = await catalogUser();
  if (!user) return expired();

  const entitlement = await prisma.user.findUnique({
    where: { id: user.id },
    select: { role: true, trafficLimit: true, expireDate: true },
  });
  if (!entitlement || !hasMediaAccess(entitlement)) return mediaAccessDenied();

  const { movieID } = await params;
  const id = decodeURIComponent(movieID);

  try {
    const item = await getMedia(id, 'movie');
    if (!item) return notFound();
    const assets = await readMediaAssets({ itemId: item.id, userId: user.id });
    return ok(assets ?? demoAssets(item.id, demoAssetName(item.title, item.release_year), item.duration));
  } catch (error) {
    console.error('Movie assets read failed:', error);
    return notFound();
  }
}
