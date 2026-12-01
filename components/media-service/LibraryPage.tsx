'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import SegmentedTabs from '@/components/ui/SegmentedTabs';
import StickyFilterBar from './StickyFilterBar';
import MovieCard from './MovieCard';
import { BackToTop, EmptyState, GridSkeleton } from './PageShells';
import { SortOrderToggle, SortSelect, useSortParams } from './SortControls';
import { onGlassMouseMove } from '@/lib/ripple';
import { MediaAccessGate, useMediaService } from './MediaServiceShell';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import type { MediaType } from '@/lib/media/types';
import { fetchCollectionItemsAll, fetchCollections } from '@/lib/media/catalog-store';
import { titleFavoriteIds } from '@/lib/media-state-client';
import { useCatalogQuery } from './use-catalog-query';
import { LoadFailureNotice, PanelLoadFailure } from '@/components/user-center/LoadFailure';

/** Upstream pages 60 items at a time (`const w = 60`). */
const PAGE_SIZE = 60;

/**
 * Port of upstream's /stream/movies and /stream/series
 * (assets/movies-*.js, assets/series-*.js -- identical apart from the
 * `media_type` filter and the page title).
 *
 * Data comes from our own catalogue API; the pagination contract mirrors
 * upstream's `useInfiniteQuery` (60 titles per page, appended, `total` from the
 * first response).
 */
export default function LibraryPage({ mediaType }: { mediaType: MediaType }) {
  const searchParams = useSearchParams();
  const { hasAccess, loading } = useMediaService();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const heading = mediaType === 'movie' ? copy.movies : copy.series;

  // Upstream reads its shelf list once and filters by `media_type` client side.
  const shelvesQuery = useCatalogQuery(() => fetchCollections(mediaType), {
    deps: [mediaType],
    initial: [],
  });
  const shelves = shelvesQuery.data ?? [];
  const shelvesPending = shelvesQuery.pending;
  const activeId = searchParams.get('cat');
  const collection = shelves.find((item) => item.id === activeId) ?? shelves[0];

  const { sortBy, sortOrder, setSortBy, toggleSortOrder, setParam } = useSortParams();

  const [pages, setPages] = useState(1);

  // Upstream scrolls back to the top whenever the category or sort changes.
  useEffect(() => {
    setPages(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [collection?.id, sortBy, sortOrder]);

  const [favorites, setFavorites] = useState<string[]>([]);
  useEffect(() => {
    const sync = () => setFavorites(titleFavoriteIds());
    sync();
    window.addEventListener('shiyu:favorites', sync);
    return () => window.removeEventListener('shiyu:favorites', sync);
  }, []);

  // Pages 1..n in one read: the load-more button only ever appends, so the
  // accumulated slice is re-derived from the catalogue on every bump and the
  // previous page stays on screen while the next one arrives.
  const {
    data: loaded,
    pending: itemsPending,
    error: itemsError,
    retry: retryItems,
  } = useCatalogQuery(
    () =>
      collection
        ? fetchCollectionItemsAll(collection.id, PAGE_SIZE, pages, sortBy, sortOrder)
        : Promise.resolve({ page: 1, page_size: PAGE_SIZE, total: 0, items: [] }),
    { enabled: Boolean(collection), deps: [collection?.id, pages, sortBy, sortOrder] }
  );
  const items = loaded?.items ?? [];
  const total = loaded?.total ?? collection?.item_count ?? 0;
  const hasNext = Boolean(loaded) && items.length < total;
  // The first read of a shelf shows the grid skeleton; later bumps only dim the
  // button, exactly like upstream's `isFetchingNextPage`.
  const fetching = itemsPending && items.length > 0;
  const shelvesError = shelvesQuery.error;
  const retryFailed = () => {
    if (shelvesError) shelvesQuery.retry();
    if (itemsError) retryItems();
  };
  const failedLabels = [
    shelvesError ? heading.title : '',
    itemsError ? (collection?.name || heading.title) : '',
  ].filter(Boolean);

  if (loading) return null;
  if (!hasAccess) return <MediaAccessGate />;

  const tabs = shelves.map((item) => ({ key: item.id, label: item.name, count: item.item_count }));

  return (
    <div className="pb-32 pt-[calc(var(--header-h)+12px)] sm:pt-[calc(var(--header-h)+40px)]">
      <div className="mx-auto mb-3 max-w-[1800px] px-4 sm:mb-6 sm:px-6 lg:px-10">
        <div className="lib-gold-strong mb-3 hidden text-[13px] font-bold uppercase tracking-[.22em] sm:block">
          {heading.eyebrow}
        </div>
        <h1 className="font-display tracking-hero lib-ink text-[30px] font-bold leading-[0.95] sm:text-[44px] lg:text-[56px]">
          {heading.title}
        </h1>
      </div>

      <StickyFilterBar>
        <div className="flex items-center gap-3">
          <div className="no-scrollbar min-w-0 flex-1 overflow-x-auto">
            <SegmentedTabs
              variant="pill"
              activeKey={collection?.id ?? null}
              onSelect={(key) => setParam({ cat: key })}
              items={tabs}
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <SortSelect sortBy={sortBy} onSelect={setSortBy} />
            <SortOrderToggle sortOrder={sortOrder} onToggle={toggleSortOrder} />
          </div>
        </div>
      </StickyFilterBar>

      <div className="mx-auto max-w-[1800px] px-4 sm:px-6 lg:px-10">
        {failedLabels.length > 0 && (shelves.length > 0 || items.length > 0) && (
          <LoadFailureNotice labels={failedLabels} onRetry={retryFailed} busy={shelvesQuery.pending || itemsPending} className="mb-5" />
        )}
        {(shelvesPending && shelves.length === 0) || (itemsPending && items.length === 0) ? (
          <GridSkeleton />
        ) : shelvesError && shelves.length === 0 ? (
          <PanelLoadFailure onRetry={retryFailed} busy={shelvesQuery.pending} />
        ) : !collection ? (
          <EmptyState text={copy.noCollections} />
        ) : itemsError && items.length === 0 ? (
          <PanelLoadFailure onRetry={retryFailed} busy={itemsPending} />
        ) : items.length === 0 ? (
          <EmptyState text={copy.emptyCollection} />
        ) : (
          <>
            <div className="lib-ink-mute mb-5 text-[13px] font-medium">
              {collection.name} · {copy.itemsCount(total)}
            </div>
            <div className="lib-grid">
              {items.map((item) => (
                <MovieCard key={item.id} item={item} size="grid" favorite={favorites.includes(item.id)} />
              ))}
            </div>
            {hasNext && (
              <div className="mt-12 flex justify-center">
                <button
                  type="button"
                  onClick={() => setPages((value) => value + 1)}
                  onMouseMove={onGlassMouseMove}
                  disabled={fetching}
                  className="btn-glass text-[14px] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {fetching ? copy.loading : copy.loadMore}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      <BackToTop />
    </div>
  );
}
