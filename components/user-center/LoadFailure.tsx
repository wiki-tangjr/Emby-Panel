'use client';

import { AlertTriangle, Loader2, RefreshCcw } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useLanguage } from '@/context/LanguageContext';

/**
 * Independent panel loaders must fail independently.
 *
 * Pages in the member centre pull several endpoints at once. Wrapping each one
 * in `.catch(() => ({ data: [] }))` made a 500 look exactly like an empty
 * result: the panel rendered its 「暂无…」 state and the only trace was a line in
 * the console. This runs the loaders with `allSettled`, reports which sources
 * rejected, and lets the caller swap the misleading empty state for one that
 * says the load failed.
 */
export async function settleLoads<T extends Record<string, () => Promise<unknown>>>(
  loads: T,
  onError?: (key: string, reason: unknown) => void,
): Promise<string[]> {
  const keys = Object.keys(loads);
  const results = await Promise.allSettled(keys.map((key) => loads[key]()));
  const failed: string[] = [];
  results.forEach((result, index) => {
    if (result.status !== 'rejected') return;
    failed.push(keys[index]);
    console.error(`Failed to load ${keys[index]}`, result.reason);
    onError?.(keys[index], result.reason);
  });
  return failed;
}

function interpolate(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  ));
}

/** Page-level banner: something failed, but the rest of the page is real. */
export function LoadFailureNotice({
  labels,
  onRetry,
  busy = false,
  className,
}: {
  labels: string[];
  onRetry: () => void;
  busy?: boolean;
  className?: string;
}) {
  const { t } = useLanguage();
  const retryLabel = labels.length === 0
    ? t('lf_unknown_source')
    : labels.join(t('lf_label_separator'));

  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col gap-3 rounded-3xl border border-amber-400/25 bg-amber-400/10 px-5 py-4 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <span className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{interpolate(t('lf_partial_failed'), { labels: retryLabel })}</span>
      </span>
      <button
        type="button"
        onClick={onRetry}
        disabled={busy}
        className="inline-flex shrink-0 items-center justify-center gap-2 self-start rounded-full border border-amber-400/35 px-4 py-1.5 text-xs font-medium text-amber-100 transition hover:bg-amber-400/15 disabled:opacity-60 sm:self-auto"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCcw className="h-3.5 w-3.5" />}
        {t('lf_refresh')}
      </button>
    </div>
  );
}

/**
 * Panel-level placeholder that stands in for the 「暂无…」 empty state while a
 * source is known to have failed, so a transient error is never presented as a
 * genuinely empty list.
 */
export function PanelLoadFailure({
  onRetry,
  busy = false,
  className,
  compact = false,
}: {
  onRetry: () => void;
  busy?: boolean;
  className?: string;
  compact?: boolean;
}) {
  const { t } = useLanguage();

  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center gap-3 rounded-2xl border border-foreground/8 bg-black/20 text-center',
        compact ? 'px-4 py-8' : 'px-6 py-12',
        className,
      )}
    >
      <AlertTriangle className="h-6 w-6 text-amber-300/70" />
      <p className="text-sm text-muted-foreground">{t('lf_load_failed')}</p>
      <button
        type="button"
        onClick={onRetry}
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-full border border-foreground/12 px-4 py-1.5 text-xs font-medium text-foreground/75 transition hover:bg-foreground/8 hover:text-foreground disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCcw className="h-3.5 w-3.5" />}
        {t('lf_reload')}
      </button>
    </div>
  );
}
