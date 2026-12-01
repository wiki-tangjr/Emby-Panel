'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import MovieCard from './MovieCard';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import type { MediaCollection, MediaLibraryItem } from '@/lib/media/types';

/**
 * Port of upstream's ScrollRow + useRowScroll (assets/ScrollRow-DA1tmJJw.js).
 *
 * Edge detection uses a 4px tolerance so the arrows disappear exactly at the
 * ends; paging moves 85% of the visible width with smooth behaviour.
 */
export function useRowScroll(deps: unknown) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ left: false, right: true });

  const measure = useCallback(() => {
    const node = scrollerRef.current;
    if (!node) return;
    setEdges({
      left: node.scrollLeft > 4,
      right: node.scrollLeft + node.clientWidth < node.scrollWidth - 4,
    });
  }, []);

  useEffect(() => {
    measure();
    const node = scrollerRef.current;
    if (!node) return;
    node.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      node.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure, deps]);

  const scrollBy = (direction: number) => {
    const node = scrollerRef.current;
    if (!node) return;
    node.scrollBy({ left: direction * node.clientWidth * 0.85, behavior: 'smooth' });
  };

  return { scrollerRef, edges, scrollBy };
}

export function RowArrow({
  dir,
  visible,
  onClick,
  topClass = 'top-[34%]',
}: {
  dir: 'left' | 'right';
  visible: boolean;
  onClick: () => void;
  topClass?: string;
}) {
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  if (!visible) return null;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={dir === 'left' ? copy.rowPrev : copy.rowNext}
      className={clsx(
        `pg-pill lib-ink-soft absolute ${topClass} z-20 hidden h-24 w-12 -translate-y-1/2 items-center justify-center opacity-0`,
        'transition-[opacity,background-color] duration-200',
        'lib-ink-hover group-hover/row:opacity-100 hover:bg-[var(--lib-glass-hover)] lg:flex',
        dir === 'left' ? 'lib-hairline left-2 rounded-r-md border border-l-0' : 'lib-hairline right-2 rounded-l-md border border-r-0'
      )}
    >
      {dir === 'left' ? (
        <ChevronLeft className="h-6 w-6" strokeWidth={1.75} />
      ) : (
        <ChevronRight className="h-6 w-6" strokeWidth={1.75} />
      )}
    </button>
  );
}

type ScrollRowProps = {
  title: string;
  items: MediaLibraryItem[];
  collection?: MediaCollection;
  seeAllHref?: string;
  total?: number;
  favorites: string[];
};

/** Upstream's `_`: heading with count + "查看全部", edge fades, hover arrows. */
export default function ScrollRow({ title, items, collection, seeAllHref, total, favorites }: ScrollRowProps) {
  const { scrollerRef, edges, scrollBy } = useRowScroll(items.length);
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;

  if (!items.length) return null;

  const href = seeAllHref ?? (collection ? `/stream/collections/${collection.id}` : '');
  const count = total ?? collection?.item_count ?? items.length;

  return (
    <section className="group/row relative mt-14 first:mt-8">
      <div className="mx-auto mb-5 flex max-w-[1800px] items-end justify-between px-6 lg:px-10">
        <div className="flex items-baseline gap-3">
          <h2 className="font-display lib-ink text-[22px] font-bold leading-tight tracking-normal sm:text-[28px] lg:text-[32px]">
            {title}
          </h2>
          <span className="lib-ink-mute pb-1 text-[14px] font-medium tracking-normal">{copy.itemsCount(count)}</span>
        </div>
        {href && (
          <Link
            href={href}
            className="lib-ink-soft lib-gold-hover pb-1 text-[15px] font-medium transition-colors"
          >
            {copy.seeAll}
            <span className="ml-1 inline-block transition-transform group-hover/row:translate-x-0.5">→</span>
          </Link>
        )}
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
        <RowArrow dir="left" visible={edges.left} onClick={() => scrollBy(-1)} />
        <RowArrow dir="right" visible={edges.right} onClick={() => scrollBy(1)} />

        <div ref={scrollerRef} className="no-scrollbar scroll-smooth overflow-x-auto">
          <ul className="flex snap-x snap-mandatory items-stretch gap-3 px-4 pb-6 sm:gap-4 sm:px-6 lg:gap-6 lg:px-10">
            {items.map((item) => (
              <li key={item.id} className="shrink-0 snap-start">
                <MovieCard item={item} size="lg" favorite={favorites.includes(item.id)} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
