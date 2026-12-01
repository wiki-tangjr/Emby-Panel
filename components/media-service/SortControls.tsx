'use client';

import { useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import clsx from 'clsx';
import { ArrowDown, ArrowDownUp, ArrowUp, Check } from 'lucide-react';
import { usePopover } from '@/lib/use-popover';
import { onGlassMouseMove } from '@/lib/ripple';
import {
  defaultSortOrder,
  normalizeSortKey,
  normalizeSortOrder,
  SORT_KEYS,
} from '@/lib/media/sort';
import type { SortKey, SortOrder } from '@/lib/media/types';
import { useLanguage } from '@/context/LanguageContext';
import { mediaCopy } from './media-copy';

/**
 * Port of upstream's SortControls (assets/SortControls-DNKVhJYR.js).
 *
 * `useSortParams` keeps the sort state in the URL (`?sort_by=&sort_order=`)
 * with `router.replace`, exactly like upstream's `useSearchParams` +
 * `setSearchParams(..., { replace: true })`, so sorting survives reloads and
 * can be linked to.
 */
export function useSortParams() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const sortBy = normalizeSortKey(searchParams.get('sort_by'));
  const sortOrder = normalizeSortOrder(searchParams.get('sort_order'), sortBy);

  const setParam = useCallback(
    (patch: Record<string, string>) => {
      const next = new URLSearchParams(searchParams.toString());
      Object.entries(patch).forEach(([key, value]) => next.set(key, value));
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  return {
    searchParams,
    sortBy,
    sortOrder,
    setSortBy: (key: SortKey) => setParam({ sort_by: key, sort_order: defaultSortOrder(key) }),
    toggleSortOrder: () => setParam({ sort_order: sortOrder === 'asc' ? 'desc' : 'asc' }),
    setParam,
  };
}

/** Sort-field dropdown: glass trigger + `pg-panel` popover with a check mark. */
export function SortSelect({ sortBy, onSelect }: { sortBy: SortKey; onSelect: (key: SortKey) => void }) {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        onMouseMove={onGlassMouseMove}
        title={copy.sortMethod}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={clsx(
          'btn-glass gap-1.5 px-3 py-1.5 text-[13.5px] font-medium tracking-tight sm:px-4',
          '[@media(pointer:coarse)]:py-2.5',
          open && '!border-[var(--lib-glass-border-hover)] !bg-[var(--lib-glass)]'
        )}
      >
        <ArrowDownUp className="h-3.5 w-3.5" strokeWidth={2} />
        <span className="hidden sm:inline">{copy.sort[sortBy]}</span>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={copy.sortMethod}
          className={clsx(
            'pg-panel animate-pg-pop absolute right-0 top-[calc(100%+8px)] z-40',
            'w-[220px] origin-top-right rounded-xl py-1.5'
          )}
        >
          <div className="lib-ink-mute px-3.5 py-1.5 text-[10.5px] uppercase tracking-[0.18em]">
            {copy.sortMethod}
          </div>
          {SORT_KEYS.map((key) => {
            const active = key === sortBy;
            return (
              <button
                key={key}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onSelect(key);
                  setOpen(false);
                }}
                className={clsx(
                  'flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-left text-[13px] transition-colors',
                  active ? 'lib-option-active' : 'lib-ink-soft lib-surface-hover lib-ink-hover'
                )}
              >
                <span>{copy.sort[key]}</span>
                {active && <Check className="lib-gold h-3.5 w-3.5" strokeWidth={2.2} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Ascending/descending toggle: two stacked arrows, the active one turns gold. */
export function SortOrderToggle({
  sortOrder,
  onToggle,
}: {
  sortOrder: SortOrder;
  onToggle: () => void;
}) {
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].library;
  const label = sortOrder === 'asc' ? copy.sortOrderAsc : copy.sortOrderDesc;

  return (
    <button
      type="button"
      onClick={onToggle}
      onMouseMove={onGlassMouseMove}
      aria-label={label}
      title={label}
      className="btn-glass !gap-0 !rounded-full !px-2 !py-1 [@media(pointer:coarse)]:!px-2.5 [@media(pointer:coarse)]:!py-2"
    >
      <span className="inline-flex flex-col items-center justify-center leading-none">
        <ArrowUp
          className={clsx('h-3.5 w-3.5 transition-colors', sortOrder === 'asc' ? 'lib-gold' : 'lib-arrow-idle')}
          strokeWidth={2.2}
        />
        <ArrowDown
          className={clsx('-mt-0.5 h-3.5 w-3.5 transition-colors', sortOrder === 'desc' ? 'lib-gold' : 'lib-arrow-idle')}
          strokeWidth={2.2}
        />
      </span>
    </button>
  );
}

/** Upstream's `sortSearchParams()` helper, kept for shareable links. */
export function sortSearchParams(sortBy: SortKey, sortOrder: SortOrder) {
  return new URLSearchParams({ sort_by: sortBy, sort_order: sortOrder }).toString();
}
