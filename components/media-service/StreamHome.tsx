'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { Play, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import LazyImage from './LazyImage';
import ScrollRow, { RowArrow, useRowScroll } from './ScrollRow';
import StreamHero from './StreamHero';
import { useSpotlight } from './use-spotlight';
import { MediaAccessGate, useMediaService } from './MediaServiceShell';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import { formatDuration, formatTicks, mediaImage } from '@/lib/media/format';
import type { MediaCollection, MediaLibraryItem, NextUpEntry, ResumeEntry } from '@/lib/media/types';
import type { PlaybackFeed } from '@/lib/media/feed-shape';
import {
  fetchCollectionItems,
  fetchCollections,
  fetchHot,
  fetchPlaybackFeed,
} from '@/lib/media/catalog-store';
import { hiddenMediaIds, hideResume, titleFavoriteIds } from '@/lib/media-state-client';
import { useCatalogQuery } from './use-catalog-query';
import { LoadFailureNotice, PanelLoadFailure } from '@/components/user-center/LoadFailure';

type RowItem = ResumeEntry | NextUpEntry;

/** Upstream's hero takes the first five of its `useHot(20)` read. */
const HERO_COUNT = 5;
/** Upstream's home rows ask for 18 titles per shelf (`$(id, 18)`). */
const ROW_PAGE_SIZE = 18;

/** Every shelf with its first page of titles, in the catalogue's `ord`. */
type HomeShelf = { collection: MediaCollection; items: MediaLibraryItem[] };

/**
 * Upstream's `J`: the grouped playback feed -> the two 16:9 rails.
 *
 * Kept field for field, including which artwork each kind prefers (an episode
 * shows its thumb, a movie its fanart). The next-up badge is rendered from the
 * active locale rather than stored on the feed entry.
 */
function toResumeRows(feed: PlaybackFeed): ResumeEntry[] {
  return feed.resume.flatMap((entry) => {
    const item = entry.resume;
    if (!item) return [];
    const isEpisode = item.item_type === 'episode';
    return [
      {
        kind: 'continue' as const,
        id: item.item_id,
        title: item.title,
        subtitle: item.subtitle ?? '',
        image: isEpisode ? item.thumb_path || item.poster_path : item.fanart_path || item.poster_path,
        duration: item.duration,
        href: isEpisode ? `/stream/tv/${item.media_id}` : `/stream/movies/${item.media_id}`,
        progressPct: item.user_state?.progress_pct ?? 0,
        positionTicks: item.user_state?.position_ticks ?? 0,
        removeType: (isEpisode ? 'tv' : 'movie') as 'tv' | 'movie',
        removeID: item.media_id,
      },
    ];
  });
}

function toNextUpRows(feed: PlaybackFeed): NextUpEntry[] {
  return feed.next_up.flatMap((entry) => {
    const item = entry.next_up;
    if (!item) return [];
    return [
      {
        kind: 'next-up' as const,
        id: item.episode_id,
        title: item.series_title,
        subtitle: `S${item.season_number} E${item.episode_number}${
          item.episode_title ? ` · ${item.episode_title}` : ''
        }`,
        image: item.thumb_path || item.poster_path,
        duration: item.duration,
        href: `/stream/tv/${item.media_id}`,
        progressPct: 0,
        positionTicks: 0,
        removeType: 'tv' as const,
        removeID: item.media_id,
      },
    ];
  });
}

/**
 * Port of upstream's /stream (assets/stream-home-*.js).
 *
 * Order and geometry are upstream verbatim: full-bleed hero, the resume and
 * next-up rows pulled up over it by `-mt-10 sm:-mt-12`, then "热播" and one row
 * per collection. Colours route through the semantic `.lib-*` classes so the
 * light theme repaints the text under each card; anything painted *on* artwork
 * (wash, ring, progress bar, glass buttons) stays constant because the artwork
 * itself is always dark.
 */
export default function StreamHome() {
  const { hasAccess, loading, user } = useMediaService();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const router = useRouter();

  // Upstream reads these three through react-query in one pass: `useHot(20)`,
  // `usePlaybackStates(12)`, then `useCollections()` + `useCollectionItems`
  // (18 titles per shelf).
  const hot = useCatalogQuery(() => fetchHot(20), { deps: [user?.id] });
  const feed = useCatalogQuery(() => fetchPlaybackFeed(12), { deps: [user?.id] });
  const shelves = useCatalogQuery(async (): Promise<HomeShelf[]> => {
    const list = await fetchCollections();
    const pages = await Promise.all(list.map((entry) => fetchCollectionItems(entry.id, ROW_PAGE_SIZE)));
    return list
      .map((entry, index) => ({ collection: entry, items: pages[index]?.items ?? [] }))
      .filter((shelf) => shelf.items.length > 0);
  }, { deps: [user?.id] });

  const [hidden, setHidden] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);

  // Removals live on the account and broadcast on the same event the
  // favourite lists use, so both rows drop the title immediately.
  useEffect(() => {
    const sync = () => {
      setHidden(hiddenMediaIds());
      setFavorites(titleFavoriteIds());
    };
    sync();
    window.addEventListener('shiyu:favorites', sync);
    return () => window.removeEventListener('shiyu:favorites', sync);
  }, []);

  // The server already drops hidden titles from the feed; the local set covers
  // the optimistic window before the next read lands.
  //
  // These derivations sit *above* the access gate on purpose: React requires the
  // same hooks on every render, so returning early before them would change the
  // hook count between the loading and settled passes and unmount the page.
  const dropped = useMemo(() => new Set(hidden), [hidden]);
  const emptyFeed = useMemo<PlaybackFeed>(() => ({ resume: [], next_up: [] }), []);
  const feedData = feed.data ?? emptyFeed;
  const resume = useMemo(
    () => toResumeRows(feedData).filter((entry) => !dropped.has(entry.removeID)),
    [feedData, dropped]
  );
  const nextUp = useMemo(
    () => toNextUpRows(feedData).filter((entry) => !dropped.has(entry.removeID)),
    [feedData, dropped]
  );

  const featured = useMemo(() => (hot.data?.items ?? []).slice(0, HERO_COUNT), [hot.data]);
  const hotItems = hot.data?.items ?? [];
  const hotTotal = hot.data?.total ?? 0;
  const collectionRows = shelves.data ?? [];
  const failedQueries = [
    hot.error ? { label: copy.hotTitle, retry: hot.retry } : null,
    feed.error ? { label: copy.rowContinue, retry: feed.retry } : null,
    shelves.error ? { label: copy.home.title, retry: shelves.retry } : null,
  ].filter((query): query is { label: string; retry: () => void } => Boolean(query));
  const retryFailed = () => failedQueries.forEach((query) => query.retry());
  const anyPending = hot.pending || feed.pending || shelves.pending;

  if (loading) return null;
  if (!hasAccess) return <MediaAccessGate />;

  const play = (entry: RowItem) => router.push(`/stream/play?media=${encodeURIComponent(entry.removeID)}`);
  const remove = (entry: RowItem) => {
    // Upstream deletes the play session outright; we flag the row hidden on the
    // account, because we own the customer data and must be able to restore it.
    setHidden(hiddenMediaIds());
    void hideResume(entry.removeID).then(setHidden);
  };

  return (
    <main className="flex min-h-screen flex-col">
      {failedQueries.length > 0 && (
        <div className="mx-auto w-full max-w-[1800px] px-4 pt-4 sm:px-6 lg:px-10">
          <LoadFailureNotice
            labels={failedQueries.map((query) => query.label)}
            onRetry={retryFailed}
            busy={anyPending}
          />
        </div>
      )}
      <div>
        {featured.length ? (
          <StreamHero items={featured} />
        ) : hot.error ? (
          <div className="mx-auto flex min-h-[56vh] max-w-[1800px] items-center px-4 sm:min-h-[62vh] sm:px-6 lg:min-h-[80vh] lg:px-10 xl:min-h-[92vh]">
            <PanelLoadFailure onRetry={hot.retry} busy={hot.pending} className="w-full" />
          </div>
        ) : (
          <div className="lib-skeleton h-[56vh] min-h-[400px] animate-pulse sm:h-[62vh] sm:min-h-[440px] lg:h-[80vh] xl:h-[92vh]" />
        )}
      </div>

      <div className="relative z-10 -mt-10 sm:-mt-12">
        <ResumeRow title={copy.rowContinue} items={resume} onPlay={play} onRemove={remove} />
        <ResumeRow title={copy.rowNextEpisode} items={nextUp} onPlay={play} onRemove={remove} />
      </div>

      <div className="relative z-10 pb-24">
        <ScrollRow
          title={copy.hotTitle}
          items={hotItems}
          seeAllHref="/stream/hot"
          total={hotTotal}
          favorites={favorites}
        />
        {Boolean(hot.error) && hotItems.length === 0 && <PanelLoadFailure onRetry={hot.retry} busy={hot.pending} className="mx-4 sm:mx-6 lg:mx-10" compact />}
        {Boolean(shelves.error) && collectionRows.length === 0 ? (
          <PanelLoadFailure onRetry={shelves.retry} busy={shelves.pending} className="mx-4 mt-6 sm:mx-6 lg:mx-10" compact />
        ) : collectionRows.map(({ collection, items }) => (
          <ScrollRow key={collection.id} title={collection.name} collection={collection} items={items} favorites={favorites} />
        ))}
      </div>
    </main>
  );
}

/**
 * Upstream's `M`: the 16:9 "continue watching" row. Same heading sizes, the
 * 38% arrow placement and the trailing 8px spacer item.
 */
function ResumeRow({
  title,
  items,
  onPlay,
  onRemove,
}: {
  title: string;
  items: RowItem[];
  onPlay: (entry: RowItem) => void;
  onRemove: (entry: RowItem) => void;
}) {
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const { scrollerRef, edges, scrollBy } = useRowScroll(items.length);
  if (!items.length) return null;

  return (
    <section className="group/row relative mt-8">
      <div className="mx-auto mb-5 flex max-w-[1800px] items-end justify-between px-4 sm:px-6 lg:px-10">
        <div className="flex items-baseline gap-3">
          <h2 className="font-display lib-ink text-[25px] font-bold leading-tight tracking-normal lg:text-[30px]">
            {title}
          </h2>
          <span className="lib-ink-mute pb-1 text-[14px] font-medium tracking-normal">{copy.itemsCount(items.length)}</span>
        </div>
      </div>

      <div className="relative">
        <div
          className={clsx(
            'row-fade-left pointer-events-none absolute bottom-2 left-0 top-0 z-10 w-12 transition-opacity lg:w-20',
            edges.left ? 'opacity-100' : 'opacity-0'
          )}
        />
        <div
          className={clsx(
            'row-fade-right pointer-events-none absolute bottom-2 right-0 top-0 z-10 w-12 transition-opacity lg:w-20',
            edges.right ? 'opacity-100' : 'opacity-0'
          )}
        />
        <RowArrow dir="left" visible={edges.left} onClick={() => scrollBy(-1)} topClass="top-[38%]" />
        <RowArrow dir="right" visible={edges.right} onClick={() => scrollBy(1)} topClass="top-[38%]" />

        <div ref={scrollerRef} className="no-scrollbar scroll-smooth overflow-x-auto">
          <ul className="flex snap-x snap-mandatory items-stretch gap-3 px-4 pb-6 sm:gap-4 sm:px-6 lg:gap-6 lg:px-10">
            {items.map((entry) => (
              <li key={`${entry.kind}-${entry.id}`} className="shrink-0 snap-start">
                <ResumeCard entry={entry} onPlay={onPlay} onRemove={onRemove} />
              </li>
            ))}
            <li aria-hidden className="w-2 shrink-0" />
          </ul>
        </div>
      </div>
    </section>
  );
}

/** Upstream's `K`: 16:9 art, gold progress bar, hover play + remove buttons. */
function ResumeCard({
  entry,
  onPlay,
  onRemove,
}: {
  entry: RowItem;
  onPlay: (entry: RowItem) => void;
  onRemove: (entry: RowItem) => void;
}) {
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const art = mediaImage(entry.image);
  const pct = Math.min(100, Math.max(0, entry.progressPct));
  const position = formatTicks(entry.positionTicks);
  const { setOverlay, onMouseMove, onMouseLeave } = useSpotlight<HTMLDivElement>(0.14);
  const isSeries = entry.removeType === 'tv';
  const removeLabel = isSeries ? copy.removeResumeSeries(entry.title) : copy.removeResumeMovie;
  // Upstream stamps the badge in gold ahead of the episode line; localise it.
  const badge = entry.kind === 'next-up' ? copy.rowNextEpisode : '';

  const handlePlay = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onPlay(entry);
  };
  const handleRemove = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onRemove(entry);
  };

  return (
    <Link
      href={entry.href}
      className="group block w-[220px] shrink-0 outline-none sm:w-[280px] lg:w-[340px]"
    >
      <div
        className={clsx(
          'lib-card-frame relative aspect-video overflow-hidden rounded-lg',
          'shadow-card transition-[box-shadow,transform] duration-300 ease-out group-hover:shadow-card-hover',
          'group-focus-visible:ring-2 group-focus-visible:ring-[var(--lib-focus-ring)]',
          '[@media(pointer:coarse)]:group-active:scale-[0.97] [@media(pointer:coarse)]:group-active:duration-150'
        )}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
      >
        {art ? (
          <LazyImage src={art} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-[var(--color-ink-700)] via-[var(--color-ink-800)] to-[var(--color-ink-900)]" />
        )}

        {/* Bottom wash + hairline ring: painted over dark art in both themes. */}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[rgba(4,5,7,0.9)] via-[rgba(4,5,7,0.25)] to-transparent" />
        <div className="lib-art-ring pointer-events-none absolute inset-0 rounded-lg opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
        <div ref={setOverlay} className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300" />

        <button
          type="button"
          aria-label={copy.playNow}
          onClick={handlePlay}
          className={clsx(
            'lib-play-btn absolute bottom-3 left-3 grid h-11 w-11 cursor-pointer place-items-center rounded-full',
            'opacity-0 shadow-[0_4px_16px_-4px_rgba(0,0,0,0.5)]',
            'transition-[opacity,transform,background-color,box-shadow] duration-200 group-hover:opacity-100',
            'lib-art-btn-hover active:scale-95'
          )}
        >
          <Play className="h-4 w-4 fill-current" />
        </button>

        <button
          type="button"
          title={removeLabel}
          aria-label={removeLabel}
          onClick={handleRemove}
          className={clsx(
            'lib-art-pill absolute right-3 top-3 grid h-10 w-10 cursor-pointer place-items-center rounded-full',
            'opacity-0 -translate-y-1 scale-90',
            '[@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:translate-y-0 [@media(pointer:coarse)]:scale-100',
            'transition-[opacity,transform,background-color,border-color,color] duration-200 ease-out',
            'group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100',
            'lib-art-pill-danger active:scale-95'
          )}
        >
          <Trash2 className="h-[17px] w-[17px]" strokeWidth={1.85} />
        </button>

        <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/15">
          <div
            className="h-full bg-gradient-to-r from-[var(--color-gold-300)] to-[var(--color-gold-500)] shadow-[0_0_12px_rgba(212,154,74,0.6)]"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      <div className="mt-3 px-0.5">
        <div className="lib-card-title line-clamp-1 text-[17px] font-bold leading-snug tracking-normal">
          {entry.title}
        </div>
        <div className="lib-ink-soft mt-1 line-clamp-1 text-[13.5px]">
          {badge ? (
            <>
              <span className="lib-gold font-semibold">{badge}</span>
              {entry.subtitle && <span className="lib-ink-faint mx-1.5">·</span>}
            </>
          ) : null}
          {entry.subtitle || formatDuration(entry.duration)}
        </div>
        <div className="lib-ink-mute mt-1 text-[13px] tabular-nums">
          {entry.kind === 'next-up' ? (
            formatDuration(entry.duration) || null
          ) : (
            <>
              {copy.watchedPrefix}
              {' '}
              <span className="lib-gold font-semibold">{Math.round(pct)}%</span>
              {position !== '0:00' && (
                <>
                  <span className="lib-ink-faint mx-1.5">·</span>
                  <span>{position}</span>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </Link>
  );
}
