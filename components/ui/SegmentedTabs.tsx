'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import clsx from 'clsx';

export interface SegmentedTabItem {
  key: string;
  label: string;
  /** Optional trailing count, rendered in tabular numerals like upstream. */
  count?: number | null;
  /** When present the tab renders as a link instead of a button. */
  href?: string;
}

interface SegmentedTabsProps {
  items: SegmentedTabItem[];
  activeKey?: string | null;
  onSelect?: (key: string) => void;
  variant?: 'pill' | 'underline';
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Port of upstream's SegmentedTabs (assets/SegmentedTabs-*.js).
 *
 * A single glass indicator slides between options using the shared
 * `.tab-slider` spring (transform/width, .38s cubic-bezier(.34,1.2,.64,1)).
 * Positions come from `offsetLeft`/`offsetWidth` on each option ref, exactly
 * as upstream measures them, so the indicator stays correct when labels are
 * localised or counts change width.
 */
export default function SegmentedTabs({
  items,
  activeKey,
  onSelect,
  variant = 'pill',
  className,
  size = 'md',
}: SegmentedTabsProps) {
  const refs = useRef<Record<string, HTMLElement | null>>({});
  const [slider, setSlider] = useState<{ x: number; w: number } | null>(null);

  const measure = useCallback(() => {
    if (!activeKey) {
      setSlider(null);
      return;
    }
    const el = refs.current[activeKey];
    if (!el) {
      setSlider(null);
      return;
    }
    setSlider({ x: el.offsetLeft, w: el.offsetWidth });
  }, [activeKey]);

  useLayoutEffect(() => {
    measure();
  }, [measure, items]);

  // Re-measure on resize and once webfonts settle; otherwise the indicator
  // keeps the pre-font metrics and visibly sits off-centre.
  useEffect(() => {
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    if (document.fonts?.ready) {
      document.fonts.ready.then(onResize).catch(() => {});
    }
    return () => window.removeEventListener('resize', onResize);
  }, [measure]);

  const sizeClass =
    variant === 'pill'
      ? size === 'sm'
        ? 'px-3.5 py-1.5 text-[14px]'
        : 'px-5 py-2 text-[15px]'
      : size === 'sm'
        ? 'px-2.5 py-1 text-[13px]'
        : 'px-3.5 py-1.5 text-[15px]';

  return (
    <div className={clsx('relative inline-flex items-center', variant === 'pill' ? 'gap-2' : 'gap-1', className)}>
      {slider && (
        <span
          aria-hidden="true"
          className={clsx(
            'tab-slider absolute pointer-events-none',
            variant === 'pill' &&
              'top-0 bottom-0 rounded-full backdrop-blur-md border bg-white/80 border-black/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_3px_12px_-3px_rgba(35,64,110,0.22)] dark:bg-white/[0.08] dark:border-white/15 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_18px_-6px_rgba(0,0,0,0.4)]',
            variant === 'underline' && '-bottom-px h-px bg-gradient-to-r from-transparent via-gold-400 to-transparent'
          )}
          style={{ transform: `translateX(${slider.x}px)`, width: slider.w }}
        />
      )}
      {items.map((item) => {
        const active = item.key === activeKey;
        const setRef = (el: HTMLElement | null) => {
          refs.current[item.key] = el;
        };
        const optionClass = clsx(
          'relative z-10 shrink-0 rounded-full cursor-pointer',
          'font-medium tracking-tight',
          sizeClass,
          'tab-color',
          active
            ? 'text-foreground dark:text-bone-50'
            : 'text-muted-foreground hover:text-foreground dark:text-bone-200 dark:hover:text-bone-50',
          variant === 'underline' && 'rounded-md'
        );
        const content = (
          <>
            {item.label}
            {item.count != null && (
              <span
                className={clsx(
                  'ml-1.5 text-[12px] tabular-nums tab-color',
                  active ? 'text-muted-foreground dark:text-bone-300' : 'text-muted-foreground dark:text-bone-300'
                )}
              >
                {item.count}
              </span>
            )}
          </>
        );

        if (item.href) {
          return (
            <Link
              key={item.key}
              href={item.href}
              ref={setRef as never}
              className={optionClass}
              aria-current={active ? 'page' : undefined}
            >
              {content}
            </Link>
          );
        }

        return (
          <button
            key={item.key}
            ref={setRef as never}
            type="button"
            className={optionClass}
            aria-pressed={active}
            onClick={() => onSelect?.(item.key)}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}
