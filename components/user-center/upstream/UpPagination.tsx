'use client';

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useUiCopy } from '@/context/useUiCopy';

const PAGE_SIZE_OPTIONS = [10, 15, 20, 50, 100];

interface UpPaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  className?: string;
  tone?: 'default' | 'soft';
}

function NavButton({
  children,
  onClick,
  disabled,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        'flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-all',
        disabled ? 'opacity-25 cursor-not-allowed' : 'hover:bg-foreground/8 hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

/** Upstream's `Pagination` (`P` in assets/pagination-*.js). */
export default function UpPagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  className,
  tone = 'default',
}: UpPaginationProps) {
  const copy = useUiCopy();
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);
  const atFirst = page <= 1;
  const atLast = page >= pageCount;

  function window_(): Array<number | '...'> {
    if (pageCount <= 7) return Array.from({ length: pageCount }, (_, index) => index + 1);
    if (page <= 4) return [1, 2, 3, 4, 5, '...', pageCount];
    if (page >= pageCount - 3) return [1, '...', pageCount - 4, pageCount - 3, pageCount - 2, pageCount - 1, pageCount];
    return [1, '...', page - 1, page, page + 1, '...', pageCount];
  }

  const items = window_();

  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3', className)}>
      <div className="flex items-center gap-3">
        <span className="text-xs text-muted-foreground whitespace-nowrap tabular-nums">
          {copy.ui_pagination_summary
            .replace('{total}', String(total))
            .replace('{start}', String(start))
            .replace('{end}', String(end))}
        </span>
        {onPageSizeChange ? (
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground/70 whitespace-nowrap">{copy.ui_pagination_per_page}</span>
            <select
              value={pageSize}
              onChange={(event) => {
                onPageSizeChange(Number(event.target.value));
                onPageChange(1);
              }}
              aria-label={copy.ui_pagination_page_size_aria}
              className="h-7 rounded-lg border border-foreground/10 bg-foreground/5 px-2 text-xs text-foreground outline-none transition-colors focus:border-primary/50 cursor-pointer appearance-none pr-6"
              style={{
                backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E")`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'right 6px center',
              }}
            >
              {PAGE_SIZE_OPTIONS.map((option) => (
                <option key={option} value={option} className="bg-card text-foreground">
                  {copy.ui_pagination_option.replace('{count}', String(option))}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-0.5">
        <NavButton onClick={() => onPageChange(1)} disabled={atFirst} title={copy.ui_pagination_first}>
          <ChevronsLeft className="h-3.5 w-3.5" />
        </NavButton>
        <NavButton onClick={() => onPageChange(page - 1)} disabled={atFirst} title={copy.ui_pagination_previous}>
          <ChevronLeft className="h-3.5 w-3.5" />
        </NavButton>
        <div className="flex items-center gap-0.5 mx-1">
          {items.map((item, index) =>
            item === '...' ? (
              <span
                key={`ellipsis-${index}`}
                className="flex h-7 w-6 items-center justify-center text-xs text-muted-foreground/70 select-none"
              >
                ···
              </span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => onPageChange(item)}
                className={cn(
                  'flex h-7 min-w-[28px] px-1.5 items-center justify-center rounded-lg text-xs font-medium transition-all',
                  item === page
                    ? tone === 'soft'
                      ? 'border border-primary/25 bg-primary/10 text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:text-foreground'
                      : 'bg-primary text-primary-foreground shadow-sm shadow-primary/25 scale-105'
                    : 'text-muted-foreground hover:bg-foreground/8 hover:text-foreground',
                )}
              >
                {item}
              </button>
            ),
          )}
        </div>
        <NavButton onClick={() => onPageChange(page + 1)} disabled={atLast} title={copy.ui_pagination_next}>
          <ChevronRight className="h-3.5 w-3.5" />
        </NavButton>
        <NavButton onClick={() => onPageChange(pageCount)} disabled={atLast} title={copy.ui_pagination_last}>
          <ChevronsRight className="h-3.5 w-3.5" />
        </NavButton>
      </div>
    </div>
  );
}
