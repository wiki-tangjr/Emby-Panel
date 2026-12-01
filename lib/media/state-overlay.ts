/**
 * Layering an account's watch state over catalogue payloads.
 *
 * Upstream's `/stream/library/*` responses already carry the signed-in
 * member's `user_state`, so a title the account half-watched arrives with its
 * real position instead of the library default. We keep the same contract, but
 * the two halves live in different places: the catalogue ships a *seeded* demo
 * state (`lib/media/catalog.ts`) and the account's own rows live in
 * `MediaPlaybackState`.
 *
 * This module is the only place that merges them, and it is deliberately free
 * of both Prisma and `window` so the server routes and the browser mirror can
 * share one implementation - the pages repaint identically whether the row came
 * back from the API or was just written optimistically.
 *
 * Rules, in precedence order:
 * 1. an explicit "清除记录" tombstone wipes the state (never watched);
 * 2. a stored row wins over the seeded value, with `played` pinning 100%;
 * 3. otherwise the seeded catalogue state shows through untouched.
 */

import type { MediaEpisode, MediaUserState } from './types';

/** Emby ticks (100 ns) per second - upstream's `position_ticks` unit. */
export const TICKS_PER_SECOND = 1e7;

/** One account row, reduced to what the overlay needs. */
export type OverlayRow = {
  item_id: string;
  played: boolean;
  position_ticks: number;
  progress_pct: number;
};

export type StateOverlay = {
  rows: Map<string, OverlayRow>;
  /**
   * Tombstone keys for ids the account explicitly cleared.
   *
   * A key is either one exact id or a subtree prefix ending in `*`, which is
   * the spelling both halves already agree on: the browser mirror
   * (`lib/media-state-client`) writes them optimistically and the server stores
   * them as `cleared` rows, so a cleared season or series keeps its whole
   * subtree unwatched after a reload instead of letting the catalogue's seeded
   * demo state show through again.
   */
  cleared: Set<string>;
};

/** An overlay that changes nothing - logged-out browsing and the access gate. */
export const EMPTY_OVERLAY: StateOverlay = { rows: new Map(), cleared: new Set() };

/**
 * The tombstone keys one clear writes.
 *
 * Exact id first, then the subtree prefix for the two types that have children:
 * a season covers `tvID:seasonID-ep-*`, a series covers `tvID:*`. Both halves
 * derive them here so the browser mirror and the stored rows never drift apart.
 *
 * `itemType` is a plain string on purpose: the callers hand it over either as
 * their own union or as a raw Prisma column, and the branch only ever reads it.
 */
export function tombstoneKeys(itemType: string, itemId: string, mediaId?: string | null): string[] {
  const keys = [itemId];
  if (itemType === 'season') {
    const owner = mediaId || itemId.replace(/-s\d+$/, '');
    keys.push(`${owner}:${itemId}*`);
  } else if (itemType === 'tv') {
    keys.push(`${itemId}:*`);
  }
  return keys;
}

/**
 * Does one tombstone key cover `id`?
 *
 * Catalogue ids nest by convention - seasons are `tvID-sNN` and episodes are
 * `tvID:seasonID-ep-NNN` - so a subtree key (`tvID:*`, `tvID:seasonID*`)
 * covers every descendant. Shared by the overlay below and the server, which
 * has to drop the right tombstones when a title is watched again.
 */
export function isClearedId(cleared: ReadonlySet<string>, id: string): boolean {
  if (cleared.has(id)) return true;
  for (const key of cleared) {
    if (key.endsWith('*') && id.startsWith(key.slice(0, -1))) return true;
  }
  return false;
}

export function overlayUserState(
  state: MediaUserState,
  id: string,
  durationSec: number,
  overlay: StateOverlay = EMPTY_OVERLAY
): MediaUserState {
  if (overlay.cleared.size && isClearedId(overlay.cleared, id)) {
    return { played: false, progress_pct: 0, position_ticks: 0 };
  }

  const row = overlay.rows.get(id);
  if (!row) return state;

  if (row.played) {
    return {
      played: true,
      progress_pct: 100,
      position_ticks: row.position_ticks || state.position_ticks || Math.round(durationSec * TICKS_PER_SECOND),
    };
  }

  const positionTicks = row.position_ticks || state.position_ticks;
  const pct =
    row.progress_pct ||
    (durationSec > 0 ? Math.round((positionTicks / TICKS_PER_SECOND / durationSec) * 100) : state.progress_pct);
  return { played: false, progress_pct: pct, position_ticks: positionTicks };
}

/**
 * Item (or episode) with the account's state layered on.
 *
 * Returns the same object reference when nothing changes, so callers can keep
 * using `===` to skip work and React can skip re-rendering untouched cards.
 */
export function decorateWithState<T extends { id: string; user_state: MediaUserState; duration?: number }>(
  item: T,
  overlay: StateOverlay = EMPTY_OVERLAY
): T {
  const state = overlayUserState(item.user_state, item.id, item.duration ?? 0, overlay);
  return state === item.user_state ? item : { ...item, user_state: state };
}

export function decorateEpisodes(episodes: MediaEpisode[], overlay: StateOverlay = EMPTY_OVERLAY): MediaEpisode[] {
  if (!overlay.rows.size && !overlay.cleared.size) return episodes;
  return episodes.map((episode) => decorateWithState(episode, overlay));
}

export function decorateItems<T extends { id: string; user_state: MediaUserState; duration?: number }>(
  items: T[],
  overlay: StateOverlay = EMPTY_OVERLAY
): T[] {
  if (!overlay.rows.size && !overlay.cleared.size) return items;
  return items.map((item) => decorateWithState(item, overlay));
}
