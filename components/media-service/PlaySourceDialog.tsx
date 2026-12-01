'use client';

/**
 * Movie/episode source picker, transcribed from upstream's `PlaySourceDialog`
 * (assets/PlaySourceDialog-*.js).
 *
 * Upstream serialises the whole selection into a `?session=` token; this panel
 * keeps the same UI and jumps to `/stream/play` with the chosen ids instead, so
 * the player can rebuild the bundle from its own catalogue. Layout, spacing,
 * motion classes and the copy actions follow upstream one-to-one.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  Eye,
  LoaderCircle,
  Play,
  RefreshCcw,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { useLanguage } from '@/context/LanguageContext';
import { copyText } from '@/lib/client-copy';
import { onGlassMouseMove } from '@/lib/ripple';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';
import type { MediaAssets, MediaSubtitleAsset, MediaVideoAsset } from '@/lib/media/assets';
import type { MediaEpisode, MediaLibraryItem } from '@/lib/media/types';
import {
  dolbyVisionProfile,
  resolvePlaybackUrl,
  resolveSubtitlePlaybackUrl,
  selectPlayableVideo,
  versionName,
  versionTags,
} from '@/lib/media/play-source';
import { getDolbyVisionInfo } from './player-codec';
import { fetchEpisodeAssets, fetchMovieAssets } from '@/lib/media/catalog-store';
import { formatDuration } from '@/lib/media/format';
import { setPlayed } from '@/lib/media-state-client';
import { safeMediaHref } from '@/lib/safe-link';
import { useCatalogQuery } from './use-catalog-query';
import { useMediaService, type MediaLine } from './MediaServiceShell';
import { playSourceCopy, type PlaySourceCopy } from './play-source-copy';

export type PlaySourceTarget = {
  kind: 'movie' | 'episode';
  id: string;
  title: string;
  subtitle?: string;
  fanart_path?: string | null;
  poster_path?: string | null;
  thumb_path?: string | null;
  position_ticks?: number;
  played?: boolean;
};

export function moviePlayTarget(item: MediaLibraryItem): PlaySourceTarget {
  return {
    kind: 'movie',
    id: item.id,
    title: item.title,
    subtitle: item.origin_title && item.origin_title !== item.title ? item.origin_title : undefined,
    fanart_path: item.fanart_path,
    poster_path: item.poster_path,
    position_ticks: item.user_state.position_ticks,
    played: item.user_state.played,
  };
}

export function episodePlayTarget(item: MediaLibraryItem, episode: MediaEpisode): PlaySourceTarget {
  return {
    kind: 'episode',
    id: episode.id,
    title: episode.title || `${item.title} ${episode.season_number}x${String(episode.episode_number).padStart(2, '0')}`,
    subtitle: `${item.title} · S${String(episode.season_number).padStart(2, '0')}E${String(episode.episode_number).padStart(2, '0')}`,
    fanart_path: episode.thumb_path,
    poster_path: item.poster_path,
    thumb_path: episode.thumb_path,
    position_ticks: episode.user_state.position_ticks,
    played: episode.user_state.played,
  };
}

function localImageOrEmpty(value?: string | null) {
  const src = String(value ?? '').trim();
  if (!src || /^https?:\/\//i.test(src)) return src;
  return src.startsWith('/') ? src : `/${src}`;
}

/** Upstream `B`: bits/s -> `2.5 Mbps`. */
function formatMbps(bitrate: number) {
  if (!bitrate || bitrate <= 0) return '';
  return `${(bitrate / 1e6).toFixed(bitrate >= 1e7 ? 0 : 1)} Mbps`;
}

/** Upstream `K`: bytes -> `1.2 GB` / `640 MB`. */
function formatFileSize(bytes: number) {
  if (!bytes || bytes <= 0) return '';
  const gb = bytes / 1024 / 1024 / 1024;
  return gb >= 1 ? `${gb.toFixed(gb >= 10 ? 0 : 1)} GB` : `${(bytes / 1024 / 1024).toFixed(0)} MB`;
}

/** Upstream `Ie`: `25/1` -> `25 fps`. */
function formatFrameRate(value: string) {
  if (!value) return '';
  const [numerator, denominator] = value.split('/').map(Number);
  const fps = denominator > 0 ? numerator / denominator : Number(value);
  if (!Number.isFinite(fps) || fps <= 0) return value;
  return `${fps.toFixed(Math.abs(fps - Math.round(fps)) < 0.01 ? 0 : 3)} fps`;
}

function formatResolution(video: MediaVideoAsset) {
  return video.width > 0 && video.height > 0 ? `${video.width} × ${video.height}` : video.resolution || '';
}

function formatColour(video: MediaVideoAsset) {
  const parts = [video.color_primaries, video.color_transfer, video.color_space].filter(Boolean);
  return parts.length ? parts.join(' · ') : '';
}

function formatDynamicRange(video: MediaVideoAsset) {
  const profile = dolbyVisionProfile(video);
  if (profile != null) return `Dolby Vision Profile ${profile}`;
  return video.video_range || 'SDR';
}

function detailRows(video: MediaVideoAsset, copy: PlaySourceCopy) {
  const rows: [string, string | undefined][] = [
    [copy.details.container, video.container?.toUpperCase()],
    [copy.details.encoding, video.encoding?.toUpperCase()],
    [copy.details.profile, video.profile],
    [copy.details.resolution, formatResolution(video)],
    [copy.details.frameRate, formatFrameRate(video.frame_rate)],
    [copy.details.pixelFormat, video.pix_fmt],
    [copy.details.bitDepth, video.bit_depth ? `${video.bit_depth}-bit` : undefined],
    [copy.details.dynamicRange, formatDynamicRange(video)],
    [copy.details.color, formatColour(video)],
    [copy.details.videoBitrate, formatMbps(video.video_bit_rate)],
    [copy.details.totalBitrate, formatMbps(video.bit_rate)],
    [copy.details.fileSize, formatFileSize(video.file_size)],
    [copy.details.duration, formatDuration(video.duration)],
  ];
  return rows.filter(([, value]) => Boolean(value));
}

function playPathFor(video: MediaVideoAsset, lineId?: string) {
  return safeMediaHref(resolvePlaybackUrl(video.play_path, lineId)) ?? '';
}

function downloadPathFor(video: MediaVideoAsset, lineId?: string) {
  return safeMediaHref(resolvePlaybackUrl(video.download_path || video.play_path, lineId)) ?? '';
}

/** Upstream's `X`: copy, falling back to a manual prompt when blocked. */
async function copyWithFeedback(url: string, promptLabel: string, onDone: () => void) {
  if (!url) return;
  const copied = await copyText(url);
  if (!copied) window.prompt(promptLabel, url);
  onDone();
}

function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h3 className="text-meta font-bold uppercase tracking-[.22em] text-content-muted">{title}</h3>
      {hint ? <span className="shrink-0 text-caption font-medium tabular-nums text-content-muted">{hint}</span> : null}
    </div>
  );
}

function VersionRadio({ active, disabled }: { active: boolean; disabled: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        'grid h-4 w-4 shrink-0 place-items-center rounded-full border transition-colors',
        active && 'border-brand bg-brand-strong',
        !active && disabled && 'border-wash/15 bg-transparent',
        !active && !disabled && 'border-wash/25 bg-transparent'
      )}
    >
      {active ? <span className="h-1.5 w-1.5 rounded-full bg-canvas" /> : null}
    </span>
  );
}

function CopyIconButton({
  url,
  label,
  copiedLabel,
  promptLabel,
  onMouseMove,
}: {
  url: string;
  label: string;
  copiedLabel: string;
  promptLabel: string;
  onMouseMove?: React.MouseEventHandler<HTMLButtonElement>;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      disabled={!url}
      title={copied ? copiedLabel : label}
      aria-label={copied ? copiedLabel : label}
      onMouseMove={onMouseMove}
      onClick={(event) => {
        event.stopPropagation();
        void copyWithFeedback(url, promptLabel, () => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1400);
        });
      }}
      className={clsx(
        'grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md border transition-colors',
        copied
          ? 'border-brand/55 bg-brand-strong/[0.12] text-brand-light'
          : 'border-wash/[0.08] bg-wash/[0.04] text-content-tertiary hover:bg-wash/[0.08] hover:text-content-strong',
        !url && 'cursor-not-allowed opacity-30'
      )}
    >
      {copied ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : <Copy className="h-3.5 w-3.5" strokeWidth={2} />}
    </button>
  );
}

function LinkActions({
  copyUrl,
  downloadUrl,
  copy,
  onMouseMove,
}: {
  copyUrl: string;
  downloadUrl: string;
  copy: PlaySourceCopy;
  onMouseMove?: React.MouseEventHandler<HTMLButtonElement>;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = menuRef.current?.offsetWidth ?? 160;
      const height = menuRef.current?.offsetHeight ?? 88;
      const gap = 8;
      const above = window.innerHeight - rect.bottom < height + gap && rect.top > height + gap;
      setPosition({
        top: above ? rect.top - height - gap : rect.bottom + gap,
        left: Math.min(window.innerWidth - width - gap, Math.max(gap, rect.right - width)),
      });
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={copy.linkAndDownload}
        aria-label={copy.linkAndDownload}
        aria-expanded={open}
        onMouseMove={onMouseMove}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md border border-wash/[0.08] bg-wash/[0.04] text-content-tertiary transition-colors hover:bg-wash/[0.08] hover:text-content-strong"
      >
        {copied ? <Check className="h-3.5 w-3.5 text-brand-light" strokeWidth={2.5} /> : <Copy className="h-3.5 w-3.5" strokeWidth={2} />}
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              aria-label={copy.movieActions}
              style={{ top: position.top, left: position.left }}
              onClick={(event) => event.stopPropagation()}
              className="fixed z-[260] w-40 overflow-hidden rounded-lg border border-wash/10 bg-surface p-1 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                disabled={!copyUrl}
                onClick={() => {
                  void copyWithFeedback(copyUrl, copy.copyPrompt, () => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1400);
                  });
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-content-secondary transition-colors hover:bg-wash/[0.08] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Copy className="h-3.5 w-3.5" />
                {copy.copyPlayLink}
              </button>
              <a
                role="menuitem"
                href={downloadUrl || undefined}
                onClick={() => setOpen(false)}
                className={clsx(
                  'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-content-secondary transition-colors hover:bg-wash/[0.08]',
                  !downloadUrl && 'pointer-events-none opacity-40'
                )}
              >
                <Download className="h-3.5 w-3.5" />
                {copy.downloadMovie}
              </a>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

function DetailsButton({
  expanded,
  onToggle,
  title,
  copy,
}: {
  expanded: boolean;
  onToggle: () => void;
  title: string;
  copy: PlaySourceCopy;
}) {
  const label = expanded ? copy.collapseDetails(title) : copy.expandDetails(title);
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={clsx(
        'grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md border transition-colors',
        expanded
          ? 'border-wash/[0.14] bg-wash/[0.08] text-content-strong'
          : 'border-wash/[0.08] bg-wash/[0.04] text-content-tertiary hover:bg-wash/[0.08] hover:text-content-strong'
      )}
    >
      <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform duration-base', expanded && 'rotate-180')} strokeWidth={2} />
    </button>
  );
}

function VersionDetails({ video, copy }: { video: MediaVideoAsset; copy: PlaySourceCopy }) {
  const rows = detailRows(video, copy);
  return (
    <div className="border-t border-wash/[0.06] bg-scrim/[0.14] px-3.5 py-3" onClick={(event) => event.stopPropagation()}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-label uppercase tracking-[.08em] text-content-faint">{label}</dt>
            <dd className="mt-0.5 truncate text-caption tabular-nums text-content">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function VersionRow({
  video,
  active,
  disabled,
  disabledReason,
  disabledDetail,
  copyUrl,
  downloadUrl,
  onSelect,
  copy,
}: {
  video: MediaVideoAsset;
  active: boolean;
  disabled: boolean;
  disabledReason?: string;
  disabledDetail?: string;
  copyUrl: string;
  downloadUrl: string;
  onSelect: () => void;
  copy: PlaySourceCopy;
}) {
  const [expanded, setExpanded] = useState(false);
  const name = versionName(video);
  const tags = versionTags(video);
  return (
    <li>
      <div
        className={clsx(
          'relative rounded-lg border transition-colors',
          disabled
            ? 'border-wash/[0.05] bg-wash/[0.015] opacity-55'
            : active
              ? 'border-brand-strong/45 bg-brand-strong/[0.08]'
              : 'border-wash/[0.06] bg-wash/[0.025]'
        )}
      >
        <div
          aria-disabled={disabled || undefined}
          className={clsx(
            'group flex items-center gap-3 rounded-lg px-3.5 py-2.5 transition-colors',
            disabled ? 'cursor-not-allowed' : 'cursor-pointer',
            !disabled && !active && 'hover:bg-wash/[0.025]'
          )}
          onClick={() => {
            if (!disabled) onSelect();
          }}
        >
          <VersionRadio active={active} disabled={disabled} />
          <div className="min-w-0 flex-1">
            <div className={clsx('truncate text-body font-semibold', disabled ? 'text-content-tertiary' : 'text-content-strong')}>{name}</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-meta text-content-muted">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-tight border border-wash/15 bg-wash/[0.04] px-1.5 py-[2px] text-label font-bold uppercase leading-none tracking-[.1em] text-content"
                >
                  {tag}
                </span>
              ))}
              {formatMbps(video.bit_rate) ? <span className="tabular-nums">{formatMbps(video.bit_rate)}</span> : null}
              {formatFileSize(video.file_size) ? (
                <>
                  <span className="text-content-faint">·</span>
                  <span className="tabular-nums">{formatFileSize(video.file_size)}</span>
                </>
              ) : null}
              {formatDuration(video.duration) ? (
                <>
                  <span className="text-content-faint">·</span>
                  <span>{formatDuration(video.duration)}</span>
                </>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {disabled && disabledReason ? (
              <span
                aria-label={disabledDetail || disabledReason}
                title={disabledDetail || disabledReason}
                className="rounded-md border border-amber-300/30 bg-amber-300/[0.06] px-2 py-1 text-label font-semibold text-amber-200"
              >
                {disabledReason}
              </span>
            ) : null}
            <LinkActions copyUrl={copyUrl} downloadUrl={downloadUrl} copy={copy} onMouseMove={onGlassMouseMove} />
            <DetailsButton expanded={expanded} onToggle={() => setExpanded((current) => !current)} title={name} copy={copy} />
          </div>
        </div>
        {expanded ? <VersionDetails video={video} copy={copy} /> : null}
      </div>
    </li>
  );
}

function SubtitleRow({
  subtitle,
  url,
  copy,
}: {
  subtitle: MediaSubtitleAsset;
  url: string;
  copy: PlaySourceCopy;
}) {
  const name = versionName({
    asset_id: '',
    media_id: '',
    name: 'subtitle',
    display_name: subtitle.name,
  } as MediaVideoAsset, subtitle.name);
  return (
    <div className="flex items-center gap-2 rounded-md border border-wash/[0.06] bg-wash/[0.025] px-3 py-2">
      <div className="min-w-0 flex-1 text-left">
        <div className="truncate text-caption font-semibold text-content">
          {subtitle.language || 'und'} · {subtitle.format || 'subtitle'}
        </div>
        <div className="mt-0.5 truncate text-meta text-content-faint">{name}</div>
      </div>
      <CopyIconButton url={url} label={copy.copySubtitleLink} copiedLabel={copy.copied} promptLabel={copy.copyPrompt} onMouseMove={onGlassMouseMove} />
      <a
        href={url || undefined}
        title={copy.downloadSubtitle}
        aria-label={copy.downloadSubtitle}
        onClick={(event) => event.stopPropagation()}
        className={clsx(
          'grid h-8 w-8 shrink-0 place-items-center rounded-md border border-wash/[0.08] bg-wash/[0.04] text-content-tertiary transition-colors hover:bg-wash/[0.08] hover:text-content-strong',
          !url && 'pointer-events-none opacity-30'
        )}
      >
        <Download className="h-3.5 w-3.5" strokeWidth={2} />
      </a>
    </div>
  );
}

function RouteSelect({
  routes,
  activeId,
  resolving,
  onChange,
  copy,
}: {
  routes: MediaLine[];
  activeId: string;
  resolving: boolean;
  onChange: (id: string) => void;
  copy: PlaySourceCopy;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ bottom: 0, left: 0, width: 240, maxHeight: 360 });
  const active = routes.find((route) => route.id === activeId) ?? routes[0];
  const usable = routes.filter((route) => route.enabled !== false);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.max(rect.width, 240);
      setPosition({
        bottom: Math.max(12, window.innerHeight - rect.top + 8),
        left: Math.min(Math.max(12, rect.right - width), Math.max(12, window.innerWidth - width - 12)),
        width,
        maxHeight: Math.max(180, Math.min(520, rect.top - 20)),
      });
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!usable.length || !active) {
    return (
      <div className="inline-flex h-9 min-w-[180px] items-center justify-center rounded-md border border-wash/[0.08] bg-wash/[0.05] px-3 text-caption font-medium text-content-faint">
        {copy.noRoutes}
      </div>
    );
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
        className={clsx(
          'inline-flex h-9 min-w-[180px] items-center justify-between gap-2 rounded-md border px-3 text-caption font-medium tracking-tight tabular-nums text-content transition-colors',
          'border-wash/[0.08] bg-wash/[0.05] hover:border-wash/[0.18] hover:bg-wash/[0.08]',
          open && 'border-wash/[0.18] bg-wash/[0.08]'
        )}
      >
        <span className="truncate">
          {active.name}
          <span className="ml-1.5 font-normal text-content-muted">· {resolving ? copy.resolving : copy.ready}</span>
        </span>
        {resolving ? (
          <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-brand" />
        ) : (
          <ChevronDown className={clsx('h-3.5 w-3.5 shrink-0 transition-transform', open && 'rotate-180')} strokeWidth={2} />
        )}
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              role="listbox"
              style={{ bottom: position.bottom, left: position.left, width: position.width, maxHeight: position.maxHeight }}
              onClick={(event) => event.stopPropagation()}
              className="pg-panel fixed z-[210] overflow-y-auto rounded-xl py-1.5 no-scrollbar animate-pg-pop"
            >
              {usable.map((route) => {
                const selected = route.id === activeId;
                return (
                  <button
                    key={route.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onChange(route.id);
                      setOpen(false);
                    }}
                    className={clsx(
                      'flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-caption transition-colors',
                      selected ? 'bg-wash/[0.05] text-content-strong' : 'text-content-secondary hover:bg-wash/[0.04]'
                    )}
                  >
                    <span className="min-w-0 truncate">{route.name}</span>
                    {selected ? <Check className="h-3.5 w-3.5 shrink-0 text-brand" strokeWidth={2.2} /> : null}
                  </button>
                );
              })}
            </div>,
            document.body
          )
        : null}
    </>
  );
}

function EmptyState({ text }: { text: string }) {
  return <div className="grid min-h-[56px] place-items-center rounded-lg border border-dashed border-wash/10 bg-wash/[0.015] px-4 text-center text-caption text-content-faint">{text}</div>;
}

function LoadingState({ copy }: { copy: PlaySourceCopy }) {
  return (
    <div className="grid min-h-[280px] place-items-center text-content-tertiary">
      <div className="flex items-center gap-2 text-body font-semibold">
        <LoaderCircle className="h-4 w-4 animate-spin text-brand" />
        {copy.fetching}
      </div>
    </div>
  );
}

function ErrorState({ copy, onRetry }: { copy: PlaySourceCopy; onRetry: () => void }) {
  return (
    <div className="grid min-h-[280px] place-items-center text-center text-content-tertiary">
      <div>
        <div className="text-control font-semibold text-content">{copy.fetchingFailed}</div>
        <button type="button" onMouseMove={onGlassMouseMove} onClick={onRetry} className="btn-glass mt-4 inline-flex items-center gap-2 px-4 py-2 text-body">
          <RefreshCcw className="h-4 w-4" />
          {copy.retry}
        </button>
      </div>
    </div>
  );
}

export default function PlaySourceDialog({
  open,
  target,
  onOpenChange,
  onStart,
}: {
  open: boolean;
  target: PlaySourceTarget | null;
  onOpenChange: (open: boolean) => void;
  onStart: (selection: { assetId: string; lineId: string }) => void;
}) {
  const { locale } = useLanguage();
  const { lines } = useMediaService();
  const copy = playSourceCopy[locale];
  const [assetId, setAssetId] = useState('');
  const [lineId, setLineId] = useState('');
  const [playedOverride, setPlayedOverride] = useState<{ key: string; value: boolean } | null>(null);
  const [opening, setOpening] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const dialogRef = useDialogAccessibility<HTMLDivElement>(open, () => onOpenChange(false));

  const assetsQuery = useCatalogQuery(
    async () => {
      try {
        const next = target?.kind === 'movie'
          ? await fetchMovieAssets(target.id)
          : target
            ? await fetchEpisodeAssets(target.id)
            : null;
        setLoadFailed(false);
        return next as MediaAssets | null;
      } catch (error) {
        setLoadFailed(true);
        throw error;
      }
    },
    { enabled: open && Boolean(target), deps: [target?.id, target?.kind, open, reloadKey] }
  );
  const assets = assetsQuery.data ?? null;
  const videos = useMemo(() => assets?.videos ?? [], [assets?.videos]);
  const subtitles = useMemo(() => assets?.subtitles ?? [], [assets?.subtitles]);
  const usableLines = useMemo(
    () => lines.filter((line) => line.enabled !== false && Boolean(line.id.trim())),
    [lines]
  );
  const resolving = assetsQuery.pending;

  if (!open || !target) return null;

  const targetKey = `${target.kind}:${target.id}`;
  const played = playedOverride?.key === targetKey ? playedOverride.value : Boolean(target.played);
  const selected = selectPlayableVideo(assets, assetId) ?? videos[0] ?? null;
  const activeLine = usableLines.find((line) => line.id === lineId) ?? usableLines[0] ?? null;
  const activeLineId = activeLine?.id ?? '';
  const playUrl = selected ? playPathFor(selected, activeLineId) : '';
  const safeSubtitles = subtitles.flatMap((subtitle) => {
    const url = safeMediaHref(resolveSubtitlePlaybackUrl(subtitle.url, activeLineId));
    return url ? [{ subtitle, url }] : [];
  });
  const selectedDolbyVision = selected ? getDolbyVisionInfo(selected) : null;
  const unsupported = Boolean(selectedDolbyVision?.detected && !selectedDolbyVision.playable);
  const noPlayable = !selected || !selected.play_path;
  const canStart = Boolean(playUrl) && !noPlayable && !unsupported && !assetsQuery.pending;
  const art = localImageOrEmpty(target.kind === 'movie' ? target.fanart_path || target.poster_path : target.thumb_path);

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={target.kind === 'episode' ? copy.episodeEyebrow : copy.movieEyebrow}
      tabIndex={-1}
      className="fixed inset-0 z-[200] flex items-end justify-center px-3 pb-3 pt-[calc(var(--header-h)+12px)] sm:items-center sm:p-8 sm:pt-[calc(var(--header-h)+32px)]"
      onClick={() => onOpenChange(false)}
    >
      <div className="absolute inset-0 bg-canvas/80 backdrop-blur-md animate-fade-in" />
      <div
        className="pg-panel relative z-10 max-h-[calc(100vh-var(--header-h)-1.5rem)] w-full max-w-[640px] overflow-y-auto rounded-2xl animate-hero-fade sm:max-h-[calc(100vh-var(--header-h)-4rem)]"
        style={{ viewTransitionName: 'play-card' }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="relative aspect-[16/9] overflow-hidden bg-gradient-to-br from-surface-raised via-surface to-canvas">
          {art ? (
            <img
              src={art}
              alt=""
              className="absolute inset-0 h-full w-full object-cover"
              onError={(event) => {
                event.currentTarget.style.display = 'none';
              }}
            />
          ) : (
            <div className="absolute inset-0 grid place-items-center">
              <Tv className="h-12 w-12 text-content-faint/35" strokeWidth={1.5} />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-surface via-surface/45 to-transparent" />
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            onMouseMove={onGlassMouseMove}
            aria-label={copy.close}
            className="absolute right-4 top-4 grid h-11 w-11 cursor-pointer place-items-center rounded-full border border-wash/25 bg-canvas/70 text-content-strong shadow-[0_12px_32px_rgba(0,0,0,0.55)] backdrop-blur-md transition-[background-color,border-color,transform] duration-micro hover:scale-110 hover:border-wash/50 hover:bg-wash/20 active:scale-95"
          >
            <X className="h-5 w-5" strokeWidth={2.2} />
          </button>
          <div className="absolute inset-x-0 bottom-0 p-5">
            <div className="mb-1 text-meta font-bold uppercase tracking-[.22em] text-content-tertiary">
              {target.kind === 'episode' ? copy.episodeEyebrow : copy.movieEyebrow}
            </div>
            <div className="flex items-center gap-3">
              <h2 className="min-w-0 flex-1 truncate font-display text-title-lg font-bold leading-tight tracking-tight text-content-strong [text-shadow:0_2px_24px_rgba(0,0,0,0.6)]">
                {target.title}
              </h2>
              <button
                type="button"
                title={played ? copy.removeWatched : copy.markWatched}
                disabled={assetsQuery.pending}
                onClick={() => {
                  const next = !played;
                  setPlayedOverride({ key: targetKey, value: next });
                  void setPlayed(target.kind === 'movie' ? 'movie' : 'episode', target.id, next);
                }}
                className={clsx(
                  'grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                  played
                    ? 'border-brand/50 bg-brand-strong/15 text-brand-light hover:border-red-400/50 hover:bg-red-400/15 hover:text-red-200'
                    : 'border-wash/20 bg-wash/10 text-content-secondary hover:border-brand-strong/50 hover:bg-brand-strong/15 hover:text-brand-light'
                )}
              >
                {played ? <Trash2 className="h-4 w-4" strokeWidth={2} /> : <Eye className="h-4 w-4" strokeWidth={2} />}
              </button>
            </div>
            {target.subtitle ? <div className="mt-1 truncate text-caption text-content-tertiary">{target.subtitle}</div> : null}
          </div>
        </div>

        <div className="space-y-5 px-6 py-5">
          {resolving ? (
            <LoadingState copy={copy} />
          ) : loadFailed || !assets ? (
            <ErrorState
              copy={copy}
              onRetry={() => {
                setLoadFailed(false);
                setReloadKey((current) => current + 1);
              }}
            />
          ) : (
            <>
              <section>
                <SectionTitle title={copy.versions} hint={videos.length ? copy.versionCount(videos.length) : copy.noVersionInfo} />
                <div className="-mx-1 mt-3 max-h-[280px] overflow-y-auto px-1 no-scrollbar">
                  {videos.length ? (
                    <ul className="space-y-1.5">
                      {videos.map((video) => {
                        const dolbyVision = getDolbyVisionInfo(video);
                        const disabled = dolbyVision.detected && !dolbyVision.playable;
                        return (
                          <VersionRow
                            key={video.asset_id}
                            video={video}
                            active={!disabled && video.asset_id === selected?.asset_id}
                            disabled={disabled}
                            disabledReason={disabled ? copy.unsupported : undefined}
                            disabledDetail={disabled ? dolbyVision.reason : undefined}
                            copyUrl={playPathFor(video, activeLineId)}
                            downloadUrl={downloadPathFor(video, activeLineId)}
                            onSelect={() => setAssetId(video.asset_id)}
                            copy={copy}
                          />
                        );
                      })}
                    </ul>
                  ) : (
                    <EmptyState text={copy.noPlayableVideo} />
                  )}
                </div>

                {safeSubtitles.length > 0 ? (
                  <div className="mt-4">
                    <SectionTitle title={copy.subtitles} hint={copy.subtitleCount(safeSubtitles.length)} />
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      {safeSubtitles.map(({ subtitle, url }, index) => (
                        <SubtitleRow
                          key={`${subtitle.url}-${subtitle.language}-${index}`}
                          subtitle={subtitle}
                          url={url}
                          copy={copy}
                        />
                      ))}
                    </div>
                  </div>
                ) : null}
              </section>

              <section>
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-meta font-bold uppercase tracking-[.22em] text-content-muted">{copy.routes}</h3>
                  <RouteSelect
                    routes={usableLines}
                    activeId={activeLine?.id ?? ''}
                    resolving={resolving}
                    onChange={setLineId}
                    copy={copy}
                  />
                </div>
              </section>

              <section>
                <SectionTitle title={copy.start} />
                <button
                  type="button"
                  onMouseMove={onGlassMouseMove}
                  disabled={!canStart || opening}
                  onClick={() => {
                    if (!canStart || !selected) return;
                    setOpening(true);
                    window.setTimeout(() => setOpening(false), 500);
                    onStart({ assetId: selected.asset_id, lineId: activeLine?.id ?? '' });
                    onOpenChange(false);
                  }}
                  className="btn-glass btn-glass-primary mt-3 w-full justify-center py-3.5 text-lead disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {opening ? <Check className="h-[18px] w-[18px]" strokeWidth={2.5} /> : <Play className="h-[18px] w-[18px] fill-current" />}
                  {noPlayable ? copy.noPlayableVersion : opening ? copy.opening : resolving ? copy.preparing : copy.start}
                  {selected && !noPlayable ? <span className="ml-1 text-caption font-medium opacity-80">· {versionName(selected)}</span> : null}
                </button>
              </section>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
