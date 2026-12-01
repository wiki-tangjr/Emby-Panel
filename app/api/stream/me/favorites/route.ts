import { addFavorite, isFavoriteItemType, listFavoriteIds, stateOverlay } from '@/lib/media-state';
import { listItemsByIds, listPeopleByIds } from '@/lib/media/catalog';
import { decorateItems } from '@/lib/media/state-overlay';

import { expired, fail, ok, readJson, readPaging, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET|POST /api/stream/me/favorites`
 *
 * Path-for-path the upstream contract, including its payload: `?type=movie|tv|
 * person&page=&page_size=` returns *whole objects*, not id rows, because the
 * favourites page renders them straight into `MovieCard` and the person card
 * (`data.pages.flatMap(t => t.items)` upstream). `POST { item_type, item_id }`
 * adds one.
 *
 * Order is newest-favourite-first (`created_at desc`), which is what the store
 * already reads, and titles carry the account's `user_state` exactly like the
 * library payloads do.
 */
export async function GET(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const url = new URL(req.url);
  const typeParam = url.searchParams.get('type');
  const itemType = typeParam ? (isFavoriteItemType(typeParam) ? typeParam : null) : null;
  // An unrecognised `type` is upstream's empty page rather than an error.
  if (typeParam && !itemType) return ok({ page: 1, page_size: 20, total: 0, items: [] });

  const { page, pageSize } = readPaging(url, 20, 100);
  try {
    const rows = await listFavoriteIds(user.id, itemType);
    const total = rows.length;
    const start = (page - 1) * pageSize;
    const slice = rows.slice(start, start + pageSize);

    const titleIds = slice.filter((row) => row.itemType !== 'person').map((row) => row.itemId);
    const personIds = slice.filter((row) => row.itemType === 'person').map((row) => row.itemId);
    const [overlay, titles, people] = await Promise.all([
      stateOverlay(user.id),
      listItemsByIds(titleIds),
      listPeopleByIds(personIds),
    ]);

    const byId = new Map<string, unknown>();
    for (const item of decorateItems(titles, overlay)) byId.set(item.id, item);
    for (const person of people) byId.set(person.id, person);
    const items = slice
      .map((row) => byId.get(row.itemId))
      .filter((entry): entry is NonNullable<typeof entry> => entry != null);

    return ok({
      page,
      page_size: pageSize,
      total,
      items,
    });
  } catch (error) {
    console.error('Favourites read failed:', error);
    return ok({ page, page_size: pageSize, total: 0, items: [] });
  }
}

export async function POST(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const body = await readJson(req);
  const itemType = body.item_type;
  if (!isFavoriteItemType(itemType)) return fail({ ok: false, status: 400, msg: '无效参数' });
  const itemId = typeof body.item_id === 'string' ? body.item_id : '';
  if (!itemId) return fail({ ok: false, status: 400, msg: '无效参数' });

  try {
    const result = await addFavorite(user.id, itemType, itemId);
    return result.ok ? ok(result.data) : fail(result);
  } catch (error) {
    console.error('Favourite add failed:', error);
    return fail({ ok: false, status: 400, msg: '收藏失败' });
  }
}
