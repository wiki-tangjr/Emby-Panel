import { getPerson } from '@/lib/media/catalog';
import { listFavoriteIds } from '@/lib/media-state';

import { catalogUser, expired, notFound, ok } from '../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/library/persons/:personID`
 *
 * Upstream answers with the person's identity only - the filmography lives on
 * `/works` and is paged separately. `favorite` is resolved from the signed-in
 * account's own rows, which is what drives the heart button on the page header.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ personID: string }> }
) {
  const user = await catalogUser();
  if (!user) return expired();

  const { personID } = await params;
  const id = decodeURIComponent(personID);

  try {
    const person = await getPerson(id);
    if (!person) return notFound();
    const favorites = await listFavoriteIds(user.id, 'person');
    return ok({
      id: person.id,
      name: person.name,
      avatar_path: person.avatar_path,
      favorite: favorites.some((row) => row.itemId === person.id),
      // Our additions: the page renders the "共参与 N 部作品" lead from these.
      known_for: person.known_for,
      item_ids: person.item_ids,
    });
  } catch (error) {
    console.error('Person read failed:', error);
    return notFound();
  }
}
