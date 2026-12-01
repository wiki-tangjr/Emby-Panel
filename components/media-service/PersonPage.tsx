'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { ChevronLeft, Heart, UserRound } from 'lucide-react';
import LazyImage from './LazyImage';
import MovieCard from './MovieCard';
import { BackToTop, EmptyState, GridSkeleton } from './PageShells';
import { SortOrderToggle, SortSelect, useSortParams } from './SortControls';
import { MediaAccessGate, useMediaService } from './MediaServiceShell';
import { onGlassMouseMove } from '@/lib/ripple';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import { fetchPerson, fetchPersonWorksAll } from '@/lib/media/catalog-store';
import { mediaImage } from '@/lib/media/format';
import { favoriteIds as favoritePersonIds, setFavorite, titleFavoriteIds } from '@/lib/media-state-client';
import { useCatalogQuery } from './use-catalog-query';

/** Upstream pages a person's filmography 60 titles at a time (`const A = 60`). */
const PAGE_SIZE = 60;

/**
 * Port of upstream's /stream/persons/:personID (assets/persons-*.js).
 *
 * Sizes, offsets and the auto-fill 220px filmography grid are upstream
 * verbatim; the ink/gold palette reads the semantic `.lib-*` classes so the
 * light theme repaints the header, the counts and the empty states.
 *
 * Reads come from our catalogue API: the person's identity and its
 * filmography (60 titles per page, appended) are two separate calls, exactly
 * like upstream's `xe(id)` / `Ke(id, 60, sortBy, order)`.
 */
export default function PersonPage({ id }: { id: string }) {
  const router = useRouter();
  const { hasAccess, loading } = useMediaService();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const { sortBy, sortOrder, setSortBy, toggleSortOrder } = useSortParams();

  const personQuery = useCatalogQuery(() => fetchPerson(id), {
    enabled: Boolean(id),
    deps: [id],
  });
  const person = personQuery.data;

  const [pages, setPages] = useState(1);
  const worksQuery = useCatalogQuery(
    () => fetchPersonWorksAll(id, PAGE_SIZE, pages, sortBy, sortOrder),
    { enabled: Boolean(id), deps: [id, pages, sortBy, sortOrder] }
  );
  const works = worksQuery.data?.items ?? [];
  const worksTotal = worksQuery.data?.total ?? 0;
  const hasNext = Boolean(worksQuery.data) && works.length < worksTotal;
  // A cold filmography shows the grid skeleton; later bumps only dim the button.
  const fetching = worksQuery.pending && works.length > 0;

  const [favoritePeople, setFavoritePeople] = useState<string[]>([]);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);

  useEffect(() => {
    const sync = () => {
      setFavoritePeople(favoritePersonIds('person'));
      setFavoriteIds(titleFavoriteIds());
    };
    sync();
    window.addEventListener('shiyu:favorites', sync);
    return () => window.removeEventListener('shiyu:favorites', sync);
  }, []);

  // Upstream scrolls back to the top whenever the person or the sort changes.
  useEffect(() => {
    setPages(1);
    window.scrollTo({ top: 0 });
  }, [id, sortBy, sortOrder]);

  if (loading) return null;
  if (!hasAccess) return <MediaAccessGate />;

  if (!person) {
    // Still resolving is not a miss; only a settled read shows the empty state.
    if (personQuery.pending) {
      return (
        <div className="mx-auto max-w-[1400px] px-4 pt-[calc(var(--header-h)+40px)] sm:px-6 lg:px-10">
          <GridSkeleton />
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-xl px-6 pt-[calc(var(--header-h)+80px)] text-center">
        <div className="lib-notfound-text text-lg">{copy.person.notFound}</div>
        <button
          type="button"
          onClick={() => router.push('/stream')}
          className="lib-gold-link mt-4"
        >
          {copy.detail.backHome}
        </button>
      </div>
    );
  }

  const favorite = favoritePeople.includes(person.id);
  const visible = works;

  return (
    <div className="pb-32 pt-[calc(var(--header-h)+24px)]">
      <button
        type="button"
        onClick={() => router.back()}
        onMouseMove={onGlassMouseMove}
        aria-label={copy.person.back}
        className="btn-glass-icon ml-4 sm:ml-6 lg:ml-10"
      >
        <ChevronLeft className="h-5 w-5" strokeWidth={1.75} />
      </button>

      <header className="mx-auto mt-6 flex max-w-[1400px] items-center gap-5 px-4 sm:gap-8 sm:px-6 lg:px-10">
        <PersonAvatar name={person.name} imagePath={person.avatar_path} />
        <div className="min-w-0">
          <div className="lib-gold-strong mb-2 text-[13px] font-bold uppercase tracking-[.22em]">
            {copy.person.eyebrow}
          </div>
          <h1 className="font-display tracking-hero lib-ink text-[44px] font-bold leading-[0.95] lg:text-[52px]">
            {person.name}
          </h1>
          <div className="lib-detail-meta mt-3 text-[15px]">
            {copy.person.worksLead}
            <span className="lib-ink font-semibold tabular-nums">{worksTotal}</span>
            {copy.person.worksTrail}
          </div>
          <button
            type="button"
            onClick={() => {
              void setFavorite('person', person.id, !favorite).then(() => {
                setFavoritePeople(favoritePersonIds('person'));
              });
            }}
            onMouseMove={onGlassMouseMove}
            aria-pressed={favorite}
            aria-label={favorite ? copy.removeFavorite : copy.addFavorite}
            className={clsx(
              'btn-glass mt-5 px-5 py-2.5 text-[15px] disabled:cursor-not-allowed disabled:opacity-60',
              favorite && 'lib-btn-gold'
            )}
          >
            <Heart
              className={clsx('h-[17px] w-[17px]', favorite && 'lib-btn-gold-fill')}
              strokeWidth={favorite ? 2 : 1.75}
            />
            {favorite ? copy.removeFavorite : copy.addFavorite}
          </button>
        </div>
      </header>

      <main className="mx-auto mt-14 max-w-[1400px] px-4 sm:px-6 lg:px-10">
        <div className="mb-6 flex items-center justify-end gap-2">
          <SortSelect sortBy={sortBy} onSelect={setSortBy} />
          <SortOrderToggle sortOrder={sortOrder} onToggle={toggleSortOrder} />
        </div>

        <section>
          <div className="lib-section-title mb-6 flex items-baseline gap-3 pl-3.5">
            <h2 className="font-display lib-ink text-[26px] font-bold tracking-tight lg:text-[28px]">
              {copy.person.works}
            </h2>
            <span className="lib-ink-mute text-[14px] font-medium tabular-nums">
              {copy.person.worksUnit(worksTotal)}
            </span>
          </div>

          {worksQuery.pending && visible.length === 0 ? (
            <GridSkeleton />
          ) : visible.length ? (
            <>
              <div
                className="grid gap-x-5 gap-y-9"
                style={{ gridTemplateColumns: 'repeat(auto-fill, 220px)', justifyContent: 'start' }}
              >
                {visible.map((item) => (
                  <MovieCard
                    key={item.id}
                    item={item}
                    size="grid"
                    favorite={favoriteIds.includes(item.id)}
                  />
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
          ) : (
            <EmptyState text={copy.person.noWorks} />
          )}
        </section>
      </main>

      <BackToTop />
    </div>
  );
}

/** Round headshot; falls back to the name initial, then to a user glyph. */
function PersonAvatar({ name, imagePath }: { name: string; imagePath?: string | null }) {
  const avatar = mediaImage(imagePath);
  return (
    <div className="lib-avatar-lg grid h-28 w-28 shrink-0 place-items-center overflow-hidden rounded-full sm:h-32 sm:w-32 lg:h-36 lg:w-36">
      {avatar ? (
        <LazyImage src={avatar} alt={name} className="h-full w-full object-cover" />
      ) : (
        <div className="lib-surface-soft grid h-full w-full place-items-center">
          {name ? (
            <span className="lib-ink-soft text-[42px] font-bold">{name.slice(0, 1)}</span>
          ) : (
            <UserRound className="lib-ink-mute h-12 w-12" strokeWidth={1.6} />
          )}
        </div>
      )}
    </div>
  );
}
