/**
 * Server-side media catalogue: Prisma rows -> upstream's payload shapes.
 *
 * This is the only place that translates between the database's camelCase
 * columns and the wire format the ported pages speak (`release_date`,
 * `poster_path`, `user_state`, ...). Everything upstream of it - the routes
 * under `app/api/stream/*`, `lib/media-state.ts`, `lib/media-requests.ts` -
 * reads plain `MediaLibraryItem` / `MediaEpisode` objects, so swapping SQLite
 * for a real ingest pipeline later touches nothing but this file.
 *
 * Catalogue rows describe shared media only. Watch state starts empty; callers
 * layer the signed-in account's own positions on top (`lib/media-state.ts`).
 * Demo seed progress must never become a customer's viewing history.
 *
 * Paging and sorting reuse `lib/media/sort.ts` rather than SQL `ORDER BY`,
 * because upstream's comparator is a `localeCompare` on zh-Hans-CN titles that
 * no collation reproduces. The catalogue is small (a few hundred titles), so
 * reading the filtered set and sorting it in memory is both exact and cheap.
 */

import { prisma } from '@/lib/prisma';

import { sortItems } from './sort';
import type {
  EpisodePage,
  ItemPage,
  MediaCollection,
  MediaCredit,
  MediaEpisode,
  MediaGenre,
  MediaLibraryItem,
  MediaPerson,
  MediaPlaybackState,
  MediaSeason,
  MediaType,
  PlaybackPointer,
  SortKey,
  SortOrder,
} from './types';

/* ------------------------------------------------------------------ */
/* Row -> payload                                                      */
/* ------------------------------------------------------------------ */

type ItemRow = {
  id: string;
  type: string;
  title: string;
  originTitle: string;
  description: string;
  releaseDate: string;
  releaseYear: number;
  rating: number;
  posterPath: string;
  fanartPath: string;
  duration: number;
  hasVersions: number;
  assetUpdatedAt: string;
  genres: string;
  hot: number;
  tagline: string | null;
  totalSeasons: number | null;
  ord: number;
  collectionId: string | null;
};

type CreditRow = {
  kind: string;
  character: string | null;
  ord: number;
  person: { id: string; name: string; avatarPath: string };
};

function parseGenres(raw: string): MediaGenre[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MediaGenre[]) : [];
  } catch {
    return [];
  }
}

function toCredit(row: CreditRow): MediaCredit {
  const credit: MediaCredit = {
    id: row.person.id,
    name: row.person.name,
    avatar_path: row.person.avatarPath,
  };
  if (row.kind === 'cast' && row.character != null) credit.character = row.character;
  return credit;
}

/** Directors first, then cast, each in the order the seeder wrote them. */
function splitCredits(rows: CreditRow[]): { directors: MediaCredit[]; cast: MediaCredit[] } {
  const directors = rows.filter((row) => row.kind === 'director').sort((a, b) => a.ord - b.ord);
  const cast = rows.filter((row) => row.kind === 'cast').sort((a, b) => a.ord - b.ord);
  return { directors: directors.map(toCredit), cast: cast.map(toCredit) };
}

function toItemPayload(row: ItemRow, credits: CreditRow[] = []): MediaLibraryItem {
  const { directors, cast } = splitCredits(credits);
  const item: MediaLibraryItem = {
    id: row.id,
    type: row.type === 'tv' ? 'tv' : 'movie',
    title: row.title,
    origin_title: row.originTitle,
    description: row.description,
    release_date: row.releaseDate,
    release_year: row.releaseYear,
    rating: row.rating,
    poster_path: row.posterPath,
    fanart_path: row.fanartPath,
    duration: row.duration,
    has_versions: row.hasVersions,
    asset_updated_at: row.assetUpdatedAt,
    genres: parseGenres(row.genres),
    user_state: {
      played: false,
      progress_pct: 0,
      position_ticks: 0,
    },
    collection_ids: row.collectionId ? [row.collectionId] : [],
    hot: row.hot,
    directors,
    cast,
  };
  if (row.tagline != null) item.tagline = row.tagline;
  if (row.totalSeasons != null) item.total_seasons = row.totalSeasons;
  return item;
}

/**
 * Credits ride along with every item read, so one query per call site is
 * enough even for a 60-title page. `splitCredits` re-derives the director/cast
 * split and their order, which the seeder stored in `ord`.
 */
const ITEM_INCLUDE = {
  credits: {
    include: { person: { select: { id: true, name: true, avatarPath: true } } },
  },
};

type ItemWithCredits = ItemRow & { credits: CreditRow[] };

function toCollectionPayload(row: {
  id: string;
  name: string;
  mediaType: string;
  ord: number;
  itemCount: number;
}): MediaCollection {
  return {
    id: row.id,
    name: row.name,
    media_type: row.mediaType === 'tv' ? 'tv' : 'movie',
    ord: row.ord,
    item_count: row.itemCount,
  };
}

function toSeasonPayload(row: {
  id: string;
  seasonNumber: number;
  totalEpisodes: number;
  description: string | null;
}): MediaSeason {
  const season: MediaSeason = {
    id: row.id,
    season_number: row.seasonNumber,
    total_episodes: row.totalEpisodes,
  };
  if (row.description != null) season.description = row.description;
  return season;
}

type EpisodeRow = {
  id: string;
  seasonId: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  description: string | null;
  duration: number;
  thumbPath: string | null;
  airDate: string | null;
  hasVersions: number;
};

function toEpisodePayload(row: EpisodeRow): MediaEpisode {
  const episode: MediaEpisode = {
    id: row.id,
    season_id: row.seasonId,
    season_number: row.seasonNumber,
    episode_number: row.episodeNumber,
    title: row.title,
    duration: row.duration,
    has_versions: row.hasVersions,
    user_state: {
      played: false,
      progress_pct: 0,
      position_ticks: 0,
    },
  };
  if (row.description != null) episode.description = row.description;
  if (row.thumbPath != null) episode.thumb_path = row.thumbPath;
  if (row.airDate != null) episode.air_date = row.airDate;
  return episode;
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

/** `/api/v1/stream/library/collections` (upstream filters the type client-side). */
export async function listCollections(mediaType?: MediaType): Promise<MediaCollection[]> {
  const rows = await prisma.mediaCollection.findMany({
    where: mediaType ? { mediaType } : undefined,
    orderBy: { ord: 'asc' },
  });
  return rows.map(toCollectionPayload);
}

/** Titles on one shelf, sorted and paged like upstream's collection query. */
export async function listCollectionItems(options: {
  collectionId?: string | null;
  mediaType?: MediaType;
  page?: number;
  pageSize?: number;
  sortBy?: SortKey;
  sortOrder?: SortOrder;
}): Promise<ItemPage> {
  const {
    collectionId,
    mediaType,
    page = 1,
    pageSize = 60,
    sortBy = 'release_date',
    sortOrder = 'desc',
  } = options;

  const rows = await prisma.mediaItem.findMany({
    where: {
      ...(mediaType ? { type: mediaType } : {}),
      ...(collectionId ? { collectionId } : {}),
    },
    orderBy: { ord: 'asc' },
    include: ITEM_INCLUDE,
  });

  const sorted = sortItems(
    (rows as unknown as ItemWithCredits[]).map((row) => toItemPayload(row, row.credits)),
    sortBy,
    sortOrder
  );
  const start = (page - 1) * pageSize;
  return {
    page,
    page_size: pageSize,
    total: sorted.length,
    items: sorted.slice(start, start + pageSize),
  };
}

/* ------------------------------------------------------------------ */
/* Titles                                                              */
/* ------------------------------------------------------------------ */

/** One title with its credits, or `undefined` when the id is not in the library. */
export async function getMedia(
  id: string,
  type?: MediaType
): Promise<MediaLibraryItem | undefined> {
  const row = await prisma.mediaItem.findUnique({
    where: { id },
    include: ITEM_INCLUDE,
  });
  if (!row) return undefined;
  const typed = row as unknown as ItemWithCredits;
  if (type && typed.type !== type) return undefined;
  return toItemPayload(typed, typed.credits);
}

/** Favourites and person pages resolve a known id list in one round trip. */
export async function listItemsByIds(ids: string[]): Promise<MediaLibraryItem[]> {
  if (!ids.length) return [];
  const rows = await prisma.mediaItem.findMany({
    where: { id: { in: ids } },
    orderBy: { ord: 'asc' },
    include: ITEM_INCLUDE,
  });
  const byId = new Map(
    (rows as unknown as ItemWithCredits[]).map((row) => [row.id, toItemPayload(row, row.credits)])
  );
  // Callers pass ids in their own order (favourite lists are newest-first).
  return ids.map((id) => byId.get(id)).filter((item): item is MediaLibraryItem => Boolean(item));
}

/** `/api/v1/stream/library/hot`. Upstream caps the page at 100. */
export async function listHot(limit = 100): Promise<ItemPage> {
  const rows = await prisma.mediaItem.findMany({ orderBy: { ord: 'asc' }, include: ITEM_INCLUDE });
  const items = (rows as unknown as ItemWithCredits[]).map((row) => toItemPayload(row, row.credits));
  const sorted = sortItems(items, 'hot', 'desc');
  return { page: 1, page_size: Math.min(limit, sorted.length), total: sorted.length, items: sorted.slice(0, limit) };
}

/**
 * `/api/v1/stream/library/hot?page=&page_size=`.
 *
 * Upstream reads the hot list through the same paging envelope as the library
 * page (the home hero asks for 20, the /stream/hot page for 100), so the route
 * gets a real page slice instead of a bare limit.
 */
export async function listHotPage(page = 1, pageSize = 20): Promise<ItemPage> {
  const rows = await prisma.mediaItem.findMany({ orderBy: { ord: 'asc' }, include: ITEM_INCLUDE });
  const items = (rows as unknown as ItemWithCredits[]).map((row) => toItemPayload(row, row.credits));
  const sorted = sortItems(items, 'hot', 'desc');
  const start = (page - 1) * pageSize;
  return {
    page,
    page_size: pageSize,
    total: sorted.length,
    items: sorted.slice(start, start + pageSize),
  };
}

/**
 * `/api/v1/stream/library/search`.
 *
 * Substring match over title / original title / synopsis, case-insensitive, in
 * catalogue order. SQLite has no case-insensitive `LIKE` for non-ASCII without
 * a custom collation, and the library is small, so the filter runs in memory -
 * the same rule upstream applies server-side.
 */
export async function searchItems(query: string, limit = 12): Promise<MediaLibraryItem[]> {
  const rows = await prisma.mediaItem.findMany({ orderBy: { ord: 'asc' }, include: ITEM_INCLUDE });
  const items = (rows as unknown as ItemWithCredits[]).map((row) => toItemPayload(row, row.credits));
  const keyword = query.trim().toLowerCase();
  if (!keyword) return items.slice(0, limit);
  return items
    .filter((item) => `${item.title} ${item.origin_title} ${item.description}`.toLowerCase().includes(keyword))
    .slice(0, limit);
}

/**
 * `/api/v1/stream/library/search?q=&page=&page_size=`, in upstream's paging
 * envelope. Same filter rule as `searchItems`; the page slice is what lets the
 * search page keep its infinite scroll without re-reading the whole catalogue.
 */
export async function searchItemPage(
  query: string,
  page = 1,
  pageSize = 12
): Promise<ItemPage> {
  const rows = await prisma.mediaItem.findMany({ orderBy: { ord: 'asc' }, include: ITEM_INCLUDE });
  const items = (rows as unknown as ItemWithCredits[]).map((row) => toItemPayload(row, row.credits));
  const keyword = query.trim().toLowerCase();
  const matched = keyword
    ? items.filter((item) =>
        `${item.title} ${item.origin_title} ${item.description}`.toLowerCase().includes(keyword)
      )
    : items;
  const start = (page - 1) * pageSize;
  return {
    page,
    page_size: pageSize,
    total: matched.length,
    items: matched.slice(start, start + pageSize),
  };
}

/** Titles for the /stream hero carousel and the "featured" rows. */
export async function listFeatured(limit = 5): Promise<MediaLibraryItem[]> {
  const rows = await prisma.mediaItem.findMany({
    where: { rating: { gte: 80 } },
    orderBy: { ord: 'asc' },
    include: ITEM_INCLUDE,
  });
  const items = (rows as unknown as ItemWithCredits[]).map((row) => toItemPayload(row, row.credits));
  return sortItems(items, 'rating', 'desc').slice(0, limit);
}

/** Which library titles carry a given id, used by the media-request ingest. */
export async function findLibraryItemId(id: string, type?: MediaType): Promise<string | null> {
  const row = await prisma.mediaItem.findUnique({ where: { id }, select: { id: true, type: true } });
  if (!row) return null;
  return !type || row.type === type ? row.id : null;
}

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

type PersonRow = {
  id: string;
  name: string;
  avatarPath: string;
  knownFor: string;
  credits?: Array<{ item: { id: string; ord: number } }>;
};

/** `item_ids` in catalogue order, matching the generator's reverse index. */
function toPersonPayload(row: PersonRow): MediaPerson {
  const works = (row.credits ?? [])
    .map((credit) => credit.item)
    .sort((a, b) => a.ord - b.ord)
    .map((item) => item.id);
  return {
    id: row.id,
    name: row.name,
    avatar_path: row.avatarPath,
    known_for: row.knownFor,
    item_ids: Array.from(new Set(works)),
  };
}

const PERSON_INCLUDE = {
  credits: { select: { item: { select: { id: true, ord: true } } } },
};

export async function listPeople(): Promise<MediaPerson[]> {
  const rows = await prisma.mediaPerson.findMany({ orderBy: { id: 'asc' }, include: PERSON_INCLUDE });
  return (rows as unknown as PersonRow[]).map(toPersonPayload);
}

export async function getPerson(id: string): Promise<MediaPerson | undefined> {
  const row = await prisma.mediaPerson.findUnique({ where: { id }, include: PERSON_INCLUDE });
  return row ? toPersonPayload(row as unknown as PersonRow) : undefined;
}

export async function listPeopleByIds(ids: string[]): Promise<MediaPerson[]> {
  if (!ids.length) return [];
  const rows = await prisma.mediaPerson.findMany({
    where: { id: { in: ids } },
    include: PERSON_INCLUDE,
  });
  const byId = new Map((rows as unknown as PersonRow[]).map((row) => [row.id, toPersonPayload(row)]));
  return ids.map((id) => byId.get(id)).filter((person): person is MediaPerson => Boolean(person));
}

/** `/api/v1/stream/library/persons/:id/works`, sorted and paged. */
export async function listPersonWorks(
  personId: string,
  options: { page?: number; pageSize?: number; sortBy?: SortKey; sortOrder?: SortOrder } = {}
): Promise<ItemPage> {
  const { page = 1, pageSize = 60, sortBy = 'release_date', sortOrder = 'desc' } = options;
  const person = await getPerson(personId);
  if (!person) return { page, page_size: pageSize, total: 0, items: [] };
  const items = await listItemsByIds(person.item_ids);
  const sorted = sortItems(items, sortBy, sortOrder);
  const start = (page - 1) * pageSize;
  return {
    page,
    page_size: pageSize,
    total: sorted.length,
    items: sorted.slice(start, start + pageSize),
  };
}

/* ------------------------------------------------------------------ */
/* Seasons / episodes                                                  */
/* ------------------------------------------------------------------ */

/** `/api/v1/stream/tv/:id/seasons`, in season-number order. */
export async function listSeasons(tvId: string): Promise<MediaSeason[]> {
  const rows = await prisma.mediaSeason.findMany({
    where: { tvId },
    orderBy: { seasonNumber: 'asc' },
  });
  return rows.map(toSeasonPayload);
}

type EpisodeWithSeason = EpisodeRow & { season?: { tvId: string } };

/** Every episode of one series, season then episode order. */
export async function listAllEpisodes(tvId: string): Promise<MediaEpisode[]> {
  const rows = await prisma.mediaEpisode.findMany({
    where: { season: { tvId } },
    orderBy: [{ seasonNumber: 'asc' }, { episodeNumber: 'asc' }],
    include: { season: { select: { tvId: true } } },
  });
  return (rows as unknown as EpisodeWithSeason[]).map(toEpisodePayload);
}

/** Episodes of one season only - what the detail page pages through. */
export async function listSeasonEpisodes(
  tvId: string,
  seasonId: string
): Promise<MediaEpisode[]> {
  const rows = await prisma.mediaEpisode.findMany({
    where: { seasonId, season: { tvId } },
    orderBy: { episodeNumber: 'asc' },
  });
  return (rows as unknown as EpisodeRow[]).map(toEpisodePayload);
}

/** `/api/v1/stream/tv/:id/seasons/:seasonId/episodes?page=&page_size=` */
export async function getEpisodes(
  tvId: string,
  seasonId: string,
  page = 1,
  pageSize = 50
): Promise<EpisodePage> {
  const all = await listSeasonEpisodes(tvId, seasonId);
  const start = (page - 1) * pageSize;
  return {
    page,
    page_size: pageSize,
    total: all.length,
    items: all.slice(start, start + pageSize),
  };
}

/** One episode by id, used by the player and the watch-state resolver. */
export async function getEpisode(id: string): Promise<MediaEpisode | undefined> {
  const row = await prisma.mediaEpisode.findUnique({ where: { id } });
  return row ? toEpisodePayload(row as unknown as EpisodeRow) : undefined;
}

/** One season by id, used to validate season-level watch marks. */
export async function getSeason(id: string): Promise<MediaSeason | undefined> {
  const row = await prisma.mediaSeason.findUnique({ where: { id } });
  return row ? toSeasonPayload(row) : undefined;
}

/**
 * `/api/v1/stream/tv/:id/playback-state`.
 *
 * Upstream returns the partially watched episode as `resume` and the next
 * unwatched one as `next_up`; both drive the hero pill and the play button.
 * `decorate` lets the caller layer the account's own rows over the neutral
 * state before the pointers are picked, so a member who watched episode three
 * resumes on four.
 */
export async function getTvPlaybackState(
  tvId: string,
  decorate: (episode: MediaEpisode) => MediaEpisode = (episode) => episode
): Promise<MediaPlaybackState> {
  const seasons = await listSeasons(tvId);
  let resume: PlaybackPointer | null = null;
  let nextUp: PlaybackPointer | null = null;

  for (const season of seasons) {
    const episodes = (await listSeasonEpisodes(tvId, season.id)).map(decorate);
    for (const episode of episodes) {
      const state = episode.user_state;
      const pointer: PlaybackPointer = {
        season_id: season.id,
        season_number: season.season_number,
        episode_id: episode.id,
        episode_number: episode.episode_number,
        episode_title: episode.title,
        thumb_path: episode.thumb_path,
        progress_pct: state.progress_pct,
        position_ticks: state.position_ticks,
      };
      if (!resume && !state.played && state.progress_pct > 0) resume = pointer;
      if (!nextUp && !state.played && state.progress_pct === 0) nextUp = pointer;
      if (resume && nextUp) break;
    }
    if (resume && nextUp) break;
  }

  return { resume, next_up: nextUp };
}
