'use client';

import { useEffect, useMemo, useState } from 'react';
import { Flame } from 'lucide-react';
import MovieCard from './MovieCard';
import { BackToTop, GridSkeleton } from './PageShells';
import { MediaAccessGate, useMediaService } from './MediaServiceShell';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import { fetchHot } from '@/lib/media/catalog-store';
import { titleFavoriteIds } from '@/lib/media-state-client';
import { useCatalogQuery } from './use-catalog-query';
import { LoadFailureNotice, PanelLoadFailure } from '@/components/user-center/LoadFailure';

/** Upstream caps the hot list at 100 items. */
const HOT_LIMIT = 100;

/**
 * Port of upstream's /stream/hot (assets/hot-DhxBBEG1.js).
 *
 * Rank-ordered grid over a gold "Hot" badge header; the 2/3/4/5/6/7 column
 * ladder and the gap pair are upstream verbatim.
 */
export default function HotPage() {
  const { hasAccess, loading } = useMediaService();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;

  // Upstream's `useHot(100)`: one paged read, skeleton while it is in flight.
  const { data, pending, error, retry } = useCatalogQuery(() => fetchHot(HOT_LIMIT), { deps: [] });
  const items = useMemo(() => data?.items ?? [], [data]);
  const total = data?.total ?? 0;

  const [favorites, setFavorites] = useState<string[]>([]);
  useEffect(() => {
    const sync = () => setFavorites(titleFavoriteIds());
    sync();
    window.addEventListener('shiyu:favorites', sync);
    return () => window.removeEventListener('shiyu:favorites', sync);
  }, []);

  if (loading) return null;
  if (!hasAccess) return <MediaAccessGate />;

  return (
    <main className="min-h-screen pb-24 pt-[calc(var(--header-h)+32px)]">
      <section className="mx-auto max-w-[1800px] px-4 sm:px-6 lg:px-10">
        {Boolean(error) && items.length > 0 && (
          <LoadFailureNotice labels={[copy.hotTitle]} onRetry={retry} busy={pending} className="mb-5" />
        )}
        <div className="lib-hairline flex flex-col gap-4 border-b pb-7 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="lib-hot-badge mb-3 inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-[13px] font-semibold">
              <Flame className="h-4 w-4" strokeWidth={1.9} />
              {copy.hotBadge}
            </div>
            <h1 className="font-display lib-ink text-[34px] font-bold leading-tight tracking-normal sm:text-[44px]">
              {copy.hotTitle}
            </h1>
          </div>
          <div className="lib-ink-mute text-[14px] font-medium">{copy.hotCount(total)}</div>
        </div>

        {pending && items.length === 0 ? (
          <div className="mt-8">
            <GridSkeleton />
          </div>
        ) : error && items.length === 0 ? (
          <PanelLoadFailure onRetry={retry} busy={pending} className="mt-8" />
        ) : items.length > 0 ? (
          <ul className="mt-8 grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 sm:gap-x-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
            {items.map((item) => (
              <li key={item.id}>
                <MovieCard item={item} size="grid" favorite={favorites.includes(item.id)} />
              </li>
            ))}
          </ul>
        ) : (
          <div className="lib-hot-empty lib-ink-mute mt-10 rounded-md border px-5 py-8 text-center">
            {copy.hotEmpty}
          </div>
        )}
      </section>

      <BackToTop />
    </main>
  );
}
