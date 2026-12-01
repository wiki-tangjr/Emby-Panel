import { getPerson, listPersonWorks } from '@/lib/media/catalog';
import { decorateItems } from '@/lib/media/state-overlay';

import { catalogUser, expired, notFound, ok, readPaging, readSort } from '../../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/library/persons/:personID/works?page=&page_size=&sort_by=&sort_order=`
 *
 * Upstream's `ne(id, 60, page, sortBy, order)` drives an infinite query, so the
 * envelope carries `page * page_size < total` information implicitly: the client
 * keeps asking for the next page while the slice is non-empty.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ personID: string }> }
) {
  const user = await catalogUser();
  if (!user) return expired();

  const { personID } = await params;
  const id = decodeURIComponent(personID);
  const url = new URL(req.url);
  const { page, pageSize } = readPaging(url, 60, 200);
  const { sortBy, sortOrder } = readSort(url);

  try {
    if (!(await getPerson(id))) return notFound();
    const result = await listPersonWorks(id, { page, pageSize, sortBy, sortOrder });
    return ok({ ...result, items: decorateItems(result.items, user.overlay) });
  } catch (error) {
    console.error('Person works read failed:', error);
    return notFound();
  }
}
