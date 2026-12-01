'use client';

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface UpSegmentedOption {
  value: string;
  label: string;
  /** Colour class for the leading dot, e.g. `bg-sky-500`. */
  dot?: string;
  icon?: ReactNode;
  /** Extra classes applied to the option while it is active. */
  activeClassName?: string;
}

interface UpSegmentedTabsProps {
  value: string;
  onChange: (value: string) => void;
  options: UpSegmentedOption[];
  ariaLabel?: string;
  size?: 'sm' | 'md';
  stretch?: boolean;
  className?: string;
}

/**
 * Upstream's media-request `SegmentedTabs` (`V` in
 * assets/media-request-detail-*.js). Distinct from the marketing
 * `components/ui/SegmentedTabs` pill variant: this one lives inside a
 * bordered capsule and slides a glass indicator between options.
 */
export default function UpSegmentedTabs({
  value,
  onChange,
  options,
  ariaLabel,
  size = 'sm',
  stretch = false,
  className,
}: UpSegmentedTabsProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [slider, setSlider] = useState<{ x: number; w: number } | null>(null);

  const measure = useCallback(() => {
    const el = optionRefs.current[value];
    if (!el) {
      setSlider(null);
      return;
    }
    setSlider({ x: el.offsetLeft, w: el.offsetWidth });
  }, [value]);

  useLayoutEffect(() => {
    measure();
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(container);
    return () => observer.disconnect();
  }, [measure, options.length]);

  return (
    <div
      ref={containerRef}
      role="group"
      aria-label={ariaLabel}
      className={cn(
        'relative gap-1 rounded-full border border-primary/15 bg-muted/45 p-1',
        stretch ? 'grid auto-cols-fr grid-flow-col' : 'inline-flex min-w-max',
        className,
      )}
    >
      {slider ? (
        <span
          aria-hidden="true"
          className="tab-slider pointer-events-none absolute bottom-1 top-1 left-0 rounded-full border backdrop-blur-md bg-white/80 border-black/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_3px_12px_-3px_rgba(35,64,110,0.22)] dark:bg-white/[0.08] dark:border-white/15 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_18px_-6px_rgba(0,0,0,0.4)]"
          style={{ transform: `translateX(${slider.x}px)`, width: slider.w }}
        />
      ) : null}
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              optionRefs.current[option.value] = el;
            }}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'tab-color relative z-10 inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full font-medium tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              size === 'sm' ? 'px-3.5 py-1.5 text-[13px]' : 'h-9 px-4 text-sm',
              active ? cn('text-foreground', option.activeClassName) : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {option.dot ? (
              <span
                aria-hidden="true"
                className={cn(
                  'size-1.5 shrink-0 rounded-full transition-opacity duration-200',
                  option.dot,
                  active ? 'opacity-100' : 'opacity-60',
                )}
              />
            ) : (
              option.icon
            )}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
