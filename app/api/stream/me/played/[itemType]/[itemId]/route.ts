import { clearPlayed, isMediaItemType } from '@/lib/media-state';

import { expired, fail, ok, requireMediaUser } from '../../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * `DELETE /api/stream/me/played/:itemType/:itemId`
 *
 * Clears history for one title, one season (with its episodes) or one episode.
 * A cleared row also un-hides the entry, so it can come back if watched again.
 */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ itemType: string; itemId: string }> }
) {
  const user = await requireMediaUser();
  if (!user) return expired();

  const { itemType: rawType, itemId } = await params;
  if (!isMediaItemType(rawType)) return fail({ ok: false, status: 400, msg: '无效参数' });

  try {
    const result = await clearPlayed(user.id, rawType, decodeURIComponent(itemId));
    return result.ok ? ok(result.data) : fail(result);
  } catch (error) {
    console.error('Clear played failed:', error);
    return fail({ ok: false, status: 400, msg: '清除失败' });
  }
}
