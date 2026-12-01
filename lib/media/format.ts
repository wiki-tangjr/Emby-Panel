/**
 * Upstream's formatting helpers, ported verbatim.
 *
 * Pure functions only, so both the server catalogue and the browser mirror can
 * import them without dragging in a data source.
 */

import type { MediaLibraryItem } from './types';
import { safeMediaHref } from '@/lib/safe-link';

export function formatRating(rating?: number | null) {
  return !rating || rating <= 0 ? '' : (rating / 10).toFixed(1);
}

/** Upstream `qe`: seconds -> "X 小时 Y 分", empty when unset. */
export function formatDuration(seconds?: number | null) {
  if (!seconds || seconds <= 0) return '';
  const total = Math.round(seconds / 60);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  if (minutes <= 0) return `${hours} 小时`;
  return `${hours} 小时 ${minutes} 分`;
}

/** Upstream `Re`: detail route for a library item. */
export function mediaHref(item: Pick<MediaLibraryItem, 'id' | 'type'>) {
  return item.type === 'tv' ? `/stream/tv/${item.id}` : `/stream/movies/${item.id}`;
}

/**
 * Upstream `Te` -> mediaImage(), with the white-label URL boundary applied.
 *
 * Catalogue artwork is user-visible just like a configured playback URL. A
 * provider export may therefore contain an old upstream/unsafe URL even when
 * the asset itself passed the ingest boundary. Keep local paths working, but
 * run every resulting URL through the same allow-list used by playback and
 * external links so an upstream hostname (or a non-http scheme) never reaches
 * an `<img src>` in a customer page.
 */
export function mediaImage(path?: string | null, base = '') {
  const value = path?.trim();
  if (!value) return '';
  const candidate = /^https?:\/\//i.test(value) || !base
    ? value
    : `${base.replace(/\/$/, '')}/${value.replace(/^\//, '')}`;
  // Historical snapshots sometimes stored a bare relative filename. Promote
  // it to a root-relative path before validation so existing local artwork does
  // not disappear while malformed/remote values are still rejected.
  const normalized = candidate.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(candidate) || candidate.startsWith('//')
    ? candidate
    : `/${candidate}`;
  return safeMediaHref(normalized) ?? '';
}

export function formatTicks(ticks?: number | null) {
  const total = Math.floor((ticks ?? 0) / 1e7);
  if (!Number.isFinite(total) || total < 0) return '0:00';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
}
