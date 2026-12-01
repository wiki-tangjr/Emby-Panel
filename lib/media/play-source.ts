/**
 * Pure helpers shared by the pre-play source dialog and the player route.
 *
 * Upstream hands the whole selection to `/stream/play` inside an encoded
 * session token. This panel keeps the same catalogue-backed playback path but
 * carries only the selected ids in the URL, so both sides must agree on how a
 * route line, a version and its subtitles are resolved.
 */

import { getDolbyVisionInfo } from '@/components/media-service/player-codec';
import type { MediaAssets, MediaVideoAsset } from './assets';

export type PlaySourceLine = {
  id: string;
  name: string;
  description?: string;
  enabled?: boolean;
};

/**
 * Add the opaque route id to a same-origin proxy capability.
 *
 * The source asset payload is already projected to `/api/media/proxy`; the
 * provider origin is resolved again by the server. Keeping this helper
 * origin-free prevents a stale/forged public config value from becoming a
 * browser-visible media URL.
 */
export function resolvePlaybackUrl(
  path: string | undefined | null,
  lineId?: string | null,
) {
  const value = String(path ?? '').trim();
  if (!value) return '';

  // Signed proxy capabilities stay same-origin. The selected line is carried
  // as an opaque id and resolved again by the server; its domain never enters
  // the browser URL or media request.
  if (value.startsWith('/api/media/proxy?')) {
    const selected = String(lineId ?? '').trim();
    if (!selected) return value;
    const separator = value.includes('?') ? '&' : '?';
    return `${value}${separator}line=${encodeURIComponent(selected)}`;
  }

  // Demo assets are same-origin relative paths. Absolute provider values are
  // intentionally not made playable in the browser; real assets are minted as
  // proxy capabilities by `assets-server.ts`.
  if (value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')) return value;
  return '';
}

/** A subtitle is never consumed from a provider URL or an arbitrary site path. */
export function resolveSubtitlePlaybackUrl(path: string | undefined | null, lineId?: string | null) {
  const value = String(path ?? '').trim();
  if (!value || /[\\\u0000-\u001f\u007f]/.test(value)) return '';
  if (!value.startsWith('/api/media/proxy?') && !value.startsWith('/assets/')) return '';
  try {
    const url = new URL(value, 'https://player.invalid');
    if (url.origin !== 'https://player.invalid' || url.hash) return '';
    if (url.pathname === '/api/media/proxy') {
      if (!url.searchParams.get('token')) return '';
    } else if (!url.pathname.startsWith('/assets/') || url.pathname === '/assets/') {
      return '';
    }
    return resolvePlaybackUrl(value, lineId);
  } catch {
    return '';
  }
}

/**
 * Upstream's Dolby Vision detector is best-effort. The catalogue stores the
 * profile as free text, so only reject an explicit Profile 5/7 marker.
 */
export function dolbyVisionProfile(
  video: Pick<MediaVideoAsset, 'profile' | 'video_range' | 'dolby_vision' | 'dv_profile' | 'dv_bl_signal_compatibility_id' | 'bl_signal_compatibility_id' | 'dv_el_present_flag' | 'el_present_flag'>
) {
  return getDolbyVisionInfo(video).profile ?? null;
}

export function dolbyVisionLabel(
  video: Pick<MediaVideoAsset, 'profile' | 'video_range' | 'dolby_vision' | 'dv_profile' | 'dv_bl_signal_compatibility_id' | 'bl_signal_compatibility_id' | 'dv_el_present_flag' | 'el_present_flag'>
) {
  return getDolbyVisionInfo(video).label ?? null;
}

export function isPlayableVideo(video: MediaVideoAsset) {
  return Boolean(video.play_path) && getDolbyVisionInfo(video).playable;
}

/** Pick the requested version, else upstream's first web-playable version. */
export function selectPlayableVideo(
  assets: MediaAssets | null | undefined,
  assetId?: string | null
) {
  const videos = assets?.videos ?? [];
  if (assetId) {
    const requested = videos.find((video) => video.asset_id === assetId);
    if (requested && isPlayableVideo(requested)) return requested;
  }
  return videos.find(isPlayableVideo) ?? videos.find((video) => video.play_path) ?? null;
}

export function versionName(video: MediaVideoAsset | null | undefined, fallback = '') {
  return video?.display_name || video?.name || video?.asset_id || fallback;
}

export function versionTags(video: MediaVideoAsset) {
  return [video.resolution, video.video_range, video.encoding]
    .map((tag) => String(tag ?? '').trim())
    .filter(Boolean)
    .map((tag) => tag.toUpperCase());
}
