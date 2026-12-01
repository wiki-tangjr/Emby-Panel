import { listHotPage } from '@/lib/media/catalog';
import { decorateItems } from '@/lib/media/state-overlay';

import { catalogUnavailable, catalogUser, expired, ok, readPaging } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/stream/library/hot?page=1&page_size=20`
 *
 * Upstream's `te(e=12)` always sends `page: 1` and lets `page_size` carry the
 * request: the home hero takes the first five of a 20-title read, and /stream/hot
 * asks for 100. Ranking is the catalogue's `hot` score, descending.
 */
export async function GET(req: Request) {
  const user = await catalogUser();
  if (!user) return expired();

  const url = new URL(req.url);
  const { page, pageSize } = readPaging(url, 12, 200);

  try {
    const result = await listHotPage(page, pageSize);
    return ok({ ...result, items: decorateItems(result.items, user.overlay) });
  } catch (error) {
    console.error('Hot list read failed:', error);
    return catalogUnavailable();
  }
}
