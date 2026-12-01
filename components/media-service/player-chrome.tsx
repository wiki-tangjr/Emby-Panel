'use client';

/**
 * Player chrome, transcribed from upstream's play chunk (assets/play-*.js).
 *
 * Upstream names in order of appearance here: `Go` TopBar, `ni` ControlBar,
 * `ri` AudioMenu, `oi` SubtitleMenu, `ai` SpeedMenu, `si` MoreMenu, `Vo`
 * StatsPanel, `zo` StatSegment, `Uo` Sparkline, `Co` LoadingScreen, `Wo`
 * NoticeCard, `hi` TouchGestures, `ci` PipOverlay. Class names, geometry,
 * z-order and timing constants are verbatim; only the data feeding them is
 * ours (a native <video> pipeline instead of upstream's WASM decode farm).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Activity,
  ArrowLeft,
  ExternalLink,
  AudioLines,
  Camera,
  Captions,
  Check,
  ChevronDown,
  FastForward,
  FileQuestion,
  Gauge,
  Info,
  LoaderCircle,
  Lock,
  LockOpen,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  Rewind,
  RotateCcw,
  Server,
  TriangleAlert,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { usePopover } from '@/lib/use-popover';
import {
  ActionRow,
  COARSE,
  DelayButton,
  IconButton,
  MenuRow,
  MenuShell,
  Rail,
  SectionLabel,
  SIZE_TIERS,
  SPEEDS,
  SliderInput,
  SliderPopover,
  SliderTicks,
  SquareButton,
  formatBandwidth,
  formatClock,
  formatDelayMs,
  formatFps,
  formatRate,
  type RailChapter,
  type SizeTier,
} from './player-primitives';
import type { PlayerCopy } from './player-copy';
import { trackLine, type TrackLine } from './player-codec';

/* ------------------------------------------------------------------ */
/* Timing constants, read straight off upstream's module scope          */
/* ------------------------------------------------------------------ */

/** `yr`: idle delay before the controls fade out while playing. */
export const HIDE_DELAY_MS = 5000;
/** `wr`: arrow-key seek step. */
export const KEY_SEEK_MS = 5000;
/** `St` / `br`: the ±10s skip every button and double-tap uses. */
export const SKIP_MS = 10000;
/** `kr`: subtitle-delay step in ms. */
export const DELAY_STEP_MS = 100;
/** `Nr`: subtitle-delay clamp. */
export const DELAY_LIMIT_MS = 5000;
/** `Sr`: arrow-key volume step. */
export const VOLUME_STEP = 0.1;
/** `Li`: play/pause flash lifetime. */
export const FLASH_MS = 1200;
/** `kn`: buffered ms required before a mid-play seek resumes. */
export const RESUME_BUFFER_MS = 2000;
/** `pr`..`xr`: touch-gesture tuning. */
const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_SLACK = 32;
const AXIS_THRESHOLD = 14;
/** `hr`: pointer travel that cancels the pending long-press boost. */
const BOOST_CANCEL_PX = 10;
const BOOST_HOLD_MS = 550;
const SEEK_PX_SPAN_MS = 90000;
const UNLOCK_HINT_MS = 2500;
const GESTURE_HUD_MS = 450;
/** `Oo`: sparkline sample count. */
const SPARK_POINTS = 60;

export type PlayerPhase =
  | 'idle'
  /** Upstream's `attaching`: metadata not in yet. */
  | 'loading'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'buffering'
  | 'reconnecting'
  | 'unsupported'
  | 'network-error';

export type TrackOption = { id: number; label: string; hint?: string };

/** What `Vo` polls once a second; upstream reads these off its engine. */
export type PlayerStats = {
  /** bytes/s, upstream's `Qt` multiplies by 8 itself. */
  bandwidth?: number;
  videoBitrate?: number;
  audioBitrate?: number;
  jitter?: number;
  keyFrameInterval?: number | null;
  videoDecodeFramerate?: number;
  videoEncodeFramerate?: number;
};

export type PlayerMediaInfo = {
  /** Container name, uppercased by the panel ("MP4"). */
  format?: string;
  /** Upstream's route label; anything starting with `mse` is the native path. */
  pipeline?: string;
  pipelineReason?: string;
  width?: number;
  height?: number;
  videoTracks?: number;
  audioTracks?: number;
  subtitleTracks?: number;
  /** Headline of the demux segment, e.g. "视频 H.264 1280×720". */
  videoLabel?: string;
  audioLabel?: string;
  subtitleLabel?: string;
  /** Colour transfer tag when the source is HDR ("HDR10(PQ)" / "HLG"). */
  hdr?: string | null;
  subtitleRenderer?: string;
  pixelFormat?: string;
  crossOriginIsolated?: boolean;
  /**
   * Upstream's `streams` array: every track the container offered, with the
   * selected ones flagged. Feeds the demux segment's headline and its
   * per-track rows, which upstream formats through `ir`.
   */
  streams?: PlayerStreamInfo[];
};

/**
 * Upstream's stream descriptor narrowed to what the native pipeline can
 * actually see. `ir` drops undefined fields, so a row simply omits the
 * channels/sample-rate details `<video>` does not expose.
 */
export type PlayerStreamInfo = Omit<TrackLine, 'kindLabel'> & {
  kind: 'video' | 'audio' | 'subtitle';
  /** Container-level index upstream prints after the `#`. */
  index: number;
  selected?: boolean;
};

/* ------------------------------------------------------------------ */
/* Top bar (upstream `Go`)                                             */
/* ------------------------------------------------------------------ */

export function TopBar({
  title,
  visible,
  exitLabel,
  backLabel,
  onRequestExit,
}: {
  title: string;
  visible: boolean;
  exitLabel: string;
  backLabel: string;
  onRequestExit?: () => void;
}) {
  return (
    <div
      data-player-top-bar=""
      className={cn(
        'absolute inset-x-0 top-0 z-10',
        'transition-opacity duration-base',
        visible ? 'opacity-100' : 'opacity-0 pointer-events-none'
      )}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="h-16 sm:h-20 px-3 sm:px-5 flex items-center gap-2 bg-gradient-to-b from-scrim/75 via-scrim/30 to-transparent">
        {onRequestExit ? (
          <button
            type="button"
            onClick={onRequestExit}
            aria-label={exitLabel}
            className="btn-glass gap-1.5 px-3.5 py-2 text-caption"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">{backLabel}</span>
          </button>
        ) : (
          <div className="w-8 sm:w-20" />
        )}
        <div className="flex-1 min-w-0 text-center">
          <div className="text-body sm:text-control font-semibold text-on-media-strong truncate">{title}</div>
        </div>
        <div className="w-8 sm:w-20 shrink-0" />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Control bar (upstream `ni`)                                         */
/* ------------------------------------------------------------------ */

export type ControlBarProps = {
  copy: PlayerCopy;
  phase: PlayerPhase;
  isTouch: boolean;
  positionMs: number;
  durationMs: number;
  bufferedMs: number;
  chapters?: RailChapter[];
  audioTracks: TrackOption[];
  subtitleTracks: TrackOption[];
  selectedAudioId: number;
  selectedSubtitleId: number;
  audioEmptyHint?: string;
  playbackRate: number;
  volume: number;
  muted: boolean;
  isFullscreen: boolean;
  isPip: boolean;
  pipSupported: boolean;
  showStats: boolean;
  visible: boolean;
  subtitleDelayMs: number;
  subtitleSize: SizeTier;
  isLive: boolean;
  onTogglePlay: () => void;
  onSeek: (ms: number) => void;
  onVolume: (value: number) => void;
  onToggleMute: () => void;
  onPlaybackRate: (rate: number) => void;
  onSelectAudio: (id: number) => void;
  onSelectSubtitle: (id: number) => void;
  onToggleFullscreen: () => void;
  onSnapshot: () => void;
  onAdjustSubtitleDelay: (delta: number) => void;
  onResetSubtitleDelay: () => void;
  onSubtitleSize: (tier: SizeTier) => void;
  onToggleStats: () => void;
  onTogglePip: () => void;
  onSkip: (deltaMs: number) => void;
};

export function ControlBar(props: ControlBarProps) {
  const { copy, phase, isTouch, positionMs, durationMs, bufferedMs, chapters } = props;
  const hud = copy.hud;
  const [volumeOpen, setVolumeOpen] = useState(false);
  const volumeTimer = useRef<number | null>(null);
  const playing = phase === 'playing';
  const silent = props.muted || props.volume === 0;

  const hasAudio = props.audioTracks.length >= 2;
  const hasSubtitles = props.subtitleTracks.length >= 1;

  useEffect(() => () => {
    if (volumeTimer.current) clearTimeout(volumeTimer.current);
  }, []);

  const volumePct = Math.round((silent ? 0 : props.volume) * 100);
  const rateIndex = Math.max(0, SPEEDS.findIndex((value) => Math.abs(value - props.playbackRate) < 1e-6));

  return (
    <div
      data-player-controls=""
      className={cn(
        'absolute inset-x-0 bottom-0 z-10',
        'transition-opacity duration-base',
        props.visible ? 'opacity-100' : 'opacity-0 pointer-events-none'
      )}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="h-28 bg-gradient-to-t from-scrim/70 via-scrim/30 to-transparent pointer-events-none" />
      <div data-player-controls-surface="" className="pg-surface border-t">
        {props.isLive ? (
          <div className="px-4 pt-3 pb-2 flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
            <span className="text-caption font-semibold text-on-media tracking-wide">{hud.live}</span>
            <span className="text-meta text-on-media-muted">{hud.liveNote}</span>
          </div>
        ) : (
          <div className="px-4 pt-3 pb-2">
            <Rail
              positionMs={positionMs}
              durationMs={durationMs}
              bufferedMs={bufferedMs}
              chapters={chapters && chapters.length > 0 ? chapters : undefined}
              progressLabel={copy.progress}
              onSeek={props.onSeek}
            />
          </div>
        )}

        <div className="px-2 pb-3 flex items-center gap-0.5">
          <SkipButton label={copy.back10} direction="back" onClick={() => props.onSkip(-SKIP_MS)} />
          <IconButton
            label={playing ? copy.pause : copy.play}
            onClick={props.onTogglePlay}
            size="lg"
          >
            {playing ? (
              <Pause className="w-[22px] h-[22px] fill-current" strokeWidth={0} />
            ) : (
              <Play className="w-[22px] h-[22px] fill-current" strokeWidth={0} />
            )}
          </IconButton>
          <SkipButton label={copy.forward10} direction="forward" onClick={() => props.onSkip(SKIP_MS)} />

          {!props.isLive ? (
            <span className="ml-2 mr-1 text-caption tabular-nums text-on-media-tertiary select-none whitespace-nowrap">
              {formatClock(positionMs)}
              <span className="mx-1 text-on-media-faint">/</span>
              {formatClock(durationMs)}
            </span>
          ) : null}

          <div className="flex-1" />

          {hasAudio ? (
            <AudioMenu
              label={copy.tracks.audio}
              items={props.audioTracks}
              selectedId={props.selectedAudioId}
              onSelect={props.onSelectAudio}
              emptyHint={props.audioEmptyHint}
            />
          ) : null}

          {hasSubtitles ? (
            <SubtitleMenu
              copy={copy}
              items={[{ id: -1, label: copy.subtitleOff }, ...props.subtitleTracks]}
              selectedId={props.selectedSubtitleId}
              onSelect={props.onSelectSubtitle}
              delayMs={props.subtitleDelayMs}
              subtitleEnabled={props.selectedSubtitleId >= 0}
              onAdjustDelay={props.onAdjustSubtitleDelay}
              onResetDelay={props.onResetSubtitleDelay}
              sizeTier={props.subtitleSize}
              onSizeTier={props.onSubtitleSize}
            />
          ) : null}

          {!props.isLive ? (
            <SpeedMenu
              label={copy.speed}
              rate={props.playbackRate}
              rateIndex={rateIndex}
              onChange={props.onPlaybackRate}
            />
          ) : null}

          {!isTouch ? (
            <div
              className="relative flex items-center"
              onMouseEnter={() => {
                if (volumeTimer.current) clearTimeout(volumeTimer.current);
                setVolumeOpen(true);
              }}
              onMouseLeave={() => {
                volumeTimer.current = window.setTimeout(() => setVolumeOpen(false), 300);
              }}
            >
              <IconButton
                label={silent ? copy.unmute : copy.mute}
                onClick={props.onToggleMute}
              >
                {silent ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
              </IconButton>
              {volumeOpen ? (
                <SliderPopover label={copy.volume} value={String(volumePct)}>
                  <SliderTicks count={11} majorEvery={5} />
                  <SliderInput
                    min={0}
                    max={100}
                    value={volumePct}
                    valuePct={volumePct}
                    ariaLabel={copy.volume}
                    onChange={(value) => props.onVolume(value / 100)}
                  />
                </SliderPopover>
              ) : null}
            </div>
          ) : null}

          <MoreMenu
            copy={copy}
            showStats={props.showStats}
            isPip={props.isPip}
            pipSupported={props.pipSupported}
            onSnapshot={props.onSnapshot}
            onToggleStats={props.onToggleStats}
            onTogglePip={props.onTogglePip}
          />

          <IconButton
            label={props.isFullscreen ? copy.exitFullscreen : copy.fullscreen}
            onClick={props.onToggleFullscreen}
          >
            {props.isFullscreen ? (
              <Minimize className="w-[18px] h-[18px]" />
            ) : (
              <Maximize className="w-[18px] h-[18px]" />
            )}
          </IconButton>
        </div>
      </div>
    </div>
  );
}

/** Upstream `cr`: the ±10s round buttons that flank play. */
function SkipButton({
  label,
  direction,
  onClick,
}: {
  label: string;
  direction: 'back' | 'forward';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        `inline-flex items-center justify-center rounded-full w-9 h-9 ${COARSE}w-10 ${COARSE}h-10`,
        'text-on-media-secondary hover:text-on-media-strong hover:bg-on-media-wash/[0.07]',
        'active:scale-[0.92] transition-[transform,background-color,color] duration-micro'
      )}
    >
      {direction === 'back' ? (
        <Rewind className="w-5 h-5 fill-current" strokeWidth={0} />
      ) : (
        <FastForward className="w-5 h-5 fill-current" strokeWidth={0} />
      )}
    </button>
  );
}

const TRACK_MENU_CLASS = 'p-1.5 w-[min(calc(100vw-1rem),16rem)] max-h-[60vh] overflow-y-auto';

/** Upstream `ri`: audio-track picker. */
function AudioMenu({
  label,
  items,
  selectedId,
  onSelect,
  emptyHint,
}: {
  label: string;
  items: TrackOption[];
  selectedId: number;
  onSelect: (id: number) => void;
  emptyHint?: string;
}) {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  return (
    <div ref={ref} className="relative">
      <SquareButton label={label} open={open} onClick={() => setOpen((value) => !value)}>
        <AudioLines className="w-[18px] h-[18px]" />
      </SquareButton>
      {open ? (
        <MenuShell label={label} className={TRACK_MENU_CLASS}>
          {items.length === 0 && emptyHint ? (
            <p className="px-2.5 pb-2 pt-0.5 text-caption leading-[1.5] text-on-media-tertiary">{emptyHint}</p>
          ) : null}
          <ul className="space-y-0.5">
            {items.map((item) => (
              <li key={item.id}>
                <MenuRow
                  active={item.id === selectedId}
                  label={item.label}
                  hint={item.hint}
                  onClick={() => {
                    onSelect(item.id);
                    setOpen(false);
                  }}
                />
              </li>
            ))}
          </ul>
        </MenuShell>
      ) : null}
    </div>
  );
}

/** Upstream `oi`: subtitle picker plus the delay / font-size block below it. */
function SubtitleMenu({
  copy,
  items,
  selectedId,
  onSelect,
  delayMs,
  subtitleEnabled,
  onAdjustDelay,
  onResetDelay,
  sizeTier,
  onSizeTier,
}: {
  copy: PlayerCopy;
  items: TrackOption[];
  selectedId: number;
  onSelect: (id: number) => void;
  delayMs: number;
  subtitleEnabled: boolean;
  onAdjustDelay: (delta: number) => void;
  onResetDelay: () => void;
  sizeTier: SizeTier;
  onSizeTier: (tier: SizeTier) => void;
}) {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const label = copy.tracks.subtitle;
  return (
    <div ref={ref} className="relative">
      <SquareButton label={label} open={open} onClick={() => setOpen((value) => !value)}>
        <Captions className="w-[18px] h-[18px]" />
      </SquareButton>
      {open ? (
        <MenuShell label={label} className={TRACK_MENU_CLASS}>
          <ul className="space-y-0.5">
            {items.map((item) => (
              <li key={item.id}>
                <MenuRow
                  active={item.id === selectedId}
                  label={item.label}
                  hint={item.hint}
                  onClick={() => {
                    onSelect(item.id);
                    setOpen(false);
                  }}
                />
              </li>
            ))}
          </ul>
          {subtitleEnabled ? (
            <>
              <div className="mt-1.5 mx-2 border-t border-on-media-wash/[0.06]" />
              <div className="px-2.5 pt-2 pb-1 flex items-center justify-between">
                <SectionLabel as="span">{copy.subtitleDelay}</SectionLabel>
                <span className="text-meta tabular-nums text-on-media-secondary">{formatDelayMs(delayMs)}</span>
              </div>
              <div className="px-2 pb-1.5 flex items-center gap-1">
                <DelayButton title={copy.subtitleEarlier} onClick={() => onAdjustDelay(-DELAY_STEP_MS)}>
                  −100
                </DelayButton>
                <button
                  type="button"
                  onClick={onResetDelay}
                  title={copy.hud.resetDelay}
                  aria-label={copy.hud.resetDelay}
                  className={cn(
                    'h-8 w-8 inline-flex items-center justify-center rounded-md',
                    'text-on-media hover:text-on-media-strong hover:bg-on-media-wash/[0.06]',
                    'active:scale-[0.97] transition-[transform,background-color,color] duration-micro'
                  )}
                >
                  <RotateCcw className="w-[14px] h-[14px]" />
                </button>
                <DelayButton title={copy.subtitleLater} onClick={() => onAdjustDelay(DELAY_STEP_MS)}>
                  +100
                </DelayButton>
              </div>
              <div className="px-2.5 pt-2 pb-1">
                <SectionLabel as="span">{copy.fontSize}</SectionLabel>
              </div>
              <div className="px-2 pb-1.5 grid grid-cols-4 gap-1">
                {SIZE_TIERS.map((tier) => {
                  const active = tier === sizeTier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => onSizeTier(tier)}
                      aria-pressed={active}
                      title={tier === 'default' ? copy.fontSizeAuto : undefined}
                      className={cn(
                        'h-8 rounded-md text-caption font-medium',
                        'active:scale-[0.97] transition-[transform,background-color,color] duration-micro',
                        active
                          ? 'text-brand bg-brand-deep/[0.08]'
                          : 'text-on-media hover:text-on-media-strong hover:bg-on-media-wash/[0.06]'
                      )}
                    >
                      {copy.hud.size[tier]}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
        </MenuShell>
      ) : null}
    </div>
  );
}

/** Upstream `ai`: playback rate as a labelled slider, not a list. */
function SpeedMenu({
  label,
  rate,
  rateIndex,
  onChange,
}: {
  label: string;
  rate: number;
  rateIndex: number;
  onChange: (rate: number) => void;
}) {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const max = SPEEDS.length - 1;
  const pct = (rateIndex / max) * 100;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={label}
        title={label}
        className={cn(
          `inline-flex items-center gap-1 rounded-md h-9 px-2 ${COARSE}h-10`,
          'text-on-media hover:text-on-media-strong hover:bg-on-media-wash/[0.07]',
          'active:scale-[0.95] transition-[transform,background-color,color] duration-micro',
          open && 'bg-on-media-wash/[0.08] text-on-media-strong'
        )}
      >
        <Gauge className="w-[16px] h-[16px]" />
        <span className="text-caption font-semibold tabular-nums">{formatRate(rate)}</span>
      </button>
      {open ? (
        <SliderPopover label={label} value={formatRate(rate)}>
          <SliderTicks count={SPEEDS.length} majorEvery={SPEEDS.length - 1} />
          <SliderInput
            min={0}
            max={max}
            step={1}
            value={rateIndex}
            valuePct={pct}
            ariaLabel={label}
            onChange={(value) => onChange(SPEEDS[value] ?? rate)}
          />
        </SliderPopover>
      ) : null}
    </div>
  );
}

/** Upstream `si`: screenshot / stats / picture-in-picture. */
function MoreMenu({
  copy,
  showStats,
  isPip,
  pipSupported,
  onSnapshot,
  onToggleStats,
  onTogglePip,
}: {
  copy: PlayerCopy;
  showStats: boolean;
  isPip: boolean;
  pipSupported: boolean;
  onSnapshot: () => void;
  onToggleStats: () => void;
  onTogglePip: () => void;
}) {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  return (
    <div ref={ref} className="relative">
      <SquareButton label={copy.more} open={open} onClick={() => setOpen((value) => !value)}>
        <EllipsisIcon />
      </SquareButton>
      {open ? (
        <MenuShell label={copy.more} className="p-1.5 min-w-[160px]">
          <ul className="space-y-0.5">
            <li>
              <ActionRow
                icon={<Camera className="w-[14px] h-[14px]" />}
                onClick={() => {
                  onSnapshot();
                  setOpen(false);
                }}
              >
                {copy.screenshot}
              </ActionRow>
            </li>
            <li>
              <ActionRow
                icon={<Activity className="w-[14px] h-[14px]" />}
                active={showStats}
                onClick={() => {
                  onToggleStats();
                  setOpen(false);
                }}
              >
                {showStats ? copy.hud.hideStats : copy.hud.showStats}
              </ActionRow>
            </li>
            {pipSupported ? (
              <li>
                <ActionRow
                  icon={<PictureInPicture2 className="w-[14px] h-[14px]" />}
                  active={isPip}
                  onClick={() => {
                    onTogglePip();
                    setOpen(false);
                  }}
                >
                  {isPip ? copy.hud.exitPip : copy.pip}
                </ActionRow>
              </li>
            ) : null}
          </ul>
        </MenuShell>
      ) : null}
    </div>
  );
}

/** Upstream `Qs`: the vertical ellipsis. */
function EllipsisIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-[18px] h-[18px]" aria-hidden="true">
      <circle cx="12" cy="5" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="12" cy="19" r="1.6" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Stats panel (upstream `Uo` sparkline, `zo` segment, `Vo` shell)      */
/* ------------------------------------------------------------------ */

/** Upstream `Uo`: 64x12 polyline, hidden while the series is flat. */
function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2 || Math.min(...values) === Math.max(...values)) return null;
  const width = 64;
  const height = 12;
  const peak = Math.max(...values, 1);
  const points = values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * width;
      const y = height - (value / peak) * (height - 1) - 0.5;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="text-brand/70 shrink-0"
      aria-hidden
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Upstream `Et`: the monospace figure every stat row wraps its number in. */
function StatNumber({ children }: { children: ReactNode }) {
  return <span className="font-mono tabular-nums mr-[0.15em]">{children}</span>;
}

type StatSegmentModel = {
  title: string;
  headline: ReactNode;
  sub?: ReactNode;
  facts?: [string, ReactNode][];
  note?: string;
  warn?: { what: string; advice?: string };
};

/** Upstream `zo`: dot + connector rail on the left, title/headline/facts right. */
function StatSegment({ s, last, expanded }: { s: StatSegmentModel; last: boolean; expanded: boolean }) {
  const warned = Boolean(s.warn);
  return (
    <div className="flex gap-2.5">
      <div className="flex flex-col items-center pt-[7px] shrink-0">
        <span
          className={cn(
            'w-1.5 h-1.5 rounded-full',
            warned ? 'bg-amber-300 ring-2 ring-amber-300/20' : 'bg-on-media-muted/60'
          )}
        />
        {!last ? <span className="w-px flex-1 bg-on-media-wash/[0.09] mt-1" /> : null}
      </div>
      <div className={cn('min-w-0 flex-1', last ? 'pb-1' : 'pb-3')}>
        <div className="text-label text-on-media-muted">{s.title}</div>
        <div className="text-caption text-on-media-strong leading-[1.45] break-words">{s.headline}</div>
        {s.sub ? (
          <div className="text-meta text-on-media-tertiary leading-[1.5] break-words">{s.sub}</div>
        ) : null}
        {expanded && s.facts && s.facts.length > 0 ? (
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 text-label">
            {s.facts.map(([label, value], index) => (
              <div className="contents" key={index}>
                <dt className="text-on-media-muted/90">{label}</dt>
                <dd className="text-on-media-secondary break-words">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {s.note && !warned ? (
          <div className="mt-1 text-label leading-[1.55] text-on-media-muted break-words">{s.note}</div>
        ) : null}
        {s.warn ? (
          <div className="mt-1.5 rounded-lg bg-amber-300/[0.07] border border-amber-300/20 px-2.5 py-2">
            <div className="flex items-start gap-1.5">
              <TriangleAlert className="w-3.5 h-3.5 mt-[1px] shrink-0 text-amber-300" aria-hidden />
              <div className="min-w-0 text-meta leading-[1.55]">
                <div className="text-amber-100/95 break-words">{s.warn.what}</div>
                {s.warn.advice ? (
                  <div className="mt-0.5 text-amber-200/70 break-words">{s.warn.advice}</div>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Upstream `Vo`: polls the engine once a second and keeps a 60-sample
 * bandwidth history for the sparkline. Our engine is the native video
 * pipeline, so the six segments describe that route honestly instead of
 * inventing WASM numbers.
 */
export function StatsPanel({
  visible,
  onClose,
  copy,
  getStats,
  getMediaInfo,
}: {
  visible: boolean;
  onClose: () => void;
  copy: PlayerCopy;
  getStats: () => PlayerStats;
  getMediaInfo: () => PlayerMediaInfo;
}) {
  const [stats, setStats] = useState<PlayerStats>({});
  const [info, setInfo] = useState<PlayerMediaInfo>({});
  const [history, setHistory] = useState<number[]>([]);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!visible) return;
    const sample = () => {
      const nextStats = getStats();
      setStats(nextStats);
      setInfo(getMediaInfo());
      const bandwidth =
        typeof nextStats.bandwidth === 'number' && nextStats.bandwidth >= 0 ? nextStats.bandwidth : 0;
      setHistory((previous) => [...(previous.length >= SPARK_POINTS ? previous.slice(1) : previous), bandwidth]);
    };
    sample();
    const timer = window.setInterval(sample, 1000);
    return () => window.clearInterval(timer);
  }, [visible, getStats, getMediaInfo]);

  const segments = useMemo<StatSegmentModel[]>(() => {
    const t = copy.hud.segments;
    const f = copy.hud.facts;
    const d = copy.diag;
    const native = info.pipeline?.startsWith('mse') === true;
    const hdr = info.hdr ?? null;
    const totalTracks =
      (info.videoTracks ?? 0) + (info.audioTracks ?? 0) + (info.subtitleTracks ?? 0);
    const decodeFps = stats.videoDecodeFramerate ?? 0;
    const sourceFps = stats.videoEncodeFramerate ?? 0;
    const behind = sourceFps > 0 && decodeFps > 0 && decodeFps < sourceFps * 0.8;

    // Upstream `ln`: the kind labels `ir` prefixes each track row with. Our
    // `diag.video` / `diag.audio` already carry the same two words.
    const streams = info.streams ?? [];
    const kindLabel = (kind: PlayerStreamInfo['kind']) =>
      kind === 'video' ? d.video : kind === 'audio' ? d.audio : copy.tracks.subtitle;
    const rowFor = (stream: PlayerStreamInfo) =>
      trackLine(
        { ...stream, kindLabel: kindLabel(stream.kind) },
        d.undecodableSuffix,
        copy.tracks.unknownCodec
      );
    const selectedVideo =
      streams.find((stream) => stream.kind === 'video' && stream.selected) ??
      streams.find((stream) => stream.kind === 'video');
    const selectedAudio =
      streams.find((stream) => stream.kind === 'audio' && stream.selected) ??
      streams.find((stream) => stream.kind === 'audio');

    return [
      {
        title: t.source,
        headline: info.format ? f.container(info.format.toUpperCase()) : '—',
        sub: f.tracks(totalTracks, info.videoTracks ?? 0, info.audioTracks ?? 0, info.subtitleTracks ?? 0),
      },
      {
        title: t.network,
        headline: (
          <span className="flex items-center justify-between gap-3">
            <span>{formatBandwidth(stats.bandwidth ?? 0)}</span>
            <Sparkline values={history} />
          </span>
        ),
        sub: (
          <>
            {d.video} {formatBandwidth(stats.videoBitrate ?? 0)} · {d.audio}{' '}
            {formatBandwidth(stats.audioBitrate ?? 0)}
          </>
        ),
        facts: [
          [
            d.jitter,
            typeof stats.jitter === 'number' ? (
              <>
                <StatNumber>{stats.jitter}</StatNumber> ms
              </>
            ) : (
              '—'
            ),
          ],
          [
            d.keyframeInterval,
            stats.keyFrameInterval != null ? <StatNumber>{String(stats.keyFrameInterval)}</StatNumber> : '—',
          ],
        ],
      },
      {
        title: t.demux,
        headline: selectedVideo
          ? f.playing(
              `${kindLabel('video')}#${selectedVideo.index}`,
              selectedAudio ? `${kindLabel('audio')}#${selectedAudio.index}` : undefined
            )
          : '—',
        sub: streams.some((stream) => stream.supported === false) ? f.unsupportedHidden : undefined,
        facts: streams.length
          ? streams.map((stream) => [
              `${stream.selected ? '▶' : '·'} #${stream.index}`,
              rowFor(stream),
            ])
          : undefined,
      },
      {
        title: t.decode,
        headline: info.videoLabel ?? '—',
        sub: (
          <>
            {d.native}
            {d.realtime}
            {formatFps(decodeFps)}
          </>
        ),
        facts: [
          selectedAudio
            ? [d.audio, rowFor(selectedAudio)]
            : info.audioLabel
              ? [d.audio, info.audioLabel]
              : null,
          [d.sourceFps, formatFps(sourceFps)],
          info.pixelFormat ? [d.pixelFormat, info.pixelFormat] : null,
          [d.threads, info.crossOriginIsolated === false ? d.threadsOff : d.threadsOn],
        ].filter(Boolean) as [string, ReactNode][],
        warn: behind
          ? {
              what: d.decodeBehind(formatFps(decodeFps), formatFps(sourceFps)),
              advice: d.decodeBehindAdvice,
            }
          : undefined,
      },
      {
        title: t.render,
        headline: native ? d.renderNative : d.renderSelf,
        sub: hdr ? d.sourceTag(hdr) : d.sourceSdr,
        facts: [
          info.subtitleRenderer ? [d.subtitleRender, info.subtitleRenderer] : null,
          info.pipelineReason ? [d.routeReason, info.pipelineReason] : null,
          info.pipelineReason ? (
            [
              d.rawLog,
              <span className="font-mono text-label break-all" key="log">
                {info.pipelineReason}
              </span>,
            ]
          ) : null,
        ].filter(Boolean) as [string, ReactNode][],
        warn: hdr && !native
          ? {
              what: d.sdrFallback(hdr),
              // Upstream falls back to the "this is the web path's boundary"
              // line when the engine gave no route reason to quote.
              advice: info.pipelineReason
                ? d.sdrFallbackAdvice(info.pipelineReason)
                : d.sdrFallbackBoundary,
            }
          : undefined,
      },
      {
        title: t.display,
        headline: hdr && native ? d.hdr : d.sdr,
        note: hdr && native ? d.hdrNote : undefined,
      },
    ];
  }, [copy, info, stats, history]);

  if (!visible) return null;
  const warnings = segments.filter((segment) => segment.warn).length;

  return (
    <div
      data-player-controls=""
      className={cn(
        'absolute right-3 top-3 z-30',
        'w-[min(340px,calc(100vw-1.5rem))] rounded-xl pg-panel',
        'origin-top-right animate-pg-pop'
      )}
    >
      <div className="flex items-center justify-between px-3.5 pt-2.5 pb-1">
        <span className="text-meta text-on-media inline-flex items-center gap-1.5">
          <Activity className="w-[13px] h-[13px] text-on-media-muted" aria-hidden />
          {copy.diag.pipeline}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            className="px-2 h-6 inline-flex items-center gap-1 rounded-md text-label text-on-media-muted hover:text-on-media-strong hover:bg-on-media-wash/[0.07]"
          >
            {copy.hud.segments.detail}
            <ChevronDown className={cn('w-3 h-3 transition-transform', expanded && 'rotate-180')} aria-hidden />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.diag.close}
            className="w-6 h-6 inline-flex items-center justify-center rounded-md text-on-media-muted hover:text-on-media-strong hover:bg-on-media-wash/[0.07]"
          >
            <X className="w-3 h-3" aria-hidden />
          </button>
        </div>
      </div>
      <div
        className={cn(
          'mx-3.5 mb-2 rounded-lg px-2.5 py-1.5 text-meta inline-flex items-center gap-1.5',
          warnings
            ? 'bg-amber-300/[0.08] text-amber-100/95'
            : 'bg-on-media-wash/[0.04] text-on-media-tertiary'
        )}
      >
        {warnings ? (
          <>
            <TriangleAlert className="w-3.5 h-3.5 shrink-0 text-amber-300" aria-hidden />
            {warnings}
            {copy.diag.notesSuffix}
          </>
        ) : (
          <>
            <Check className="w-3.5 h-3.5 shrink-0 text-emerald-300/80" aria-hidden />
            {copy.diag.chainOk}
          </>
        )}
      </div>
      <div className="px-3.5 pb-3 max-h-[68vh] overflow-y-auto">
        {segments.map((segment, index) => (
          <StatSegment
            key={segment.title}
            s={segment}
            last={index === segments.length - 1}
            expanded={expanded}
          />
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Loading, toasts, notices (upstream `Co`, `Ao`, `Wo`)                 */
/* ------------------------------------------------------------------ */

/** Upstream `Co`: centred spinner card while metadata / the decoder loads. */
export function LoadingScreen({ phase, copy }: { phase: 'hw' | 'sw'; copy: PlayerCopy }) {
  const soft = phase === 'sw';
  return (
    <div className="absolute inset-0 z-10 grid place-items-center bg-scrim">
      <div className="text-center max-w-sm px-6">
        <LoaderCircle className="w-8 h-8 mx-auto mb-4 text-on-media-secondary animate-spin" />
        <div className="text-control font-semibold text-on-media-strong">
          {soft ? copy.toast.switchedSoft : copy.preparing}
        </div>
        <div className="mt-2 text-caption text-on-media-muted leading-relaxed">
          {soft ? copy.preparingHint : copy.preparingDecoder}
        </div>
      </div>
    </div>
  );
}

export type LoadingMessage = { id: number; text: string; terminal?: boolean };

/** Upstream `Ao`: the last four engine messages stacked bottom-right. */
export function LoadingToasts({ messages }: { messages: LoadingMessage[] }) {
  if (messages.length === 0) return null;
  const shown = messages.slice(-4);
  return (
    <div
      aria-live="polite"
      className={cn(
        'absolute right-4 z-30 pointer-events-none',
        'bottom-[110px]',
        'flex flex-col gap-1.5 items-end'
      )}
    >
      {shown.map((message) => (
        <div
          key={message.id}
          className={cn(
            'px-2 py-1 rounded-md text-meta tabular-nums',
            'pg-pill text-on-media',
            'animate-fade-in',
            message.terminal && 'text-brand'
          )}
        >
          {message.text}
        </div>
      ))}
    </div>
  );
}

/** Upstream `Ho` + `Wo`: one-shot HDR / Dolby Vision notice, 9s auto-hide. */
export function NoticeCard({
  kind,
  copy,
  autoHideMs = 9000,
}: {
  kind: 'dolby-vision' | 'hdr' | null;
  copy: PlayerCopy;
  autoHideMs?: number;
}) {
  const [dismissed, setDismissed] = useState<Array<'dolby-vision' | 'hdr'>>([]);

  useEffect(() => {
    if (!kind || dismissed.includes(kind)) return;
    const timer = window.setTimeout(() => {
      setDismissed((current) => (current.includes(kind) ? current : [...current, kind]));
    }, autoHideMs);
    return () => window.clearTimeout(timer);
  }, [kind, autoHideMs, dismissed]);

  const shown = kind && !dismissed.includes(kind) ? kind : null;
  if (!shown) return null;
  const notice = shown === 'dolby-vision' ? copy.diag.notices.dolbyVision : copy.diag.notices.hdr;

  return (
    <div
      className={cn(
        'absolute left-1/2 -translate-x-1/2 top-3 z-30',
        'w-[min(420px,calc(100vw-2rem))] rounded-xl pg-panel',
        'origin-top animate-pg-pop'
      )}
      role="status"
    >
      <div className="flex items-start gap-2.5 px-3.5 py-2.5">
        <Info className="w-[14px] h-[14px] mt-[2px] shrink-0 text-brand" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-caption font-medium text-on-media-strong">{notice.title}</div>
          <p className="mt-0.5 text-meta leading-[1.5] text-on-media-tertiary">{notice.body}</p>
        </div>
        <button
          type="button"
          onClick={() => setDismissed((current) => (current.includes(shown) ? current : [...current, shown]))}
          aria-label={copy.diag.closeHint}
          className="w-5 h-5 shrink-0 inline-flex items-center justify-center rounded-tight text-on-media-muted hover:text-on-media-strong hover:bg-on-media-wash/[0.08]"
        >
          <X className="w-3 h-3" aria-hidden />
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Centred overlays: reconnecting / buffering / play-pause flash        */
/* ------------------------------------------------------------------ */

/** Upstream's `Ie` block: the full-bleed "Reconnecting" scrim. */
export function ReconnectingOverlay({ visible, hint }: { visible: boolean; hint: string }) {
  if (!visible) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center bg-canvas/80 backdrop-blur-md animate-fade-in">
      <div className="flex flex-col items-center gap-5">
        <div className="relative h-16 w-16">
          <div className="absolute inset-0 rounded-full border-2 border-on-media-wash/[0.08]" />
          <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-brand border-r-brand/40 animate-spin" />
          <div className="absolute inset-3 rounded-full bg-brand/15 blur-xl" />
        </div>
        <div className="flex flex-col items-center gap-1.5">
          {/* Upstream keeps this word in English in every locale. */}
          <div className="text-label font-bold uppercase tracking-[0.3em] text-brand/80">Reconnecting</div>
          <div className="font-display text-control font-semibold text-on-media-strong [text-shadow:0_2px_12px_rgba(0,0,0,0.6)]">
            {hint}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Upstream's `(wn||qe)` block: the double-ring buffering spinner. */
export function BufferingOverlay({
  active,
  slow = false,
  label,
}: {
  active: boolean;
  slow?: boolean;
  label?: string | null;
}) {
  // Upstream only shows the ring after 450ms of buffering, so a fast seek does
  // not flash a spinner.
  if (!active) return null;
  return <DelayedBufferingOverlay slow={slow} label={label} />;
}

function DelayedBufferingOverlay({
  slow,
  label,
}: {
  slow: boolean;
  label?: string | null;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), GESTURE_HUD_MS);
    return () => window.clearTimeout(timer);
  }, []);

  if (!ready) return null;
  const circumference = 2 * Math.PI * 17;

  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-3">
      <div className="relative flex h-14 w-14 items-center justify-center rounded-full pg-pill">
        <svg
          className="absolute inset-[9px] animate-spin"
          viewBox="0 0 40 40"
          style={{ animationDuration: slow ? '1.4s' : '0.9s' }}
        >
          <circle cx="20" cy="20" r="17" fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="3" />
          <circle
            cx="20"
            cy="20"
            r="17"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            className="text-on-media"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * 0.72}
          />
        </svg>
      </div>
      {label ? (
        <div className="text-meta text-on-media-secondary/90 [text-shadow:0_1px_8px_rgba(0,0,0,0.6)]">{label}</div>
      ) : null}
    </div>
  );
}

export type PlayFlash = { id: number; paused: boolean };

/** Upstream's `le` block: the play/pause icon that pulses once and fades. */
export function PlayPauseFlash({ flash, onDone }: { flash: PlayFlash | null; onDone: () => void }) {
  if (!flash) return null;
  return (
    <div
      key={flash.id}
      className="animate-player-flash pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
      style={{ '--player-flash-dur': `${FLASH_MS}ms` } as CSSProperties}
      onAnimationEnd={onDone}
    >
      <div className="flex h-16 w-16 items-center justify-center rounded-full pg-pill sm:h-20 sm:w-20">
        {flash.paused ? (
          <Pause className="h-7 w-7 fill-on-media-wash text-on-media-wash sm:h-9 sm:w-9" strokeWidth={0} />
        ) : (
          <Play className="ml-1 h-7 w-7 fill-on-media-wash text-on-media-wash sm:h-9 sm:w-9" strokeWidth={0} />
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Error cards (upstream `Ui` HTTP map, `Xo` unsupported, network card) */
/* ------------------------------------------------------------------ */

export type HttpError = { status: number; statusText?: string; url?: string };

/** Upstream `Ui`: status -> card copy, icon and whether retry is offered. */
function httpCard(copy: PlayerCopy, status: number) {
  const h = copy.errors.http;
  if (status === 401) return { ...h.needLogin, icon: 'lock' as const, retryable: false };
  if (status === 403) return { ...h.forbidden, icon: 'lock' as const, retryable: false };
  if (status === 404) return { ...h.notFound, icon: 'file' as const, retryable: false };
  if (status === 410) return { ...h.expired, icon: 'file' as const, retryable: false };
  if (status === 429) return { ...h.rate, icon: 'alert' as const, retryable: true };
  if (status >= 500 && status < 600) return { ...h.server, icon: 'server' as const, retryable: true };
  return { title: h.genericTitle, body: h.genericBody(status), icon: 'alert' as const, retryable: false };
}

export function HttpErrorCard({
  error,
  copy,
  onRetry,
  onExit,
}: {
  error: HttpError;
  copy: PlayerCopy;
  onRetry: () => void;
  onExit?: () => void;
}) {
  const card = httpCard(copy, error.status);
  const Icon = card.icon === 'lock' ? Lock : card.icon === 'file' ? FileQuestion : card.icon === 'server' ? Server : TriangleAlert;
  const detail = `HTTP ${error.status}${error.statusText ? ` ${error.statusText}` : ''}\n${error.url ?? ''}`;
  return (
    <div className="absolute inset-0 z-10 grid place-items-center px-4 bg-scrim/60 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-2xl pg-panel p-7 animate-hero-fade">
        <Icon className="mx-auto mb-4 h-10 w-10 text-red-400/70" />
        <div className="text-center text-title-sm font-bold text-on-media-strong">{card.title}</div>
        <p className="mt-2 text-center text-caption leading-relaxed text-on-media-tertiary">{card.body}</p>
        <div className="mt-3 text-center text-label font-mono text-on-media-faint">HTTP {error.status}</div>
        <details className="mt-4 text-label text-on-media-faint">
          <summary className="cursor-pointer text-center hover:text-on-media-tertiary transition-colors">
            {copy.errors.http.tech}
          </summary>
          <pre className="mt-2 whitespace-pre-wrap break-all select-text cursor-text">{detail}</pre>
        </details>
        <div className="mt-5 flex gap-2">
          {card.retryable ? (
            <button
              type="button"
              onClick={onRetry}
              className="btn-glass-primary flex-1 h-10 rounded-xl text-body font-semibold"
            >
              {copy.errors.retry}
            </button>
          ) : null}
          {onExit ? (
            <button
              type="button"
              onClick={onExit}
              className={`${card.retryable ? 'btn-glass' : 'btn-glass-primary'} flex-1 h-10 rounded-xl text-body font-semibold`}
            >
              {copy.errors.http.exit}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Upstream's `network-error` card. */
export function NetworkErrorCard({
  reason,
  copy,
  onRetry,
  onExit,
}: {
  reason: string;
  copy: PlayerCopy;
  onRetry: () => void;
  onExit?: () => void;
}) {
  return (
    <div
      data-player-network-error=""
      className="absolute inset-0 z-10 grid place-items-center px-4 bg-scrim/60 backdrop-blur-sm"
    >
      <div className="w-full max-w-sm rounded-2xl pg-panel p-7 animate-hero-fade">
        <TriangleAlert className="mx-auto mb-4 h-10 w-10 text-red-400/70" />
        <div className="text-center text-title-sm font-bold text-on-media-strong">{copy.hud.networkTitle}</div>
        <p className="mt-2 text-center text-caption leading-relaxed text-on-media-tertiary">{copy.hud.networkBody}</p>
        <details className="mt-4 text-label text-on-media-faint">
          <summary className="cursor-pointer text-center hover:text-on-media-tertiary transition-colors">
            {copy.errors.http.tech}
          </summary>
          <pre className="mt-2 whitespace-pre-wrap break-all select-text cursor-text">{reason}</pre>
        </details>
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="btn-glass-primary flex-1 h-10 rounded-xl text-body font-semibold"
          >
            {copy.errors.retry}
          </button>
          {onExit ? (
            <button type="button" onClick={onExit} className="btn-glass flex-1 h-10 rounded-xl text-body">
              {copy.errors.http.exit}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Upstream `xa`: the deep links the unsupported card offers per client. */
function clientLinks(streamUrl: string) {
  const encoded = encodeURIComponent(streamUrl);
  const bare = streamUrl.replace(/^https?:\/\//, '');
  return {
    infuse: `infuse://x-callback-url/play?url=${encoded}`,
    potplayer: `potplayer://${streamUrl}`,
    nplayer: `nplayer-${streamUrl.startsWith('https') ? 'https' : 'http'}://${bare}`,
    vlc: `vlc-x-callback://x-callback-url/stream?url=${encoded}`,
  };
}

/** Upstream `wt`: one client card in the 2x2 grid. */
function ClientLink({ href, title, subtitle }: { href: string; title: string; subtitle: string }) {
  return (
    <a
      href={href}
      className="flex flex-col items-start gap-1 rounded-xl border border-on-media-wash/[0.08] bg-on-media-wash/[0.03] hover:bg-on-media-wash/[0.06] hover:border-on-media-wash/[0.15] transition-colors p-3"
    >
      <span className="flex items-center gap-1.5 text-body font-semibold text-on-media-strong">
        {title}
        <ExternalLink className="w-3 h-3 text-on-media-muted" />
      </span>
      <span className="text-label text-on-media-muted">{subtitle}</span>
    </a>
  );
}

export type UnsupportedKind = 'bitmap-subtitle' | 'cors' | 'audio-codec' | 'generic';

/** Upstream `Xo`: why this track cannot play, plus the four client links. */
export function UnsupportedCard({
  streamUrl,
  kind,
  codec,
  reason,
  copy,
  docsHref,
}: {
  streamUrl: string;
  kind: UnsupportedKind;
  codec?: string;
  reason?: string;
  copy: PlayerCopy;
  /** Where "文档站 · 配置客户端" points; falls back to our own docs page. */
  docsHref?: string;
}) {
  const links = clientLinks(streamUrl);
  // Upstream picks the headline by reason prefix: AUDIO_CODEC_UNSUPPORTED wins
  // over BITMAP_SUBTITLE_UNSUPPORTED, which wins over CORS_BLOCKED.
  const title =
    kind === 'audio-codec'
      ? copy.errors.audioUnsupportedTitle
      : kind === 'bitmap-subtitle'
        ? copy.errors.bitmapTitle
        : kind === 'cors'
          ? copy.errors.corsTitle
          : copy.errors.unsupportedTitle;

  // Bodies are fragments on purpose: upstream interpolates an inline <code>
  // into both of them and breaks the line hard where the fragments change.
  const body =
    kind === 'audio-codec' ? (
      <>
        {copy.errors.audioOnlyPrefix}
        <code className="text-brand-light">{codec}</code>
        {copy.errors.audioOnlyMid}
        <br />
        {copy.errors.audioOnlyNoDecoder}
        <br />
        {copy.errors.audioOnlySee}
        <a
          href={docsHref ?? copy.errors.docsHref}
          target="_blank"
          rel="noreferrer"
          className="text-brand-light underline underline-offset-2 hover:text-brand-soft"
        >
          {copy.errors.docsLink}
        </a>
        {copy.errors.audioOnlyEnd}
      </>
    ) : kind === 'bitmap-subtitle' ? (
      copy.errors.bitmapBody
    ) : kind === 'cors' ? (
      <>
        {copy.errors.corsBodyPrefix}
        <code className="text-brand-light">{copy.errors.corsHead}</code>
        {copy.errors.corsBodyMid}
        <br />
        {copy.errors.corsBodyTail}
      </>
    ) : (
      copy.errors.trackBody
    );

  return (
    <div className="absolute inset-0 z-10 grid place-items-center px-4">
      <div className="max-w-md w-full rounded-2xl pg-panel p-7 animate-hero-fade">
        <div className="text-title-sm font-bold text-on-media-strong text-center">{title}</div>
        <p className="mt-3 text-body leading-relaxed text-on-media-tertiary text-center">{body}</p>
        <div className="mt-6 grid grid-cols-2 gap-2">
          <ClientLink href={links.infuse} title={copy.errors.clients.infuse.title} subtitle={copy.errors.clients.infuse.subtitle} />
          <ClientLink href={links.potplayer} title={copy.errors.clients.potplayer.title} subtitle={copy.errors.clients.potplayer.subtitle} />
          <ClientLink href={links.nplayer} title={copy.errors.clients.nplayer.title} subtitle={copy.errors.clients.nplayer.subtitle} />
          <ClientLink href={links.vlc} title={copy.errors.clients.vlc.title} subtitle={copy.errors.clients.vlc.subtitle} />
        </div>
        {/* Upstream only shows 技术细节 for the raw engine message (`b`). */}
        {reason ? (
          <details className="mt-6 text-label text-on-media-faint">
            <summary className="cursor-pointer">{copy.errors.http.tech}</summary>
            <pre className="mt-2 whitespace-pre-wrap break-all select-text cursor-text">
              {reason}
            </pre>
          </details>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Picture-in-picture placeholder                                       */
/* ------------------------------------------------------------------ */

/**
 * Upstream's `at &&` block: while the picture is in a PiP window the stage is
 * replaced by this tappable placeholder. Upstream also renders DOM into a
 * Document-PiP window (`ci`); the native `requestPictureInPicture` API does not
 * allow injecting markup, so its own chrome covers the small window and we only
 * keep the in-page half.
 */
export function PipPlaceholder({ copy, onReturn }: { copy: PlayerCopy; onReturn: () => void }) {
  return (
    <button
      type="button"
      data-player-controls=""
      onClick={onReturn}
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-scrim text-on-media-tertiary cursor-pointer"
    >
      <PictureInPicture2 className="w-9 h-9 text-on-media-secondary" />
      <span className="text-sm text-on-media">{copy.hud.pipPlaying}</span>
      <span className="text-xs text-on-media-muted">{copy.hud.pipBack}</span>
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Touch gestures + lock (upstream `hi`, `Oi` and the unlock chip)        */
/* ------------------------------------------------------------------ */

type GestureHud =
  | { kind: 'seek'; deltaMs: number; targetMs: number }
  | { kind: 'volume'; pct: number }
  | { kind: 'boost' }
  | { kind: 'dtap'; side: 'back' | 'forward' }
  | null;

type Gesture = {
  pointerId: number;
  x0: number;
  y0: number;
  t0: number;
  posMs0: number;
  vol0: number;
  axis: 'seek' | 'volume' | null;
  boosting: boolean;
  seekTargetMs: number | null;
};

/**
 * Upstream `hi`: the touch layer. Tap toggles play, double tap on the outer
 * thirds skips 10s, a horizontal drag scrubs across a 90s span, a vertical drag
 * sets volume, and a 550ms hold boosts to 2x until release.
 */
export function TouchGestures({
  locked,
  durationMs,
  getPositionMs,
  getVolume,
  onSeekTo,
  onSetVolume,
  onTogglePlay,
  onToggleControls,
  onBoostStart,
  onBoostEnd,
  onUnlock,
  copy,
}: {
  locked: boolean;
  durationMs: number;
  getPositionMs: () => number;
  getVolume: () => number;
  onSeekTo: (ms: number) => void;
  onSetVolume: (value: number) => void;
  onTogglePlay: () => void;
  onToggleControls: () => void;
  onBoostStart: () => void;
  onBoostEnd: () => void;
  onUnlock: () => void;
  copy: PlayerCopy;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const boostTimer = useRef<number | null>(null);
  const tapTimer = useRef<number | null>(null);
  const hudTimer = useRef<number | null>(null);
  const unlockTimer = useRef<number | null>(null);
  const lastTap = useRef<{ x: number; y: number; t: number } | null>(null);
  const [hud, setHud] = useState<GestureHud>(null);
  const [unlockHint, setUnlockHint] = useState(false);
  const scrubbable = durationMs > 0;

  useEffect(
    () => () => {
      if (boostTimer.current) clearTimeout(boostTimer.current);
      if (tapTimer.current) clearTimeout(tapTimer.current);
      if (hudTimer.current) clearTimeout(hudTimer.current);
      if (unlockTimer.current) clearTimeout(unlockTimer.current);
      if (gesture.current?.boosting) onBoostEnd();
    },
    [onBoostEnd]
  );

  const clearBoostTimer = () => {
    if (boostTimer.current) {
      clearTimeout(boostTimer.current);
      boostTimer.current = null;
    }
  };

  const flashHud = (next: GestureHud) => {
    if (hudTimer.current) clearTimeout(hudTimer.current);
    setHud(next);
    hudTimer.current = window.setTimeout(() => setHud(null), GESTURE_HUD_MS);
  };

  const showUnlockHint = () => {
    setUnlockHint(true);
    if (unlockTimer.current) clearTimeout(unlockTimer.current);
    unlockTimer.current = window.setTimeout(() => setUnlockHint(false), UNLOCK_HINT_MS);
  };

  /** Upstream's `Z`: settle a finished gesture, committing a scrub when asked. */
  const finish = (commit: boolean) => {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    clearBoostTimer();
    if (current.boosting) {
      onBoostEnd();
      setHud(null);
      return;
    }
    if (current.axis === 'seek') {
      if (commit && current.seekTargetMs != null) onSeekTo(current.seekTargetMs);
      setHud(null);
      return;
    }
    if (current.axis === 'volume') {
      if (hudTimer.current) clearTimeout(hudTimer.current);
      hudTimer.current = window.setTimeout(() => setHud(null), GESTURE_HUD_MS);
    }
  };

  /** Upstream's `re`: single vs. double tap, with the outer-third skip zones. */
  const handleTap = (clientX: number, width: number) => {
    const now = Date.now();
    const previous = lastTap.current;
    if (previous && now - previous.t < DOUBLE_TAP_MS && Math.abs(clientX - previous.x) < DOUBLE_TAP_SLACK) {
      lastTap.current = null;
      if (tapTimer.current) {
        clearTimeout(tapTimer.current);
        tapTimer.current = null;
      }
      const ratio = clientX / Math.max(1, width);
      if (scrubbable && ratio < 1 / 3) {
        onSeekTo(Math.max(0, getPositionMs() - SKIP_MS));
        flashHud({ kind: 'dtap', side: 'back' });
      } else if (scrubbable && ratio > 2 / 3) {
        onSeekTo(Math.min(durationMs, getPositionMs() + SKIP_MS));
        flashHud({ kind: 'dtap', side: 'forward' });
      } else {
        onTogglePlay();
      }
      return;
    }
    lastTap.current = { x: clientX, y: 0, t: now };
    tapTimer.current = window.setTimeout(() => {
      tapTimer.current = null;
      onToggleControls();
    }, DOUBLE_TAP_MS);
  };

  return (
    <div
      ref={layerRef}
      className="absolute inset-0 z-[6] touch-none"
      onPointerDown={(event) => {
        if (event.pointerType !== 'touch') return;
        if (locked) {
          showUnlockHint();
          return;
        }
        if (gesture.current) {
          finish(false);
          return;
        }
        gesture.current = {
          pointerId: event.pointerId,
          x0: event.clientX,
          y0: event.clientY,
          t0: Date.now(),
          posMs0: getPositionMs(),
          vol0: getVolume(),
          axis: null,
          boosting: false,
          seekTargetMs: null,
        };
        layerRef.current?.setPointerCapture(event.pointerId);
        clearBoostTimer();
        boostTimer.current = window.setTimeout(() => {
          boostTimer.current = null;
          const current = gesture.current;
          if (!current || current.axis) return;
          current.boosting = true;
          onBoostStart();
          setHud({ kind: 'boost' });
        }, BOOST_HOLD_MS);
      }}
      onPointerMove={(event) => {
        if (event.pointerType !== 'touch') return;
        const current = gesture.current;
        if (!current || current.pointerId !== event.pointerId || current.boosting) return;
        const dx = event.clientX - current.x0;
        const dy = event.clientY - current.y0;
        if (!current.axis) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_THRESHOLD) return;
          if (Math.abs(dx) > BOOST_CANCEL_PX || Math.abs(dy) > BOOST_CANCEL_PX) clearBoostTimer();
          current.axis = Math.abs(dx) >= Math.abs(dy) && scrubbable ? 'seek' : 'volume';
        }
        const box = layerRef.current?.getBoundingClientRect();
        if (!box) return;
        if (current.axis === 'seek') {
          const delta = (dx / Math.max(1, box.width)) * SEEK_PX_SPAN_MS;
          const target = Math.max(0, Math.min(durationMs, current.posMs0 + delta));
          current.seekTargetMs = target;
          setHud({ kind: 'seek', deltaMs: target - current.posMs0, targetMs: target });
        } else {
          const next = Math.max(0, Math.min(1, current.vol0 - dy / Math.max(1, box.height)));
          onSetVolume(next);
          setHud({ kind: 'volume', pct: Math.round(next * 100) });
        }
      }}
      onPointerUp={(event) => {
        if (event.pointerType !== 'touch') return;
        const current = gesture.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const wasTap = !current.axis && !current.boosting;
        const clientX = event.clientX;
        const width = layerRef.current?.getBoundingClientRect().width ?? 1;
        finish(true);
        if (wasTap) handleTap(clientX, width);
      }}
      onPointerCancel={(event) => {
        if (event.pointerType === 'touch') finish(false);
      }}
      onClick={(event) => {
        const native = event.nativeEvent as PointerEvent;
        if (native.pointerType === 'touch' || native.pointerType === '') event.stopPropagation();
      }}
    >
      {hud?.kind === 'seek' ? (
        <div className="pointer-events-none absolute inset-x-0 top-[18%] flex justify-center">
          <div className="pg-pill rounded-full px-4 py-2 flex items-center gap-2 text-on-media-strong">
            <span className="text-control font-semibold tabular-nums">
              {hud.deltaMs >= 0 ? '+' : '\u2212'}
              {Math.round(Math.abs(hud.deltaMs) / 1000)}s
            </span>
            <span className="text-caption tabular-nums text-on-media-tertiary">{formatClock(hud.targetMs)}</span>
          </div>
        </div>
      ) : null}
      {hud?.kind === 'volume' ? (
        <div className="pointer-events-none absolute inset-x-0 top-[18%] flex justify-center">
          <div className="pg-pill rounded-full px-4 py-2 flex items-center gap-2 text-on-media-strong">
            {hud.pct === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            <span className="text-body font-semibold tabular-nums w-9 text-center">{hud.pct}%</span>
          </div>
        </div>
      ) : null}
      {hud?.kind === 'boost' ? (
        <div className="pointer-events-none absolute inset-x-0 top-[12%] flex justify-center">
          <div className="pg-pill rounded-full px-4 py-1.5 flex items-center gap-1.5 text-on-media-strong animate-pg-pop">
            <FastForward className="w-4 h-4 fill-current" strokeWidth={0} />
            <span className="text-body font-semibold">{copy.fastForward2x}</span>
          </div>
        </div>
      ) : null}
      {hud?.kind === 'dtap' ? (
        <div
          className={cn(
            'pointer-events-none absolute top-0 bottom-0 flex items-center',
            hud.side === 'back' ? 'left-[8%]' : 'right-[8%]'
          )}
        >
          <div className="pg-pill rounded-full px-3.5 py-2 flex items-center gap-1.5 text-on-media-strong animate-pg-pop">
            {hud.side === 'back' ? (
              <Rewind className="w-4 h-4 fill-current" strokeWidth={0} />
            ) : (
              <FastForward className="w-4 h-4 fill-current" strokeWidth={0} />
            )}
            <span className="text-caption font-semibold tabular-nums">10s</span>
          </div>
        </div>
      ) : null}
      {locked && unlockHint ? (
        <button
          type="button"
          onClick={onUnlock}
          aria-label={copy.hud.unlockLabel}
          className={cn(
            'pointer-events-auto absolute left-[max(0.75rem,env(safe-area-inset-left))] top-1/2 -translate-y-1/2',
            'pg-pill rounded-full h-12 px-4 flex items-center gap-2 text-on-media-strong',
            'active:scale-[0.94] transition-transform animate-pg-pop'
          )}
        >
          <LockOpen className="w-[18px] h-[18px]" />
          <span className="text-caption font-semibold">{copy.hud.unlock}</span>
        </button>
      ) : null}
    </div>
  );
}

/** Upstream `Oi`: the lock button, pinned to the safe-area left edge. */
export const LOCK_BUTTON_CLASS =
  'absolute left-[max(0.75rem,env(safe-area-inset-left))] top-1/2 -translate-y-1/2 z-20 pg-pill rounded-full w-11 h-11 grid place-items-center text-on-media active:scale-[0.94] transition-transform';

export function LockButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} data-player-controls="" className={LOCK_BUTTON_CLASS}>
      <Lock className="w-[18px] h-[18px]" />
    </button>
  );
}
