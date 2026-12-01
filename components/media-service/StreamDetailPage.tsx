'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { Check, ChevronLeft, ChevronRight, Eye, Heart, Play, Star, Trash2 } from 'lucide-react';
import LazyImage from './LazyImage';
import { RowArrow, useRowScroll } from './ScrollRow';
import { MediaAccessGate, useMediaService } from './MediaServiceShell';
import { useFavoriteIds, usePlayStateVersion } from './use-play-state';
import { onGlassMouseMove } from '@/lib/ripple';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import {
  fetchAllEpisodes,
  fetchEpisodes,
  fetchMedia,
  fetchSeasons,
  fetchTvPlaybackState,
} from '@/lib/media/catalog-store';
import { formatDuration, formatRating, formatTicks, mediaImage } from '@/lib/media/format';
import type {
  MediaCredit,
  MediaEpisode,
  MediaLibraryItem,
  MediaPlaybackState,
  MediaSeason,
  MediaType,
} from '@/lib/media/types';
import { setFavorite, setPlayed } from '@/lib/media-state-client';
import { useCatalogQuery } from './use-catalog-query';
import PlaySourceDialog, {
  episodePlayTarget,
  moviePlayTarget,
  type PlaySourceTarget,
} from './PlaySourceDialog';

/** Upstream pages episodes 50 at a time (`const N = 50`). */
const EPISODE_PAGE_SIZE = 50;

/** Upstream `B`: collapse blank lines / ideographic breaks into paragraphs. */
function normalizeDescription(value: string) {
  return value
    .replace(/\r\n?/g, '\n')
    .split(/\n+|\s*　{2,}/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Port of upstream's DetailShared + movie-detail + tv-detail
 * (assets/DetailShared-DI228O5l.js, movie-detail-*.js, tv-detail-*.js).
 *
 * Every size, offset, radius and easing is upstream verbatim; the ink/gold
 * palette reads the semantic `.lib-*` classes so the light theme repaints the
 * whole page, while text painted *on* artwork stays constant-dark.
 */
export default function StreamDetailPage({ id, type }: { id: string; type: MediaType }) {
  const router = useRouter();
  const { hasAccess, loading } = useMediaService();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  // Bumps on every favourite / watch-state mutation, which re-reads the title
  // and its resume pointer - upstream refetches on the same mutations.
  const version = usePlayStateVersion();
  const favorites = useFavoriteIds();
  const [playTarget, setPlayTarget] = useState<PlaySourceTarget | null>(null);

  const itemQuery = useCatalogQuery(() => fetchMedia(id, type), {
    enabled: Boolean(id),
    deps: [id, type, version],
  });
  const item = itemQuery.data;

  const playbackQuery = useCatalogQuery(() => fetchTvPlaybackState(id), {
    enabled: Boolean(id) && type === 'tv',
    deps: [id, type, version],
  });
  const playback = type === 'tv' ? playbackQuery.data ?? null : null;

  // Upstream scrolls back to the top whenever the title changes.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [id, type]);

  if (loading) return null;
  if (!hasAccess) return <MediaAccessGate />;
  if (!item) {
    if (itemQuery.pending) return <DetailSkeleton />;
    return (
      <div className="mx-auto max-w-xl px-6 pt-[calc(var(--header-h)+96px)] text-center">
        <div className="lib-notfound-text text-lg">{copy.detail.notFound}</div>
        <Link href="/stream" className="lib-gold-link mt-4 inline-block">
          {copy.detail.backHome}
        </Link>
      </div>
    );
  }

  const startPlayback = ({ assetId, lineId }: { assetId: string; lineId: string }) => {
    if (!playTarget) return;
    const params = new URLSearchParams({ media: item.id });
    if (playTarget.kind === 'episode') params.set('ep', playTarget.id);
    if (assetId) params.set('asset', assetId);
    if (lineId) params.set('line', lineId);
    router.push(`/stream/play?${params.toString()}`);
  };

  const play = (episode?: MediaEpisode) => {
    if (item.type === 'movie') {
      setPlayTarget(moviePlayTarget(item));
      return;
    }
    if (episode) setPlayTarget(episodePlayTarget(item, episode));
  };

  const playResumeEpisode = () => {
    if (item.type === 'movie') {
      play();
      return;
    }
    const preferredId = (playback?.resume ?? playback?.next_up)?.episode_id;
    void fetchAllEpisodes(item.id)
      .then((episodes) => {
        const picked =
          (preferredId ? episodes.find((episode) => episode.id === preferredId) : undefined) ??
          episodes.find((episode) => !episode.user_state.played) ??
          episodes[0];
        if (picked) play(picked);
      })
      .catch(() => undefined);
  };

  return (
    <div>
      <DetailHero item={item} copy={copy.detail} />
      <section className="relative z-10 mx-auto -mt-6 max-w-[1500px] px-4 pb-24 sm:-mt-32 sm:px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[168px_minmax(0,1fr)] md:grid-cols-[220px_minmax(0,1fr)] lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-10">
          <DetailPoster item={item} copy={copy.detail} />
          <DetailInfo
            item={item}
            favorite={favorites.includes(item.id)}
            playback={playback}
            onPlay={playResumeEpisode}
            copy={copy.detail}
          />
        </div>
        <CreditsRow directors={item.directors ?? []} cast={item.cast ?? []} copy={copy.detail} />
        {item.type === 'tv' && (
          <EpisodeSection
            tvID={item.id}
            series={item}
            preferredSeasonID={playback?.resume?.season_id ?? playback?.next_up?.season_id}
            onPlayEpisode={(episode) => play(episode)}
            copy={copy.episodes}
            detailCopy={copy.detail}
          />
        )}
      </section>
      <PlaySourceDialog
        open={Boolean(playTarget)}
        target={playTarget}
        onOpenChange={(open) => {
          if (!open) setPlayTarget(null);
        }}
        onStart={startPlayback}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Hero + poster                                                       */
/* ------------------------------------------------------------------ */

/** Floating glass back button, pinned under the sticky header. */
function BackButton({ label }: { label: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => router.back()}
      onMouseMove={onGlassMouseMove}
      aria-label={label}
      className="btn-glass-icon absolute left-4 top-[calc(var(--header-h)+12px)] z-10 sm:left-6 lg:left-10"
    >
      <ChevronLeft className="h-5 w-5" strokeWidth={1.75} />
    </button>
  );
}

function DetailHero({
  item,
  copy,
}: {
  item: MediaLibraryItem;
  copy: (typeof mediaCopy)['zh']['library']['detail'];
}) {
  const art = mediaImage(item.fanart_path || item.poster_path);
  const isSeries = item.type === 'tv';

  return (
    <div className="relative h-[46vh] min-h-[340px] max-h-[720px] overflow-hidden sm:h-[56vh] sm:min-h-[440px] lg:h-[64vh]">
      {art ? (
        <div
          className="motion-safe:animate-ken-burns absolute inset-0 bg-cover bg-center"
          style={{ backgroundImage: `url(${art})` }}
        />
      ) : (
        <div className="lib-detail-hero-fallback absolute inset-0" />
      )}
      <div className="hero-vignette pointer-events-none absolute inset-0" />
      <div className="lib-detail-hero-grad-t pointer-events-none absolute inset-0" />
      <div className="lib-detail-hero-grad-r pointer-events-none absolute inset-0" />
      <BackButton label={copy.back} />
      <div className="absolute inset-x-0 bottom-12 z-10 mx-auto max-w-[1500px] px-4 sm:bottom-44 sm:px-6 lg:px-10">
        <div className="lib-gold-strong animate-fade-in mb-3 text-[12px] font-bold uppercase tracking-[.22em]">
          {isSeries ? copy.eyebrowSeries : copy.eyebrowMovie}
        </div>
        <h1 className="lib-hero-title font-display animate-hero-fade tracking-hero max-w-4xl text-[clamp(32px,8vw,82px)] font-bold leading-[0.95]">
          {item.title}
        </h1>
        {item.origin_title && item.origin_title !== item.title && (
          <div className="lib-hero-desc animate-fade-in mt-2.5 text-[15px] font-medium tracking-wide">
            {item.origin_title}
          </div>
        )}
      </div>
    </div>
  );
}

/** 2:3 poster column; hidden on mobile exactly like upstream. */
function DetailPoster({
  item,
  copy,
}: {
  item: MediaLibraryItem;
  copy: (typeof mediaCopy)['zh']['library']['detail'];
}) {
  const poster = mediaImage(item.poster_path || item.fanart_path);
  return (
    <div className="hidden min-w-0 sm:block">
      <div className="lib-card-frame aspect-[2/3] overflow-hidden rounded-xl shadow-card-hover ring-1 ring-white/[0.06]">
        {poster ? (
          // Hero poster is above the fold: load it eagerly, not lazily.
          <img src={poster} alt={copy.posterAlt(item.title)} className="h-full w-full object-cover" />
        ) : (
          <div className="lib-detail-hero-fallback grid h-full place-items-center px-4 text-center">
            <div>
              <div className="lib-ink-faint mb-2 text-[10px] font-bold uppercase tracking-[.22em]">
                {item.type === 'tv' ? copy.eyebrowSeries : copy.eyebrowMovie}
              </div>
              <div className="lib-ink-soft line-clamp-4 text-[15px] font-bold leading-tight">{item.title}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Info column                                                         */
/* ------------------------------------------------------------------ */

function DetailInfo({
  item,
  favorite,
  playback,
  onPlay,
  copy,
}: {
  item: MediaLibraryItem;
  favorite: boolean;
  playback: MediaPlaybackState | null;
  onPlay: () => void;
  copy: (typeof mediaCopy)['zh']['library']['detail'];
}) {
  const [expanded, setExpanded] = useState(false);
  const rating = formatRating(item.rating);
  const isSeries = item.type === 'tv';
  const resume = isSeries ? playback?.resume ?? null : null;
  const nextUp = isSeries ? playback?.next_up ?? null : null;
  const watching = isSeries ? !!resume : item.user_state.position_ticks > 0;
  const progress = resume?.progress_pct ?? item.user_state.progress_pct ?? 0;
  const played = item.user_state.played;
  const clampable = (item.description?.length ?? 0) > 90;

  return (
    <div className="min-w-0">
      <div className="lib-detail-meta animate-fade-in flex flex-wrap items-center gap-x-4 gap-y-2 text-[15px]">
        <span className="font-semibold tabular-nums">{item.release_year || copy.eyebrowMovie}</span>
        {formatDuration(item.duration) && <span className="lib-detail-meta-dim">{formatDuration(item.duration)}</span>}
        {isSeries && item.total_seasons ? (
          <span className="lib-detail-meta-dim">{copy.seasonsCount(item.total_seasons)}</span>
        ) : null}
        {rating && (
          <span className="lib-gold inline-flex items-center gap-1.5 font-semibold">
            <Star className="lib-gold-fill h-4 w-4" />
            {rating}
          </span>
        )}
        {item.genres.slice(0, 4).map((genre) => (
          <span key={genre.id} className="lib-genre-pill rounded-full px-2.5 py-0.5 text-[13px]">
            {genre.name}
          </span>
        ))}
      </div>

      {item.tagline && (
        <div className="lib-detail-meta animate-fade-in mt-5 text-[15px] italic sm:mt-6 sm:text-[17px]">
          “{item.tagline}”
        </div>
      )}

      {item.description && (
        <div className={clsx('animate-fade-in max-w-3xl sm:mt-6', item.tagline ? 'mt-3' : 'mt-4')}>
          <p
            className={clsx(
              'lib-detail-desc whitespace-pre-line text-[14.5px] leading-relaxed sm:text-[16px] sm:line-clamp-none',
              !expanded && 'line-clamp-3'
            )}
          >
            {normalizeDescription(item.description)}
          </p>
          {clampable && (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className="lib-gold mt-1.5 text-[13px] font-medium sm:hidden"
            >
              {expanded ? copy.collapse : copy.expand}
            </button>
          )}
        </div>
      )}

      {resume && (
        <div className="lib-resume-pill animate-fade-in mt-5 inline-flex max-w-full items-center gap-2 rounded-full px-3.5 py-2 text-[13.5px] font-medium">
          <Play className="h-3.5 w-3.5 fill-current" />
          <span className="truncate">
            {copy.resumePill(resume.season_number, resume.episode_number, resume.episode_title)}
          </span>
          <span className="shrink-0 tabular-nums">{resume.progress_pct}%</span>
        </div>
      )}

      <div className="animate-fade-in mt-5 flex items-center gap-2.5 sm:mt-7 sm:flex-wrap sm:gap-3">
        <button
          type="button"
          onClick={onPlay}
          onMouseMove={onGlassMouseMove}
          title={copy.chooseSource}
          className="btn-glass btn-glass-primary flex-1 justify-center px-5 py-3 text-[15px] sm:flex-none sm:px-7 sm:text-[16px]"
        >
          {watching && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0"
              style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
            >
              <span className="lib-progress-fill absolute inset-0" />
              <span className="lib-progress-edge absolute inset-y-0 right-0 w-px" />
            </span>
          )}
          <span className="relative inline-flex items-center gap-1.5 whitespace-nowrap sm:gap-2">
            <Play className="h-4 w-4 fill-current sm:h-[18px] sm:w-[18px]" />
            {watching ? (
              <>
                {copy.resumePrefix}{' '}
                <span className="lib-progress-percent font-bold tabular-nums">{Math.round(progress)}%</span>
              </>
            ) : isSeries && nextUp ? (
              copy.playNext
            ) : (
              copy.playNow
            )}
          </span>
        </button>

        <button
          type="button"
          onClick={() => void setFavorite(isSeries ? 'tv' : 'movie', item.id, !favorite)}
          onMouseMove={onGlassMouseMove}
          aria-pressed={favorite}
          aria-label={favorite ? copy.removeFavorite : copy.addFavorite}
          className={clsx(
            'btn-glass shrink-0 px-3.5 py-3 text-[14px] sm:px-5 sm:text-[16px]',
            favorite && 'lib-btn-gold'
          )}
        >
          <Heart className={clsx('h-[18px] w-[18px]', favorite && 'lib-btn-gold-fill')} strokeWidth={favorite ? 2 : 1.75} />
          <span className="hidden sm:inline">{favorite ? copy.favorited : copy.addFavorite}</span>
        </button>

        {(played || watching || (isSeries && !!nextUp)) && (
          <button
            type="button"
            onClick={() => void setPlayed(isSeries ? 'tv' : 'movie', item.id, false)}
            onMouseMove={onGlassMouseMove}
            aria-label={copy.removeAll}
            className="btn-glass lib-btn-gold lib-btn-danger-hover group/watch shrink-0 cursor-pointer px-3.5 py-3 text-[14px] sm:px-5 sm:text-[16px]"
          >
            <span className="relative grid h-4 w-4 place-items-center sm:h-[18px] sm:w-[18px]">
              <Eye className="col-start-1 row-start-1 h-4 w-4 opacity-100 transition-opacity duration-200 sm:opacity-100 sm:group-hover/watch:opacity-0 sm:h-[18px] sm:w-[18px]" strokeWidth={2} />
              <Trash2 className="col-start-1 row-start-1 h-4 w-4 opacity-0 transition-opacity duration-200 sm:group-hover/watch:opacity-100 sm:h-[18px] sm:w-[18px]" strokeWidth={2} />
            </span>
            <span className="hidden sm:grid">
              <span className="col-start-1 row-start-1 whitespace-nowrap transition-opacity duration-200 group-hover/watch:opacity-0">
                {played ? copy.watched : copy.watching}
              </span>
              <span className="col-start-1 row-start-1 absolute whitespace-nowrap opacity-0 transition-opacity duration-200 group-hover/watch:opacity-100">
                {copy.removeAll}
              </span>
            </span>
          </button>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Credits                                                             */
/* ------------------------------------------------------------------ */

/** Section heading with upstream's gold spine. */
export function SectionTitle({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="lib-section-title flex items-baseline gap-3 pl-3.5">
      <h3 className="lib-ink font-display text-[22px] font-bold tracking-tight lg:text-[24px]">{title}</h3>
      {sub && <span className="lib-ink-mute text-[13.5px] font-medium tabular-nums">{sub}</span>}
    </div>
  );
}

function CreditChip({ person, sub }: { person: MediaCredit; sub: string }) {
  const avatar = mediaImage(person.avatar_path);
  return (
    <Link
      href={`/stream/persons/${person.id}`}
      className="lib-chip-hover group -m-1 flex items-center gap-3 rounded-md p-1 transition-colors"
    >
      <div className="lib-avatar grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-full">
        {avatar ? (
          <LazyImage src={avatar} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="text-[14px] font-bold">{person.name.slice(0, 1)}</span>
        )}
      </div>
      <div className="min-w-0">
        <div className="lib-chip-name line-clamp-1 text-[15px] font-semibold">{person.name}</div>
        <div className="lib-ink-mute line-clamp-1 text-[12.5px]">{sub}</div>
      </div>
    </Link>
  );
}

export function CreditsRow({
  directors,
  cast,
  copy,
}: {
  directors: MediaCredit[];
  cast: MediaCredit[];
  copy: (typeof mediaCopy)['zh']['library']['detail'];
}) {
  const visibleCast = cast.slice(0, 12);
  if (!directors.length && !visibleCast.length) return null;

  return (
    <div className="mt-14">
      <SectionTitle title={copy.credits} sub={copy.creditsCount(directors.length + visibleCast.length)} />
      <div className="no-scrollbar mt-5 overflow-x-auto overflow-y-hidden">
        <div className="flex w-max items-center gap-8 pr-4">
          {directors.map((person) => (
            <CreditChip key={`d-${person.id}`} person={person} sub={copy.director} />
          ))}
          {visibleCast.map((person) => (
            <CreditChip
              key={`a-${person.id}`}
              person={person}
              sub={person.character ? copy.castIn(person.character) : copy.actor}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Seasons + episodes (tv only)                                        */
/* ------------------------------------------------------------------ */

function EpisodeSection({
  tvID,
  series,
  preferredSeasonID,
  onPlayEpisode,
  copy,
  detailCopy,
}: {
  tvID: string;
  series: MediaLibraryItem;
  preferredSeasonID?: string;
  onPlayEpisode: (episode: MediaEpisode) => void;
  copy: (typeof mediaCopy)['zh']['library']['episodes'];
  detailCopy: (typeof mediaCopy)['zh']['library']['detail'];
}) {
  const version = usePlayStateVersion();
  const seasonsQuery = useCatalogQuery(() => fetchSeasons(tvID), { deps: [tvID], initial: [] });
  const seasons = seasonsQuery.data ?? [];
  const [seasonID, setSeasonID] = useState('');
  const [page, setPage] = useState(1);
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');

  // Upstream jumps to the season holding the resume/next-up pointer.
  useEffect(() => {
    if (!seasons.length) return;
    const target = seasons.find((season) => season.id === preferredSeasonID)?.id ?? seasons[0]?.id ?? '';
    setSeasonID((current) => (current && seasons.some((season) => season.id === current) ? current : target));
  }, [preferredSeasonID, seasons]);

  useEffect(() => {
    setPage(1);
  }, [seasonID]);

  const season = seasons.find((entry) => entry.id === seasonID);
  const total = season?.total_episodes ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / EPISODE_PAGE_SIZE));

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  // Descending order reads the mirrored page, then flips it back in place.
  const dataPage = order === 'desc' && total > 0 ? Math.max(1, pageCount - page + 1) : page;
  const episodesQuery = useCatalogQuery(
    () =>
      season
        ? fetchEpisodes(tvID, season.id, dataPage, EPISODE_PAGE_SIZE)
        : Promise.resolve({ page: 1, page_size: EPISODE_PAGE_SIZE, total: 0, items: [] }),
    { enabled: Boolean(season), deps: [tvID, season?.id, dataPage, version] }
  );

  if (seasonsQuery.pending) return null;
  if (!seasons.length) return null;

  const result = episodesQuery.data ?? { items: [], total: 0 };
  const episodes = order === 'desc' ? [...result.items].reverse() : result.items;
  const episodeTotal = result.total || total;
  const pages = Math.max(1, Math.ceil(episodeTotal / EPISODE_PAGE_SIZE));

  return (
    <div className="mt-16">
      <div className="mb-4 flex items-end justify-between">
        <SectionTitle title={copy.title} sub={copy.seasonsCount(seasons.length)} />
        {season && <SeasonRemoveButton tvID={tvID} season={season} copy={detailCopy} />}
      </div>

      {seasons.length > 1 && (
        <SeasonTabs seasons={seasons} activeSeasonID={season?.id ?? ''} onSelect={setSeasonID} copy={copy} />
      )}

      {season?.description && (
        <p className="lib-detail-meta mb-6 max-w-3xl whitespace-pre-line text-[14px] leading-relaxed line-clamp-3 sm:text-[15px] sm:line-clamp-none">
          {normalizeDescription(season.description)}
        </p>
      )}

      {season && episodeTotal > 0 && (
        <EpisodePager
          episodes={episodes}
          total={episodeTotal}
          page={page}
          pageCount={pages}
          order={order}
          onPageChange={setPage}
          onOrderChange={(next) => {
            setOrder(next);
            setPage(1);
          }}
          onPlay={onPlayEpisode}
          copy={copy}
        />
      )}

      {episodes.length ? (
        <ul className="lib-ep-list mt-4 lg:grid lg:grid-cols-2 lg:gap-x-8">
          {episodes.map((episode) => (
            <EpisodeRow
              key={episode.id}
              episode={episode}
              onPlay={() => onPlayEpisode(episode)}
              copy={copy}
              seriesTitle={series.title}
            />
          ))}
        </ul>
      ) : (
        <div className="lib-panel-empty mt-4 rounded-xl px-6 py-12 text-center">{copy.noEpisodes}</div>
      )}
    </div>
  );
}

/** "观看记录" pill that turns into "移除整季" on hover (sm+). */
function SeasonRemoveButton({
  tvID,
  season,
  copy,
}: {
  tvID: string;
  season: MediaSeason;
  copy: (typeof mediaCopy)['zh']['library']['detail'];
}) {
  return (
    <button
      type="button"
      onClick={() => void setPlayed('season', season.id, false)}
      className="lib-season-remove group/season inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border px-4 text-[14px] font-semibold"
    >
      <span className="relative grid h-4 w-4 place-items-center">
        <Eye
          className="col-start-1 row-start-1 h-4 w-4 opacity-0 transition-opacity duration-200 sm:opacity-100 sm:group-hover/season:opacity-0"
          strokeWidth={2}
        />
        <Trash2
          className="col-start-1 row-start-1 h-4 w-4 opacity-100 transition-opacity duration-200 sm:opacity-0 sm:group-hover/season:opacity-100"
          strokeWidth={2}
        />
      </span>
      <span className="sm:hidden">{copy.removeAllSeason}</span>
      <span className="hidden sm:grid">
        <span className="col-start-1 row-start-1 whitespace-nowrap transition-opacity duration-200 group-hover/season:opacity-0">
          {copy.watchHistory}
        </span>
        <span className="col-start-1 row-start-1 absolute whitespace-nowrap opacity-0 transition-opacity duration-200 group-hover/season:opacity-100">
          {copy.removeAllSeason}
        </span>
      </span>
    </button>
  );
}

/** Horizontal season pills with upstream's edge arrows. */
function SeasonTabs({
  seasons,
  activeSeasonID,
  onSelect,
  copy,
}: {
  seasons: MediaSeason[];
  activeSeasonID: string;
  onSelect: (id: string) => void;
  copy: (typeof mediaCopy)['zh']['library']['episodes'];
}) {
  const { scrollerRef, edges, scrollBy } = useRowScroll(seasons.length);

  return (
    <div className="mb-5 flex items-center gap-2">
      <div ref={scrollerRef} className="no-scrollbar min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
        <div className="flex items-center gap-2 py-0.5">
          {seasons.map((season) => (
            <button
              key={season.id}
              type="button"
              onClick={() => onSelect(season.id)}
              aria-current={season.id === activeSeasonID ? 'true' : undefined}
              className={clsx(
                'h-9 shrink-0 rounded-full border px-4 text-[14px] font-semibold tabular-nums',
                season.id === activeSeasonID ? 'lib-pill-active' : 'lib-pill'
              )}
            >
              {copy.seasonLabel(season.season_number)}
            </button>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <PagerArrow dir="left" visible={edges.left} onClick={() => scrollBy(-1)} copy={copy} />
        <PagerArrow dir="right" visible={edges.right} onClick={() => scrollBy(1)} copy={copy} />
      </div>
    </div>
  );
}

/** Small chevron used by the season/page/chip scrollers (lg+ only). */
function PagerArrow({
  dir,
  visible,
  onClick,
  copy,
}: {
  dir: 'left' | 'right';
  visible: boolean;
  onClick: () => void;
  copy: (typeof mediaCopy)['zh']['library']['episodes'];
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!visible}
      aria-label={dir === 'left' ? copy.scrollLeft : copy.scrollRight}
      className={clsx(
        'lib-pill-nav hidden h-8 w-8 shrink-0 place-items-center rounded-lg border border-transparent lg:grid',
        !visible && 'cursor-default'
      )}
    >
      {dir === 'left' ? (
        <ChevronLeft className="h-4 w-4" strokeWidth={2} />
      ) : (
        <ChevronRight className="h-4 w-4" strokeWidth={2} />
      )}
    </button>
  );
}

/** Page-range chips + asc/desc toggle, then the episode-number chip row. */
function EpisodePager({
  episodes,
  total,
  page,
  pageCount,
  order,
  onPageChange,
  onOrderChange,
  onPlay,
  copy,
}: {
  episodes: MediaEpisode[];
  total: number;
  page: number;
  pageCount: number;
  order: 'asc' | 'desc';
  onPageChange: (page: number) => void;
  onOrderChange: (order: 'asc' | 'desc') => void;
  onPlay: (episode: MediaEpisode) => void;
  copy: (typeof mediaCopy)['zh']['library']['episodes'];
}) {
  const labels = useMemo(
    () =>
      Array.from({ length: pageCount }, (_, index) => {
        const current = index + 1;
        const from = order === 'asc' ? (current - 1) * EPISODE_PAGE_SIZE + 1 : Math.max(1, total - current * EPISODE_PAGE_SIZE + 1);
        const to = order === 'asc' ? Math.min(current * EPISODE_PAGE_SIZE, total) : total - (current - 1) * EPISODE_PAGE_SIZE;
        return { page: current, label: `${from}-${to}` };
      }),
    [pageCount, total, order]
  );
  const { scrollerRef: pageRef, edges: pageEdges, scrollBy: pageScroll } = useRowScroll(pageCount);
  const { scrollerRef: chipRef, edges: chipEdges, scrollBy: chipScroll } = useRowScroll(episodes.length);

  return (
    <div className="space-y-2">
      <div className="lib-panel flex items-center overflow-hidden rounded-xl">
        <div ref={pageRef} className="no-scrollbar min-w-0 flex-1 overflow-x-auto overflow-y-hidden px-3 py-2">
          <div className="flex shrink-0 items-center gap-1.5">
            {labels.map((entry) => (
              <button
                key={entry.page}
                type="button"
                onClick={() => onPageChange(entry.page)}
                aria-current={entry.page === page ? 'true' : undefined}
                className={clsx(
                  'h-8 shrink-0 rounded-full border px-3 text-[12.5px] font-semibold tabular-nums',
                  entry.page === page ? 'lib-pill-active' : 'lib-pill'
                )}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>
        <div className="lib-panel-divider flex shrink-0 items-center gap-0.5 px-2 py-2">
          <PagerArrow dir="left" visible={pageEdges.left} onClick={() => pageScroll(-1)} copy={copy} />
          <PagerArrow dir="right" visible={pageEdges.right} onClick={() => pageScroll(1)} copy={copy} />
          <div className="lib-panel-rule mx-1 h-4 w-px shrink-0" />
          {(['asc', 'desc'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => onOrderChange(value)}
              aria-pressed={order === value}
              className={clsx(
                'h-7 rounded-lg border px-3 text-[12px] font-semibold transition-colors',
                order === value ? 'lib-pill-active' : 'lib-pill border-transparent'
              )}
            >
              {value === 'asc' ? copy.asc : copy.desc}
            </button>
          ))}
        </div>
      </div>

      <div className="lib-panel flex items-center overflow-hidden rounded-xl">
        <div ref={chipRef} className="no-scrollbar min-w-0 flex-1 overflow-x-auto overflow-y-hidden px-3 py-2">
          <div className="flex shrink-0 items-center gap-1.5">
            {episodes.map((episode) => {
              const played = episode.user_state.played;
              const pct = episode.user_state.progress_pct ?? 0;
              const watching = !played && pct > 0;
              return (
                <button
                  key={episode.id}
                  type="button"
                  onClick={() => onPlay(episode)}
                  aria-label={`${copy.seasonLabel(episode.season_number)} ${episode.episode_number}`}
                  className={clsx(
                    'relative grid h-8 min-w-9 shrink-0 place-items-center overflow-hidden rounded-md border px-2 text-[12.5px] font-semibold tabular-nums',
                    watching ? 'lib-ep-chip-active' : played ? 'lib-ep-chip-played' : 'lib-ep-chip'
                  )}
                >
                  {watching && (
                    <span
                      aria-hidden="true"
                      className="lib-ep-chip-fill absolute inset-y-0 left-0"
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                    />
                  )}
                  <span className="relative z-10">{episode.episode_number}</span>
                  {played && (
                    <Check aria-hidden="true" className="lib-gold absolute bottom-0.5 right-0.5 z-10 h-2.5 w-2.5" strokeWidth={2.5} />
                  )}
                  {watching && <span aria-hidden="true" className="lib-ep-chip-dot absolute right-0.5 top-0.5 z-10 h-1.5 w-1.5 rounded-full" />}
                </button>
              );
            })}
          </div>
        </div>
        <div className="lib-panel-divider flex shrink-0 items-center gap-0.5 px-2 py-2">
          <PagerArrow dir="left" visible={chipEdges.left} onClick={() => chipScroll(-1)} copy={copy} />
          <PagerArrow dir="right" visible={chipEdges.right} onClick={() => chipScroll(1)} copy={copy} />
        </div>
      </div>
    </div>
  );
}

/** One episode row: index badge, 16:9 still, metadata, watched toggle. */
function EpisodeRow({
  episode,
  onPlay,
  copy,
  seriesTitle,
}: {
  episode: MediaEpisode;
  onPlay: () => void;
  copy: (typeof mediaCopy)['zh']['library']['episodes'];
  seriesTitle: string;
}) {
  const still = mediaImage(episode.thumb_path);
  const played = episode.user_state.played;
  const pct = episode.user_state.progress_pct ?? 0;
  const watching = !played && pct > 0;
  const duration = formatDuration(episode.duration);

  return (
    <li
      id={`ep-${episode.id}`}
      role="button"
      tabIndex={0}
      title={`${seriesTitle} · ${copy.seasonLabel(episode.season_number)}`}
      onClick={onPlay}
      onKeyDown={(event) => {
        if (event.currentTarget === event.target && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          onPlay();
        }
      }}
      className="lib-ep-row group/ep scroll-mt-28 flex cursor-pointer items-center gap-3 px-2 py-4 sm:gap-4"
    >
      <div className="flex w-11 shrink-0 flex-col items-center gap-1.5">
        <div
          className={clsx(
            'relative grid h-9 w-11 place-items-center rounded-md border text-[18px] font-bold tabular-nums',
            played ? 'lib-ep-num-played' : watching ? 'lib-ep-num-active' : 'lib-ep-num'
          )}
        >
          {String(episode.episode_number).padStart(2, '0')}
          {played && <Check aria-hidden="true" className="lib-ep-num-check absolute bottom-0.5 right-0.5 h-2.5 w-2.5" strokeWidth={3} />}
        </div>
        {watching && (
          <div aria-hidden="true" className="lib-ep-num-track h-1 w-11 overflow-hidden rounded-full">
            <div className="lib-ep-num-bar h-full" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
          </div>
        )}
      </div>

      <div className="lib-card-frame relative hidden aspect-[16/9] w-40 shrink-0 overflow-hidden rounded-md sm:block lg:w-52">
        {still ? (
          <LazyImage
            src={still}
            alt={copy.stillAlt(episode.title)}
            className="h-full w-full object-cover transition-transform duration-300 group-hover/ep:scale-[1.04]"
          />
        ) : (
          <div className="lib-ep-thumb-fallback grid h-full place-items-center px-3 text-center text-[12px] font-semibold">
            EP {episode.episode_number}
          </div>
        )}
        <div className="absolute inset-0 grid place-items-center opacity-0 transition-opacity duration-200 group-hover/ep:opacity-100">
          <span className="lib-ep-thumb-shade absolute inset-0" aria-hidden="true" />
          <div className="lib-art-play-ring relative grid h-11 w-11 place-items-center rounded-full">
            <Play className="h-4 w-4 fill-current" />
          </div>
        </div>
        {watching && (
          <div className="lib-art-progress-track absolute inset-x-0 bottom-0 h-[3px]">
            <div className="lib-art-progress-bar h-full" style={{ width: `${pct}%` }} />
          </div>
        )}
        {episode.has_versions > 0 && (
          <div className="lib-art-badge absolute right-2 top-2 rounded-full px-2 py-0.5 text-[11px] font-semibold">
            {copy.versions(episode.has_versions)}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <div className={clsx('line-clamp-1 text-[16px] font-semibold', played ? 'lib-ink-soft' : 'lib-ink')}>
            {episode.title || copy.episodeFallback(episode.episode_number)}
          </div>
          {duration && <div className="lib-ink-mute text-[13px]">{duration}</div>}
          {episode.air_date && (
            <div className="lib-ink-faint text-[13px] tabular-nums">{episode.air_date.slice(0, 10)}</div>
          )}
          {watching && (
            <div className="lib-gold text-[13px] font-semibold tabular-nums">
              {copy.watchedPct(pct)}
              {episode.user_state.position_ticks > 0 ? ` · ${formatTicks(episode.user_state.position_ticks)}` : ''}
            </div>
          )}
          {played && <div className="lib-ink-faint text-[13px] font-semibold">{copy.watchedLabel}</div>}
        </div>
        {episode.description && (
          <div
            className={clsx(
              'mt-1 line-clamp-1 text-[13px] leading-relaxed sm:mt-1.5 sm:line-clamp-2 sm:text-[14px]',
              played ? 'lib-ink-mute' : 'lib-ink-soft'
            )}
          >
            {episode.description}
          </div>
        )}
      </div>

      <button
        type="button"
        title={played || watching ? copy.removeRecord : copy.markWatched}
        aria-label={played || watching ? copy.removeRecord : copy.markWatched}
        onClick={(event) => {
          event.stopPropagation();
          void setPlayed('episode', episode.id, !(played || watching));
        }}
        className={clsx(
          'ml-1 grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-full border transition-all duration-200',
          'opacity-100 sm:opacity-0 sm:group-hover/ep:opacity-100 sm:focus-visible:opacity-100',
          played || watching ? 'lib-ep-toggle-on' : 'lib-ep-toggle'
        )}
      >
        {played || watching ? (
          <Trash2 className="h-4 w-4" strokeWidth={1.85} />
        ) : (
          <Eye className="h-4 w-4" strokeWidth={1.85} />
        )}
      </button>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Loading skeleton (upstream's `Y`)                                   */
/* ------------------------------------------------------------------ */

export function DetailSkeleton() {
  return (
    <div className="pt-[var(--header-h)]">
      <div className="lib-card-frame h-[60vh] animate-pulse" />
      <div className="mx-auto -mt-8 grid max-w-[1500px] grid-cols-1 gap-4 px-4 sm:-mt-24 sm:grid-cols-[168px_minmax(0,1fr)] sm:px-6 lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-10 lg:px-10">
        <div className="lib-skeleton-soft hidden aspect-[2/3] animate-pulse rounded-xl sm:block" />
        <div className="space-y-4 pt-8">
          <div className="lib-skeleton-soft h-5 w-56 animate-pulse rounded-full" />
          <div className="lib-skeleton-soft h-24 max-w-3xl animate-pulse rounded-xl" />
          <div className="lib-skeleton-soft h-12 w-52 animate-pulse rounded-full" />
        </div>
      </div>
    </div>
  );
}
