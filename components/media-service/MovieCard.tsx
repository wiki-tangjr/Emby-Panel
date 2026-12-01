'use client';

import Link from 'next/link';
import clsx from 'clsx';
import { Eye, Heart, Play } from 'lucide-react';
import LazyImage from './LazyImage';
import { useSpotlight } from './use-spotlight';
import {
  formatDuration,
  formatRating,
  mediaHref,
  mediaImage,
} from '@/lib/media/format';
import type { MediaLibraryItem } from '@/lib/media/types';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';

const SIZE_CLASS: Record<string, string> = {
  md: 'w-[150px] sm:w-[190px] lg:w-[220px]',
  lg: 'w-[160px] sm:w-[210px] lg:w-[260px]',
  grid: 'w-full',
};

type MovieCardProps = {
  item: MediaLibraryItem;
  size?: 'md' | 'lg' | 'grid';
  /** Local favourite ids (upstream reads them from the item's user_state). */
  favorite?: boolean;
  className?: string;
};

/**
 * Port of upstream's MovieCard (assets/MovieCard-DLTA-SM-.js).
 *
 * Geometry, sizes, easings and the 2:3 poster box are upstream verbatim; the
 * ink/gold colours are routed through the semantic `.lib-*` classes so the
 * light theme repaints every label instead of keeping dark-mode hues.
 */
export default function MovieCard({ item, size = 'md', favorite, className }: MovieCardProps) {
  const poster = mediaImage(item.poster_path || item.fanart_path);
  const rating = formatRating(item.rating);
  const played = item.user_state?.played ?? false;
  const saved = favorite ?? false;
  const { setOverlay, onMouseMove, onMouseLeave } = useSpotlight<HTMLDivElement>(0.14);
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;

  return (
    <Link
      href={mediaHref(item)}
      className={clsx('group block shrink-0 outline-none', SIZE_CLASS[size], className)}
      aria-label={copy.play(item.title)}
    >
      <div
        className={clsx(
          'relative aspect-[2/3] overflow-hidden rounded-lg lib-card-frame',
          'shadow-card transition-[box-shadow,transform] duration-300 ease-out',
          'group-hover:shadow-card-hover',
          'group-focus-visible:ring-2 group-focus-visible:ring-[var(--lib-focus-ring)]',
          '[@media(pointer:coarse)]:group-active:scale-[0.97] [@media(pointer:coarse)]:group-active:duration-150'
        )}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
      >
        {poster ? (
          <LazyImage src={poster} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="absolute inset-0 grid place-items-center bg-gradient-to-br from-[var(--lib-card)] via-[var(--lib-card)] to-[var(--lib-page)] px-3 text-center">
            <div>
              <div className="lib-ink-faint mb-1.5 text-[10px] font-bold uppercase tracking-[.22em]">
                {item.type === 'tv' ? copy.kindSeries : copy.kindMovie}
              </div>
              <div className="lib-ink-soft line-clamp-3 text-[12px] font-bold leading-tight">{item.title}</div>
            </div>
          </div>
        )}

        {/* Bottom wash keeps the overlay controls legible over bright art. */}
        <div className="lib-shade-bottom pointer-events-none absolute inset-x-0 bottom-0 h-1/2" />

        {/* Hairline ring + pointer spotlight, both fading in on hover. */}
        <div className="lib-card-ring pointer-events-none absolute inset-0 rounded-lg opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
        <div ref={setOverlay} className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300" />

        <div className="lib-play-btn absolute bottom-2.5 left-2.5 grid h-11 w-11 place-items-center rounded-full opacity-0 transition-opacity duration-300 group-hover:opacity-100">
          <Play className="h-4 w-4 fill-current" />
        </div>

        {(saved || played) && (
          <div className="absolute right-2 top-2 flex flex-col gap-1.5">
            {saved && <Heart className="lib-badge lib-badge-heart h-4 w-4 fill-current" />}
            {played && <Eye className="lib-badge lib-badge-eye h-4 w-4" />}
          </div>
        )}
      </div>

      <div className="mt-2 px-0.5 sm:mt-3">
        <div className="lib-card-title line-clamp-1 text-[15px] font-bold leading-snug tracking-normal sm:text-[18px]">
          {item.title}
        </div>
        <div className="lib-ink-soft mt-0.5 line-clamp-1 text-[12.5px] sm:mt-1 sm:text-[14px]">
          <span className="tabular-nums">{item.release_year || copy.unknownYear}</span>
          {item.genres[0] && (
            <>
              <span className="lib-ink-faint mx-1.5">·</span>
              <span>{item.genres[0].name}</span>
            </>
          )}
          {rating && (
            <>
              <span className="lib-ink-faint mx-1.5">·</span>
              <span className="lib-gold font-semibold tabular-nums">{rating}</span>
            </>
          )}
          {item.type === 'movie' && formatDuration(item.duration) && (
            <>
              <span className="lib-ink-faint mx-1.5">·</span>
              <span>{formatDuration(item.duration)}</span>
            </>
          )}
        </div>
      </div>
    </Link>
  );
}
