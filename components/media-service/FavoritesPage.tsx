'use client';

import Link from 'next/link';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Film, Heart, Tv, UserRound } from 'lucide-react';
import clsx from 'clsx';
import SegmentedTabs from '@/components/ui/SegmentedTabs';
import StickyFilterBar from './StickyFilterBar';
import MovieCard from './MovieCard';
import LazyImage from './LazyImage';
import { BackToTop, EmptyState, GridSkeleton } from './PageShells';
import { onGlassMouseMove } from '@/lib/ripple';
import { MediaAccessGate, useMediaService } from './MediaServiceShell';
import { useCatalogQuery } from './use-catalog-query';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import { fetchFavorites, type FavoriteItemType, type FavoritePage } from '@/lib/media/catalog-store';
import { mediaImage } from '@/lib/media/format';
import type { MediaLibraryItem, MediaPerson } from '@/lib/media/types';

type FavoriteTab = 'series' | 'movies' | 'people';

/** Upstream's `h`: 60 favourites per page (`const h = 60`). */
const PAGE_SIZE = 60;

/** Upstream's `H`: only `movies`/`people` survive, anything else is `series`. */
function normalizeTab(value: string | null): FavoriteTab {
  return value === 'movies' || value === 'people' ? value : 'series';
}

const TAB_TYPE: Record<FavoriteTab, FavoriteItemType> = {
  movies: 'movie',
  series: 'tv',
  people: 'person',
};

/**
 * Upstream's `Ie(type, 60)`: an infinite query whose pages are appended and
 * whose "加载更多" button is hidden once `page * page_size >= total`.
 *
 * Our store has no query cache, so the accumulation lives here; a favourite
 * mutation broadcasts `shiyu:favorites` (and invalidates the read cache), which
 * re-reads page 1 and drops anything the account has since removed.
 */
function useFavoritesInfinite(type: FavoriteItemType) {
  const { hasAccess, loading: shellLoading } = useMediaService();
  const [page, setPage] = useState<FavoritePage<MediaLibraryItem | MediaPerson> | null>(null);
  const [extra, setExtra] = useState<(MediaLibraryItem | MediaPerson)[]>([]);
  const [fetchingNext, setFetchingNext] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const bump = () => setReloadKey((value) => value + 1);
    window.addEventListener('shiyu:favorites', bump);
    return () => window.removeEventListener('shiyu:favorites', bump);
  }, []);

  const enabled = !shellLoading && hasAccess;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setPage(null);
    setExtra([]);
    fetchFavorites(type, PAGE_SIZE, 1)
      .then((next) => {
        if (alive) setPage(next);
      })
      .catch(() => {
        /* the session handler owns the message */
      });
    return () => {
      alive = false;
    };
  }, [enabled, type, reloadKey]);

  const loaded = page?.page_size ?? PAGE_SIZE;
  const total = page?.total ?? 0;
  const items = useMemo(
    () => [...(page?.items ?? []), ...extra],
    [page, extra]
  );
  const at = page ? 1 + Math.floor(extra.length / loaded) : 1;

  const fetchNextPage = async () => {
    if (fetchingNext) return;
    setFetchingNext(true);
    try {
      const next = await fetchFavorites(type, PAGE_SIZE, at + 1);
      setExtra((current) => [...current, ...next.items]);
    } catch {
      /* keep the pages already on screen */
    } finally {
      setFetchingNext(false);
    }
  };

  return {
    items,
    total,
    isLoading: enabled && page === null,
    hasNextPage: Boolean(page) && items.length < total,
    isFetchingNextPage: fetchingNext,
    fetchNextPage,
  };
}

/**
 * Port of upstream's /stream/favorites (assets/favorites-*.js).
 *
 * Three URL-driven tabs (`?type=movies|people`, series omits the param), a
 * summary line counting works and people, and upstream's circular person card.
 * Favourites are our own rows: every tab count comes from a one-item read of
 * its type (upstream's `Ge()`), and the visible list pages 60 at a time.
 */
function FavoritesView() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { hasAccess, loading } = useMediaService();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;

  const tab = normalizeTab(searchParams.get('type'));
  // Upstream keeps a title query alive even on the people tab (it just renders
  // `tv` there), so the type only flips between the two kinds of title.
  const titleType: FavoriteItemType = tab === 'people' ? 'tv' : TAB_TYPE[tab];
  const titlesQuery = useFavoritesInfinite(titleType);
  const peopleQuery = useFavoritesInfinite('person');

  // `Ge()`: the three tab counts, one item each.
  const countsQuery = useCatalogQuery(
    () =>
      Promise.all([
        fetchFavorites<MediaLibraryItem>('tv', 1),
        fetchFavorites<MediaLibraryItem>('movie', 1),
        fetchFavorites<MediaPerson>('person', 1),
      ]),
    { deps: [] }
  );
  const [seriesCount, movieCount, personCount] = countsQuery.data ?? [];

  const select = (key: string) => {
    const next = new URLSearchParams(searchParams.toString());
    if (key === 'series') next.delete('type');
    else next.set('type', key);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [tab]);

  if (loading) return null;
  if (!hasAccess) return <MediaAccessGate />;

  const active = tab === 'people' ? peopleQuery : titlesQuery;
  const list = (tab === 'people' ? [] : titlesQuery.items) as MediaLibraryItem[];
  const people = (tab === 'people' ? peopleQuery.items : []) as MediaPerson[];
  const isPeople = tab === 'people';

  return (
    <div className="pb-24 pt-[calc(var(--header-h)+12px)] sm:pt-[calc(var(--header-h)+48px)]">
      <div className="mx-auto mb-4 max-w-[1800px] px-4 sm:mb-8 sm:px-6 lg:px-10">
        <div className="lib-gold-strong mb-3 hidden items-center gap-2 text-[13px] font-bold uppercase tracking-[.22em] sm:flex">
          <Heart className="fill-current h-4 w-4" />
          {copy.favorites.eyebrow}
        </div>
        <h1 className="font-display tracking-hero lib-ink text-[30px] font-bold leading-[0.95] sm:text-[44px] lg:text-[56px]">
          {copy.favorites.title}
        </h1>
        <div className="lib-ink-soft mt-2 text-[14px] sm:mt-3 sm:text-[16px]">
          {countsQuery.pending || countsQuery.data === undefined ? (
            <span className="opacity-50">{copy.fav.loading}</span>
          ) : (
            copy.fav.summary((seriesCount?.total ?? 0) + (movieCount?.total ?? 0), personCount?.total ?? 0)
          )}
        </div>
      </div>

      <StickyFilterBar>
        <div className="no-scrollbar overflow-x-auto">
          <SegmentedTabs
            variant="pill"
            size="md"
            activeKey={tab}
            onSelect={select}
            items={[
              { key: 'series', label: copy.fav.series, count: seriesCount?.total },
              { key: 'movies', label: copy.fav.movies, count: movieCount?.total },
              { key: 'people', label: copy.fav.people, count: personCount?.total },
            ]}
          />
        </div>
      </StickyFilterBar>

      <div className="mx-auto max-w-[1800px] px-4 sm:px-6 lg:px-10">
        {active.isLoading ? (
          isPeople ? <PersonSkeleton /> : <GridSkeleton />
        ) : isPeople ? (
          people.length === 0 ? (
            <EmptyState text={copy.fav.emptyPeople} dashed />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {people.map((person) => (
                  <PersonCard key={person.id} person={person} copy={copy} />
                ))}
              </div>
              <LoadMore query={peopleQuery} copy={copy} />
            </>
          )
        ) : list.length === 0 ? (
          <EmptyState text={tab === 'movies' ? copy.fav.emptyMovies : copy.fav.emptySeries} dashed />
        ) : (
          <>
            <div className="lib-grid">
              {list.map((item) => (
                <MovieCard key={item.id} item={item} size="grid" favorite />
              ))}
            </div>
            <LoadMore query={titlesQuery} copy={copy} />
          </>
        )}
      </div>

      <BackToTop />
    </div>
  );
}

/** Upstream's `f`: the append-only "加载更多" under whichever tab is open. */
function LoadMore({
  query,
  copy,
}: {
  query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => void };
  copy: (typeof mediaCopy)['zh']['library'];
}) {
  if (!query.hasNextPage) return null;
  return (
    <div className="mt-12 flex justify-center">
      <button
        type="button"
        onClick={() => void query.fetchNextPage()}
        onMouseMove={onGlassMouseMove}
        disabled={query.isFetchingNextPage}
        className="btn-glass text-[14px] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {query.isFetchingNextPage ? copy.loading : copy.loadMore}
      </button>
    </div>
  );
}

/** Upstream's `W`: twelve pulsing circles in the person grid's own ladder. */
function PersonSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
      {Array.from({ length: 12 }).map((_, index) => (
        <div key={index} className="flex flex-col items-center gap-3 px-3 py-5">
          <div className="lib-skeleton h-28 w-28 rounded-full animate-pulse" />
          <div className="lib-skeleton h-4 w-2/3 rounded animate-pulse" />
          <div className="lib-skeleton h-3 w-1/2 rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}

/** Upstream's `U`: round avatar that scales on hover, name turns gold. */
function PersonCard({
  person,
  copy,
}: {
  person: MediaPerson;
  copy: (typeof mediaCopy)['zh']['library'];
}) {
  const avatar = mediaImage(person.avatar_path);
  return (
    <Link
      href={`/stream/persons/${person.id}`}
      className="lib-surface-hover group flex flex-col items-center gap-3 rounded-xl px-3 py-5 text-center transition-colors"
    >
      <div
        className={clsx(
          'lib-card-frame lib-hairline shadow-card grid h-28 w-28 place-items-center overflow-hidden rounded-full border',
          'transition-transform duration-300 group-hover:scale-[1.04] group-hover:border-[var(--lib-glass-border-hover)]'
        )}
      >
        {avatar ? (
          <LazyImage src={avatar} alt="" className="h-full w-full object-cover" />
        ) : (
          <UserRound className="lib-ink-mute h-10 w-10" strokeWidth={1.6} />
        )}
      </div>
      <div className="flex w-full min-w-0 flex-col items-center gap-1.5">
        <div className="lib-card-title line-clamp-1 text-[15.5px] font-bold tracking-tight">{person.name}</div>
        <div className="lib-ink-faint mt-0.5 flex items-center gap-2 text-[11.5px] tabular-nums">
          <span className="inline-flex items-center gap-1">
            <Film className="h-3 w-3" strokeWidth={2} /> {copy.fav.personFav}
          </span>
          <span className="inline-flex items-center gap-1">
            <Tv className="h-3 w-3" strokeWidth={2} /> {copy.fav.personKind}
          </span>
        </div>
      </div>
    </Link>
  );
}

export default function FavoritesPage() {
  return (
    <Suspense fallback={<GridSkeleton />}>
      <FavoritesView />
    </Suspense>
  );
}
