import { isMediaItemType, markPlayed } from '@/lib/media-state';

import { expired, fail, ok, readJson, requireMediaUser } from '../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/stream/me/played { item_type, item_id }`
 *
 * Marking a season watched cascades to its episodes server side, which is what
 * the detail page's season toggle has always meant to do.
 */
export async function POST(req: Request) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const body = await readJson(req);
  const itemType = body.item_type;
  if (!isMediaItemType(itemType)) return fail({ ok: false, status: 400, msg: '无效参数' });
  const itemId = typeof body.item_id === 'string' ? body.item_id : '';
  if (!itemId) return fail({ ok: false, status: 400, msg: '无效参数' });

  try {
    const result = await markPlayed(user.id, itemType, itemId);
    return result.ok ? ok(result.data) : fail(result);
  } catch (error) {
    console.error('Mark played failed:', error);
    return fail({ ok: false, status: 400, msg: '标记失败' });
  }
}
