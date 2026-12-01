import { searchItemPage } from '@/lib/media/catalog';
import { decorateItems } from '@/lib/media/state-overlay';

import { catalogUser, expired, ok, readPaging } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/library/search?q=&page=1&page_size=12`
 *
 * Upstream's `se(keyword, limit)` pages the results, and its search hook only
 * fires once the keyword is non-blank; a blank `q` still answers with the
 * catalogue order so the "猜你想看" state has something to show.
 */
export async function GET(req: Request) {
  const user = await catalogUser();
  if (!user) return expired();

  const url = new URL(req.url);
  const query = url.searchParams.get('q') ?? '';
  const { page, pageSize } = readPaging(url, 12, 200);

  try {
    const result = await searchItemPage(query, page, pageSize);
    return ok({ ...result, items: decorateItems(result.items, user.overlay) });
  } catch (error) {
    console.error('Search read failed:', error);
    return ok({ page, page_size: pageSize, total: 0, items: [] });
  }
}
