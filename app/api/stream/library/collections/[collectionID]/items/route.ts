import { listCollectionItems, listCollections } from '@/lib/media/catalog';
import { decorateItems } from '@/lib/media/state-overlay';

import { catalogUnavailable, catalogUser, expired, notFound, ok, readPaging, readSort } from '../../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/library/collections/:collectionID/items`
 *
 * `{ collection, page, page_size, total, items }` - upstream's shelf page. The
 * home rows ask for 18 titles sorted by release date, the library and
 * collection pages for 60 with whatever the sort controls say, so both paging
 * and `?sort_by=&sort_order=` are honoured here and the shelf's own counts come
 * from the catalogue rather than the page slice.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ collectionID: string }> }
) {
  const user = await catalogUser();
  if (!user) return expired();

  const { collectionID } = await params;
  const id = decodeURIComponent(collectionID);
  const url = new URL(req.url);
  const { page, pageSize } = readPaging(url, 18, 200);
  const { sortBy, sortOrder } = readSort(url);

  try {
    const collection = (await listCollections()).find((entry) => entry.id === id);
    if (!collection) return notFound();

    const result = await listCollectionItems({
      collectionId: id,
      mediaType: collection.media_type,
      page,
      pageSize,
      sortBy,
      sortOrder,
    });
    return ok({
      collection,
      page: result.page,
      page_size: result.page_size,
      total: result.total,
      items: decorateItems(result.items, user.overlay),
    });
  } catch (error) {
    console.error('Collection items read failed:', error);
    return catalogUnavailable();
  }
}
