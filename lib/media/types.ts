/**
 * Media catalogue payload shapes.
 *
 * Every type here mirrors upstream's `/api/v1/stream/library/*` payloads field
 * for field (see docs/upstream-frontend-spec.md), so the server catalogue
 * (`lib/media/catalog.ts`), the wire format (`app/api/stream/library/*`) and the
 * browser mirror (`lib/media/catalog-store.ts`) all speak one language.
 *
 * These are pure type declarations: importing this module adds nothing to the
 * client bundle.
 */

export type MediaType = 'movie' | 'tv';

export type MediaCollection = {
  id: string;
  name: string;
  media_type: MediaType;
  ord: number;
  item_count: number;
};

export type MediaGenre = { id: number; name: string; slug: string };

export type MediaUserState = {
  played: boolean;
  position_ticks: number;
  progress_pct: number;
};

export type MediaCredit = {
  id: string;
  name: string;
  /** Cast only: the role this person plays. */
  character?: string;
  avatar_path?: string;
};

export type MediaSeason = {
  id: string;
  season_number: number;
  total_episodes: number;
  description?: string;
};

export type MediaEpisode = {
  id: string;
  season_id: string;
  season_number: number;
  episode_number: number;
  title: string;
  description?: string;
  /** Seconds. */
  duration: number;
  thumb_path?: string;
  air_date?: string;
  has_versions: number;
  user_state: MediaUserState;
};

/** Upstream `/stream/tv/:id/playback-state` resume / next_up pointers. */
export type PlaybackPointer = {
  season_id: string;
  season_number: number;
  episode_id: string;
  episode_number: number;
  episode_title: string;
  thumb_path?: string;
  progress_pct: number;
  position_ticks: number;
};

export type MediaPlaybackState = {
  resume: PlaybackPointer | null;
  next_up: PlaybackPointer | null;
};

export type MediaLibraryItem = {
  id: string;
  type: MediaType;
  title: string;
  origin_title: string;
  description: string;
  release_date: string;
  release_year: number;
  /** Upstream stores TMDB-style 0-100; `formatRating` divides by 10. */
  rating: number;
  poster_path: string;
  fanart_path: string;
  /** Seconds. */
  duration: number;
  has_versions: number;
  asset_updated_at: string;
  genres: MediaGenre[];
  user_state: MediaUserState;
  /** Our own addition: collections this title belongs to. */
  collection_ids: string[];
  /** Our own addition: 0-100 popularity used by the /stream/hot ranking. */
  hot: number;
  tagline?: string;
  total_seasons?: number;
  directors: MediaCredit[];
  cast: MediaCredit[];
};

export type MediaPerson = {
  id: string;
  name: string;
  avatar_path: string;
  known_for: string;
  item_ids: string[];
};

export type SortKey = 'release_date' | 'title' | 'rating' | 'asset_updated_at' | 'hot';
export type SortOrder = 'asc' | 'desc';

export type ItemPage = {
  page: number;
  page_size: number;
  total: number;
  items: MediaLibraryItem[];
};

export type ResumeEntry = {
  kind: 'continue';
  id: string;
  title: string;
  subtitle: string;
  image: string;
  duration: number;
  href: string;
  progressPct: number;
  positionTicks: number;
  removeType: MediaType;
  removeID: string;
};

export type NextUpEntry = {
  kind: 'next-up';
  id: string;
  title: string;
  subtitle: string;
  image: string;
  duration: number;
  href: string;
  progressPct: number;
  positionTicks: number;
  removeType: MediaType;
  removeID: string;
};

export type EpisodePage = {
  page: number;
  page_size: number;
  total: number;
  items: MediaEpisode[];
};
