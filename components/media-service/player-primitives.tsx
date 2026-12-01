'use client';

/**
 * Player chrome primitives, transcribed class-for-class from upstream's play
 * chunk (assets/play-C-uuvTQC.js + assets/controls-O73KGc1I.js).
 *
 * Upstream names: `zn` SpotlightButton, `Vt` IconButton, `dn` SquareButton,
 * `mn` MenuShell, `Cr` MenuRow, `Ht` ActionRow, `nn` SectionLabel, `Yo` Rail,
 * `Jt`/`mr` formatClock, `dr` formatRate, `ii` formatDelayMs.
 */
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useSpotlight } from './use-spotlight';
import { usePopover } from '@/lib/use-popover';
import { onGlassMouseMove } from '@/lib/ripple';

export const COARSE = '[@media(pointer:coarse)]:';

/* ------------------------------------------------------------------ */
/* Formatting helpers (upstream Jt / mr / dr / ii)                     */
/* ------------------------------------------------------------------ */

/** Upstream `Jt`: milliseconds -> h:mm:ss / m:ss, "0:00" when unset. */
export function formatClock(ms: number) {
  if (!isFinite(ms) || ms <= 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** Upstream `dr`: playback rate label, "1x" without the trailing zero. */
export function formatRate(rate: number) {
  return rate === 1 ? '1×' : `${rate}×`;
}

/** Upstream `ii`: subtitle delay with a real minus sign (U+2212). */
export function formatDelayMs(ms: number) {
  if (ms === 0) return '0 ms';
  return `${ms > 0 ? '+' : '−'}${Math.abs(ms)} ms`;
}

/**
 * Upstream `Qt`: bytes/s -> "x.x Mbps" or "xxx kbps" (the x8 is upstream's own
 * bytes-to-bits conversion, so callers must pass bytes per second).
 */
export function formatBandwidth(bytesPerSecond: number) {
  if (typeof bytesPerSecond !== 'number' || bytesPerSecond <= 0) return '—';
  const mbps = (bytesPerSecond * 8) / 1e6;
  if (mbps >= 1) return `${mbps.toFixed(1)} Mbps`;
  return `${Math.round(mbps * 1000)} kbps`;
}

/** Upstream `vt`: frames per second with one decimal. */
export function formatFps(fps: number) {
  return typeof fps === 'number' && fps > 0 ? `${fps.toFixed(1)} fps` : '—';
}

export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
/** Upstream `Ur` / `Qo`: subtitle size tiers and their labels. */
export const SIZE_TIERS = ['default', 'small', 'medium', 'large'] as const;
export type SizeTier = (typeof SIZE_TIERS)[number];

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

/** Upstream `zn`: button with the pointer-tracked spotlight overlay. */
export function SpotlightButton({
  intensity = 0.18,
  radius = '65%',
  className,
  children,
  onMouseMove,
  onMouseLeave,
  ...rest
}: {
  intensity?: number;
  radius?: string;
  className?: string;
  children: ReactNode;
  onMouseMove?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onMouseLeave?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onMouseMove' | 'onMouseLeave'>) {
  const { setOverlay, onMouseMove: onSpotlightMove, onMouseLeave: onSpotlightLeave } = useSpotlight<HTMLDivElement>(
    intensity,
    radius
  );
  return (
    <button
      {...rest}
      className={className}
      onMouseMove={(event) => {
        onSpotlightMove(event);
        onMouseMove?.(event);
      }}
      onMouseLeave={(event) => {
        onSpotlightLeave();
        onMouseLeave?.(event);
      }}
    >
      <div
        ref={setOverlay}
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-layout"
      />
      {children}
    </button>
  );
}

/** Upstream `Vt` (controls chunk `u`): round transport icon button. */
export function IconButton({
  label,
  size = 'md',
  onClick,
  children,
}: {
  label: string;
  size?: 'lg' | 'md';
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex items-center justify-center rounded-full',
        'text-on-media hover:text-on-media-strong',
        'active:scale-[0.92] transition-[transform,background-color,color] duration-micro',
        size === 'lg'
          ? `w-11 h-11 ${COARSE}w-12 ${COARSE}h-12 hover:bg-on-media-wash/[0.09] text-on-media-strong`
          : `w-9 h-9 ${COARSE}w-10 ${COARSE}h-10 hover:bg-on-media-wash/[0.07]`
      )}
    >
      {children}
    </button>
  );
}

/** Upstream `dn` (controls chunk `h`): square menu trigger, lit while open. */
export function SquareButton({
  label,
  open,
  onClick,
  children,
}: {
  label: string;
  open?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        `inline-flex items-center justify-center rounded-md w-9 h-9 ${COARSE}w-10 ${COARSE}h-10`,
        'text-on-media hover:text-on-media-strong hover:bg-on-media-wash/[0.07]',
        'active:scale-[0.95] transition-[transform,background-color,color] duration-micro',
        open && 'bg-on-media-wash/[0.08] text-on-media-strong'
      )}
    >
      {children}
    </button>
  );
}

/** Upstream `nn` (section-label chunk) in its `media` tone. */
export function SectionLabel({
  as,
  className,
  children,
}: {
  as?: 'div' | 'span';
  className?: string;
  children: ReactNode;
}) {
  const Tag = as ?? 'div';
  return (
    <Tag className={cn('text-label uppercase tracking-[0.18em] text-on-media-muted', className)}>
      {children}
    </Tag>
  );
}

/** Upstream `mn` (controls chunk `b`): popover shell anchored to its trigger. */
export function MenuShell({
  label,
  placement = 'above',
  role = 'menu',
  className,
  children,
}: {
  label?: string;
  placement?: 'above' | 'below';
  role?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role={role}
      className={cn(
        'absolute right-0 z-50',
        placement === 'above'
          ? 'bottom-[calc(100%+10px)] origin-bottom-right'
          : 'top-[calc(100%+10px)] origin-top-right',
        'rounded-xl pg-panel animate-pg-pop',
        className
      )}
    >
      {label ? (
        <SectionLabel className="px-2.5 py-1.5">{label}</SectionLabel>
      ) : null}
      {children}
    </div>
  );
}

/** Upstream `Cr` (controls chunk `g`): selectable menu row. */
export function MenuRow({
  active,
  label,
  hint,
  onClick,
}: {
  active?: boolean;
  label: string;
  hint?: string;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full flex items-center justify-between gap-3 rounded-md px-2.5 py-2',
        'text-body transition-colors',
        active ? 'text-brand bg-brand-deep/[0.08]' : 'text-on-media hover:bg-on-media-wash/[0.06]'
      )}
    >
      <span className="flex items-center gap-2 min-w-0">
        <Check className={cn('w-[14px] h-[14px] shrink-0', active ? 'text-brand' : 'opacity-0')} />
        <span className="truncate">{label}</span>
      </span>
      {hint ? (
        <span className="text-label tabular-nums text-on-media-muted shrink-0">{hint}</span>
      ) : null}
    </button>
  );
}

/** Upstream `Ht` (controls chunk `f`): icon + label action row. */
export function ActionRow({
  icon,
  active,
  onClick,
  children,
}: {
  icon: ReactNode;
  active?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full flex items-center gap-2.5 rounded-md px-2.5 py-1.5',
        'text-caption transition-colors',
        active ? 'text-brand bg-brand-deep/[0.08]' : 'text-on-media hover:bg-on-media-wash/[0.06]'
      )}
    >
      <span className={cn('shrink-0', active ? 'text-brand' : 'text-on-media-muted')}>{icon}</span>
      <span className="flex-1 text-left">{children}</span>
    </button>
  );
}

/** Upstream `ur`: the -100 / +100 subtitle-delay buttons. */
export function DelayButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn(
        'flex-1 h-8 rounded-md text-caption font-medium tabular-nums',
        'text-on-media hover:text-on-media-strong hover:bg-on-media-wash/[0.06]',
        'active:scale-[0.97] transition-[transform,background-color,color] duration-micro'
      )}
    >
      {children}
    </button>
  );
}

/** Upstream `Vr`: the small labelled slider popover (volume / speed). */
export function SliderPopover({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'absolute right-0 bottom-[calc(100%+10px)] z-50',
        'w-36 rounded-xl pg-panel',
        'origin-bottom-right animate-pg-pop px-3.5 py-2.5'
      )}
    >
      <div className="flex items-center justify-between mb-2">
        <SectionLabel as="span">{label}</SectionLabel>
        <span className="text-meta tabular-nums font-semibold text-on-media">{value}</span>
      </div>
      {children}
    </div>
  );
}

/** Upstream `Hr`: the tick strip above a slider popover. */
export function SliderTicks({ count, majorEvery }: { count: number; majorEvery: number }) {
  return (
    <div className="flex items-end justify-between h-2 mb-1 px-[6px]">
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          className={cn(
            'w-px bg-on-media-tertiary shrink-0',
            index % majorEvery === 0 ? 'h-2 opacity-70' : 'h-1.5 opacity-30'
          )}
        />
      ))}
    </div>
  );
}

/** Upstream `Wr`: the range input both slider popovers share. */
export function SliderInput({
  min,
  max,
  step = 1,
  value,
  valuePct,
  ariaLabel,
  onChange,
}: {
  min: number;
  max: number;
  step?: number;
  value: number;
  valuePct: number;
  ariaLabel: string;
  onChange: (value: number) => void;
}) {
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
      className="volume-slider"
      style={{ '--val': `${valuePct}%` } as CSSProperties}
      aria-label={ariaLabel}
    />
  );
}

/** Re-export so menus can share upstream's outside-click/Esc behaviour. */
export { usePopover, onGlassMouseMove };

/* ------------------------------------------------------------------ */
/* Progress rail (upstream `Yo`)                                       */
/* ------------------------------------------------------------------ */

export type RailChapter = { startMs: number; label: string };

const clamp = (value: number, min: number, max: number) => (value < min ? min : value > max ? max : value);

/**
 * Upstream `Yo`: hover-thickening rail with buffered + hover-preview fills, a
 * scale-in thumb and a time tooltip that follows the pointer while scrubbing.
 */
export function Rail({
  positionMs,
  durationMs,
  bufferedMs = 0,
  chapters,
  progressLabel,
  onSeek,
  className,
}: {
  positionMs: number;
  durationMs: number;
  bufferedMs?: number;
  chapters?: RailChapter[];
  progressLabel: string;
  onSeek: (ms: number) => void;
  className?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const dragging = useRef({ active: false });

  const duration = Math.max(0, durationMs);
  const shown = scrubMs ?? positionMs;
  const shownPct = duration > 0 ? clamp((shown / duration) * 100, 0, 100) : 0;
  const bufferedPct = duration > 0 ? clamp(((positionMs + bufferedMs) / duration) * 100, 0, 100) : 0;
  const hoverPctValue = hoverPct != null ? hoverPct * 100 : 0;
  const hoverMs = hoverPct != null && duration > 0 ? hoverPct * duration : null;

  const pctFrom = (clientX: number) => {
    const node = trackRef.current;
    if (!node) return null;
    const bounds = node.getBoundingClientRect();
    if (bounds.width <= 0) return null;
    return clamp((clientX - bounds.left) / bounds.width, 0, 1);
  };

  const beginDrag = (clientX: number) => {
    dragging.current.active = true;
    const pct = pctFrom(clientX);
    if (pct == null) return;
    setHoverPct(pct);
    if (duration > 0) setScrubMs(pct * duration);
  };

  return (
    <div
      role="slider"
      aria-label={progressLabel}
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={Math.round(shown)}
      aria-valuetext={`${formatClock(shown)} / ${formatClock(duration)}`}
      tabIndex={-1}
      className={cn(
        `group relative h-4 ${COARSE}h-6 flex items-center cursor-pointer select-none touch-none`,
        className
      )}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse' || dragging.current.active) return;
        const pct = pctFrom(event.clientX);
        if (pct != null) setHoverPct(pct);
      }}
      onPointerMove={(event) => {
        if (dragging.current.active) {
          const pct = pctFrom(event.clientX);
          if (pct == null) return;
          setHoverPct(pct);
          if (duration > 0) setScrubMs(pct * duration);
          return;
        }
        if (event.pointerType === 'mouse') {
          const pct = pctFrom(event.clientX);
          if (pct != null) setHoverPct(pct);
        }
      }}
      onPointerLeave={() => {
        if (!dragging.current.active) setHoverPct(null);
      }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        beginDrag(event.clientX);
      }}
      onPointerUp={(event) => {
        if (!dragging.current.active) return;
        dragging.current.active = false;
        const pct = pctFrom(event.clientX);
        if (pct != null && duration > 0) onSeek(pct * duration);
        setScrubMs(null);
        if (event.pointerType !== 'mouse') setHoverPct(null);
      }}
      onPointerCancel={() => {
        dragging.current.active = false;
        setScrubMs(null);
        setHoverPct(null);
      }}
    >
      <div
        ref={trackRef}
        className={cn(
          'relative w-full rounded-full',
          'bg-on-media-wash/[0.18]',
          `h-0.5 group-hover:h-1.5 ${COARSE}h-1 transition-[height] duration-micro`
        )}
      >
        {bufferedPct > shownPct ? (
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-on-media-wash/[0.30] pointer-events-none"
            style={{ width: `${bufferedPct}%` }}
          />
        ) : null}
        {hoverPct != null && hoverPctValue > shownPct ? (
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-on-media-wash/[0.25] pointer-events-none"
            style={{ width: `${hoverPctValue}%` }}
          />
        ) : null}
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-brand-strong pointer-events-none"
          style={{ width: `${shownPct}%` }}
        />
        {chapters && chapters.length > 0 && duration > 0 ? (
          <div className="absolute inset-0 pointer-events-none">
            {chapters.map((chapter, index) => (
              <div
                key={index}
                className="absolute top-0 bottom-0 w-0.5 bg-on-media-wash/40"
                style={{ left: `${(chapter.startMs / duration) * 100}%` }}
                title={chapter.label}
              />
            ))}
          </div>
        ) : null}
        <div
          className={cn(
            'absolute top-1/2',
            'w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-brand',
            'shadow-[0_0_0_3px_rgba(0,0,0,0.35)]',
            'transition-transform duration-micro',
            scrubMs != null
              ? 'scale-100'
              : `scale-0 group-hover:scale-100 ${COARSE}scale-100`
          )}
          style={{ left: `${shownPct}%` }}
        />
      </div>
      {hoverMs != null && duration > 0 ? (
        <div
          className={cn(
            'absolute pointer-events-none -top-7',
            'px-1.5 py-0.5 rounded-tight text-meta tabular-nums font-medium',
            'bg-canvas/95 text-on-media-strong border border-on-media-wash/[0.08]',
            'shadow-[0_4px_12px_rgba(0,0,0,0.4)]',
            '-translate-x-1/2 whitespace-nowrap'
          )}
          style={{ left: `${hoverPctValue}%` }}
        >
          {formatClock(hoverMs)}
        </div>
      ) : null}
    </div>
  );
}
