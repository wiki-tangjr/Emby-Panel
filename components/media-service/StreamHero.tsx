'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { onGlassMouseMove } from '@/lib/ripple';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';
import { formatDuration, formatRating, mediaHref, mediaImage } from '@/lib/media/format';
import type { MediaLibraryItem } from '@/lib/media/types';

/** Upstream's `C`: each slide holds for 8s before advancing. */
const SLIDE_MS = 8000;

/** Progress-bar keyframes, injected once like upstream's inline <style>. */
const PROGRESS_CSS = '@keyframes lib-hero-progress { from { transform: scaleX(0) } to { transform: scaleX(1) } }';

/**
 * Port of upstream's hero carousel (assets/stream-CSFhUmYJ.js `q`).
 *
 * Keeps the whole motion contract: 1200ms cross-fade, ken-burns on the active
 * still, `--parallax` driven by scrollY capped at 600px * .18, autoplay that
 * pauses on hover/touch, swipe left/right past a 48px threshold, and the
 * segmented progress pips at the bottom right.
 */
export default function StreamHero({
  items,
  compact = false,
}: {
  items: MediaLibraryItem[];
  compact?: boolean;
}) {
  const slides = items.slice(0, 5);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);
  const touchRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;

  const step = (delta: number) => setIndex((current) => (current + delta + slides.length) % slides.length);

  useEffect(() => {
    if (paused || slides.length <= 1) return;
    const timer = window.setTimeout(() => setIndex((current) => (current + 1) % slides.length), SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [index, slides.length, paused]);

  // Parallax: one rAF per scroll event, same 0.18 factor and 600px cap.
  useEffect(() => {
    const node = sectionRef.current;
    if (!node) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const offset = Math.min(window.scrollY, 600);
        node.style.setProperty('--parallax', `${offset * 0.18}px`);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  if (!slides.length) {
    return (
      <div className="lib-skeleton h-[56vh] min-h-[400px] animate-pulse sm:h-[62vh] sm:min-h-[440px] lg:h-[80vh] xl:h-[92vh]" />
    );
  }

  const active = slides[index];
  if (!active) return <div className="h-[56vh] sm:h-[62vh] lg:h-[80vh] xl:h-[92vh]" />;

  const rating = formatRating(active.rating);

  return (
    <section
      ref={sectionRef}
      className={clsx(
        'relative max-h-[1080px] select-none overflow-hidden',
        'sm:h-[62vh] sm:min-h-[440px] lg:h-[80vh] lg:min-h-[600px] xl:h-[92vh]',
        compact ? 'h-[46vh] min-h-[340px]' : 'h-[56vh] min-h-[400px]'
      )}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={(event) => {
        const touch = event.touches[0];
        if (touch) touchRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
        setPaused(true);
      }}
      onTouchEnd={(event) => {
        const start = touchRef.current;
        touchRef.current = null;
        setPaused(false);
        const end = event.changedTouches[0];
        if (!start || !end || slides.length <= 1) return;
        const dx = end.clientX - start.x;
        const dy = end.clientY - start.y;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2 && Date.now() - start.t < 800) {
          step(dx < 0 ? 1 : -1);
        }
      }}
      onTouchCancel={() => {
        touchRef.current = null;
        setPaused(false);
      }}
    >
      <style>{PROGRESS_CSS}</style>

      <div className="absolute inset-0">
        {slides.map((slide, position) => {
          const isActive = position === index;
          const isNext = position === (index + 1) % slides.length;
          const isPrev = position === (index - 1 + slides.length) % slides.length;
          // Only the visible neighbours decode art, like upstream.
          const art = isActive || isNext || isPrev ? mediaImage(slide.fanart_path || slide.poster_path) : '';
          return (
            <div
              key={slide.id}
              aria-hidden={!isActive}
              className={clsx(
                'absolute inset-0 transition-opacity duration-[1200ms] ease-out',
                isActive ? 'opacity-100' : 'opacity-0'
              )}
            >
              {art ? (
                <div
                  className={clsx(
                    'absolute inset-0 bg-cover bg-center will-change-transform',
                    isActive && 'motion-safe:animate-ken-burns'
                  )}
                  style={{ backgroundImage: `url(${art})`, transform: 'translateY(var(--parallax, 0))' }}
                />
              ) : (
                <div className="lib-card-frame absolute inset-0" />
              )}
            </div>
          );
        })}
        <div className="hero-vignette pointer-events-none absolute inset-0" />
        <div className="lib-hero-floor pointer-events-none absolute inset-0" />
      </div>

      <div className="relative z-10 mx-auto flex h-full max-w-[1800px] flex-col justify-end px-5 pb-12 pt-[calc(var(--header-h)+24px)] sm:px-6 sm:pb-16 md:pb-20 lg:px-10">
        <div className="max-w-2xl">
          <div className="lib-hero-fade mb-4 flex items-center gap-2">
            <span className="lib-gold-on-art text-[12px] font-bold uppercase tracking-[.22em]">{copy.rowFeatured}</span>
            <span className="lib-hero-dim">·</span>
            <span className="lib-hero-ink-soft text-[13px] font-medium tracking-tight">
              {String(index + 1).padStart(2, '0')} / {String(slides.length).padStart(2, '0')}
            </span>
          </div>

          <h1
            key={`${active.id}-title`}
            className="font-display animate-hero-fade tracking-hero lib-hero-title text-[clamp(32px,9vw,46px)] font-bold leading-[0.95] sm:text-[clamp(40px,7.5vw,72px)] md:text-[clamp(44px,7.5vw,88px)]"
          >
            {active.title}
          </h1>

          {active.origin_title && active.origin_title !== active.title && (
            <div className="lib-hero-fade lib-hero-ink-soft mt-2.5 text-[15px] font-medium tracking-wide">
              {active.origin_title}
            </div>
          )}

          <div className="lib-hero-fade lib-hero-ink mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[15px]">
            <span className="font-medium">{active.release_year || copy.unknownYear}</span>
            {active.genres.slice(0, 3).map((genre) => (
              <span key={genre.id} className="lib-hero-ink-soft">
                · {genre.name}
              </span>
            ))}
            {rating && (
              <span className="lib-gold-on-art inline-flex items-center gap-1.5 font-semibold">
                <span className="lib-gold-dot inline-block h-1 w-1 rounded-full" />
                {rating}
              </span>
            )}
            {formatDuration(active.duration) && <span className="lib-hero-ink-soft">· {formatDuration(active.duration)}</span>}
          </div>

          {active.description && (
            <p className="lib-hero-fade lib-hero-desc line-clamp-3 mt-5 hidden max-w-xl text-[16px] leading-relaxed sm:block">
              {active.description}
            </p>
          )}

          <div className="lib-hero-fade mt-5 flex items-center gap-2 sm:mt-7 sm:gap-3">
            <Link
              href={mediaHref(active)}
              onMouseMove={onGlassMouseMove}
              className="btn-glass btn-glass-primary px-5 py-2.5 text-[15px] sm:px-7 sm:py-3 sm:text-[16px]"
            >
              <Play className="h-[16px] w-[16px] fill-current sm:h-[18px] sm:w-[18px]" />
              {copy.playNow}
            </Link>
          </div>
        </div>

        {slides.length > 1 && (
          <div className="lib-hero-fade absolute bottom-8 right-5 flex flex-col items-end gap-4 sm:bottom-20 sm:right-6 lg:right-10">
            <div className="hidden items-center gap-2 sm:flex">
              <button type="button" onClick={() => step(-1)} onMouseMove={onGlassMouseMove} aria-label={copy.heroPrev} className="btn-glass-icon">
                <ChevronLeft className="h-5 w-5" strokeWidth={1.75} />
              </button>
              <button type="button" onClick={() => step(1)} onMouseMove={onGlassMouseMove} aria-label={copy.heroNext} className="btn-glass-icon">
                <ChevronRight className="h-5 w-5" strokeWidth={1.75} />
              </button>
            </div>

            <div className="flex items-center gap-2">
              {slides.map((slide, position) => {
                const isActive = position === index;
                return (
                  <button
                    key={slide.id}
                    type="button"
                    onClick={() => setIndex(position)}
                    aria-label={`${position + 1} / ${slides.length}`}
                    className={clsx(
                      'relative h-[3px] overflow-hidden rounded-full transition-all duration-300',
                      isActive ? 'lib-pip-active w-12' : 'lib-pip w-6'
                    )}
                  >
                    {isActive && (
                      <span
                        key={`${index}${paused ? '-p' : '-r'}`}
                        className="lib-pip-fill absolute inset-0 origin-left"
                        style={{ animation: paused ? 'none' : `lib-hero-progress ${SLIDE_MS}ms linear forwards` }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
