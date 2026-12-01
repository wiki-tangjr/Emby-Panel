/**
 * Server-side mirror of MediaServiceProvider's playback gate. Keeping this in
 * one helper prevents a hidden API path (asset URLs or the media proxy) from
 * bypassing the same entitlement check the visible stream shell uses.
 */
export type MediaAccessUser = {
  role: string;
  trafficLimit: number | null;
  expireDate: Date | string | null;
};

export function hasMediaAccess(user: MediaAccessUser, now = Date.now()) {
  if (user.role === 'agent') return true;
  const expiry = user.expireDate ? new Date(user.expireDate).getTime() : Number.NaN;
  return Number.isFinite(expiry) && expiry > now && Number(user.trafficLimit || 0) > 0;
}

export const MEDIA_ACCESS_DENIED_MESSAGE = '当前账号暂无流媒体权限';
