'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, Loader2, RefreshCcw, Search, X } from 'lucide-react';
import { usePopover } from '@/lib/use-popover';
import LazyImage from './LazyImage';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import { fetchHot, fetchSearch } from '@/lib/media/catalog-store';
import { formatRating, mediaHref, mediaImage } from '@/lib/media/format';
import type { MediaLibraryItem } from '@/lib/media/types';
import { useCatalogQuery } from './use-catalog-query';

/* Upstream: `min(460px, calc(100vw - 5rem))`. */
const PANEL_W = 460;
const PANEL_MAX = 'calc(100vw - 5rem)';
const DEBOUNCE_MS = 600;
const RECOMMEND_COUNT = 5;
const RESULT_LIMIT = 12;

/** Upstream `ce`: settle the raw input before hitting the search endpoint. */
function useDebounced(value: string, delay = DEBOUNCE_MS) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** Upstream `xe`: highlights the first case-insensitive match inside the title. */
function Highlight({ text, query }: { text: string; query: string }) {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span className="media-search-hit rounded-sm px-0.5">{text.slice(at, at + query.length)}</span>
      {text.slice(at + query.length)}
    </>
  );
}

/** Upstream `v`: the small uppercase section heading above each result group. */
function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="media-search-group px-4 pt-3 pb-1 text-[11px] font-bold tracking-[.2em] uppercase">
        {title}
      </div>
      {children}
    </div>
  );
}

/** Upstream `E`: pulsing poster + two text bars while a query is in flight. */
function Skeleton({ count }: { count: number }) {
  return (
    <ul className="px-4 py-2">
      {Array.from({ length: count }).map((_, index) => (
        <li key={index} className="flex items-center gap-3 py-2.5">
          <div className="lib-skeleton w-10 h-14 rounded animate-pulse" />
          <div className="flex-1 space-y-2">
            <div className="lib-skeleton h-3.5 w-3/5 rounded animate-pulse" />
            <div className="lib-skeleton h-3 w-2/5 rounded animate-pulse" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function SearchFailure({
  message,
  retryLabel,
  onRetry,
  busy,
}: {
  message: string;
  retryLabel: string;
  onRetry: () => void;
  busy: boolean;
}) {
  return (
    <div className="media-search-error flex flex-col items-center gap-3 px-4 py-10 text-center text-[13px]" role="alert">
      <AlertTriangle className="h-4 w-4" aria-hidden="true" />
      <span>{message}</span>
      <button
        type="button"
        onClick={onRetry}
        disabled={busy}
        className="media-search-retry inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCcw className="h-3.5 w-3.5" aria-hidden="true" />}
        {retryLabel}
      </button>
    </div>
  );
}

/** Upstream `me`: 电影 keeps the gold pill, 剧集 the neutral one. */
function TypeBadge({ type }: { type: MediaLibraryItem['type'] }) {
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const isMovie = type === 'movie';
  return (
    <span
      className={clsx(
        'media-search-badge shrink-0 text-[10.5px] font-bold uppercase tracking-[.14em]',
        'px-1.5 py-[2px] rounded border',
        isMovie ? 'is-movie' : 'is-series'
      )}
    >
      {isMovie ? copy.kindMovie : copy.kindSeries}
    </span>
  );
}

/** Upstream `T`: one result row - poster, title + badge, original title, meta line. */
function ResultRow({
  item,
  query,
  onClose,
}: {
  item: MediaLibraryItem;
  query?: string;
  onClose: () => void;
}) {
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const poster = mediaImage(item.poster_path || item.fanart_path);
  const rating = formatRating(item.rating);

  return (
    <li>
      <Link href={mediaHref(item)} onClick={onClose} className="media-search-row flex items-center gap-3 px-4 py-2.5">
        <span className="media-search-poster w-10 h-14 rounded shrink-0 overflow-hidden">
          {poster && <LazyImage src={poster} alt="" className="h-full w-full object-cover" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="media-search-title text-[14.5px] font-semibold truncate">
              {query ? <Highlight text={item.title} query={query} /> : item.title}
            </span>
            <TypeBadge type={item.type} />
          </span>
          {item.origin_title && item.origin_title !== item.title && (
            <span className="media-search-origin mt-0.5 block text-[12px] truncate">{item.origin_title}</span>
          )}
          <span className="media-search-sub mt-0.5 block text-[12px] tabular-nums">
            {item.release_year || copy.unknownYear}
            {item.genres[0] && (
              <>
                <span className="mx-1.5">·</span>
                {item.genres[0].name}
              </>
            )}
            {rating && (
              <>
                <span className="mx-1.5">·</span>
                <span className="lib-gold-soft">{rating}</span>
              </>
            )}
          </span>
        </span>
      </Link>
    </li>
  );
}

/**
 * Port of the stream header's expanding search (assets/layout-*.js, `de`).
 *
 * Collapsed it is a 36px icon button; opening animates `width` into a rounded
 * glass pill and fades the input in 160ms later, exactly like upstream. `/`
 * focuses it from anywhere outside a text field.
 *
 * Idle shows 猜你想看 (upstream's top-5 hot query); typing switches to the
 * result group with its own in-flight skeleton, count and empty state.
 */
export default function StreamSearch() {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const [raw, setRaw] = useState('');
  const query = useDebounced(raw);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;

  useEffect(() => {
    if (open) {
      const timer = window.setTimeout(() => inputRef.current?.focus(), 180);
      return () => window.clearTimeout(timer);
    }
    // Defer the reset until after the close render so the effect only
    // synchronizes the input state once the popover has actually closed.
    const timer = window.setTimeout(() => setRaw(''), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || open) return;
      const target = event.target as HTMLElement | null;
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  const keyword = query.trim();

  // Upstream's `Z(5)` (猜你想看) and `q(keyword, 12)` (results). Both are
  // react-query reads; ours only fire once the popover is open / a keyword has
  // settled, so a closed search costs nothing.
  const hotQuery = useCatalogQuery(() => fetchHot(RECOMMEND_COUNT), {
    enabled: open,
    deps: [open],
  });
  const searchQuery = useCatalogQuery(() => fetchSearch(keyword, RESULT_LIMIT), {
    enabled: Boolean(keyword),
    deps: [keyword],
  });

  const recommended = open ? hotQuery.data?.items ?? [] : [];
  const hotLoading = open && hotQuery.pending && hotQuery.data === undefined;
  const results = keyword ? searchQuery.data?.items ?? [] : [];
  /* Upstream `p`: the debounce window, or a refetch that has no data yet. */
  const searching =
    raw.length > 0 && (keyword !== raw.trim() || (searchQuery.pending && searchQuery.data === undefined));

  return (
    <div ref={ref} className="relative">
      <div
        className={clsx(
          'relative h-9 overflow-hidden',
          'transition-[width,background-color,border-color] duration-300 ease-out',
          open ? 'rounded-full pg-panel' : 'w-9 rounded-md bg-transparent border border-transparent'
        )}
        style={open ? { width: `min(${PANEL_W}px, ${PANEL_MAX})` } : undefined}
      >
        <button
          type="button"
          aria-label={copy.search}
          onClick={() => setOpen(true)}
          className={clsx(
            'absolute inset-0 flex items-center justify-center rounded-md',
            'media-search-trigger',
            open && 'opacity-0 pointer-events-none'
          )}
        >
          <Search className="h-[18px] w-[18px]" strokeWidth={1.75} />
        </button>

        <div
          className={clsx(
            'absolute inset-0 flex items-center gap-2 pl-4 pr-1',
            'transition-opacity duration-200',
            open ? 'opacity-100' : 'opacity-0 pointer-events-none'
          )}
          style={{ transitionDelay: open ? '160ms' : '0ms' }}
        >
          <Search className="h-[18px] w-[18px] media-search-icon shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={raw}
            onChange={(event) => setRaw(event.target.value)}
            placeholder={copy.search}
            aria-label={copy.search}
            className="media-search-input flex-1 min-w-0 bg-transparent outline-none text-[15px]"
          />
          {raw && (
            <button
              type="button"
              onClick={() => {
                setRaw('');
                inputRef.current?.focus();
              }}
              aria-label={copy.clear}
              className="media-search-clear h-7 w-7 rounded-md grid place-items-center shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={copy.closeSearch}
            className="media-search-clear h-9 w-9 grid place-items-center rounded-full shrink-0"
          >
            <X className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>
      </div>

      <div
        className={clsx(
          'absolute right-0 top-[calc(100%+10px)] z-[60]',
          'rounded-xl pg-panel overflow-hidden',
          'origin-top transition-[opacity,transform] duration-200 ease-out',
          open ? 'opacity-100 translate-y-0 pointer-events-auto' : 'opacity-0 -translate-y-2 pointer-events-none'
        )}
        style={{ width: `min(${PANEL_W}px, ${PANEL_MAX})`, transitionDelay: open ? '200ms' : '0ms' }}
      >
        <div className="max-h-[480px] overflow-y-auto no-scrollbar">
          {raw ? (
            searching ? (
              <Group title={copy.searching}>
                <Skeleton count={3} />
              </Group>
            ) : searchQuery.error ? (
              <SearchFailure
                message={copy.searchFailed}
                retryLabel={copy.searchRetry}
                onRetry={searchQuery.retry}
                busy={searchQuery.pending}
              />
            ) : results.length === 0 ? (
              <div className="media-search-empty py-12 text-center text-[13px]">{copy.searchEmpty(raw)}</div>
            ) : (
              <Group title={copy.searchResults(results.length)}>
                <ul>
                  {results.map((item) => (
                    <ResultRow key={item.id} item={item} query={raw} onClose={() => setOpen(false)} />
                  ))}
                </ul>
              </Group>
            )
          ) : (
            <Group title={copy.searchGuess}>
              {hotLoading ? (
                <Skeleton count={RECOMMEND_COUNT} />
              ) : hotQuery.error ? (
                <SearchFailure
                  message={copy.searchFailed}
                  retryLabel={copy.searchRetry}
                  onRetry={hotQuery.retry}
                  busy={hotQuery.pending}
                />
              ) : (
                <ul>
                  {recommended.map((item) => (
                    <ResultRow key={item.id} item={item} onClose={() => setOpen(false)} />
                  ))}
                </ul>
              )}
            </Group>
          )}
        </div>
      </div>
    </div>
  );
}
