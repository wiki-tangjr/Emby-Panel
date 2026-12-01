'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Check,
  ChevronDown,
  Download,
  Earth,
  Gauge,
  HardDrive,
  Info,
  Loader2,
  MapPin,
  Play,
  RadioTower,
  Square,
  Wifi,
  type LucideIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { startAuthentication } from '@simplewebauthn/browser';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';

import { useLanguage } from '@/context/LanguageContext';
import { cn } from '@/lib/cn';
import { localizedApiError } from '@/lib/localized-api-error';
import { isPasskeyAbort, splitCeremony } from '@/lib/passkey-client';
import { usePopover } from '@/lib/use-popover';
import SegmentedTabs from '@/components/ui/SegmentedTabs';
import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import {
  UpDialogDescription,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from '@/components/user-center/upstream/UpDialogShell';
import { getAccountFormCopy, getApiError } from '@/app/pub/form-copy';
import { useMediaService } from './MediaServiceShell';
import { mediaCopy } from './media-copy';

/* ------------------------------------------------------------------ *
 * Constants (verbatim from upstream's speed bundle)
 * ------------------------------------------------------------------ */

/** Upstream's picker steps, in MiB. */
const SPEED_SIZES = [32, 64, 100] as const;
const SIZE_ITEMS = SPEED_SIZES.map((value) => ({ key: String(value), label: `${value}M` }));
const DEFAULT_SIZE_MIB = 32;
/** Samples collected before this are treated as connection warm-up. */
const WARMUP_MS = 300;
/** Warm-up also needs real bytes, or a stalled socket would count as warm. */
const WARMUP_MIN_BYTES = 1 * 1024 * 1024;
/** Averages need at least this much elapsed time to be meaningful. */
const MIN_WINDOW_MS = 250;
/** Sliding window for the "live" number. */
const INSTANT_WINDOW_MS = 300;
/** Chart sample cadence. */
const SAMPLE_INTERVAL_MS = 100;
/** Instantaneous readings are clamped so one lucky chunk cannot spike the axis. */
const RATE_CAP_MBPS = 5000;

type Sample = {
  second: number;
  mbps: number;
  averageMbps: number;
  downloadedMB: number;
  warmup?: boolean;
};

type Stats = {
  downloadedBytes: number;
  totalBytes: number;
  elapsedMs: number;
  averageMbps: number;
  averageMBps: number;
  instantMbps: number;
  progress: number;
};

type TestState = 'idle' | 'testing' | 'completed' | 'cancelled' | 'failed';
type InfoState = 'idle' | 'loading' | 'ready' | 'failed';
type NetworkInfo = { ip?: string; display_location?: string | null; isp?: string | null } | null;

/** Upstream seeds the chart with a faint demo curve before the first test. */
const PLACEHOLDER_SAMPLES: Sample[] = [
  { second: 0, mbps: 2, averageMbps: 0, downloadedMB: 0 },
  { second: 1, mbps: 4, averageMbps: 0, downloadedMB: 0 },
  { second: 2, mbps: 3, averageMbps: 0, downloadedMB: 0 },
  { second: 3, mbps: 7, averageMbps: 0, downloadedMB: 0 },
  { second: 4, mbps: 6, averageMbps: 0, downloadedMB: 0 },
  { second: 5, mbps: 9, averageMbps: 0, downloadedMB: 0 },
];

const WARMUP_SAMPLE: Sample = { second: 0, mbps: 0, averageMbps: 0, downloadedMB: 0, warmup: true };

function emptyStats(sizeMib: number): Stats {
  return {
    downloadedBytes: 0,
    totalBytes: sizeMib * 1024 * 1024,
    elapsedMs: 0,
    averageMbps: 0,
    averageMBps: 0,
    instantMbps: 0,
    progress: 0,
  };
}

/* ------------------------------------------------------------------ *
 * Formatting helpers (upstream's Ci / Ch / PT / ki / Eh / Ei / Uo)
 * ------------------------------------------------------------------ */

/** Big readout: no decimals once past 100, one decimal below it. */
function formatMbps(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0.0';
  return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}

/** Axis ticks stay integers when they can be. */
function formatTick(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** Rounds an axis maximum up to a readable step instead of an odd number. */
function niceCeil(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 10;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const ratio = value / magnitude;
  const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((item) => ratio <= item + 1e-9) ?? 10;
  return step * magnitude;
}

function toMbps(bytes: number, elapsedMs: number) {
  return (bytes * 8) / (elapsedMs / 1000) / 1e6;
}

function toMBps(bytes: number, elapsedMs: number) {
  return bytes / (elapsedMs / 1000) / 1024 / 1024;
}

/**
 * Upstream's instantaneous-rate damper: a single reading may not exceed four
 * times the running average (or average + 200), which keeps a buffered chunk
 * from drawing a spike that the rest of the test cannot sustain.
 */
function dampedRate(instant: number, average: number) {
  if (!Number.isFinite(instant) || instant <= 0) return 0;
  if (!Number.isFinite(average) || average <= 0) return Math.min(instant, RATE_CAP_MBPS);
  return Math.min(instant, Math.max(average * 4, average + 200), RATE_CAP_MBPS);
}

function formatBytes(bytes: number, decimals = 2) {
  if (!+bytes) return '0 Bytes';
  const base = 1024;
  const precision = decimals < 0 ? 0 : decimals;
  const units = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
  const index = Math.floor(Math.log(bytes) / Math.log(base));
  return `${parseFloat((bytes / Math.pow(base, index)).toFixed(precision))} ${units[index]}`;
}

/** Upstream masks the tail of the address so screenshots stay shareable. */
function maskIp(value: string) {
  const text = value.trim();
  if (!text || text === '--') return text;
  const parts = text.split('.');
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.**.**`;
  if (text.includes(':')) {
    const groups = text.split(':');
    return groups.length <= 2 ? `${groups[0]}:**` : `${groups.slice(0, 2).join(':')}:****`;
  }
  return text.length <= 4 ? '**' : `${text.slice(0, Math.max(2, text.length - 4))}****`;
}

/** Upstream's mainland-route heuristic, matched against operator-owned labels. */
function isMainlandLine(line: { name?: string; description?: string } | null) {
  const haystack = `${line?.name ?? ''} ${line?.description ?? ''}`;
  return /大陆|中国|国内|直连|standard/i.test(haystack);
}

/**
 * The proxy-rule card prints rules for *our* brand. `site_url` is empty in a
 * fresh install, so derive the registrable host from the address bar instead of
 * shipping upstream's domains.
 *
 * The address bar only exists in the browser, so the very first render has to
 * print the same `null` on both sides: reading `window` during render made SSR
 * emit no rules while the client emitted three, which React rejects as a
 * hydration mismatch. Filling the list in after mount costs one frame.
 */
type RuleHosts = { proxy: string[]; direct: string[] };

function deriveRuleHosts(): RuleHosts | null {
  if (typeof window === 'undefined') return null;
  const hostname = window.location.hostname;
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':');
  const base = isIp || hostname === 'localhost' ? hostname : hostname.split('.').slice(-2).join('.');
  return {
    proxy: [
      `DOMAIN,v1.${base},PROXY`,
      `DOMAIN,v1-vod1.${base},PROXY`,
      `DOMAIN,v1-vod2.${base},PROXY`,
    ],
    direct: [
      `DOMAIN,www.${base},DIRECT`,
      `DOMAIN,smart.${base},DIRECT`,
      `DOMAIN,speed.${base},DIRECT`,
      `DOMAIN-SUFFIX,${base},DIRECT`,
    ],
  };
}

function useRuleHosts(): RuleHosts | null {
  const [hosts, setHosts] = useState<RuleHosts | null>(null);

  useEffect(() => {
    setHosts(deriveRuleHosts());
  }, []);

  return hosts;
}

/* ------------------------------------------------------------------ *
 * Chart palettes
 * ------------------------------------------------------------------ */

type Palette = {
  strokeFrom: string;
  strokeMid: string;
  strokeTo: string;
  fill: string;
  fillTopOpacity: number;
  fillMidOpacity: number;
  core: string | null;
  ref: string;
  refOpacity: number;
  grid: string;
  gridOpacity: number;
  tick: string;
  dotFill: string;
  dotStroke: string;
  glowFilter: string;
};

const LIGHT_PALETTE: Palette = {
  strokeFrom: '#3556b4',
  strokeMid: '#6c8fe0',
  strokeTo: '#4a72d4',
  fill: '#5f86e0',
  fillTopOpacity: 0.28,
  fillMidOpacity: 0.1,
  core: null,
  ref: '#4a72d4',
  refOpacity: 0.6,
  grid: '#26375f',
  gridOpacity: 0.14,
  tick: '#5c6784',
  dotFill: '#ffffff',
  dotStroke: '#4a72d4',
  glowFilter: 'drop-shadow(0 2px 5px rgba(58,86,180,0.28))',
};

const DARK_PALETTE: Palette = {
  strokeFrom: '#4a7fd6',
  strokeMid: '#cfe6ff',
  strokeTo: '#7cb8f7',
  fill: '#5fbcf7',
  fillTopOpacity: 0.5,
  fillMidOpacity: 0.2,
  core: 'rgba(240,248,255,0.75)',
  ref: '#9ccaf9',
  refOpacity: 0.8,
  grid: '#ffffff',
  gridOpacity: 0.16,
  tick: '#93a2b8',
  dotFill: '#0a0c12',
  dotStroke: '#9ccaf9',
  glowFilter: 'drop-shadow(0 0 6px rgba(124,184,247,0.35))',
};

/* ------------------------------------------------------------------ *
 * Small presentational pieces
 * ------------------------------------------------------------------ */

function ErrorBanner({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-red-300/60 bg-red-50/90 px-4 py-3 text-sm text-red-700 dark:border-red-400/25 dark:bg-red-500/[0.10] dark:text-red-200">
      {children}
    </div>
  );
}

function StatCell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 font-semibold tabular-nums text-foreground">{value}</div>
    </div>
  );
}

function InfoRow({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-black/[0.06] bg-white/60 text-primary dark:border-white/[0.08] dark:bg-white/[0.05]">
        <Icon className="h-4 w-4" />
      </span>
      <span className="min-w-0">
        <span className="block text-xs text-muted-foreground">{label}</span>
        <span className="block truncate text-sm font-semibold text-foreground">{value}</span>
      </span>
    </div>
  );
}

/** Reveals and copies on click; the frosted cover lifts on hover. */
function RuleBlock({ title, rules, copiedLabel, failedLabel }: {
  title: string;
  rules: string[];
  copiedLabel: string;
  failedLabel: string;
}) {
  const [revealed, setRevealed] = useState(false);

  async function copyRules() {
    setRevealed(true);
    try {
      await navigator.clipboard.writeText(rules.join('\n'));
      toast.success(copiedLabel, { duration: 1400 });
    } catch {
      toast.error(failedLabel);
    }
  }

  return (
    <div className="rounded-xl border border-black/[0.05] bg-black/[0.025] p-3 dark:border-white/[0.06] dark:bg-white/[0.03]">
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <button type="button" onClick={copyRules} className="group relative mt-2 block w-full overflow-hidden rounded-xl text-left">
        <div className="space-y-1 px-1 py-1 font-mono text-xs font-semibold text-foreground/90 dark:text-bone-100">
          {rules.map((rule) => (
            <div key={rule}>{rule}</div>
          ))}
        </div>
        {revealed ? null : (
          <div className="absolute inset-0 rounded-lg bg-white/60 backdrop-blur-[5px] transition-colors group-hover:bg-white/45 dark:bg-ink-900/45 dark:group-hover:bg-ink-900/30" />
        )}
      </button>
    </div>
  );
}

function MaskedValue({ value, mask, showTitle, hideTitle }: {
  value: string;
  mask: (value: string) => string;
  showTitle: string;
  hideTitle: string;
}) {
  const [revealed, setRevealed] = useState(false);
  return (
    <button
      type="button"
      onClick={() => setRevealed((current) => !current)}
      className="max-w-full truncate text-left font-semibold text-foreground transition-colors hover:text-primary"
      title={revealed ? hideTitle : showTitle}
    >
      {revealed ? value : mask(value)}
    </button>
  );
}

/* ------------------------------------------------------------------ *
 * Line picker (upstream's custom listbox, not a native select)
 * ------------------------------------------------------------------ */

type PickerLine = { id: string; name: string; description?: string; enabled?: boolean };

function LinePicker({ lines, value, onChange, disabled, loading, copy }: {
  lines: PickerLine[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  loading?: boolean;
  copy: typeof mediaCopy.zh.speed;
}) {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const selected = lines.find((line) => line.id === value) ?? null;

  /** Arrow keys open the list, then cycle focus through the options. */
  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!open) {
      setOpen(true);
      return;
    }
    const options = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    if (options.length === 0) return;
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const activeIndex = options.indexOf(document.activeElement as HTMLElement);
    const fallback = options.findIndex((option) => option.getAttribute('aria-selected') === 'true');
    const current = activeIndex !== -1 ? activeIndex : fallback;
    const next =
      current === -1
        ? step > 0
          ? 0
          : options.length - 1
        : (current + step + options.length) % options.length;
    options[next]?.focus();
  }

  return (
    <div ref={ref} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={copy.lineLabel}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          'flex h-10 w-full items-center justify-between gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-55',
          open
            ? 'border-primary/40 bg-white/85 text-foreground dark:border-white/25 dark:bg-white/[0.09]'
            : 'border-black/[0.08] bg-white/65 text-foreground hover:border-black/[0.14] hover:bg-white/80 dark:border-white/[0.10] dark:bg-white/[0.04] dark:hover:border-white/20 dark:hover:bg-white/[0.07]'
        )}
      >
        <span className={cn('truncate', !selected && 'text-muted-foreground')}>
          {selected ? selected.name : loading ? copy.loadingLines : copy.selectLine}
        </span>
        <ChevronDown
          className={cn(
            'h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-layout ease-out',
            open && 'rotate-180 text-foreground/70'
          )}
          strokeWidth={2}
        />
      </button>

      <div
        role="listbox"
        ref={listRef}
        aria-label={copy.lineLabel}
        inert={!open}
        className={cn(
          'pg-float absolute inset-x-0 top-[calc(100%+8px)] z-40 max-h-[280px] overflow-y-auto rounded-xl py-1.5 no-scrollbar',
          'origin-top transition-[opacity,transform] duration-base ease-out',
          open
            ? 'pointer-events-auto translate-y-0 scale-100 opacity-100'
            : 'pointer-events-none -translate-y-2 scale-[0.98] opacity-0'
        )}
      >
        {lines.map((line) => {
          const active = line.id === value;
          return (
            <button
              key={line.id}
              type="button"
              role="option"
              aria-selected={active}
              onClick={() => {
                onChange(line.id);
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className={cn(
                'flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-left text-caption transition-colors',
                active
                  ? 'bg-primary/[0.08] text-foreground dark:bg-white/[0.05]'
                  : 'text-foreground/75 hover:bg-black/[0.04] dark:text-bone-200 dark:hover:bg-white/[0.04]'
              )}
            >
              <span className="truncate">{line.name}</span>
              {active ? <Check className="h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={2.2} /> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Live chart
 * ------------------------------------------------------------------ */

const SpeedChart = ({ data, averageMbps, hasData, live, palette, emptyLabel }: {
  data: Sample[];
  averageMbps: number;
  hasData: boolean;
  live: boolean;
  palette: Palette;
  emptyLabel: string;
}) => {
  const peak = data.reduce((max, point) => Math.max(max, point.mbps), 0);
  const domainMax = Math.max(10, niceCeil(Math.max(peak, averageMbps) * 1.03));
  // Dots only while the run is short and finished; a dense live curve reads
  // better as a plain stroke.
  const showDots = !live && data.length <= 40;

  return (
    <div className="pointer-events-none relative h-[260px] select-none overflow-hidden rounded-xl lg:h-full lg:min-h-0">
      {hasData ? null : (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
          <div className="rounded-full border border-black/[0.08] bg-white/70 px-4 py-2 text-sm font-medium text-muted-foreground dark:border-white/[0.10] dark:bg-white/[0.05]">
            {emptyLabel}
          </div>
        </div>
      )}
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ left: 0, right: 16, top: 20, bottom: 4 }}>
          <defs>
            <linearGradient id="speedLine" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={palette.fill} stopOpacity={palette.fillTopOpacity} />
              <stop offset="65%" stopColor={palette.fill} stopOpacity={palette.fillMidOpacity} />
              <stop offset="100%" stopColor={palette.fill} stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id="speedStroke" x1="0" x2="1" y1="0" y2="0">
              <stop offset="0%" stopColor={palette.strokeFrom} />
              <stop offset="42%" stopColor={palette.strokeMid} />
              <stop offset="100%" stopColor={palette.strokeTo} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={palette.grid} strokeDasharray="4 5" strokeOpacity={palette.gridOpacity} vertical={false} />
          <XAxis
            dataKey="second"
            type="number"
            domain={[0, 'dataMax']}
            tickLine={false}
            axisLine={false}
            tick={{ fill: palette.tick, fontSize: 12 }}
            tickFormatter={(value) => `${formatTick(Number(value))}s`}
          />
          <YAxis
            width={58}
            domain={[0, domainMax]}
            tickLine={false}
            axisLine={false}
            tick={{ fill: palette.tick, fontSize: 12 }}
            tickFormatter={(value) => `${formatTick(Number(value))}M`}
          />
          {averageMbps > 0 ? (
            <ReferenceLine
              y={averageMbps}
              stroke={palette.ref}
              strokeDasharray="6 6"
              strokeOpacity={palette.refOpacity}
              strokeWidth={2}
            />
          ) : null}
          <Area
            key="fill"
            type="monotone"
            dataKey="mbps"
            stroke="none"
            fill="url(#speedLine)"
            dot={false}
            activeDot={false}
            opacity={hasData ? 1 : 0.35}
            isAnimationActive={false}
          />
          <Area
            key="wall"
            type="monotone"
            dataKey="mbps"
            stroke="url(#speedStroke)"
            strokeWidth={3.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            dot={showDots ? { r: 3, strokeWidth: 2, fill: palette.dotFill, stroke: palette.dotStroke } : false}
            activeDot={false}
            opacity={hasData ? 1 : 0.35}
            isAnimationActive={false}
            style={{ filter: palette.glowFilter }}
          />
          {palette.core ? (
            <Area
              key="core"
              type="monotone"
              dataKey="mbps"
              stroke={palette.core}
              strokeWidth={1}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
              dot={false}
              activeDot={false}
              opacity={hasData ? 1 : 0.3}
              isAnimationActive={false}
            />
          ) : null}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
};

/* ------------------------------------------------------------------ *
 * Inline login dialog
 * ------------------------------------------------------------------ */

type LoginForm = { username: string; password: string; totp_code: string };
type LoginErrors = Partial<Record<keyof LoginForm, string>>;

const LABEL_CLASS =
  'flex items-center gap-2 text-sm leading-none font-medium select-none text-foreground/80';

function SpeedLoginDialog({ open, form, errors, isPending, isPasskeyPending, onChange, onSubmit, onPasskeyLogin, copy, title, description }: {
  open: boolean;
  form: LoginForm;
  errors: LoginErrors;
  isPending: boolean;
  isPasskeyPending: boolean;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onSubmit: (event: React.FormEvent) => void;
  onPasskeyLogin: () => void;
  copy: ReturnType<typeof getAccountFormCopy>['login'];
  title: string;
  description: string;
}) {
  return (
    <UpDialogShell
      open={open}
      onOpenChange={() => {}}
      showCloseButton={false}
      className="max-w-[380px] rounded-2xl border-border/70 bg-popover/92 p-5 shadow-2xl shadow-[rgba(35,64,110,0.25)] backdrop-blur-xl dark:shadow-black/50 sm:max-w-[380px]"
    >
      <UpDialogHeader className="space-y-2 text-left">
        <div className="grid h-11 w-11 place-items-center rounded-xl border border-primary/30 bg-primary/[0.10] text-primary">
          <Gauge className="h-5 w-5" strokeWidth={2} />
        </div>
        <UpDialogTitle className="font-display text-xl font-bold tracking-tight text-foreground">
          {title}
        </UpDialogTitle>
        <UpDialogDescription className="text-sm leading-5 text-muted-foreground">
          {description}
        </UpDialogDescription>
      </UpDialogHeader>

      <form className="mt-1 space-y-4" onSubmit={onSubmit} noValidate>
        <div className="space-y-1.5">
          <label htmlFor="speed-login-username" className={LABEL_CLASS}>{copy.username}</label>
          <UpInput
            id="speed-login-username"
            name="username"
            type="text"
            placeholder={copy.usernamePlaceholder}
            autoComplete="username"
            value={form.username}
            onChange={onChange}
            className="h-11 rounded-xl shadow-none"
          />
          {errors.username ? <p className="text-xs text-destructive">{errors.username}</p> : null}
        </div>

        <div className="space-y-1.5">
          <label htmlFor="speed-login-password" className={LABEL_CLASS}>{copy.password}</label>
          <UpInput
            id="speed-login-password"
            name="password"
            type="password"
            placeholder={copy.passwordPlaceholder}
            autoComplete="current-password"
            value={form.password}
            onChange={onChange}
            className="h-11 rounded-xl shadow-none"
          />
          {errors.password ? <p className="text-xs text-destructive">{errors.password}</p> : null}
        </div>

        <div className="space-y-1.5">
          <label htmlFor="speed-login-totp" className={LABEL_CLASS}>{copy.totp}</label>
          <UpInput
            id="speed-login-totp"
            name="totp_code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder={copy.totpPlaceholder}
            value={form.totp_code}
            onChange={onChange}
            className="h-11 rounded-xl shadow-none"
          />
          {errors.totp_code ? <p className="text-xs text-destructive">{errors.totp_code}</p> : null}
        </div>

        <UpButton
          type="submit"
          disabled={isPending || isPasskeyPending}
          className="h-11 w-full rounded-xl border border-primary/35 bg-primary/[0.14] font-semibold text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_10px_28px_-14px_rgba(47,92,196,0.55)] hover:border-primary/55 hover:bg-primary/[0.2] focus-visible:border-primary/60 focus-visible:ring-primary/25 dark:text-foreground dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_10px_28px_-14px_rgba(95,188,247,0.5)]"
        >
          {isPending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {copy.loading}
            </>
          ) : (
            copy.submit
          )}
        </UpButton>

        <UpButton
          type="button"
          variant="outline"
          disabled={isPending || isPasskeyPending}
          onClick={onPasskeyLogin}
          className="h-11 w-full rounded-xl font-semibold shadow-none"
        >
          {isPasskeyPending ? copy.passkeyWaiting : copy.passkey}
        </UpButton>
      </form>
    </UpDialogShell>
  );
}

/* ------------------------------------------------------------------ *
 * Page
 * ------------------------------------------------------------------ */

export default function SpeedTestPage() {
  const { locale } = useLanguage();
  const { resolvedTheme } = useTheme();
  const { hasAccess, loading, refresh, user } = useMediaService();
  const copy = mediaCopy[locale].speed;
  const formCopy = getAccountFormCopy(locale);
  const loginCopy = formCopy.login;
  // Upstream keeps its shared field-validation copy in the account-form bundle;
  // we keep the same strings under `forgot` in app/pub/form-copy.ts.
  const validationCopy = formCopy.forgot;
  const ruleHosts = useRuleHosts();
  const palette = resolvedTheme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;

  const [lines, setLines] = useState<PickerLine[]>([]);
  const [linesError, setLinesError] = useState('');
  const [lineId, setLineId] = useState('');
  const [sizeMib, setSizeMib] = useState<number>(DEFAULT_SIZE_MIB);
  const [testState, setTestState] = useState<TestState>('idle');
  const [infoState, setInfoState] = useState<InfoState>('idle');
  const [stats, setStats] = useState<Stats>(() => emptyStats(DEFAULT_SIZE_MIB));
  const [samples, setSamples] = useState<Sample[]>([]);
  const [testError, setTestError] = useState('');
  const [networkError, setNetworkError] = useState('');
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo>(null);
  const [loginForm, setLoginForm] = useState<LoginForm>({ username: '', password: '', totp_code: '' });
  const [loginErrors, setLoginErrors] = useState<LoginErrors>({});
  const [loginPending, setLoginPending] = useState(false);
  const [passkeyPending, setPasskeyPending] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const sizeRef = useRef(DEFAULT_SIZE_MIB);
  /** Pending frame payload; stats are flushed once per animation frame. */
  const pendingStatsRef = useRef<Stats | null>(null);
  const frameRef = useRef<number | null>(null);

  const activeLine = useMemo(() => lines.find((line) => line.id === lineId) ?? null, [lines, lineId]);
  const testing = testState === 'testing';
  const canStart = !!user && hasAccess && !!lineId && !testing;

  const flushStats = useCallback((override?: Stats) => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    const next = override ?? pendingStatsRef.current;
    pendingStatsRef.current = null;
    if (next) setStats(next);
  }, []);

  const scheduleStats = useCallback((next: Stats) => {
    pendingStatsRef.current = next;
    if (frameRef.current === null) {
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        if (pendingStatsRef.current) setStats(pendingStatsRef.current);
      });
    }
  }, []);

  /* --- line list ------------------------------------------------- */
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();

    fetch('/api/speed-test/domains', { credentials: 'include', cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (response.status === 401) return { ok: false as const, msg: copy.errAuth };
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.ok) {
          return { ok: false as const, msg: localizedApiError(payload?.msg, locale, copy.errLineList) };
        }
        const list = payload.data?.list;
        return { ok: true as const, list: Array.isArray(list) ? (list as PickerLine[]) : [] };
      })
      .then((result) => {
        if (!alive || !result) return;
        if (!result.ok) {
          setLinesError(result.msg);
          setLines([]);
          return;
        }
        setLinesError('');
        setLines(result.list);
      })
      .catch((error: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setLinesError(localizedApiError(error, locale, copy.errLineList));
      });

    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  /** Select the first line once the list arrives. */
  useEffect(() => {
    if (!lineId && lines.length > 0) setLineId(lines[0].id);
  }, [lines, lineId]);

  /** Re-seed the readout when the size changes between runs. */
  useEffect(() => {
    setStats((current) => (current.downloadedBytes === 0 && testState === 'idle' ? emptyStats(sizeMib) : current));
    sizeRef.current = sizeMib;
  }, [testState, sizeMib]);

  /* --- per-line network info ------------------------------------- */
  useEffect(() => {
    if (!lineId) {
      setInfoState('idle');
      setNetworkInfo(null);
      setNetworkError('');
      return;
    }

    const controller = new AbortController();
    let alive = true;
    // A new line invalidates the previous run.
    abortRef.current?.abort();
    setTestState('idle');
    setStats(emptyStats(sizeRef.current));
    setSamples([]);
    setTestError('');
    setNetworkInfo(null);
    setNetworkError('');
    setInfoState('loading');

    fetch('/api/speed-test/network-info', {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401) return { ok: false as const, msg: copy.errAuth };
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.ok) {
          return { ok: false as const, msg: localizedApiError(payload?.msg, locale, copy.errNetworkInfo) };
        }
        return { ok: true as const, data: (payload.data ?? null) as NetworkInfo };
      })
      .then((result) => {
        if (!alive || !result) return;
        if (!result.ok) {
          setInfoState('failed');
          setNetworkError(result.msg);
          return;
        }
        setNetworkInfo(result.data);
        setInfoState('ready');
      })
      .catch((error: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setInfoState('failed');
        setNetworkError(localizedApiError(error, locale, copy.errNetworkInfo));
      });

    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineId]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    },
    []
  );

  /* --- login ------------------------------------------------------ */
  function onLoginChange(event: React.ChangeEvent<HTMLInputElement>) {
    const { name, value } = event.target;
    setLoginForm((current) => ({ ...current, [name]: value }));
    setLoginErrors((current) => ({ ...current, [name]: undefined }));
  }

  /** Upstream's zod rules, re-expressed without pulling zod into the client. */
  function validateLogin(): LoginErrors | null {
    const errors: LoginErrors = {};
    const username = loginForm.username;
    if (username.length < 3) errors.username = validationCopy.usernameMin;
    else if (username.length > 16) errors.username = validationCopy.usernameMax;

    const byteLength = new TextEncoder().encode(loginForm.password).length;
    if (byteLength < 8) errors.password = validationCopy.passwordMinBytes;
    else if (byteLength > 64) errors.password = validationCopy.passwordMaxBytes;

    if (loginForm.totp_code && !/^\d{6}$/.test(loginForm.totp_code)) {
      errors.totp_code = loginCopy.totpFormat;
    }

    if (Object.keys(errors).length > 0) {
      setLoginErrors(errors);
      return errors;
    }
    return null;
  }

  function finishLogin() {
    setLoginErrors({});
    void refresh();
    toast.success(loginCopy.loginSuccess);
  }

  async function submitLogin(event: React.FormEvent) {
    event.preventDefault();
    if (validateLogin()) return;
    setLoginPending(true);
    try {
      await axios.post('/api/auth/login', {
        username: loginForm.username,
        password: loginForm.password,
        totpCode: loginForm.totp_code,
        rememberMe: true,
      });
      finishLogin();
    } catch (error: unknown) {
      setLoginErrors({ password: getApiError(error, loginCopy.error, locale) });
    } finally {
      setLoginPending(false);
    }
  }

  async function submitPasskeyLogin() {
    setPasskeyPending(true);
    try {
      const optionsRes = await axios.post<{ ok?: boolean; data?: Record<string, unknown> & { ceremony_id?: string }; error?: string }>(
        '/api/auth/passkey/options'
      );
      const optionsData = optionsRes.data?.data;
      if (!optionsRes.data?.ok || !optionsData) {
        throw new Error(localizedApiError(optionsRes.data, locale, loginCopy.passkeyStartFailed));
      }
      const { ceremonyId, optionsJSON } = splitCeremony(optionsData);
      const credential = await startAuthentication({
        optionsJSON: optionsJSON as unknown as PublicKeyCredentialRequestOptionsJSON,
      });
      await axios.post('/api/auth/passkey/verify', { ceremony_id: ceremonyId, credential });
      finishLogin();
    } catch (error: unknown) {
      if (!isPasskeyAbort(error)) {
        toast.error(localizedApiError(error, locale, loginCopy.passkeyFailed));
      }
    } finally {
      setPasskeyPending(false);
    }
  }

  /* --- the test itself -------------------------------------------- */
  async function startTest() {
    if (!user) {
      toast.error(copy.errLoginFirst);
      return;
    }
    if (!hasAccess) {
      toast.error(copy.errSubscription);
      return;
    }
    if (!lineId || !activeLine) {
      toast.error(infoState === 'loading' ? copy.resolving : copy.errNoLine);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setTestState('testing');
    setTestError('');
    setSamples([]);
    flushStats(emptyStats(sizeMib));

    try {
      const sessionResponse = await fetch('/api/speed-test/session', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ line_id: lineId, parent_domain_id: lineId, size_mib: sizeMib }),
        signal: controller.signal,
      });
      const sessionPayload = await sessionResponse.json().catch(() => null);
      if (sessionResponse.status === 401) throw new Error(copy.errAuth);
      if (sessionResponse.status === 403) throw new Error(localizedApiError(sessionPayload?.msg, locale, copy.errLineOrTraffic));
      if (!sessionResponse.ok || !sessionPayload?.ok || !sessionPayload.data?.session_id || !sessionPayload.data?.report_token) {
        throw new Error(localizedApiError(sessionPayload?.msg, locale, copy.errSession));
      }

      const session = sessionPayload.data as { session_id: string; report_token: string };
      // Keep the transfer on this origin. The selected line id is validated and
      // stored by the server; no provider/line destination is exposed here.
      const downloadUrl = `/api/speed-test/download?size_mb=${sizeMib}&session_id=${encodeURIComponent(session.session_id)}`;
      const downloadResponse = await fetch(downloadUrl, {
        method: 'GET',
        credentials: 'include',
        signal: controller.signal,
      });
      if (!downloadResponse.ok || !downloadResponse.body) {
        throw new Error(downloadResponse.status === 403 ? copy.errLineOrTraffic : copy.errDownload);
      }

      const totalBytes = Number(downloadResponse.headers.get('Content-Length')) || sizeMib * 1024 * 1024;
      const reader = downloadResponse.body.getReader();
      const startedAt = performance.now();
      setSamples([WARMUP_SAMPLE]);

      let downloaded = 0;
      let instantMbps = 0;
      let lastSampleAt = startedAt;
      let current: Stats = emptyStats(sizeMib);
      let peakMbps = 0;
      let sampleCount = 0;
      /** Timestamp/byte count where the warm-up ended; null while warming up. */
      let measuredFrom: number | null = null;
      let measuredBytes = 0;
      const window_: { at: number; bytes: number }[] = [{ at: startedAt, bytes: 0 }];

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        downloaded += value.byteLength;

        const now = performance.now();
        const elapsed = Math.max(now - startedAt, 1);
        const warmedUp = elapsed >= WARMUP_MS && downloaded > WARMUP_MIN_BYTES;
        if (warmedUp && measuredFrom === null) {
          measuredFrom = now;
          measuredBytes = downloaded;
        }

        const measuredElapsed = measuredFrom === null ? 0 : now - measuredFrom;
        const measuredDelta = measuredFrom === null ? 0 : Math.max(downloaded - measuredBytes, 0);
        const hasAverage = measuredFrom !== null && (measuredElapsed >= MIN_WINDOW_MS || downloaded >= totalBytes);
        const divisor = Math.max(measuredElapsed, MIN_WINDOW_MS);
        const averageMbps = hasAverage ? toMbps(measuredDelta, divisor) : 0;
        const averageMBps = hasAverage ? toMBps(measuredDelta, divisor) : 0;

        // Sliding window for the live number.
        for (window_.push({ at: now, bytes: downloaded }); window_.length > 2 && now - window_[1].at > INSTANT_WINDOW_MS; ) {
          window_.shift();
        }
        const head = window_[0];
        const windowElapsed = Math.max(now - head.at, 1);
        const windowBytes = Math.max(downloaded - head.bytes, 0);
        instantMbps = warmedUp && windowElapsed >= WARMUP_MS ? dampedRate(toMbps(windowBytes, windowElapsed), averageMbps) : 0;

        current = {
          downloadedBytes: downloaded,
          totalBytes,
          elapsedMs: elapsed,
          averageMbps,
          averageMBps,
          instantMbps,
          progress: Math.min(downloaded / totalBytes, 1),
        };
        scheduleStats(current);

        if (now - lastSampleAt >= SAMPLE_INTERVAL_MS || downloaded >= totalBytes) {
          if (warmedUp) {
            const raw = instantMbps > 0 ? instantMbps : averageMbps;
            const point = dampedRate(raw, averageMbps);
            peakMbps = Math.max(peakMbps, point);
            sampleCount += 1;
            setSamples((previous) => [
              ...previous,
              {
                second: Number((elapsed / 1000).toFixed(1)),
                mbps: Number(point.toFixed(2)),
                averageMbps: Number(averageMbps.toFixed(2)),
                downloadedMB: Number((downloaded / 1024 / 1024).toFixed(1)),
              },
            ]);
          } else {
            const point = dampedRate(toMbps(downloaded, elapsed), 0);
            setSamples((previous) => [
              ...previous,
              {
                second: Number((elapsed / 1000).toFixed(1)),
                mbps: Number(point.toFixed(2)),
                averageMbps: 0,
                downloadedMB: Number((downloaded / 1024 / 1024).toFixed(1)),
                warmup: true,
              },
            ]);
          }
          lastSampleAt = now;
        }
      }

      flushStats();

      /**
       * A transfer that finished inside the warm-up window never produced a
       * measured average. Upstream falls back to whole-run numbers rather than
       * reporting 0 for a download that clearly succeeded.
       */
      if (current.downloadedBytes > 0 && (sampleCount === 0 || current.averageMbps <= 0)) {
        const measuredTotal = Math.max(current.elapsedMs, MIN_WINDOW_MS);
        const averageMbps = toMbps(current.downloadedBytes, measuredTotal);
        const point = dampedRate(averageMbps, averageMbps);
        current = {
          ...current,
          averageMbps,
          averageMBps: toMBps(current.downloadedBytes, measuredTotal),
          instantMbps: 0,
        };
        peakMbps = Math.max(peakMbps, point);
        flushStats(current);
        if (sampleCount === 0) {
          sampleCount = 1;
          setSamples([
            WARMUP_SAMPLE,
            {
              second: Number((current.elapsedMs / 1000).toFixed(1)),
              mbps: Number(point.toFixed(2)),
              averageMbps: Number(averageMbps.toFixed(2)),
              downloadedMB: Number((current.downloadedBytes / 1024 / 1024).toFixed(1)),
            },
          ]);
        }
      }

      const reportResponse = await fetch('/api/speed-test/report', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: session.session_id,
          report_token: session.report_token,
          average_mbps: Number(current.averageMbps.toFixed(3)),
          peak_mbps: Number(peakMbps.toFixed(3)),
          elapsed_ms: Math.round(current.elapsedMs),
          sample_count: sampleCount,
          server_downloaded_bytes: current.downloadedBytes,
        }),
      });
      const reportPayload = await reportResponse.json().catch(() => null);
      if (!reportResponse.ok || !reportPayload?.ok) {
        const fallback = reportResponse.status === 403 ? copy.errReportExpired : copy.errReport;
        toast.error(localizedApiError(reportPayload?.msg, locale, fallback));
      }
      setTestState('completed');
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        setTestState('cancelled');
        return;
      }
      const message = localizedApiError(error, locale, copy.errFailed);
      setTestError(message);
      setTestState('failed');
      toast.error(message);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function cancelTest() {
    abortRef.current?.abort();
    setTestState('cancelled');
  }

  /* --- derived readouts -------------------------------------------- */
  const peakMbps = samples.reduce((max, sample) => (sample.warmup ? max : Math.max(max, sample.mbps)), 0);
  const chartData = samples.length > 0 ? samples : PLACEHOLDER_SAMPLES;
  const chartAverage =
    stats.averageMbps >= 100 ? Math.round(stats.averageMbps) : Math.round(stats.averageMbps * 10) / 10;
  const mainland = isMainlandLine(activeLine);
  const dialogOpen = !loading && !user;

  return (
    <section className="space-y-3 lg:space-y-4">
      {loading ? (
        <div className="pg-slab inline-flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-medium text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          Loading...
        </div>
      ) : null}

      {!loading && user && !hasAccess ? <ErrorBanner>{copy.subscriptionInvalid}</ErrorBanner> : null}

      <div className="pg-slab relative z-20 grid gap-3 rounded-2xl p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_260px_auto] lg:items-end">
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <RadioTower className="h-3.5 w-3.5 text-primary" />
            {copy.lineLabel}
          </div>
          <LinePicker
            lines={lines}
            value={lineId}
            loading={!linesError && lines.length === 0}
            disabled={testing || !!linesError}
            onChange={setLineId}
            copy={copy}
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <HardDrive className="h-3.5 w-3.5 text-primary" />
            {copy.fileSize}
          </div>
          <div className={cn('flex h-10 items-center', testing && 'pointer-events-none opacity-55')}>
            <SegmentedTabs
              variant="pill"
              size="sm"
              activeKey={String(sizeMib)}
              items={SIZE_ITEMS}
              onSelect={(key) => {
                if (!testing) setSizeMib(Number(key));
              }}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          {testing ? (
            <button
              type="button"
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-red-300/80 bg-red-500/[0.08] px-4 text-sm font-semibold text-red-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition-colors hover:border-red-400 hover:bg-red-500/[0.14] active:scale-[0.98] dark:border-red-400/35 dark:bg-red-500/[0.14] dark:text-red-200 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.10)] dark:hover:border-red-400/55 dark:hover:bg-red-500/[0.22] dark:hover:text-red-100 sm:w-[120px]"
              onClick={cancelTest}
            >
              <Square className="h-4 w-4" />
              {copy.cancel}
            </button>
          ) : (
            <button
              type="button"
              className={cn(
                'inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-semibold transition-colors sm:w-[120px]',
                canStart && lines.length > 0
                  ? 'border border-primary/35 bg-primary/[0.12] text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_10px_28px_-14px_rgba(47,92,196,0.55)] hover:border-primary/55 hover:bg-primary/[0.18] active:scale-[0.98] dark:text-foreground dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_10px_28px_-14px_rgba(95,188,247,0.5)] dark:hover:bg-primary/[0.2]'
                  : 'cursor-not-allowed border border-black/[0.06] bg-black/[0.03] text-muted-foreground/60 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-bone-500'
              )}
              disabled={!canStart || lines.length === 0}
              onClick={startTest}
            >
              {infoState === 'loading' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              {copy.start}
            </button>
          )}
        </div>
      </div>

      {linesError ? <ErrorBanner>{linesError}</ErrorBanner> : null}
      {networkError ? <ErrorBanner>{networkError}</ErrorBanner> : null}
      {testError ? <ErrorBanner>{testError}</ErrorBanner> : null}

      <div className="grid items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-5">
        <section className="pg-slab flex min-w-0 flex-col rounded-2xl p-4 sm:p-5 lg:h-full">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4 lg:items-end">
            <div>
              <div className="flex items-center gap-2 text-control font-semibold tracking-tight text-foreground/85">
                Download
                <Info className="h-4 w-4 text-muted-foreground/70" />
              </div>
              <div className="mt-2 flex items-end gap-3 lg:mt-1">
                <span className="font-display bg-gradient-to-b from-foreground to-foreground/75 bg-clip-text text-6xl font-bold tabular-nums tracking-tight text-transparent dark:to-foreground/55 lg:text-8xl">
                  {formatMbps(stats.averageMbps)}
                </span>
                <span className="pb-2 text-xl font-semibold text-muted-foreground lg:pb-3 lg:text-3xl">Mbps</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:gap-x-8 sm:text-right">
              <StatCell label={copy.peak} value={`${formatMbps(peakMbps)} Mbps`} />
              <StatCell label={copy.realtime} value={`${formatMbps(stats.instantMbps)} Mbps`} />
              <StatCell label={copy.downloadRate} value={`${formatMbps(stats.averageMBps)} MB/s`} />
              <StatCell label={copy.downloaded} value={formatBytes(stats.downloadedBytes)} />
            </div>
          </div>

          <div className="mt-4 min-h-0 flex-1 lg:mt-3">
            <SpeedChart
              data={chartData}
              averageMbps={chartAverage}
              hasData={samples.length > 0}
              live={testing}
              palette={palette}
              emptyLabel={copy.chartEmpty}
            />
          </div>

          <div className="mt-3 h-2 overflow-hidden rounded-full bg-foreground/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#57a4e8] to-[#4a68cc] shadow-[0_0_12px_rgba(74,104,204,0.45)] transition-[width] duration-base dark:from-sky-300 dark:to-blue-400 dark:shadow-[0_0_12px_rgba(124,184,247,0.55)]"
              style={{ width: `${Math.round(stats.progress * 100)}%` }}
            />
          </div>
        </section>

        <aside className="space-y-4 lg:ml-auto lg:w-full lg:space-y-4">
          <section className="pg-slab rounded-2xl p-4 lg:p-4">
            <h2 className="flex items-center gap-2 text-control font-semibold tracking-tight text-foreground">
              <Earth className="h-[18px] w-[18px] text-primary" />
              {copy.networkInfo}
            </h2>
            <div className="mt-3 space-y-3">
              <InfoRow
                icon={Earth}
                label={copy.ipLabel}
                value={
                  infoState === 'loading' ? (
                    copy.fetching
                  ) : networkInfo?.ip ? (
                    <MaskedValue
                      value={networkInfo.ip}
                      mask={maskIp}
                      showTitle={copy.showFull}
                      hideTitle={copy.hideInfo}
                    />
                  ) : (
                    '--'
                  )
                }
              />
              <InfoRow
                icon={MapPin}
                label={copy.regionLabel}
                value={infoState === 'loading' ? copy.fetching : networkInfo?.display_location || '--'}
              />
              <InfoRow
                icon={Wifi}
                label={copy.ispLabel}
                value={infoState === 'loading' ? copy.fetching : networkInfo?.isp || '--'}
              />
            </div>
          </section>

          <section className="pg-slab rounded-2xl p-4 lg:p-4">
            <h2 className="flex items-center gap-2 text-control font-semibold tracking-tight text-foreground">
              <Info className="h-[18px] w-[18px] text-primary" />
              {copy.proxyRulesTitle}
            </h2>
            <div className="mt-2 space-y-2 text-sm leading-5 text-muted-foreground">
              <p className="rounded-xl border border-primary/25 bg-primary/[0.08] px-3 py-2 text-xs font-medium leading-5 text-primary dark:border-primary/20 dark:bg-primary/[0.12]">
                {mainland ? copy.hintMainland : copy.hintInternational}
              </p>
            </div>
            <div className="mt-3 grid gap-2 text-sm">
              <RuleBlock
                title={copy.proxyRules}
                rules={ruleHosts?.proxy ?? []}
                copiedLabel={copy.rulesCopied}
                failedLabel={copy.copyFailed}
              />
              <RuleBlock
                title={copy.directRules}
                rules={ruleHosts?.direct ?? []}
                copiedLabel={copy.rulesCopied}
                failedLabel={copy.copyFailed}
              />
            </div>
          </section>
        </aside>
      </div>

      <SpeedLoginDialog
        open={dialogOpen}
        form={loginForm}
        errors={loginErrors}
        isPending={loginPending}
        isPasskeyPending={passkeyPending}
        onChange={onLoginChange}
        onSubmit={submitLogin}
        onPasskeyLogin={submitPasskeyLogin}
        copy={loginCopy}
        title={copy.loginTitle}
        description={copy.loginDescription}
      />
    </section>
  );
}
