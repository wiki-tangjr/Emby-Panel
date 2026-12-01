/**
 * Writes the deterministic catalogue into the `Media*` tables.
 *
 * `lib/media/generator.ts` stays the single source of truth for what a fresh
 * library looks like; this module is only its persistence step. Two callers
 * share it: `prisma`'s own seed path (`scripts/seed-media.mjs`) and
 * `instrumentation.ts`, which fills an empty database on boot so a restored
 * backup or a brand-new deploy comes up complete without a manual step.
 *
 * Seeding replaces the catalogue wholesale inside one transaction. Watch state
 * is *not* touched: favourites and playback positions live in `MediaFavorite` /
 * `MediaPlaybackState`, which are the customer's own rows and are what the
 * backup snapshots (`lib/database-backup.ts`) exist to protect.
 *
 * Positions are derived, never stored: `progress_pct` alone reproduces
 * upstream's `position_ticks` exactly (see `seededPositionTicks`), and Emby
 * ticks would overflow a 32-bit column anyway.
 */

import type { PrismaClient } from '@prisma/client';

import {
  seedCollections,
  seedEpisodes,
  seedItems,
  seedPeople,
  seedSeasons,
} from './generator';
import type { MediaLibraryItem, MediaUserState } from './types';

/** Emby ticks (100 ns) per second - upstream's `position_ticks` unit. */
export const TICKS_PER_SECOND = 1e7;

export type CatalogueSeedResult = {
  /** A populated catalogue was left alone (no `force`). */
  skipped: boolean;
  collections: number;
  items: number;
  people: number;
  credits: number;
  seasons: number;
  episodes: number;
};

/**
 * Seeded `position_ticks` from a percentage. A title can be flagged watched
 * with no position (the generator's first pass does that for some rows), and
 * upstream reports `position_ticks: 0` for those, so zero is not "unknown"
 * here - it is the real value.
 */
export function seededPositionTicks(state: MediaUserState, durationSec: number): number {
  const pct = state.progress_pct || 0;
  if (pct <= 0) return 0;
  return Math.round(((Math.max(0, durationSec) * pct) / 100) * TICKS_PER_SECOND);
}

function chunk<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < rows.length; index += size) out.push(rows.slice(index, index + size));
  return out;
}

/** Catalogue order, so paging and the person works index stay stable. */
function itemRow(item: MediaLibraryItem, ord: number) {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    originTitle: item.origin_title,
    description: item.description,
    releaseDate: item.release_date,
    releaseYear: item.release_year,
    rating: item.rating,
    posterPath: item.poster_path,
    fanartPath: item.fanart_path,
    duration: item.duration,
    hasVersions: item.has_versions,
    assetUpdatedAt: item.asset_updated_at,
    genres: JSON.stringify(item.genres),
    hot: item.hot,
    tagline: item.tagline ?? null,
    totalSeasons: item.total_seasons ?? null,
    ord,
    collectionId: item.collection_ids[0] ?? null,
    seedPlayed: item.user_state.played,
    seedProgressPct: item.user_state.progress_pct,
  };
}

/**
 * `{itemId}|{kind}|{personId}` keeps credit ids deterministic, so re-seeding a
 * title can never duplicate its cast. `ord` preserves the on-page order.
 */
function creditRows(item: MediaLibraryItem) {
  const rows: Array<{
    id: string;
    itemId: string;
    personId: string;
    kind: 'director' | 'cast';
    character: string | null;
    ord: number;
  }> = [];
  item.directors.forEach((credit, index) => {
    rows.push({
      id: `${item.id}|director|${credit.id}`,
      itemId: item.id,
      personId: credit.id,
      kind: 'director',
      character: null,
      ord: index,
    });
  });
  item.cast.forEach((credit, index) => {
    rows.push({
      id: `${item.id}|cast|${credit.id}`,
      itemId: item.id,
      personId: credit.id,
      kind: 'cast',
      character: credit.character ?? null,
      ord: index,
    });
  });
  return rows;
}

/** True when the catalogue tables hold nothing at all. */
export async function catalogueIsEmpty(client: PrismaClient): Promise<boolean> {
  const [items, episodes] = await Promise.all([
    client.mediaItem.count(),
    client.mediaEpisode.count(),
  ]);
  return items === 0 && episodes === 0;
}

/** Row counts of every catalogue table, for logs and the parity check. */
export async function catalogueCounts(client: PrismaClient) {
  const [collections, items, people, credits, seasons, episodes] = await Promise.all([
    client.mediaCollection.count(),
    client.mediaItem.count(),
    client.mediaPerson.count(),
    client.mediaCredit.count(),
    client.mediaSeason.count(),
    client.mediaEpisode.count(),
  ]);
  return { skipped: true, collections, items, people, credits, seasons, episodes };
}

/**
 * (Re)builds the catalogue from the generator. Without `force` a populated
 * database is left exactly as it is, which makes the boot hook cheap.
 */
export async function seedMediaCatalogue(
  client: PrismaClient,
  options: { force?: boolean } = {}
): Promise<CatalogueSeedResult> {
  if (!options.force && !(await catalogueIsEmpty(client))) return catalogueCounts(client);

  const items = seedItems();
  const collections = seedCollections();
  const people = seedPeople();

  // Truthful shelf counts: how many titles actually point at each collection.
  const countByCollection = new Map<string, number>();
  for (const item of items) {
    for (const id of item.collection_ids) {
      countByCollection.set(id, (countByCollection.get(id) ?? 0) + 1);
    }
  }

  const collectionRows = collections.map((collection) => ({
    id: collection.id,
    name: collection.name,
    mediaType: collection.media_type,
    ord: collection.ord,
    itemCount: countByCollection.get(collection.id) ?? collection.item_count,
  }));
  const itemRows = items.map(itemRow);
  const creditRowList = items.flatMap(creditRows);
  const personRows = people.map((person) => ({
    id: person.id,
    name: person.name,
    avatarPath: person.avatar_path,
    knownFor: person.known_for,
  }));

  const seasonRows: Array<{
    id: string;
    tvId: string;
    seasonNumber: number;
    totalEpisodes: number;
    description: string | null;
  }> = [];
  const episodeRows: Array<{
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
    seedPlayed: boolean;
    seedProgressPct: number;
  }> = [];

  for (const item of items) {
    if (item.type !== 'tv') continue;
    for (const season of seedSeasons(item.id)) {
      seasonRows.push({
        id: season.id,
        tvId: item.id,
        seasonNumber: season.season_number,
        totalEpisodes: season.total_episodes,
        description: season.description ?? null,
      });
    }
    for (const episode of seedEpisodes(item.id)) {
      episodeRows.push({
        id: episode.id,
        seasonId: episode.season_id,
        seasonNumber: episode.season_number,
        episodeNumber: episode.episode_number,
        title: episode.title,
        description: episode.description ?? null,
        duration: episode.duration,
        thumbPath: episode.thumb_path ?? null,
        airDate: episode.air_date ?? null,
        hasVersions: episode.has_versions,
        seedPlayed: episode.user_state.played,
        seedProgressPct: episode.user_state.progress_pct,
      });
    }
  }

  await client.$transaction(async (tx) => {
    // Children first: the foreign keys cascade, but deleting bottom-up keeps
    // the statements cheap on SQLite.
    await tx.mediaEpisode.deleteMany();
    await tx.mediaSeason.deleteMany();
    await tx.mediaCredit.deleteMany();
    await tx.mediaPerson.deleteMany();
    await tx.mediaItem.deleteMany();
    await tx.mediaCollection.deleteMany();

    for (const batch of chunk(collectionRows, 200)) await tx.mediaCollection.createMany({ data: batch });
    for (const batch of chunk(itemRows, 200)) await tx.mediaItem.createMany({ data: batch });
    for (const batch of chunk(personRows, 200)) await tx.mediaPerson.createMany({ data: batch });
    for (const batch of chunk(creditRowList, 400)) await tx.mediaCredit.createMany({ data: batch });
    for (const batch of chunk(seasonRows, 400)) await tx.mediaSeason.createMany({ data: batch });
    for (const batch of chunk(episodeRows, 400)) await tx.mediaEpisode.createMany({ data: batch });
  });

  return {
    skipped: false,
    collections: collectionRows.length,
    items: itemRows.length,
    people: personRows.length,
    credits: creditRowList.length,
    seasons: seasonRows.length,
    episodes: episodeRows.length,
  };
}
