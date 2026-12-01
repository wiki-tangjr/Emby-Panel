/**
 * The signed-in account's "继续观看" / "下一集" feed.
 *
 * Upstream's `GET /stream/me/playback-states?page_size=12` is not a flat list
 * of stored rows: it answers with two grouped arrays, each entry carrying the
 * title plus its `resume` and/or `next_up` pointer
 * (`{ media_id, title, resume, next_up }`). The home page maps them straight
 * into the two 16:9 rows, so this module reproduces that shape field for
 * field, including upstream's `subtitle` (`S1E1 集名`) and `series_title`
 * spellings.
 *
 * Viewing history comes exclusively from this account's MediaPlaybackState
 * rows. Catalogue seed progress is demonstration data, never user activity.
 * A title the account removed from the row (`hidden`) is dropped.
 *
 * The catalogue is static, so the read model is built once per process and
 * only the account rows are re-queried per request; `invalidatePlaybackFeed`
 * drops it after an ingest.
 */

import { prisma } from '@/lib/prisma';

import { overlayUserState, tombstoneKeys, type StateOverlay } from './state-overlay';
import type { PlaybackFeed, PlaybackFeedEntry } from './feed-shape';
import type { MediaUserState } from './types';

// Re-exported for the route and the scripts that assert the wire shape; the
// declarations themselves live in `feed-shape.ts` so the browser can import
// them without Prisma.
export { EMPTY_FEED } from './feed-shape';
export type {
  FeedNextUpItem,
  FeedResumeItem,
  FeedResumeState,
  PlaybackFeed,
  PlaybackFeedEntry,
} from './feed-shape';

/* ------------------------------------------------------------------ */
/* Static catalogue snapshot                                           */
/* ------------------------------------------------------------------ */

type EpisodeNode = {
  id: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  duration: number;
  thumbPath: string | null;
};

type ItemNode = {
  id: string;
  type: 'movie' | 'tv';
  title: string;
  posterPath: string;
  fanartPath: string;
  duration: number;
  ord: number;
  /** Series only, already in `season_number, episode_number` order. */
  episodes: EpisodeNode[];
};

let snapshot: ItemNode[] | null = null;
let snapshotPromise: Promise<ItemNode[]> | null = null;

/** Drops the cached catalogue; call after a re-ingest or a seed run. */
export function invalidatePlaybackFeed() {
  snapshot = null;
  snapshotPromise = null;
}

async function loadSnapshot(): Promise<ItemNode[]> {
  if (snapshot) return snapshot;
  if (snapshotPromise) return snapshotPromise;

  snapshotPromise = (async () => {
    const [items, seasons, episodes] = await Promise.all([
      prisma.mediaItem.findMany({
        select: {
          id: true,
          type: true,
          title: true,
          posterPath: true,
          fanartPath: true,
          duration: true,
          ord: true,
        },
        orderBy: { ord: 'asc' },
      }),
      prisma.mediaSeason.findMany({ select: { id: true, tvId: true } }),
      prisma.mediaEpisode.findMany({
        select: {
          id: true,
          seasonId: true,
          seasonNumber: true,
          episodeNumber: true,
          title: true,
          duration: true,
          thumbPath: true,
        },
      }),
    ]);

    const tvOfSeason = new Map<string, string>();
    for (const season of seasons) tvOfSeason.set(season.id, season.tvId);

    const episodesByTv = new Map<string, EpisodeNode[]>();
    for (const row of episodes) {
      const tvId = tvOfSeason.get(row.seasonId);
      if (!tvId) continue;
      const list = episodesByTv.get(tvId);
      const node: EpisodeNode = {
        id: row.id,
        seasonNumber: row.seasonNumber,
        episodeNumber: row.episodeNumber,
        title: row.title,
        duration: row.duration,
        thumbPath: row.thumbPath,
      };
      if (list) list.push(node);
      else episodesByTv.set(tvId, [node]);
    }
    for (const list of episodesByTv.values()) {
      list.sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
    }

    const nodes: ItemNode[] = items.map((row) => ({
      id: row.id,
      type: row.type === 'tv' ? 'tv' : 'movie',
      title: row.title,
      posterPath: row.posterPath,
      fanartPath: row.fanartPath,
      duration: row.duration,
      ord: row.ord,
      episodes: row.type === 'tv' ? episodesByTv.get(row.id) ?? [] : [],
    }));

    snapshot = nodes;
    snapshotPromise = null;
    return nodes;
  })();

  return snapshotPromise;
}

/* ------------------------------------------------------------------ */
/* Feed                                                                */
/* ------------------------------------------------------------------ */

const EMPTY_WATCH_STATE: MediaUserState = { played: false, progress_pct: 0, position_ticks: 0 };

/** `S1E1 集名`, the subtitle upstream puts under a series resume card. */
function episodeSubtitle(seasonNumber: number, episodeNumber: number, title: string) {
  return `S${seasonNumber}E${episodeNumber} ${title}`.trim();
}

/**
 * Both rows for one signed-in account.
 *
 * Continue-watching entries are ordered newest first (`last_played_at` desc).
 * Untouched series never enter next-up, including after history is cleared.
 */
export async function listPlaybackFeed(userId: number, pageSize = 12): Promise<PlaybackFeed> {
  const take = Math.min(Math.max(Math.trunc(Number(pageSize) || 12), 1), 100);
  const [items, rows] = await Promise.all([
    loadSnapshot(),
    prisma.mediaPlaybackState.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
    }),
  ]);

  const overlay: StateOverlay = { rows: new Map(), cleared: new Set() };
  const touched = new Map<string, string>();
  const hidden = new Set<string>();
  for (const row of rows) {
    if (row.cleared) {
      // A clear applies to the whole subtree, including older child rows.
      for (const key of tombstoneKeys(row.itemType, row.itemId, row.mediaId)) overlay.cleared.add(key);
      continue;
    }
    overlay.rows.set(row.itemId, {
      item_id: row.itemId,
      played: row.played,
      position_ticks: Number(row.positionTicks),
      progress_pct: row.progressPct,
    });
    touched.set(row.itemId, row.updatedAt.toISOString());
    // "移除" flags the title, so both rows drop every entry belonging to it.
    if (row.hidden) hidden.add(row.mediaId);
  }

  const resume: PlaybackFeedEntry[] = [];
  const nextUp: PlaybackFeedEntry[] = [];

  for (const item of items) {
    if (hidden.has(item.id)) continue;

    if (item.type === 'movie') {
      const state = overlayUserState(EMPTY_WATCH_STATE, item.id, item.duration, overlay);
      if (state.played || state.progress_pct <= 0) continue;
      resume.push({
        media_id: item.id,
        title: item.title,
        resume: {
          item_type: 'movie',
          item_id: item.id,
          media_id: item.id,
          title: item.title,
          poster_path: item.posterPath,
          fanart_path: item.fanartPath,
          duration: item.duration,
          user_state: { ...state, last_played_at: touched.get(item.id) ?? null },
        },
        next_up: null,
      });
      continue;
    }

    let pointer: EpisodeNode | null = null;
    let pointerState: MediaUserState | null = null;
    let nextEpisode: EpisodeNode | null = null;
    let hasViewingActivity = false;
    for (const episode of item.episodes) {
      const state = overlayUserState(
        EMPTY_WATCH_STATE,
        episode.id,
        episode.duration,
        overlay
      );
      if (state.played || state.progress_pct > 0) hasViewingActivity = true;
      if (state.played) continue;
      if (!pointer && state.progress_pct > 0) {
        pointer = episode;
        pointerState = state;
        continue;
      }
      if (!nextEpisode) nextEpisode = episode;
    }

    if (pointer && pointerState) {
      resume.push({
        media_id: item.id,
        title: item.title,
        resume: {
          item_type: 'episode',
          item_id: pointer.id,
          media_id: item.id,
          title: item.title,
          subtitle: episodeSubtitle(pointer.seasonNumber, pointer.episodeNumber, pointer.title),
          poster_path: item.posterPath,
          thumb_path: pointer.thumbPath ?? undefined,
          duration: pointer.duration,
          user_state: { ...pointerState, last_played_at: touched.get(pointer.id) ?? null },
        },
        next_up: null,
      });
      continue;
    }

    if (hasViewingActivity && nextEpisode) {
      nextUp.push({
        media_id: item.id,
        title: item.title,
        resume: null,
        next_up: {
          episode_id: nextEpisode.id,
          media_id: item.id,
          series_title: item.title,
          season_number: nextEpisode.seasonNumber,
          episode_number: nextEpisode.episodeNumber,
          episode_title: nextEpisode.title,
          thumb_path: nextEpisode.thumbPath ?? undefined,
          poster_path: item.posterPath,
          duration: nextEpisode.duration,
        },
      });
    }
  }

  // Newest personal viewing activity first.
  resume.sort((a, b) => {
    const left = a.resume?.user_state.last_played_at;
    const right = b.resume?.user_state.last_played_at;
    if (left && right) return left < right ? 1 : -1;
    if (left) return -1;
    if (right) return 1;
    return 0;
  });

  return { resume: resume.slice(0, take), next_up: nextUp.slice(0, take) };
}
