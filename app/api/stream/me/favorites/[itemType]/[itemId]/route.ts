import { isFavoriteItemType, removeFavorite } from '@/lib/media-state';

import { expired, fail, ok, requireMediaUser } from '../../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `DELETE /api/stream/me/favorites/:itemType/:itemId` - upstream's remove call.
 *
 * Removing something that was never favourited still answers `ok`, because the
 * client toggles optimistically and a stale un-favourite must not surface an
 * error toast.
 */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ itemType: string; itemId: string }> }
) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const { itemType: rawType, itemId } = await params;
  if (!isFavoriteItemType(rawType)) return fail({ ok: false, status: 400, msg: '无效参数' });

  try {
    const result = await removeFavorite(user.id, rawType, decodeURIComponent(itemId));
    return result.ok ? ok(result.data) : fail(result);
  } catch (error) {
    console.error('Favourite remove failed:', error);
    return fail({ ok: false, status: 400, msg: '取消收藏失败' });
  }
}
