import { demoAssets } from '@/lib/media/assets';
import { readMediaAssets } from '@/lib/media/assets-server';
import { getEpisode } from '@/lib/media/catalog';
import { hasMediaAccess } from '@/lib/media/access';
import { prisma } from '@/lib/prisma';

import { catalogUser, expired, mediaAccessDenied, notFound, ok } from '../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/episodes/:episodeID/assets` -> `{ videos, subtitles }`.
 *
 * Real versions are read from `MediaAsset`; `media_id` is the episode id, which
 * is what the playback report pairs with `item_type: "episode"`. Unconfigured
 * episodes keep the bundled preview.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ episodeID: string }> }
) {
  const user = await catalogUser();
  if (!user) return expired();

  const entitlement = await prisma.user.findUnique({
    where: { id: user.id },
    select: { role: true, trafficLimit: true, expireDate: true },
  });
  if (!entitlement || !hasMediaAccess(entitlement)) return mediaAccessDenied();

  const { episodeID } = await params;
  const id = decodeURIComponent(episodeID);

  try {
    const episode = await getEpisode(id);
    if (!episode) return notFound();
    const assets = await readMediaAssets({ episodeId: episode.id, userId: user.id });
    return ok(
      assets ?? demoAssets(episode.id, `${episode.title} - 720p - WEB-DL.mp4`, episode.duration)
    );
  } catch (error) {
    console.error('Episode assets read failed:', error);
    return notFound();
  }
}
