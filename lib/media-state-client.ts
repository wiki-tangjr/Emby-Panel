/**
 * Browser side of the media user state.
 *
 * The library pages were ported from upstream reading their watch state and
 * favourites *synchronously* while rendering (upstream could, because its data
 * already arrived with the page). To keep every one of those call sites
 * untouched, this module keeps a mirror of the account's server rows in memory:
 * reads stay synchronous, writes apply optimistically and then POST to
 * `/api/stream/*`, and every mutation broadcasts the two events the pages
 * already listen to (`shiyu:playstate` / `shiyu:favorites`).
 *
 * `MediaServiceProvider` calls `hydrateMediaState()` once per session, so a
 * reload or a second device sees the same history the server holds - which is
 * the point of owning these rows ourselves: upstream does not retain customer
 * data for us.
 *
 * The mirror is bound to a user id. Session changes invalidate pending reads,
 * so an old account's response cannot repopulate a newly signed-in account.
 */

import { invalidateCatalog, resetCatalogSession, UNAUTHORIZED_EVENT } from './media/catalog-store';
import { isClearedId, tombstoneKeys } from './media/state-overlay';

/** Types that can be favourited (`person` carries no watch state). */
export type FavoriteType = 'movie' | 'tv' | 'person';
/** Types that can carry a playback position. */
export type PlaybackItemType = 'movie' | 'tv' | 'season' | 'episode';

export type PlaybackRow = {
  item_type: PlaybackItemType;
  item_id: string;
  media_id: string;
  season_id: string | null;
  position_ticks: number;
  progress_pct: number;
  duration_sec: number;
  played: boolean;
  hidden: boolean;
  updated_at: string;
};

export type MediaStateBootstrap = {
  favorites?: Partial<Record<FavoriteType, string[]>>;
  states?: PlaybackRow[];
  hidden?: string[];
  /** Tombstone keys from the server: cleared ids plus their subtree prefixes. */
  cleared?: string[];
};

/** Emby ticks (100 ns) per second - upstream's `position_ticks` unit. */
export const TICKS_PER_SECOND = 1e7;
export const TICKS_PER_MS = 1e4;

const FAVORITE_EVENT = 'shiyu:favorites';
const PLAY_STATE_EVENT = 'shiyu:playstate';

/**
 * Playback reports can outlive the document that created them (the final
 * `pagehide` upload uses `keepalive`).  A wall-clock based sequence keeps a
 * newly mounted player newer than a previous player after a reload, while the
 * in-process counter distinguishes reports emitted in the same millisecond.
 * It is sent as a decimal string because the value is larger than JS's safe
 * integer range.
 */
let playbackReportSequence = BigInt(Date.now()) * BigInt(1_000_000);

export function nextPlaybackReportSeq() {
  const clock = BigInt(Date.now()) * BigInt(1_000_000);
  playbackReportSequence = playbackReportSequence < clock ? clock : playbackReportSequence;
  playbackReportSequence += BigInt(1);
  return playbackReportSequence.toString();
}

/** Legacy unscoped tombstones are discarded; the server owns account history. */
const CLEARED_KEY = 'shiyu_media_play_state';

type Cache = {
  favorites: Record<FavoriteType, Set<string>>;
  states: Map<string, PlaybackRow>;
  hidden: Set<string>;
  cleared: Set<string>;
  /** Server rows have been read at least once for this session. */
  hydrated: boolean;
  /** No usable session: skip further hydrate attempts. */
  unavailable: boolean;
};

const emptyCache = (): Cache => ({
  favorites: { movie: new Set(), tv: new Set(), person: new Set() },
  states: new Map(),
  hidden: new Set(),
  cleared: new Set(),
  hydrated: false,
  unavailable: false,
});

let cache: Cache | null = null;
let inflight: Promise<void> | null = null;
let accountId: number | null = null;
let generation = 0;
let hydrationSequence = 0;

function isBrowser() {
  return typeof window !== 'undefined';
}

function store(): Cache {
  if (!cache) cache = emptyCache();
  return cache;
}

/** Broadcasts both events; pages bump their version and re-read the mirror. */
function emit(kind: 'favorites' | 'playstate' | 'both' = 'both') {
  if (!isBrowser()) return;
  if (kind !== 'playstate') window.dispatchEvent(new Event(FAVORITE_EVENT));
  if (kind !== 'favorites') window.dispatchEvent(new Event(PLAY_STATE_EVENT));
}

/* ------------------------------------------------------------------ */
/* Session identity                                                   */
/* ------------------------------------------------------------------ */

export function bindMediaStateAccount(userId: number | null) {
  if (accountId === userId) return;
  resetMediaState();
  accountId = userId;
}

/* ------------------------------------------------------------------ */
/* Hydration                                                          */
/* ------------------------------------------------------------------ */

function applyBootstrap(data: MediaStateBootstrap) {
  const next = store();
  next.favorites.movie = new Set(data.favorites?.movie ?? []);
  next.favorites.tv = new Set(data.favorites?.tv ?? []);
  next.favorites.person = new Set(data.favorites?.person ?? []);
  next.states = new Map();
  for (const row of data.states ?? []) {
    if (row?.item_id) next.states.set(row.item_id, row);
  }
  next.hidden = new Set(data.hidden ?? []);
  // An unscoped browser tombstone can belong to another account or have been
  // removed on a second device. Only the authenticated server rows are final.
  next.cleared = new Set(data.cleared ?? []);
  next.hydrated = true;
  next.unavailable = false;
}

/**
 * Reads the account's rows once. Safe to call from several components: a
 * second call joins the in-flight request instead of duplicating it.
 */
export async function hydrateMediaState(force = false): Promise<void> {
  if (!isBrowser()) return;
  if (!force && (inflight || store().hydrated)) return inflight ?? Promise.resolve();
  const requestGeneration = generation;
  const sequence = ++hydrationSequence;
  const currentRequest = () => requestGeneration === generation && sequence === hydrationSequence;

  const pending = (async () => {
    try {
      const response = await fetch('/api/stream/me/state', { cache: 'no-store' });
      if (!currentRequest()) return;
      if (response.status === 401) {
        expireMediaSession();
        return;
      }
      if (!response.ok) return;
      const body = (await response.json()) as { ok?: boolean; data?: MediaStateBootstrap };
      if (currentRequest() && body?.ok && body.data) applyBootstrap(body.data);
    } catch {
      /* offline or server restarting: keep whatever the mirror already had */
    } finally {
      if (currentRequest()) inflight = null;
    }
  })();

  inflight = pending;
  await pending;
  if (currentRequest()) emit();
}

/** Drops the mirror on logout so the next account never inherits rows. */
export function resetMediaState() {
  generation += 1;
  hydrationSequence += 1;
  accountId = null;
  cache = emptyCache();
  inflight = null;
  resetCatalogSession();
  if (isBrowser()) {
    try {
      window.localStorage.removeItem(CLEARED_KEY);
    } catch {
      /* ignore */
    }
  }
  emit();
}

function expireMediaSession() {
  resetMediaState();
  store().unavailable = true;
  if (isBrowser()) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
}

export function isMediaStateHydrated() {
  return store().hydrated;
}

/* ------------------------------------------------------------------ */
/* Synchronous reads (what the ported pages call)                      */
/* ------------------------------------------------------------------ */

export function favoriteIds(type?: FavoriteType): string[] {
  const current = store();
  if (!type) return [...current.favorites.movie, ...current.favorites.tv, ...current.favorites.person];
  return [...current.favorites[type]];
}

/**
 * Title favourites (movies + series) - upstream's favourites row mixes both
 * types, and the ported library pages read the union synchronously.
 */
export function titleFavoriteIds(): string[] {
  const current = store();
  return [...current.favorites.movie, ...current.favorites.tv];
}

export function isFavorite(type: FavoriteType, id: string): boolean {
  return store().favorites[type].has(id);
}

export function hiddenMediaIds(): string[] {
  return [...store().hidden];
}

export function playbackRow(itemId: string): PlaybackRow | undefined {
  return store().states.get(itemId);
}

export function playbackRows(): PlaybackRow[] {
  return [...store().states.values()];
}

/** Shares the server's matching rule, so a stored tombstone and a locally
 * written one cover exactly the same ids. */
export function isCleared(itemId: string): boolean {
  return isClearedId(store().cleared, itemId);
}

/** Rows belonging to one title, newest first (drives series-level summaries). */
export function rowsForMedia(mediaId: string): PlaybackRow[] {
  return playbackRows()
    .filter((row) => row.media_id === mediaId)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
}

/**
 * Does a mark on `itemId` cover `candidate`?
 *
 * Catalogue ids nest by convention: episodes are `tvID:seasonID-ep-NNN` and
 * seasons are `tvID-sNN`, so clearing a season takes its episodes and clearing
 * a series takes the whole subtree - the same cascade the server applies.
 */
function coversId(itemType: PlaybackItemType, itemId: string, candidate: string): boolean {
  if (candidate === itemId) return true;
  if (itemType === 'season') return candidate.includes(`:${itemId}-ep-`);
  if (itemType === 'tv') return candidate.startsWith(`${itemId}:`);
  return false;
}

/** Every stored row a cascade touches, so the mirror drops them all at once. */
function subtreeKeys(itemType: PlaybackItemType, itemId: string): string[] {
  const keys = [itemId];
  for (const row of store().states.values()) {
    if (coversId(itemType, itemId, row.item_id)) keys.push(row.item_id);
  }
  return keys;
}

/**
 * Tombstones hide stale catalogue payloads before the authoritative re-read
 * lands. They remain account-bound in memory; the server persists the clear.
 */
function addTombstone(current: Cache, itemType: PlaybackItemType, itemId: string) {
  for (const key of tombstoneKeys(itemType, itemId, owningMediaId(itemType, itemId))) {
    current.cleared.add(key);
  }
}

/**
 * Lifts the tombstones a re-mark has to win over.
 *
 * Three spellings can stand between the account and the state it just wrote:
 * the keys this target would have created itself (`S`, `tvID:S*`, `tvID:*`),
 * any stored key that covers `itemId`, and - for a series-level mark - every
 * season tombstone under it. The server runs the same sweep in
 * `dropTombstones`, which is what keeps both sides agreeing after a reload.
 */
/** Returns true when something was dropped, so callers can skip the write. */
function dropTombstone(current: Cache, itemType: PlaybackItemType, itemId: string): boolean {
  const own = tombstoneKeys(itemType, itemId, owningMediaId(itemType, itemId));
  let changed = false;
  for (const key of Array.from(current.cleared)) {
    const stale =
      own.includes(key) || isClearedId(new Set([key]), itemId) || (itemType === 'tv' && key.startsWith(`${itemId}:`));
    if (stale) {
      current.cleared.delete(key);
      changed = true;
    }
  }
  return changed;
}

/* ------------------------------------------------------------------ */
/* Writes: optimistic mirror first, then the server                    */
/* ------------------------------------------------------------------ */

async function send(url: string, init: RequestInit) {
  if (!isBrowser()) return false;
  const requestGeneration = generation;
  const keepalive = init.keepalive === true;

  // A final stopped/finished report can be emitted from an exit handler.  A
  // keepalive fetch normally survives navigation, but Chromium may still
  // cancel it when the navigation starts before the response is available.
  // `sendBeacon` queues the same-origin body in the browser's network process
  // and is specifically designed for this lifecycle boundary.  Only use it
  // for JSON bodies and fall back to fetch when the browser rejects the queue.
  if (keepalive && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' && typeof init.body === 'string') {
    try {
      const accepted = navigator.sendBeacon(
        url,
        new Blob([init.body], { type: 'application/json' }),
      );
      if (accepted) return true;
    } catch {
      // Older/private-mode browsers can expose sendBeacon but reject the body;
      // the keepalive fetch below remains the compatible fallback.
    }
  }

  try {
    const response = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      cache: 'no-store',
    });
    if (requestGeneration !== generation) return false;
    if (response.status === 401) {
      expireMediaSession();
      return false;
    }
    // A final playback upload must finish reading the response body before
    // its caller navigates away. HTTP 200 can still carry a business failure.
    const body = await response.json().catch(() => null) as { ok?: boolean } | null;
    return requestGeneration === generation && response.ok && body?.ok === true;
  } catch {
    return false;
  }
}

export async function setFavorite(type: FavoriteType, id: string, on: boolean) {
  const current = store();
  if (on) current.favorites[type].add(id);
  else current.favorites[type].delete(id);
  emit('favorites');
  // The catalogue payloads bake `user_state` in, so the reads that carry a
  // favourite heart must not be served from this page's cache.
  invalidateCatalog();

  if (current.unavailable) return on;
  const encoded = encodeURIComponent(id);
  const okWrite = on
    ? await send('/api/stream/me/favorites', {
        method: 'POST',
        body: JSON.stringify({ item_type: type, item_id: id }),
      })
    : await send(`/api/stream/me/favorites/${type}/${encoded}`, { method: 'DELETE' });

  if (!okWrite && current === cache) {
    // Roll back so the heart cannot claim something the server refused.
    if (on) current.favorites[type].delete(id);
    else current.favorites[type].add(id);
    emit('favorites');
  }
  return on && okWrite ? true : !on;
}

export async function setPlayed(itemType: PlaybackItemType, itemId: string, played: boolean) {
  const current = store();
  const mediaId = owningMediaId(itemType, itemId);
  if (played) {
    dropTombstone(current, itemType, itemId);
    current.states.set(itemId, {
      item_type: itemType,
      item_id: itemId,
      media_id: mediaId,
      season_id: itemType === 'season' ? itemId : null,
      position_ticks: 0,
      progress_pct: 100,
      duration_sec: 0,
      played: true,
      hidden: false,
      updated_at: new Date().toISOString(),
    });
  } else {
    // A cleared season drops its episodes and a cleared series drops its whole
    // subtree, matching the server's cascade. Tombstoning the subtree locally
    // keeps the seeded demo state from flashing back before the re-read lands.
    for (const key of subtreeKeys(itemType, itemId)) current.states.delete(key);
    addTombstone(current, itemType, itemId);
    current.hidden.delete(mediaId);
  }
  emit('playstate');

  if (current.unavailable) return;
  const encoded = encodeURIComponent(itemId);
  if (played) {
    await send('/api/stream/me/played', {
      method: 'POST',
      body: JSON.stringify({ item_type: itemType, item_id: itemId }),
    });
  } else {
    await send(`/api/stream/me/played/${itemType}/${encoded}`, { method: 'DELETE' });
  }
  // The server echoes authoritative rows; re-read so cascades (a whole season,
  // or a cleared series subtree) show up without a manual refresh.
  if (current === cache) {
    await hydrateMediaState(true);
    if (current === cache) invalidateCatalog();
  }
}

export async function hideResume(mediaId: string): Promise<string[]> {
  const current = store();
  current.hidden.add(mediaId);
  emit('favorites');
  invalidateCatalog();
  if (!current.unavailable) {
    await send('/api/stream/me/hidden', { method: 'POST', body: JSON.stringify({ media_id: mediaId }) });
  }
  return hiddenMediaIds();
}

export function clearHiddenResume() {
  store().hidden.clear();
  emit('favorites');
}

export type PlaybackReportKind = 'progress' | 'stopped' | 'finished';

/**
 * Owning title for a row: episodes are `tvID:seasonID-ep-NNN`, seasons are
 * `tvID-sNN`, and a movie/series is its own title. Mirrors the server-side
 * `resolveMediaTarget` so both sides agree on `media_id`.
 */
export function owningMediaId(itemType: PlaybackItemType, itemId: string) {
  if (itemType === 'episode') return itemId.split(':')[0] ?? itemId;
  if (itemType === 'season') return itemId.replace(/-s\d+$/, '');
  return itemId;
}

export type PlaybackReport = {
  item_type: PlaybackItemType;
  item_id: string;
  asset_id?: string | null;
  /** Catalogue position in Emby ticks (100 ns). */
  position_ticks: number;
  /** Monotonic sequence for this playback instance's wire report. */
  report_seq?: string;
  /**
   * Catalogue duration in seconds, used only to mirror `progress_pct` locally
   * (the server resolves the real duration from its own catalogue).
   */
  duration_sec?: number;
};

/**
 * Records one playback report and mirrors the row locally.
 *
 * Mirroring matters for `progress`: the player reports every few seconds, and
 * the home row behind it should move without a refetch. `keepalive` lets a
 * `pagehide` report outlive the document, which is how upstream's final
 * position survives a tab close.
 */
export async function reportPlayback(
  kind: PlaybackReportKind,
  report: PlaybackReport,
  options?: { keepalive?: boolean; accountId?: number | null }
) {
  // A player can send its final report during an account-change unmount. That
  // report belongs to its original owner, not to the new account's cookie.
  if (options?.accountId !== undefined && options.accountId !== accountId) return;
  const reportSeq = report.report_seq ?? nextPlaybackReportSeq();
  const current = store();
  const row = current.states.get(report.item_id);
  const durationSec = row?.duration_sec || report.duration_sec || 0;
  const ticks = Math.max(0, Math.trunc(report.position_ticks));
  const finished = kind === 'finished';
  const mediaId = row?.media_id ?? owningMediaId(report.item_type, report.item_id);
  // Watching a cleared title (or one of its episodes) lifts the tombstone, so
  // the position just reported is not masked by the clear that preceded it.
  // The heartbeat fires every few seconds, hence the change check.
  dropTombstone(current, report.item_type, report.item_id);
  current.states.set(report.item_id, {
    item_type: report.item_type,
    item_id: report.item_id,
    media_id: mediaId,
    season_id: row?.season_id ?? (report.item_type === 'season' ? report.item_id : null),
    position_ticks: ticks,
    progress_pct: finished
      ? 100
      : durationSec > 0
        ? Math.max(0, Math.min(100, Math.round((ticks / TICKS_PER_SECOND / durationSec) * 100)))
        : row?.progress_pct ?? 0,
    duration_sec: durationSec,
    played: finished ? true : (row?.played ?? false),
    hidden: false,
    updated_at: new Date().toISOString(),
  });
  // Watching something again after removing it from the row brings it back.
  if (mediaId) current.hidden.delete(mediaId);
  // The heartbeat is silent on purpose: broadcasting every few seconds would
  // repaint the whole shell behind the player. A position that matters for the
  // rows (pause, exit, finish) still notifies.
  if (kind !== 'progress') emit('playstate');

  if (current.unavailable) return;
  // The wire payload is upstream's exact shape; `duration_sec` is mirror-only.
  await send(`/api/stream/playback/${kind}`, {
    method: 'POST',
    body: JSON.stringify({
      item_type: report.item_type,
      item_id: report.item_id,
      asset_id: report.asset_id ?? null,
      position_ticks: ticks,
      report_seq: reportSeq,
    }),
    keepalive: options?.keepalive,
  });
}
