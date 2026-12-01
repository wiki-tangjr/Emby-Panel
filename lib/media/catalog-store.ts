/**
 * Browser-side reads of the catalogue.
 *
 * The library pages were ported from upstream reading their data through one
 * small module (`api-DcHtON_4.js` + `stream-D3fYFyT6.js`), where every call
 * unwraps the `{ ok, data }` envelope and throws the server's own `msg`. This
 * file is that module for our routes: same names, same page sizes, same sort
 * defaults, so a ported component only swaps its import path.
 *
 * Three rules matter here:
 *
 * 1. Business failures arrive on HTTP 200 as `{ ok: false, msg }` and are
 *    thrown as `Error(msg)`, so a page can toast the server's wording.
 * 2. A 401 means the session expired. Upstream clears its token and broadcasts
 *    `unauthorized`; we dispatch the same event (`shiyu:unauthorized`) and let
 *    `MediaServiceProvider` decide, so no page has to handle it.
 * 3. Reads are cached per URL for the lifetime of the page, because upstream's
 *    react-query layer keeps `staleTime` (1-5 s) and several components ask for
 *    the same key. A short TTL also keeps the catalogue cheap: it is read from
 *    SQLite on every request.
 *
 * Writes (favourites, played marks, playback reports, removals) live in
 * `lib/media-state-client.ts`, which owns the optimistic mirror and the two
 * events the pages listen to. This module deliberately holds no user state.
 */

import type { MediaAssets } from './assets';
import { defaultSortOrder } from './sort';
import type {
  EpisodePage,
  ItemPage,
  MediaCollection,
  MediaEpisode,
  MediaLibraryItem,
  MediaPerson,
  MediaPlaybackState,
  MediaType,
  SortKey,
  SortOrder,
} from './types';
import type { PlaybackFeed } from './feed-shape';

/** Upstream's stale window; long enough to merge a page's repeated reads. */
const CACHE_TTL_MS = 2000;

type CacheEntry = { at: number; promise: Promise<unknown> };
const cache = new Map<string, CacheEntry>();
let sessionGeneration = 0;

/** Account-bound payloads and in-flight reads must never survive a sign-in change. */
export function resetCatalogSession() {
  sessionGeneration += 1;
  cache.clear();
}

/**
 * A failed catalogue read.
 *
 * `status` separates the two failure kinds the API shares: `0` is upstream's
 * business failure answered on HTTP 200 (`{ ok: false, msg }`), anything else is
 * the transport status. Callers that want to retry another branch need that
 * difference - a 401 already broadcast `unauthorized` once and must not fire
 * the same event twice.
 */
export class CatalogError extends Error {
  readonly status: number;

  constructor(msg: string, status = 0) {
    super(msg);
    this.name = 'CatalogError';
    this.status = status;
  }
}

/** Dispatched so the shell can react to a dead session exactly once. */
export const UNAUTHORIZED_EVENT = 'shiyu:unauthorized';

type Envelope<T> = { ok?: boolean; data?: T; msg?: string };

async function request<T>(path: string, init?: RequestInit): Promise<Envelope<T>> {
  const generation = sessionGeneration;
  const response = await fetch(`/api/stream${path}`, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
  });

  if (generation !== sessionGeneration) throw new CatalogError('会话已变化，请重新加载');

  if (response.status === 401) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    throw new CatalogError('登录已过期，请重新登录', 401);
  }

  const body = (await response.json().catch(() => null)) as Envelope<T> | null;
  if (generation !== sessionGeneration) throw new CatalogError('会话已变化，请重新加载');
  if (!body) throw new CatalogError(response.ok ? '请求失败' : `请求失败 (${response.status})`);
  return body;
}

/** Upstream's `l()`: unwrap `data`, or throw the server's `msg`. */
async function read<T>(path: string): Promise<T> {
  const body = await request<T>(path);
  if (!body.ok) throw new CatalogError(body.msg || '请求失败');
  return body.data as T;
}

/** Same as `read`, but memoised per URL for the lifetime of a page visit. */
function cached<T>(path: string): Promise<T> {
  const now = Date.now();
  const hit = cache.get(path);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.promise as Promise<T>;

  const promise = read<T>(path).catch((error) => {
    // Never keep a rejection cached: a retry after a transient failure works.
    if (cache.get(path)?.promise === promise) cache.delete(path);
    throw error;
  });
  cache.set(path, { at: now, promise });
  return promise;
}

/**
 * Drops cached reads so a page re-fetches after a mutation.
 *
 * Without arguments it clears everything, which is what upstream's
 * `invalidateQueries({ queryKey: ['stream'] })` does after a favourite or a
 * played mark lands. A `prefix` narrows it to one title or shelf.
 */
export function invalidateCatalog(prefix?: string) {
  if (!prefix) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

function qs(params: Record<string, string | number | boolean | null | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '') continue;
    search.append(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** Upstream `w()`: only the title sort defaults to ascending. */
export function sortPair(sortBy: SortKey, sortOrder?: SortOrder | null) {
  return { sortBy, sortOrder: sortOrder ?? defaultSortOrder(sortBy) };
}

/* ------------------------------------------------------------------ */
/* Catalogue reads                                                     */
/* ------------------------------------------------------------------ */

/** Upstream `te(limit)`: the "热播" ranking, page 1. */
export function fetchHot(limit = 12, page = 1): Promise<ItemPage> {
  return cached<ItemPage>(`/library/hot${qs({ page, page_size: limit })}`);
}

/** Upstream `se(query, limit)`. */
export function fetchSearch(query: string, limit = 12, page = 1): Promise<ItemPage> {
  return cached<ItemPage>(`/library/search${qs({ q: query, page, page_size: limit })}`);
}

/** Upstream `de()`: every shelf, sorted by `ord`. */
export async function fetchCollections(mediaType?: MediaType): Promise<MediaCollection[]> {
  const data = await cached<{ items: MediaCollection[] }>(`/library/collections${qs({ media_type: mediaType })}`);
  return [...(data.items ?? [])].sort((a, b) => a.ord - b.ord);
}

/** Upstream `$(id, pageSize, page, sortBy)`: one shelf's items. */
export function fetchCollectionItems(
  collectionId: string,
  pageSize = 18,
  page = 1,
  sortBy: SortKey = 'release_date',
  sortOrder?: SortOrder | null
): Promise<ItemPage & { collection?: MediaCollection }> {
  const { sortBy: key, sortOrder: order } = sortPair(sortBy, sortOrder);
  return cached(`/library/collections/${encodeURIComponent(collectionId)}/items${qs({
    page,
    page_size: pageSize,
    sort_by: key,
    sort_order: order,
  })}`);
}

/**
 * Every page of one shelf, merged.
 *
 * The library and collection pages show up to `PAGE_SIZE * pages` titles and
 * their "加载更多" button only appends, while the route caps `page_size` at 200;
 * asking for the whole set in one shot would silently truncate it.
 */
export async function fetchCollectionItemsAll(
  collectionId: string,
  pageSize = 60,
  pages = 1,
  sortBy: SortKey = 'release_date',
  sortOrder?: SortOrder | null
): Promise<ItemPage> {
  const { sortBy: key, sortOrder: order } = sortPair(sortBy, sortOrder);
  const first = await fetchCollectionItems(collectionId, pageSize, 1, key, order);
  const items = [...first.items];
  const wanted = Math.min(pages, Math.ceil(first.total / pageSize));
  for (let page = 2; page <= wanted; page += 1) {
    const next = await fetchCollectionItems(collectionId, pageSize, page, key, order);
    items.push(...next.items);
  }
  return { page: 1, page_size: pageSize, total: first.total, items };
}

/** Upstream `ie(id)`. */
export function fetchMovie(id: string): Promise<MediaLibraryItem> {
  return cached<MediaLibraryItem>(`/movies/${encodeURIComponent(id)}`);
}

/** Upstream `oe(id)`. */
export function fetchTv(id: string): Promise<MediaLibraryItem> {
  return cached<MediaLibraryItem>(`/tv/${encodeURIComponent(id)}`);
}

/** Upstream `ie`/`oe` behind one name, matching the route the page is on. */
export function fetchMedia(id: string, type: MediaType): Promise<MediaLibraryItem> {
  return type === 'tv' ? fetchTv(id) : fetchMovie(id);
}

/**
 * `fetchMedia` for a caller that only has the id.
 *
 * The play route's `?media=` carries no type (upstream never needed one: its
 * session token resolved the title server-side), so both branches are tried.
 * A wrong-type read is a *business* failure, which makes the fallback cheap and
 * unambiguous - a dead session is re-thrown untouched rather than replayed.
 */
export async function fetchMediaAuto(id: string): Promise<MediaLibraryItem> {
  try {
    return await fetchTv(id);
  } catch (error) {
    if (!(error instanceof CatalogError) || error.status !== 0) throw error;
    return fetchMovie(id);
  }
}

/** Upstream `ue(id)`: the series' resume / next-up pointers. */
export function fetchTvPlaybackState(id: string): Promise<MediaPlaybackState> {
  return cached<MediaPlaybackState>(`/tv/${encodeURIComponent(id)}/playback-state`);
}

/** Upstream `ce(id)`: seasons, ordered by `season_number`. */
export async function fetchSeasons(tvId: string) {
  const data = await cached<{ items: import('./types').MediaSeason[] }>(
    `/tv/${encodeURIComponent(tvId)}/seasons`
  );
  return [...(data.items ?? [])].sort((a, b) => a.season_number - b.season_number);
}

/** Upstream `le(tvId, seasonId, page, 50)`. */
export function fetchEpisodes(
  tvId: string,
  seasonId: string,
  page = 1,
  pageSize = 50
): Promise<EpisodePage> {
  return cached<EpisodePage>(
    `/tv/${encodeURIComponent(tvId)}/seasons/${encodeURIComponent(seasonId)}/episodes${qs({
      page,
      page_size: pageSize,
    })}`
  );
}

/** Every episode of a series, season by season (the player's episode rail). */
export async function fetchAllEpisodes(tvId: string): Promise<MediaEpisode[]> {
  const seasons = await fetchSeasons(tvId);
  const pages = await Promise.all(seasons.map((season) => fetchEpisodes(tvId, season.id, 1, 200)));
  return pages.flatMap((page) => page.items);
}

/** Upstream `ae(id)`. */
export function fetchPerson(id: string): Promise<MediaPerson> {
  return cached<MediaPerson>(`/library/persons/${encodeURIComponent(id)}`);
}

/** Upstream `ne(id, 60, page, sortBy)`. */
export function fetchPersonWorks(
  id: string,
  pageSize = 60,
  page = 1,
  sortBy: SortKey = 'release_date',
  sortOrder?: SortOrder | null
): Promise<ItemPage> {
  const { sortBy: key, sortOrder: order } = sortPair(sortBy, sortOrder);
  return cached<ItemPage>(
    `/library/persons/${encodeURIComponent(id)}/works${qs({
      page,
      page_size: pageSize,
      sort_by: key,
      sort_order: order,
    })}`
  );
}

/** Every page of one person's filmography, merged (the page appends only). */
export async function fetchPersonWorksAll(
  id: string,
  pageSize = 60,
  pages = 1,
  sortBy: SortKey = 'release_date',
  sortOrder?: SortOrder | null
): Promise<ItemPage> {
  const { sortBy: key, sortOrder: order } = sortPair(sortBy, sortOrder);
  const first = await fetchPersonWorks(id, pageSize, 1, key, order);
  const items = [...first.items];
  const wanted = Math.min(pages, Math.ceil(first.total / pageSize));
  for (let page = 2; page <= wanted; page += 1) {
    const next = await fetchPersonWorks(id, pageSize, page, key, order);
    items.push(...next.items);
  }
  return { page: 1, page_size: pageSize, total: first.total, items };
}

/** Upstream `he(id)`. */
export function fetchMovieAssets(id: string): Promise<MediaAssets> {
  return cached<MediaAssets>(`/movies/${encodeURIComponent(id)}/assets`);
}

/** Upstream `me(id)`. */
export function fetchEpisodeAssets(id: string): Promise<MediaAssets> {
  return cached<MediaAssets>(`/episodes/${encodeURIComponent(id)}/assets`);
}

/* ------------------------------------------------------------------ */
/* Account reads                                                       */
/* ------------------------------------------------------------------ */

/** Upstream `re(12)`: the grouped continue-watching / next-episode feed. */
export function fetchPlaybackFeed(pageSize = 12): Promise<PlaybackFeed> {
  return cached<PlaybackFeed>(`/me/playback-states${qs({ page_size: pageSize })}`);
}

export type FavoriteItemType = 'movie' | 'tv' | 'person';

export type FavoritePage<T> = { page: number; page_size: number; total: number; items: T[] };

/**
 * Upstream `M(type, 60, page)`.
 *
 * Returns whole objects, so the favourites page can render them without a
 * second lookup: `movie`/`tv` pages carry `MediaLibraryItem`, the `person`
 * page carries `MediaPerson`.
 */
export async function fetchFavorites<T = MediaLibraryItem | MediaPerson>(
  type: FavoriteItemType,
  pageSize = 60,
  page = 1
): Promise<FavoritePage<T>> {
  const data = await cached<FavoritePage<T>>(`/me/favorites${qs({ type, page, page_size: pageSize })}`);
  return { ...data, items: data.items ?? [] };
}

/** Every page of one favourites tab, merged (the page shows them all). */
export async function fetchFavoritesAll<T = MediaLibraryItem | MediaPerson>(
  type: FavoriteItemType,
  pageSize = 60,
  maxPages = 20
): Promise<FavoritePage<T>> {
  const first = await fetchFavorites<T>(type, pageSize, 1);
  const items = [...first.items];
  const wanted = Math.min(maxPages, Math.ceil(first.total / pageSize));
  for (let page = 2; page <= wanted; page += 1) {
    const next = await fetchFavorites<T>(type, pageSize, page);
    items.push(...next.items);
  }
  return { page: 1, page_size: pageSize, total: first.total, items };
}
