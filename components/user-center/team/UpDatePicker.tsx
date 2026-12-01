'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/cn';
import UpSelect from '@/components/user-center/upstream/UpSelect';
import { useTeamCopy } from '@/context/useTeamCopy';
import { useLanguage } from '@/context/LanguageContext';
import type { TeamDictionary } from '@/locales/team';
import { usePopover } from '@/lib/use-popover';

/**
 * Upstream's team chunk inlines a full react-day-picker build (`ya` + `Na` +
 * `wa`). We don't carry that dependency, so this reproduces the same month
 * grid, the same classNames (verbatim from the bundle) and the same
 * date+time popover, using our own `UpPopover` / `UpSelect`.
 *
 * Value format follows upstream exactly: the trigger keeps `yyyy-MM-dd'T'HH:mm`
 * and the time strip edits the `HH:mm` half in place.
 */

const WEEKDAY_LABELS: Record<string, string[]> = {
  zh: ['日', '一', '二', '三', '四', '五', '六'],
  'zh-TW': ['日', '一', '二', '三', '四', '五', '六'],
  en: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'],
  ko: ['일', '월', '화', '수', '목', '금', '토'],
  ja: ['日', '月', '火', '水', '木', '金', '土'],
};
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0'));
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'));

function pad(value: number) {
  return String(value).padStart(2, '0');
}

export function formatDateValue(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

type DayCell = {
  date: Date;
  iso: string;
  /** Upstream's `showOutsideDays`: leading/trailing days of the neighbours. */
  outside: boolean;
  disabled: boolean;
  isToday: boolean;
};

function buildMonth(month: Date, fromDate: Date, toDate: Date): DayCell[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const today = startOfDay(new Date());
  const cells: DayCell[] = [];
  // The grid starts on the Sunday before the 1st, exactly like react-day-picker.
  const gridStart = addDays(first, -first.getDay());
  for (let index = 0; index < 42; index += 1) {
    const date = addDays(gridStart, index);
    cells.push({
      date,
      iso: formatDateValue(date),
      outside: date.getMonth() !== month.getMonth(),
      disabled: date < startOfDay(fromDate) || date > startOfDay(toDate),
      isToday: date.getTime() === today.getTime(),
    });
  }
  return cells;
}

interface UpCalendarProps {
  value?: Date | null;
  onSelect: (date: Date) => void;
  fromDate: Date;
  toDate: Date;
  defaultMonth?: Date | null;
}

/** Upstream's `ya`: the styled single-month day-picker grid. */
export function UpCalendar({ value, onSelect, fromDate, toDate, defaultMonth }: UpCalendarProps) {
  const t = useTeamCopy();
  const { locale } = useLanguage();
  const [month, setMonth] = useState<Date>(
    () => new Date((value ?? defaultMonth ?? new Date()).getFullYear(), (value ?? defaultMonth ?? new Date()).getMonth(), 1),
  );
  const cells = useMemo(() => buildMonth(month, fromDate, toDate), [month, fromDate, toDate]);
  const atLowerBound = month <= new Date(fromDate.getFullYear(), fromDate.getMonth(), 1);
  const atUpperBound = month >= new Date(toDate.getFullYear(), toDate.getMonth(), 1);

  const navClass =
    'inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-30';

  return (
    <div className="relative flex flex-col p-3 select-none">
      <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between">
        <button
          type="button"
          className={navClass}
          disabled={atLowerBound}
          onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
          aria-label={t.tm_previous_month}
        >
          <ChevronLeft className="size-4" />
        </button>
        <button
          type="button"
          className={navClass}
          disabled={atUpperBound}
          onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
          aria-label={t.tm_next_month}
        >
          <ChevronRight className="size-4" />
        </button>
      </div>
      <div className="space-y-2.5">
        <div className="flex h-8 items-center justify-center">
          <span className="text-sm font-semibold text-foreground">
            {new Intl.DateTimeFormat(
              locale === 'zh' ? 'zh-CN' : locale,
              locale === 'zh' || locale === 'zh-TW'
                ? { year: 'numeric', month: 'long' }
                : { month: 'long', year: 'numeric' },
            ).format(month)}
          </span>
        </div>
        <table className="w-full border-collapse">
          <thead>
            <tr className="flex">
              {(WEEKDAY_LABELS[locale] ?? WEEKDAY_LABELS.zh).map((label) => (
                <th key={label} className="w-9 pb-1 text-center text-label font-medium text-muted-foreground/80">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 6 }).map((_, weekIndex) => (
              <tr key={weekIndex} className="mt-1 flex">
                {cells.slice(weekIndex * 7, weekIndex * 7 + 7).map((cell) => {
                  const selected = value ? formatDateValue(value) === cell.iso : false;
                  return (
                    <td key={cell.iso} className={cn('p-0', selected && '[&>button]:bg-primary [&>button]:text-primary-foreground [&>button]:shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]', cell.isToday && '[&>button]:border [&>button]:border-primary/35', cell.outside && '[&>button]:text-muted-foreground/45', cell.disabled && '[&>button]:pointer-events-none [&>button]:opacity-30')}>
                      <button
                        type="button"
                        data-day={cell.iso}
                        aria-current={selected ? 'date' : undefined}
                        aria-label={cell.iso}
                        disabled={cell.disabled}
                        onClick={() => onSelect(cell.date)}
                        className="inline-flex size-9 cursor-pointer items-center justify-center rounded-lg text-sm font-medium tabular-nums text-foreground/85 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                      >
                        {cell.date.getDate()}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Upstream's `wa`: the 到期时刻 hour/minute strip under the calendar. */
function TimeStrip({
  value,
  onChange,
  t,
}: {
  value: string;
  onChange: (next: string) => void;
  t: TeamDictionary;
}) {
  const [hour = '23', minute = '59'] = value.split(':');
  const selectClass = 'h-9 w-[3.9rem] shrink-0 rounded-lg border-foreground/10 bg-foreground/[0.04] px-2.5 text-sm tabular-nums';
  return (
    <div className="flex items-center justify-between gap-3 border-t border-border/60 px-3.5 py-2.5">
      <span className="shrink-0 text-xs font-medium text-muted-foreground">{t.tm_expiry_time}</span>
      <div className="flex items-center gap-1">
        <UpSelect
          value={hour}
          onValueChange={(next) => onChange(`${next}:${minute}`)}
          options={HOUR_OPTIONS.map((item) => ({ value: item, label: item }))}
          ariaLabel={t.tm_expiry_hour}
          triggerClassName={selectClass}
        />
        <span className="text-sm font-medium text-muted-foreground">:</span>
        <UpSelect
          value={minute}
          onValueChange={(next) => onChange(`${hour}:${next}`)}
          options={MINUTE_OPTIONS.map((item) => ({ value: item, label: item }))}
          ariaLabel={t.tm_expiry_minute}
          triggerClassName={selectClass}
        />
      </div>
    </div>
  );
}

interface UpDatePickerProps {
  /** `yyyy-MM-dd'T'HH:mm`, matching upstream's `Ge()` formatting. */
  value: string;
  onChange: (next: string) => void;
  fromDate: Date;
  toDate: Date;
  placeholder?: string;
  disabled?: boolean;
}

/** Upstream's `Na`: date trigger + calendar/time popover. */
export default function UpDatePicker({
  value,
  onChange,
  fromDate,
  toDate,
  placeholder,
  disabled = false,
}: UpDatePickerProps) {
  const t = useTeamCopy();
  // `usePopover` (not `UpPopover`) because upstream's date trigger is a full
  // width button; `UpPopover`'s wrapper is `inline-flex` and would shrink it.
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const [datePart, timePart] = value.split('T');
  const timeValue = timePart || '23:59';
  const parsed = useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart ?? '')) return null;
    const date = new Date(`${datePart}T00:00:00`);
    return Number.isNaN(date.getTime()) ? null : date;
  }, [datePart]);

  const setDate = (date: Date) => {
    onChange(`${formatDateValue(date)}T${timeValue}`);
  };

  return (
    <div ref={ref} className="relative w-full">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          'flex h-11 w-full items-center justify-between gap-2 rounded-xl border border-foreground/5 bg-foreground/5 px-3 text-left text-sm transition-colors',
          'hover:border-foreground/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
          'disabled:cursor-not-allowed disabled:opacity-60',
          open && 'border-primary/40',
        )}
      >
        <span className={cn('truncate tabular-nums', !parsed && 'text-muted-foreground')}>
          {parsed ? `${formatDateValue(parsed)} ${timeValue}` : placeholder ?? t.tm_select_expiry_date}
        </span>
        <Calendar className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {open ? (
        <div
          data-slot="popover-content"
          role="dialog"
          aria-label={t.tm_select_expiry_date_aria}
          className="absolute left-0 top-[calc(100%+4px)] z-50 w-auto rounded-xl border border-border/70 bg-popover/92 p-0 shadow-2xl backdrop-blur-xl animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150"
        >
          <UpCalendar value={parsed} onSelect={setDate} fromDate={fromDate} toDate={toDate} />
          <TimeStrip
            t={t}
            value={timeValue}
            onChange={(next) => onChange(`${datePart || formatDateValue(new Date())}T${next}`)}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Convenience for callers that build a default `expireAt` like upstream's `Ge()`. */
export function toDateInputValue(date: Date): string {
  return `${formatDateValue(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Keeps the type export explicit for consumers that render children slots. */
export type UpDatePickerChildren = ReactNode;
