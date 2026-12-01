/**
 * Wire shape of `GET /stream/me/playback-states`.
 *
 * Split out from `lib/media/feed.ts` (the server read model, which pulls in
 * Prisma) so the browser can import the types without dragging the database
 * into its bundle. Upstream answers this endpoint with two grouped arrays
 * rather than a flat list of stored rows, and its home page maps them straight
 * into the "继续观看" and "下一集" rails.
 */

import type { MediaUserState } from './types';

/** Upstream's `user_state` on a resume row, plus its own timestamp field. */
export type FeedResumeState = MediaUserState & { last_played_at: string | null };

/** One continue-watching pointer: a movie, or the episode of a series. */
export type FeedResumeItem = {
  item_type: 'movie' | 'episode';
  item_id: string;
  media_id: string;
  title: string;
  /** Series only: `S1E1 集名`, upstream's own formatting. */
  subtitle?: string;
  poster_path: string;
  fanart_path?: string;
  thumb_path?: string;
  duration: number;
  user_state: FeedResumeState;
};

/** One "下一集" pointer: the next unwatched episode of a series. */
export type FeedNextUpItem = {
  episode_id: string;
  media_id: string;
  series_title: string;
  season_number: number;
  episode_number: number;
  episode_title: string;
  thumb_path?: string;
  poster_path: string;
  duration: number;
};

export type PlaybackFeedEntry = {
  media_id: string;
  title: string;
  resume: FeedResumeItem | null;
  next_up: FeedNextUpItem | null;
};

export type PlaybackFeed = {
  resume: PlaybackFeedEntry[];
  next_up: PlaybackFeedEntry[];
};

export const EMPTY_FEED: PlaybackFeed = { resume: [], next_up: [] };
