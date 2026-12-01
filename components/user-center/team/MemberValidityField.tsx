'use client';

import { cn } from '@/lib/cn';
import { UpInput } from '@/components/user-center/upstream/UpUi';
import { UpSectionLabel } from '@/components/user-center/upstream/UpSectionLabel';
import { useTeamCopy } from '@/context/useTeamCopy';
import type { TeamDictionary } from '@/locales/team';
import UpDatePicker, { toDateInputValue } from './UpDatePicker';
import { toDateFromInput } from './team-shared';

/**
 * Upstream `Dr` (team bundle): the 成员有效期 / 调整有效期 field with a
 * 按天数 / 指定日期 segmented switch, the 月度/季度/年度 shortcuts and the
 * date+time popover. Class names are verbatim from the bundle.
 */

export type ValidityMode = 'days' | 'expireAt';

/** Upstream `ka`. */
const SHORTCUTS = [
  { label: (t: TeamDictionary) => t.tm_shortcut_monthly, days: 30 },
  { label: (t: TeamDictionary) => t.tm_shortcut_quarterly, days: 90 },
  { label: (t: TeamDictionary) => t.tm_shortcut_yearly, days: 365 },
] as const;

/** A day offset from today, as upstream's `ze(rt(), n)` bounds use. */
function shiftDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
}

interface MemberValidityFieldProps {
  label: string;
  mode: ValidityMode;
  onModeChange: (mode: ValidityMode) => void;
  /** `number | ''` because upstream clears the input instead of coercing. */
  days: number | '';
  onDaysChange: (days: number | '') => void;
  /** `yyyy-MM-dd'T'HH:mm`. */
  expireAt: string;
  onExpireAtChange: (value: string) => void;
  /** Edit mode allows negative offsets (shortening a subscription). */
  allowNegativeDays?: boolean;
}

export default function MemberValidityField({
  label,
  mode,
  onModeChange,
  days,
  onDaysChange,
  expireAt,
  onExpireAtChange,
  allowNegativeDays = false,
}: MemberValidityFieldProps) {
  const t = useTeamCopy();
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <UpSectionLabel as="label">{label}</UpSectionLabel>
        <div className="flex rounded-lg border border-foreground/8 bg-foreground/[0.025] p-0.5">
          {([
            ['days', t.tm_validity_days_mode],
            ['expireAt', t.tm_validity_date_mode],
          ] as const).map(([value, text]) => (
            <button
              key={value}
              type="button"
              onClick={() => onModeChange(value)}
              className={cn(
                'h-7 whitespace-nowrap rounded-md px-2.5 text-label font-medium transition-colors active:scale-[0.98]',
                mode === value
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {text}
            </button>
          ))}
        </div>
      </div>

      {mode === 'days' ? (
        <div className="space-y-2">
          <div className="relative">
            <UpInput
              type="number"
              aria-label={t.tm_validity_days_aria}
              placeholder={allowNegativeDays ? t.tm_adjust_days_placeholder : t.tm_days_placeholder}
              value={days}
              onChange={(event) =>
                onDaysChange(event.target.value === '' ? '' : parseInt(event.target.value, 10))
              }
              min={allowNegativeDays ? -1096 : 1}
              max={1096}
              className="h-11 rounded-xl border-foreground/5 bg-foreground/5 pr-10"
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
              {t.tm_days_suffix}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {SHORTCUTS.map((shortcut) => (
              <button
                key={shortcut.days}
                type="button"
                onClick={() => onDaysChange(shortcut.days)}
                className={cn(
                  'flex h-10 items-center justify-between rounded-lg border px-2.5 text-left transition-colors active:scale-[0.98]',
                  days === shortcut.days
                    ? 'border-primary/25 bg-primary/8 text-primary'
                    : 'border-foreground/8 bg-foreground/[0.025] text-foreground/70 hover:border-foreground/15 hover:bg-foreground/5',
                )}
              >
                <span className="text-xs font-medium">{shortcut.label(t)}</span>
                <span className="text-micro tabular-nums opacity-70">
                  {t.tm_day_count.replace('{count}', String(shortcut.days))}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <UpDatePicker
          value={expireAt}
          onChange={onExpireAtChange}
          fromDate={allowNegativeDays ? shiftDays(-1096) : shiftDays(0)}
          toDate={shiftDays(1096)}
          placeholder={t.tm_select_expiry_date}
        />
      )}
    </div>
  );
}

/** Upstream `Ge(new Date(Date.now() + days * 864e5))`, the create-dialog default. */
export function defaultExpireAt(days: number) {
  return toDateInputValue(new Date(Date.now() + days * 864e5));
}

export { toDateFromInput, toDateInputValue };
