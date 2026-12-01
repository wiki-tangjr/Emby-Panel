import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import {
  getEpisode,
  getMedia,
  getPerson,
  getSeason,
  listSeasonEpisodes,
} from '@/lib/media/catalog';
import {
  isClearedId,
  TICKS_PER_SECOND,
  tombstoneKeys,
  type OverlayRow,
  type StateOverlay,
} from '@/lib/media/state-overlay';
import { prisma } from '@/lib/prisma';
import { withWriteRetry } from '@/lib/db-transaction';

/**
 * Server side of the media user state: favourites, "已观看" marks and playback
 * progress.
 *
 * The contract mirrors upstream's `/api/v1/stream/me/*` and
 * `/api/v1/stream/playback/*` endpoints field for field, because the copied
 * player and library pages already speak that language:
 *
 * - `POST /stream/me/favorites` `{ item_type, item_id }`, `DELETE .../:type/:id`
 * - `POST /stream/me/played`    `{ item_type, item_id }`, `DELETE .../:type/:id`
 * - `POST /stream/playback/progress|stopped|finished`
 *   `{ item_type, item_id, asset_id, position_ticks, report_seq }`
 * - `position_ticks` is Emby's 100 ns unit: `ms * 1e4` (upstream `Hi`).
 *
 * Upstream keeps this on the account but does not retain customer data for us,
 * so these rows are ours to keep - they land in the same SQLite database the
 * backup mechanism (`lib/database-backup.ts`) snapshots.
 *
 * Entitlement is deliberately *not* checked here: an expired subscription hides
 * the library, but it must never destroy the history the account already owns.
 */

/** Types that can carry a playback position. */
export type MediaItemType = 'movie' | 'tv' | 'season' | 'episode';
/** Types that can be favourited (`person` has no watch state). */
export type FavoriteItemType = 'movie' | 'tv' | 'person';

export const MEDIA_ITEM_TYPES: MediaItemType[] = ['movie', 'tv', 'season', 'episode'];
export const FAVORITE_ITEM_TYPES: FavoriteItemType[] = ['movie', 'tv', 'person'];

/** Upstream `Hi`: milliseconds -> Emby ticks (100 ns). */
export const TICKS_PER_MS = 1e4;

/** Positions above 100% are clamped; ids longer than this are rejected. */
const MAX_ID_LENGTH = 160;
const ID_PATTERN = /^[A-Za-z0-9:_.\-]+$/;
/** `GET /stream/me/playback-states` caps at upstream's page size of 60. */
export const MAX_PLAYBACK_STATES = 200;

export type MediaStateError = { ok: false; status: 400 | 404; msg: string };

type PlaybackDb = { mediaPlaybackState: typeof prisma.mediaPlaybackState };

/** Fallback sequence for non-playback mutations (mark/clear) that need a row
 * version even though they do not originate in the browser player. */
let fallbackReportSequence = BigInt(Date.now()) * BigInt(1_000_000);
const MAX_REPORT_SEQUENCE = BigInt('9223372036854775807');

function nextFallbackReportSequence() {
  const clock = BigInt(Date.now()) * BigInt(1_000_000);
  fallbackReportSequence = fallbackReportSequence < clock ? clock : fallbackReportSequence;
  fallbackReportSequence += BigInt(1);
  return fallbackReportSequence;
}

type ParsedReportSequence = {
  value: bigint;
  /** Old clients do not carry a sequence. They may seed an empty row, but
   * must never outrank a row that has already received an ordered mutation. */
  legacy: boolean;
};

function parseReportSequence(value: unknown): ParsedReportSequence | null {
  if (value === undefined || value === null) return { value: BigInt(0), legacy: true };
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? { value: BigInt(value), legacy: false } : null;
  }
  if (typeof value !== 'string' || !/^\d{1,30}$/.test(value)) return null;
  const sequence = BigInt(value);
  return sequence > BigInt(0) && sequence <= MAX_REPORT_SEQUENCE ? { value: sequence, legacy: false } : null;
}

type Target = {
  itemType: MediaItemType;
  itemId: string;
  /** Owning title, so season/episode rows can be filtered by series. */
  mediaId: string;
  seasonId: string | null;
  durationSec: number;
};

export function isMediaItemType(value: unknown): value is MediaItemType {
  return typeof value === 'string' && MEDIA_ITEM_TYPES.includes(value as MediaItemType);
}

export function isFavoriteItemType(value: unknown): value is FavoriteItemType {
  return typeof value === 'string' && FAVORITE_ITEM_TYPES.includes(value as FavoriteItemType);
}

function assertItemId(itemId: unknown): string | null {
  if (typeof itemId !== 'string') return null;
  const value = itemId.trim();
  if (!value || value.length > MAX_ID_LENGTH || !ID_PATTERN.test(value)) return null;
  return value;
}

/** Season ids are `${tvID}-s01`; episode ids are `${tvID}:${seasonID}-ep-001`. */
function tvIdFromSeasonId(seasonId: string) {
  return seasonId.replace(/-s\d+$/, '');
}

/**
 * Resolves an incoming `item_type` + `item_id` against the catalogue.
 *
 * Everything is validated against the generated library rather than trusted from
 * the wire, so a bogus id cannot create a row that no page can ever render.
 */
export async function resolveMediaTarget(itemType: unknown, itemId: unknown): Promise<Target | null> {
  if (!isMediaItemType(itemType)) return null;
  const id = assertItemId(itemId);
  if (!id) return null;

  if (itemType === 'movie' || itemType === 'tv') {
    const item = await getMedia(id, itemType);
    if (!item) return null;
    return { itemType, itemId: id, mediaId: item.id, seasonId: null, durationSec: Math.max(0, Math.round(item.duration || 0)) };
  }

  if (itemType === 'season') {
    const mediaId = tvIdFromSeasonId(id);
    // The season must exist and belong to the series its id names.
    const [season, series] = await Promise.all([getSeason(id), getMedia(mediaId, 'tv')]);
    if (!season || !series) return null;
    return { itemType, itemId: id, mediaId, seasonId: id, durationSec: 0 };
  }

  const [mediaId, tail] = id.split(':');
  if (!mediaId || !tail) return null;
  const episode = await getEpisode(id);
  if (!episode) return null;
  return {
    itemType,
    itemId: id,
    mediaId,
    seasonId: episode.season_id,
    durationSec: Math.max(0, Math.round(episode.duration || 0)),
  };
}

function clampTicks(value: unknown, durationSec: number) {
  const ticks = Number(value);
  if (!Number.isFinite(ticks) || ticks < 0) return 0;
  const floor = Math.trunc(ticks);
  // A position past the end is normal (the player reports the tail on exit), but
  // an absurd one means a buggy client, so cap it at the title length.
  if (durationSec > 0) return Math.min(floor, durationSec * TICKS_PER_SECOND);
  return Math.min(floor, 1e13);
}

function progressPct(ticks: number, durationSec: number) {
  if (durationSec <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((ticks / TICKS_PER_SECOND / durationSec) * 100)));
}

/**
 * Drops stored tombstones that a live write has to win over.
 *
 * "移除观看记录" is recorded as a tombstone (see `clearPlayed`), so marking the
 * same thing watched again is not enough on its own: an ancestor tombstone -
 * a cleared season above the episode, a cleared series above both - would keep
 * zeroing the state the account just wrote. Two cases are removed:
 *
 * - tombstones covering any id this write touches (self + season cascade);
 * - when the write is series-level, every tombstone belonging to that series,
 *   because marking the whole show watched outranks its per-season clears.
 */
async function dropTombstonesFor(db: PlaybackDb, userId: number, target: Target, writeIds: string[]) {
  const tombstones = await db.mediaPlaybackState.findMany({
    where: { userId, cleared: true },
    select: { id: true, itemType: true, itemId: true, mediaId: true },
    take: MAX_PLAYBACK_STATES,
  });
  if (!tombstones.length) return;

  const stale = tombstones.filter((row) => {
    if (target.itemType === 'tv' && row.mediaId === target.mediaId) return true;
    const keys = tombstoneKeys(row.itemType, row.itemId, row.mediaId);
    return writeIds.some((id) => isClearedId(new Set(keys), id));
  });
  if (stale.length) {
    await db.mediaPlaybackState.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
  }
}

async function dropTombstones(userId: number, target: Target, writeIds: string[]) {
  return dropTombstonesFor(prisma, userId, target, writeIds);
}

async function upsertState(userId: number, target: Target, data: Record<string, unknown>) {
  return prisma.mediaPlaybackState.upsert({
    where: { userId_itemType_itemId: { userId, itemType: target.itemType, itemId: target.itemId } },
    create: {
      id: randomUUID(),
      userId,
      itemType: target.itemType,
      itemId: target.itemId,
      mediaId: target.mediaId,
      seasonId: target.seasonId,
      durationSec: target.durationSec,
      ...data,
    },
    update: data,
  });
}

/* ------------------------------------------------------------------ */
/* Favourites                                                         */
/* ------------------------------------------------------------------ */

/** `GET /stream/me/favorites?type=` -> the ids the account has favourited. */
export async function listFavoriteIds(userId: number, itemType?: FavoriteItemType | null) {
  const rows = await prisma.mediaFavorite.findMany({
    where: itemType ? { userId, itemType } : { userId },
    select: { itemType: true, itemId: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  });
  return rows;
}

export async function addFavorite(userId: number, itemType: FavoriteItemType, itemId: string) {
  const id = assertItemId(itemId);
  if (!id) return { ok: false, status: 400, msg: '无效参数' } as MediaStateError;

  // People come from the roster, titles from the library; both must exist.
  const known =
    itemType === 'person' ? Boolean(await getPerson(id)) : Boolean(await getMedia(id, itemType));
  if (!known) return { ok: false, status: 404, msg: '媒体不存在' } as MediaStateError;

  await prisma.mediaFavorite.upsert({
    where: { userId_itemType_itemId: { userId, itemType, itemId: id } },
    create: { id: randomUUID(), userId, itemType, itemId: id },
    update: {},
  });
  return { ok: true as const, data: { item_type: itemType, item_id: id, favorited: true } };
}

export async function removeFavorite(userId: number, itemType: FavoriteItemType, itemId: string) {
  const id = assertItemId(itemId);
  if (!id) return { ok: false, status: 400, msg: '无效参数' } as MediaStateError;
  await prisma.mediaFavorite.deleteMany({ where: { userId, itemType, itemId: id } });
  return { ok: true as const, data: { item_type: itemType, item_id: id, favorited: false } };
}

/* ------------------------------------------------------------------ */
/* Watched marks                                                      */
/* ------------------------------------------------------------------ */

/**
 * `POST /stream/me/played`.
 *
 * Marking a season watched cascades to its episodes, which is what the local
 * `tvID:seasonID*` override used to express and what upstream's season-level
 * mutate does.
 */
export async function markPlayed(userId: number, itemType: MediaItemType, itemId: string) {
  const target = await resolveMediaTarget(itemType, itemId);
  if (!target) return { ok: false, status: 404, msg: '媒体不存在' } as MediaStateError;

  const playedAt = target.durationSec > 0 ? target.durationSec * TICKS_PER_SECOND : 0;
  // A season mark cascades, so the tombstone sweep has to see every id it writes.
  const cascadeIds =
    target.itemType === 'season'
      ? (await listSeasonEpisodes(target.mediaId, target.seasonId ?? '')).map((episode) => episode.id)
      : [];
  const mutationSeq = nextFallbackReportSequence();
  await dropTombstones(userId, target, [target.itemId, ...cascadeIds]);
  // `cleared: false` matters: marking a title watched again reuses the row the
  // earlier "移除观看记录" left behind, so the tombstone has to go with it.
  await upsertState(userId, target, {
    played: true,
    hidden: false,
    cleared: false,
    reportSeq: mutationSeq,
    positionTicks: playedAt,
    progressPct: target.durationSec > 0 ? 100 : 0,
  });

  if (target.itemType === 'season') {
    // One read for the whole season (already fetched above): the rows carry
    // every duration, so the cascade needs no per-episode catalogue lookup.
    const episodes = await listSeasonEpisodes(target.mediaId, target.seasonId ?? '');
    for (const episode of episodes) {
      const durationSec = Math.max(0, Math.round(episode.duration || 0));
      await upsertState(
        userId,
        {
          itemType: 'episode',
          itemId: episode.id,
          mediaId: target.mediaId,
          seasonId: episode.season_id,
          durationSec,
        },
        {
          played: true,
          hidden: false,
          cleared: false,
          reportSeq: mutationSeq,
          positionTicks: durationSec * TICKS_PER_SECOND,
          progressPct: durationSec > 0 ? 100 : 0,
        }
      );
    }
  }

  return { ok: true as const, data: { item_type: target.itemType, item_id: target.itemId, played: true } };
}

/**
 * `DELETE /stream/me/played/:type/:id` - clears history, and un-hides the row.
 *
 * Deleting the account's rows is only half of it: the catalogue ships a seeded
 * demo `user_state`, so a title the member just cleared would immediately show
 * through as watched again. The clear is therefore *recorded* as a tombstone row
 * (`cleared: true`) that the overlay expands over the whole subtree, which is
 * what makes "移除观看记录" survive a reload - and a re-mark, since marking the
 * same target watched again upserts that very row back to `cleared: false`.
 */
export async function clearPlayed(userId: number, itemType: MediaItemType, itemId: string) {
  const target = await resolveMediaTarget(itemType, itemId);
  if (!target) return { ok: false, status: 404, msg: '媒体不存在' } as MediaStateError;

  if (target.itemType === 'season') {
    const episodes = await listSeasonEpisodes(target.mediaId, target.seasonId ?? '');
    await prisma.mediaPlaybackState.deleteMany({
      where: { userId, itemId: { in: [target.itemId, ...episodes.map((entry) => entry.id)] } },
    });
  } else if (target.itemType === 'tv') {
    // A cleared series drops every season/episode row under it, matching the
    // subtree semantics the detail page's "清除记录" button promises.
    await prisma.mediaPlaybackState.deleteMany({ where: { userId, mediaId: target.mediaId } });
  } else {
    await prisma.mediaPlaybackState.deleteMany({ where: { userId, itemType: target.itemType, itemId: target.itemId } });
  }

  await upsertState(userId, target, {
    played: false,
    hidden: false,
    cleared: true,
    reportSeq: nextFallbackReportSequence(),
    positionTicks: 0,
    progressPct: 0,
  });

  return { ok: true as const, data: { item_type: target.itemType, item_id: target.itemId, played: false } };
}

/* ------------------------------------------------------------------ */
/* Playback reporting                                                 */
/* ------------------------------------------------------------------ */

export type PlaybackReportKind = 'progress' | 'stopped' | 'finished';

export type PlaybackReportInput = {
  item_type?: unknown;
  item_id?: unknown;
  asset_id?: unknown;
  position_ticks?: unknown;
  /** Decimal string generated by the browser player; older clients may omit it. */
  report_seq?: unknown;
};

type SequencedPlaybackData = {
  played: boolean;
  hidden: boolean;
  cleared: boolean;
  positionTicks: bigint;
  progressPct: number;
  assetId: string | null;
};

/**
 * Apply one report only when it is newer than the row currently stored.
 *
 * The comparison and write happen in the same transaction.  This matters for
 * the keepalive exit path: a delayed heartbeat may arrive after `finished`,
 * and a read followed by an unconditional upsert would let it undo the final
 * state.  A cleared tombstone is deleted by an accepted newer report and then
 * recreated as a normal playback row.
 */
async function applySequencedPlaybackReport(
  tx: Prisma.TransactionClient,
  userId: number,
  target: Target,
  data: SequencedPlaybackData,
  reportSeq: bigint,
  legacyReport: boolean,
) {
  const existing = await tx.mediaPlaybackState.findUnique({
    where: { userId_itemType_itemId: { userId, itemType: target.itemType, itemId: target.itemId } },
  });
  const existingSequence = existing ? BigInt(existing.reportSeq) : BigInt(0);
  // A request from an older player has no way to tell us when it was sent.
  // Treating its arrival time as a new sequence lets a very late keepalive
  // undo a newer `finished` or clear tombstone. It can still establish the
  // first row for a legacy client, but once any ordered mutation exists the
  // report is an acknowledged no-op.
  const canApplyExisting = legacyReport ? existingSequence === BigInt(0) : existingSequence < reportSeq;
  if (existing && !canApplyExisting) return false;

  await dropTombstonesFor(tx, userId, target, [target.itemId]);

  // The tombstone itself is removed above.  Create a fresh row rather than
  // updating the deleted row, otherwise a report after “clear history” would
  // be acknowledged but never become visible.
  if (!existing || existing.cleared) {
    try {
      await tx.mediaPlaybackState.create({
        data: {
          id: randomUUID(),
          userId,
          itemType: target.itemType,
          itemId: target.itemId,
          mediaId: target.mediaId,
          seasonId: target.seasonId,
          reportSeq,
          durationSec: target.durationSec,
          ...data,
        },
      });
      return true;
    } catch (error) {
      // A second process may have inserted the unique row between the read and
      // create. Re-read it and apply the same conditional update once; blindly
      // returning the unique-key error would drop a newer report.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const latest = await tx.mediaPlaybackState.findUnique({
        where: { userId_itemType_itemId: { userId, itemType: target.itemType, itemId: target.itemId } },
      });
      const latestSequence = latest ? BigInt(latest.reportSeq) : BigInt(0);
      const canApplyLatest = legacyReport ? latestSequence === BigInt(0) : latestSequence < reportSeq;
      if (!latest || !canApplyLatest) return false;
      const updated = await tx.mediaPlaybackState.updateMany({
        where: legacyReport ? { id: latest.id, reportSeq: BigInt(0) } : { id: latest.id, reportSeq: { lt: reportSeq } },
        data: { ...data, reportSeq },
      });
      return updated.count === 1;
    }
  }

  const updated = await tx.mediaPlaybackState.updateMany({
    where: legacyReport
      ? { userId, itemType: target.itemType, itemId: target.itemId, reportSeq: BigInt(0) }
      : {
          userId,
          itemType: target.itemType,
          itemId: target.itemId,
          reportSeq: { lt: reportSeq },
        },
    data: { ...data, reportSeq },
  });
  return updated.count === 1;
}

/**
 * Records one playback report.
 *
 * All three upstream endpoints post the same payload; only the intent differs.
 * `finished` marks the title watched and pins the position at the end, which is
 * what removes it from "继续观看" and advances "下一集". Reporting a position
 * also un-hides the entry, so watching something again after removing it from
 * the row brings it back.
 */
export async function reportPlayback(
  userId: number,
  kind: PlaybackReportKind,
  input: PlaybackReportInput
) {
  const target = await resolveMediaTarget(input.item_type, input.item_id);
  if (!target) return { ok: false, status: 404, msg: '媒体不存在' } as MediaStateError;
  if (target.itemType === 'season') {
    // A season never plays on its own; upstream only reports movies/episodes.
    return { ok: false, status: 400, msg: '无效参数' } as MediaStateError;
  }

  const parsedSequence = parseReportSequence(input.report_seq);
  if (parsedSequence === null) return { ok: false, status: 400, msg: '无效参数' } as MediaStateError;
  const reportSeq = parsedSequence.value;
  const assetId = assertItemId(input.asset_id);
  const ticks = clampTicks(input.position_ticks, target.durationSec);

  if (kind === 'finished') {
    await withWriteRetry((tx) => applySequencedPlaybackReport(tx, userId, target, {
      played: true,
      hidden: false,
      cleared: false,
      positionTicks: BigInt(target.durationSec > 0 ? target.durationSec * TICKS_PER_SECOND : ticks),
      progressPct: target.durationSec > 0 ? 100 : 0,
      assetId,
    }, reportSeq, parsedSequence.legacy));
    return { ok: true as const, data: { item_type: target.itemType, item_id: target.itemId, played: true } };
  }

  if (ticks <= 0) {
    // Nothing to remember: an immediate exit keeps whatever was stored before -
    // including a tombstone, since this report writes no row of its own.
    return { ok: true as const, data: { item_type: target.itemType, item_id: target.itemId, played: false } };
  }

  await withWriteRetry((tx) => applySequencedPlaybackReport(tx, userId, target, {
    played: false,
    hidden: false,
    // Watching a cleared title again brings it back, tombstone included.
    cleared: false,
    positionTicks: BigInt(ticks),
    progressPct: progressPct(ticks, target.durationSec),
    assetId,
  }, reportSeq, parsedSequence.legacy));
  return { ok: true as const, data: { item_type: target.itemType, item_id: target.itemId, played: false } };
}

/** "Removed from continue watching", keyed by title like upstream's media_id. */
export async function hidePlayback(userId: number, mediaId: string) {
  const id = assertItemId(mediaId);
  if (!id) return { ok: false, status: 400, msg: '无效参数' } as MediaStateError;
  const result = await prisma.mediaPlaybackState.updateMany({
    // Tombstone rows carry no position, so "移除" has nothing to hide there.
    where: { userId, mediaId: id, cleared: false },
    data: { hidden: true },
  });
  return { ok: true as const, data: { media_id: id, hidden: true, count: result.count } };
}

/* ------------------------------------------------------------------ */
/* Reads                                                              */
/* ------------------------------------------------------------------ */

/**
 * The account's rows as a catalogue overlay.
 *
 * Upstream bakes the signed-in member's `user_state` into every
 * `/stream/library/*` payload, so the catalogue routes do the same through
 * `lib/media/state-overlay`. Tombstone rows are expanded here into the
 * overlay's `cleared` keys instead of being read as state: a cleared row
 * carries no position, and treating it as one would let the seeded demo value
 * fall back through (`row.position_ticks || state.position_ticks`).
 */
export async function stateOverlay(userId: number): Promise<StateOverlay> {
  const rows = await prisma.mediaPlaybackState.findMany({
    where: { userId },
    select: { itemType: true, itemId: true, mediaId: true, played: true, positionTicks: true, progressPct: true, cleared: true },
    take: MAX_PLAYBACK_STATES,
  });
  const overlay: StateOverlay = { rows: new Map<string, OverlayRow>(), cleared: new Set() };
  for (const row of rows) {
    if (row.cleared) {
      // One clear can stand for a whole subtree, so the keys it covers are the
      // same ones the browser mirror writes optimistically.
      for (const key of tombstoneKeys(row.itemType, row.itemId, row.mediaId)) {
        overlay.cleared.add(key);
      }
      continue;
    }
    overlay.rows.set(row.itemId, {
      item_id: row.itemId,
      played: row.played,
      position_ticks: Number(row.positionTicks),
      progress_pct: row.progressPct,
    });
  }
  return overlay;
}

export type PlaybackStateRow = {
  item_type: MediaItemType;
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

function toRow(row: {
  itemType: string;
  itemId: string;
  mediaId: string;
  seasonId: string | null;
  // Prisma maps BIGINT to a JS bigint; every consumer wants a plain number.
  positionTicks: bigint | number;
  progressPct: number;
  durationSec: number;
  played: boolean;
  hidden: boolean;
  updatedAt: Date;
}): PlaybackStateRow {
  return {
    item_type: row.itemType as MediaItemType,
    item_id: row.itemId,
    media_id: row.mediaId,
    season_id: row.seasonId,
    // Number() is safe here: ticks stay far below MAX_SAFE_INTEGER.
    position_ticks: Number(row.positionTicks),
    progress_pct: row.progressPct,
    duration_sec: row.durationSec,
    played: row.played,
    hidden: row.hidden,
    updated_at: row.updatedAt.toISOString(),
  };
}

export type MediaStateBootstrap = {
  favorites: Record<FavoriteItemType, string[]>;
  states: PlaybackStateRow[];
  hidden: string[];
  /** Tombstone keys: the ids (and subtrees) the account explicitly cleared. */
  cleared: string[];
};

/**
 * One round trip for the client store.
 *
 * The library pages read favourites and watch state synchronously while
 * rendering, so the shell hydrates everything once after login instead of
 * firing a request per card.
 */
export async function getMediaStateBootstrap(userId: number): Promise<MediaStateBootstrap> {
  const [favorites, states] = await Promise.all([
    prisma.mediaFavorite.findMany({
      where: { userId },
      select: { itemType: true, itemId: true },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.mediaPlaybackState.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take: MAX_PLAYBACK_STATES,
    }),
  ]);

  const grouped: Record<FavoriteItemType, string[]> = { movie: [], tv: [], person: [] };
  for (const row of favorites) {
    if (isFavoriteItemType(row.itemType)) grouped[row.itemType].push(row.itemId);
  }

  // Tombstones travel as `cleared` keys, never as state rows: the client mirror
  // would otherwise read a zeroed row and fall back to the seeded position.
  const live = states.filter((row) => !row.cleared);
  const cleared = new Set<string>();
  for (const row of states) {
    if (!row.cleared) continue;
    for (const key of tombstoneKeys(row.itemType, row.itemId, row.mediaId)) cleared.add(key);
  }

  const mapped = live.map(toRow);
  const hidden = Array.from(new Set(mapped.filter((row) => row.hidden).map((row) => row.media_id)));
  return { favorites: grouped, states: mapped, hidden, cleared: [...cleared] };
}
