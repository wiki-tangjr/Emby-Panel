'use client';

import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { ArrowUp } from 'lucide-react';
import { onGlassMouseMove } from '@/lib/ripple';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';

/**
 * Ports of upstream's PageShells (assets/PageShells-NDODSVsq.js):
 * BackToTop, GridSkeleton and EmptyState.
 */

/** Floating glass button that appears after 600px of scroll. */
export function BackToTop({ threshold = 600 }: { threshold?: number }) {
  const [visible, setVisible] = useState(false);
  const { locale } = useLanguage();
  const label = mediaCopy[locale].library.backToTop;

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > threshold);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [threshold]);

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      onMouseMove={onGlassMouseMove}
      className={clsx(
        'btn-glass-icon fixed right-4 z-40 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-6 md:right-6',
        'transition-[opacity,transform] duration-200',
        visible ? 'translate-y-0 opacity-100 pointer-events-auto' : 'translate-y-2 opacity-0 pointer-events-none'
      )}
    >
      <ArrowUp className="h-5 w-5" strokeWidth={2} />
    </button>
  );
}

/** Poster-grid placeholder: 14 pulsing 2:3 tiles with two text bars each. */
export function GridSkeleton() {
  return (
    <div className="lib-grid">
      {Array.from({ length: 14 }).map((_, index) => (
        <div key={index}>
          <div className="lib-skeleton aspect-[2/3] animate-pulse rounded-lg" />
          <div className="lib-skeleton mt-3 h-5 w-4/5 animate-pulse rounded" />
          <div className="lib-skeleton mt-2 h-4 w-3/5 animate-pulse rounded" />
        </div>
      ))}
    </div>
  );
}

/** Plain centred notice used when a view has nothing to show. */
export function EmptyState({ text, dashed }: { text: string; dashed?: boolean }) {
  return (
    <div
      className={clsx(
        'lib-ink-mute py-24 text-center',
        dashed && 'lib-hairline rounded-lg border border-dashed'
      )}
    >
      {text}
    </div>
  );
}

/** Person-grid placeholder for the favourites "演职人员" tab. */
export function PeopleSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
      {Array.from({ length: 12 }).map((_, index) => (
        <div key={index} className="flex flex-col items-center gap-3 px-3 py-5">
          <div className="lib-skeleton h-28 w-28 animate-pulse rounded-full" />
          <div className="lib-skeleton h-4 w-2/3 animate-pulse rounded" />
          <div className="lib-skeleton h-3 w-1/2 animate-pulse rounded" />
        </div>
      ))}
    </div>
  );
}
