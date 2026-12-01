'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import SegmentedTabs from '@/components/ui/SegmentedTabs';
import StickyFilterBar from './StickyFilterBar';
import MovieCard from './MovieCard';
import { BackToTop, EmptyState, GridSkeleton } from './PageShells';
import { SortOrderToggle, SortSelect, sortSearchParams, useSortParams } from './SortControls';
import { MediaAccessGate, useMediaService } from './MediaServiceShell';
import { onGlassMouseMove } from '@/lib/ripple';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import { fetchCollectionItemsAll, fetchCollections } from '@/lib/media/catalog-store';
import { titleFavoriteIds } from '@/lib/media-state-client';
import { useCatalogQuery } from './use-catalog-query';

/** Upstream pages collection items 60 at a time (`const F = 60`). */
const PAGE_SIZE = 60;

/**
 * Port of upstream's /stream/collections/:collectionID
 * (assets/collections-*.js).
 *
 * The pill tabs only offer collections sharing the active one's media_type,
 * and switching keeps the current sort in the query string -- both upstream
 * behaviours. Geometry is verbatim; colours ride the `.lib-*` semantics.
 */
export default function CollectionPage({ id }: { id: string }) {
  const router = useRouter();
  const { hasAccess, loading } = useMediaService();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const { sortBy, sortOrder, setSortBy, toggleSortOrder } = useSortParams();

  // Upstream reads every shelf once and keeps only those sharing this one's
  // `media_type` as pill tabs.
  const shelvesQuery = useCatalogQuery(() => fetchCollections(), { deps: [], initial: [] });
  const collections = shelvesQuery.data ?? [];
  const shelvesPending = shelvesQuery.pending;
  const collection = useMemo(() => collections.find((item) => item.id === id), [collections, id]);
  const siblings = useMemo(
    () => collections.filter((item) => item.media_type === (collection?.media_type ?? item.media_type)),
    [collections, collection]
  );

  const [pages, setPages] = useState(1);
  const [favorites, setFavorites] = useState<string[]>([]);

  useEffect(() => {
    const sync = () => setFavorites(titleFavoriteIds());
    sync();
    window.addEventListener('shiyu:favorites', sync);
    return () => window.removeEventListener('shiyu:favorites', sync);
  }, []);

  // Upstream scrolls back to the top whenever the collection or sort changes.
  useEffect(() => {
    setPages(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [id, sortBy, sortOrder]);

  // The load-more button only appends, so pages 1..n are re-derived from the
  // catalogue on every bump; the previous slice stays mounted meanwhile.
  const { data: loaded, pending: itemsPending } = useCatalogQuery(
    () =>
      collection
        ? fetchCollectionItemsAll(collection.id, PAGE_SIZE, pages, sortBy, sortOrder)
        : Promise.resolve({ page: 1, page_size: PAGE_SIZE, total: 0, items: [] }),
    { enabled: Boolean(collection), deps: [collection?.id, pages, sortBy, sortOrder] }
  );
  const items = loaded?.items ?? [];
  const total = loaded?.total ?? collection?.item_count ?? 0;
  const hasNext = Boolean(loaded) && items.length < total;
  // A cold shelf shows the skeleton; later bumps only dim the button.
  const fetching = itemsPending && items.length > 0;

  if (loading) return null;
  if (!hasAccess) return <MediaAccessGate />;

  return (
    <div className="pb-32 pt-[calc(var(--header-h)+40px)]">
      <div className="mx-auto mb-6 max-w-[1800px] px-4 sm:px-6 lg:px-10">
        <div className="lib-gold-strong mb-3 text-[13px] font-bold uppercase tracking-[.22em]">
          {copy.collection.eyebrow}
        </div>
        <h1 className="font-display tracking-hero lib-ink text-[44px] font-bold leading-[0.95] lg:text-[56px]">
          {collection?.name ?? copy.collection.fallbackName}
        </h1>
      </div>

      <StickyFilterBar>
        <div className="flex items-center gap-3">
          <div className="no-scrollbar min-w-0 flex-1 overflow-x-auto">
            <SegmentedTabs
              variant="pill"
              activeKey={id}
              onSelect={(key) => router.push(`/stream/collections/${key}?${sortSearchParams(sortBy, sortOrder)}`)}
              items={siblings.map((item) => ({ key: item.id, label: item.name, count: item.item_count }))}
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <SortSelect sortBy={sortBy} onSelect={setSortBy} />
            <SortOrderToggle sortOrder={sortOrder} onToggle={toggleSortOrder} />
          </div>
        </div>
      </StickyFilterBar>

      <div className="mx-auto max-w-[1800px] px-4 sm:px-6 lg:px-10">
        {shelvesPending || (itemsPending && items.length === 0) ? (
          <GridSkeleton />
        ) : !collection ? (
          <EmptyState text={copy.collection.notFound} />
        ) : items.length === 0 ? (
          <EmptyState text={copy.collection.empty} />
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
