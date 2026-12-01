'use client';

/**
 * /stream/play 的播放器，逐段对照上游 `Vi`（assets/play-C-uuvTQC.js）重写。
 *
 * 上游跑的是 WASM/WebCodecs 解码农场，我们走浏览器原生 `<video>` 通道（也就是
 * 上游在诊断面板里标注为 `mse(原生 video,HDR 直通)` 的那条路），因此统计面板
 * 只报这条通道能真实拿到的数字，不编造 WASM 指标。
 *
 * 交互全部照搬上游：控件 5s 自动隐藏、空格/k 播放暂停、←→ 各 5s、长按 → 1s
 * 后 2× 加速、↑↓ 音量、f 全屏（失败退伪全屏）、m 静音、p 截图、Ctrl± 字幕
 * 延迟 100ms、触屏手势层与锁定键、原生小窗、断流按 1/3/8/15s 退避重连。
 * 音量、静音、倍速、音轨/字幕偏好、字幕字号与播放位置都按品牌前缀持久化。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import toast from 'react-hot-toast';
import { cn } from '@/lib/cn';
import { useLanguage } from '@/context/LanguageContext';
import { nextPlaybackReportSeq } from '@/lib/media-state-client';
import { resolveSubtitlePlaybackUrl } from '@/lib/media/play-source';
import { playerCopy } from './player-copy';
import { SPEEDS, SIZE_TIERS, type SizeTier } from './player-primitives';
import {
  PIPELINE_LABELS,
  SUBTITLE_RENDERER_LABELS,
  externalSubtitleCodec,
} from './player-codec';
import {
  BufferingOverlay,
  ControlBar,
  DELAY_LIMIT_MS,
  DELAY_STEP_MS,
  HIDE_DELAY_MS,
  HttpErrorCard,
  KEY_SEEK_MS,
  LoadingScreen,
  LoadingToasts,
  LockButton,
  NetworkErrorCard,
  NoticeCard,
  PipPlaceholder,
  PlayPauseFlash,
  ReconnectingOverlay,
  RESUME_BUFFER_MS,
  StatsPanel,
  TopBar,
  TouchGestures,
  UnsupportedCard,
  VOLUME_STEP,
  type HttpError,
  type LoadingMessage,
  type PlayFlash,
  type PlayerMediaInfo,
  type PlayerStreamInfo,
  type PlayerPhase,
  type PlayerStats,
  type TrackOption,
  type UnsupportedKind,
} from './player-chrome';
import { useCoarsePointer } from './use-coarse-pointer';

export type PlayerSource = {
  /** Absolute or same-origin URL handed to the native video pipeline. */
  url: string;
  title: string;
  subtitleLine: string;
  poster?: string;
  /** External subtitle tracks offered in the subtitle menu. */
  subtitles?: { src: string; label: string; lang: string }[];
  /** Seconds to resume from, when the catalogue already knows a position. */
  resumeAt?: number;
  detailHref: string;
  /**
   * Catalogue duration in seconds. The demo asset is only 10s long, so a saved
   * position for a 45-minute title has to be folded back onto the real
   * timeline; once the CDN source replaces the demo the two match and this
   * becomes an identity mapping.
   */
  durationSec?: number;
  /** Codec labels for the diagnostics panel, when the caller knows them. */
  videoCodec?: string;
  audioCodec?: string;
  /**
   * Where the unsupported card's "文档站 · 配置客户端" link points. Upstream
   * hardcodes its own docs host; ours is the site-config `site_docs_url`, so
   * the card can stay honest about where our client guide actually lives.
   */
  docsHref?: string;
};

/* ------------------------------------------------------------------ */
/* Constants (upstream names in comments)                               */
/* ------------------------------------------------------------------ */

/** `vr`: retry backoff before the network-error card gives up. */
const RETRY_BACKOFF_MS = [1000, 3000, 8000, 15000];
/** `$i`: the loading screen only appears after this much attaching. */
const LOADING_DELAY_MS = 500;
/** `Fi`: how long terminal engine toasts linger. */
const TOAST_LINGER_MS = 2000;
/** `Di`: a retry rewinds this far so the failure is not replayed blind. */
const RETRY_REWIND_MS = 5000;
/** Upstream holds → for 1s before the 2x boost kicks in. */
const BOOST_ARM_MS = 1000;
/** Seek coalescing window (upstream's 300ms debounce). */
const SEEK_DEBOUNCE_MS = 300;
/** Position writes are throttled to one per this many ms. */
const SAVE_INTERVAL_MS = 3000;
/** Upstream `Ii`: playing without a time advance for this long counts as stalled. */
const STALL_MS = 3000;

const KEY_VOLUME = 'shiyu-player-volume';
const KEY_MUTED = 'shiyu-player-muted';
const KEY_RATE = 'shiyu-player-rate';
const KEY_AUDIO_PREF = 'shiyu-player-audio-pref';
const KEY_SUBTITLE_PREF = 'shiyu-player-subtitle-pref';
const KEY_SUBTITLE_SIZE = 'shiyu-player-subtitle-size';
const POS_PREFIX = 'shiyu_player_pos:';

/**
 * Upstream `Jo`: the size tiers are ratios of the rendered picture height.
 * `default` keeps the ASS file's own size, which for the usual PlayResY 384 /
 * FontSize 16 authoring works out to 1/24 of the picture height — the same
 * number `ti()` returns via `Jo[tier] * playResY / dialogueFontSize`.
 */
const SUB_RATIO: Record<SizeTier, number> = {
  default: 1 / 24,
  small: 0.042,
  medium: 0.055,
  large: 0.07,
};

const OFF = 'off';

/* ------------------------------------------------------------------ */
/* Persistence helpers (upstream `ct` / `Xe` / `xi`)                     */
/* ------------------------------------------------------------------ */

function readStore(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStore(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode: the session simply loses the preference */
  }
}

function removeStore(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function readVolume(): number {
  const raw = readStore(KEY_VOLUME);
  const value = raw == null ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : 1;
}

function readMuted(): boolean {
  return readStore(KEY_MUTED) === '1';
}

function readRate(): number {
  const value = Number(readStore(KEY_RATE));
  return (SPEEDS as readonly number[]).includes(value) ? value : 1;
}

function isSizeTier(value: unknown): value is SizeTier {
  return typeof value === 'string' && (SIZE_TIERS as readonly string[]).includes(value);
}

/** Upstream `Ci`: the stored tier, defaulting to "medium". */
function readSizeTier(): SizeTier {
  const stored = readStore(KEY_SUBTITLE_SIZE);
  return isSizeTier(stored) ? stored : 'medium';
}

type TrackPref = { lang?: string; label?: string };

/** Upstream `Jr`: stored track preference, or the literal string "off". */
function readTrackPref(key: string): TrackPref | 'off' | null {
  const raw = readStore(key);
  if (!raw) return null;
  if (raw === OFF) return OFF;
  try {
    const parsed = JSON.parse(raw) as Partial<TrackPref>;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const pref: TrackPref = {};
    if (typeof parsed.lang === 'string') pref.lang = parsed.lang;
    if (typeof parsed.label === 'string') pref.label = parsed.label;
    return pref.lang || pref.label ? pref : null;
  } catch {
    return null;
  }
}

function writeTrackPref(key: string, pref: TrackPref | 'off' | null) {
  if (pref === OFF) {
    writeStore(key, OFF);
    return;
  }
  if (!pref || (!pref.lang && !pref.label)) {
    removeStore(key);
    return;
  }
  writeStore(key, JSON.stringify(pref));
}

/** Upstream `Er`: pick the track that best matches a stored preference. */
function matchTrack<T extends { label: string; lang?: string }>(
  tracks: T[],
  pref: TrackPref | null
): T | undefined {
  if (!pref) return undefined;
  const lang = pref.lang?.toLowerCase();
  const label = pref.label?.toLowerCase();
  if (lang && label) {
    const both = tracks.find((track) => track.lang?.toLowerCase() === lang && track.label.toLowerCase() === label);
    if (both) return both;
  }
  if (label) {
    const byLabel = tracks.find((track) => track.label.toLowerCase() === label);
    if (byLabel) return byLabel;
  }
  if (lang) {
    const byLang = tracks.find((track) => track.lang?.toLowerCase() === lang);
    if (byLang) return byLang;
    const base = lang.split('-')[0];
    return tracks.find((track) => track.lang?.toLowerCase().split('-')[0] === base);
  }
  return undefined;
}

function readPosition(storageKey: string): number {
  const raw = readStore(`${POS_PREFIX}${storageKey}`);
  const seconds = raw == null ? NaN : Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

function clamp(value: number, min: number, max: number) {
  return value < min ? min : value > max ? max : value;
}

function fullscreenElement(doc: Document): Element | null {
  const legacy = doc as Document & { webkitFullscreenElement?: Element | null };
  return doc.fullscreenElement ?? legacy.webkitFullscreenElement ?? null;
}

/* ------------------------------------------------------------------ */
/* WebVTT parsing (upstream hands this to jassub; we render the cue)     */
/* ------------------------------------------------------------------ */

type Cue = { start: number; end: number; text: string };

function parseClock(value: string): number {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:[.,]\d+)?)$/.exec(value);
  if (!match) return NaN;
  const hours = match[1] ? Number(match[1]) : 0;
  return hours * 3600 + Number(match[2]) * 60 + Number(match[3].replace(',', '.'));
}

function stripTags(line: string) {
  return line
    .replace(/<[^>]*>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .trim();
}

function parseVtt(raw: string): Cue[] {
  const body = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const cues: Cue[] = [];
  for (const block of body.split(/\n{2,}/)) {
    const lines = block.split('\n').filter((line) => line.trim() !== '');
    const at = lines.findIndex((line) => line.includes('-->'));
    if (at < 0) continue;
    const [from, to] = lines[at].split('-->').map((part) => parseClock(part.trim().replace(/\s+position.*$/, '')));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    const text = lines
      .slice(at + 1)
      .map(stripTags)
      .filter(Boolean)
      .join('\n');
    if (text) cues.push({ start: from, end: to, text });
  }
  return cues;
}

/* ------------------------------------------------------------------ */
/* Player                                                               */
/* ------------------------------------------------------------------ */

type NativeAudioTrack = { id: string; label: string; language: string; enabled: boolean };
type NativeAudioTrackList = { length: number; [index: number]: NativeAudioTrack };

export default function WebPlayer({
  source,
  storageKey,
  resumeMs,
  onExit,
  onReport,
}: {
  source: PlayerSource;
  storageKey: string;
  /** Milliseconds to start from; `undefined` means "from the start". */
  resumeMs?: number;
  onExit?: () => void;
  /**
   * Server-side playback reporting hook. The player owns the media timeline,
   * the caller owns the catalogue identity, so the position is handed over in
   * milliseconds and translated by `StreamPlay` before it is posted.
   */
  onReport?: (kind: 'progress' | 'stopped' | 'finished', positionMs: number, keepalive?: boolean, reportSeq?: string) => void | Promise<unknown>;
}) {
  const { locale } = useLanguage();
  const copy = playerCopy[locale];
  const isTouch = useCoarsePointer();

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cueRef = useRef<HTMLDivElement>(null);

  const [phase, setPhase] = useState<PlayerPhase>('idle');
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [bufferedMs, setBufferedMs] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [locked, setLocked] = useState(false);
  const [flash, setFlash] = useState<PlayFlash | null>(null);
  const [buffering, setBuffering] = useState(false);
  const [bufferingSlow, setBufferingSlow] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [showLoading, setShowLoading] = useState(false);
  const [toasts, setToasts] = useState<LoadingMessage[]>([]);
  const [showStats, setShowStats] = useState(false);
  const [isPip, setIsPip] = useState(false);
  const [subtitleDelayMs, setSubtitleDelayMs] = useState(0);
  const [subtitleSize, setSubtitleSize] = useState<SizeTier>('medium');
  const [selectedSubtitleId, setSelectedSubtitleId] = useState(-1);
  const [selectedAudioId, setSelectedAudioId] = useState(0);
  const [audioTracks, setAudioTracks] = useState<TrackOption[]>([]);
  const [nativeAudio, setNativeAudio] = useState(false);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [httpError, setHttpError] = useState<HttpError | null>(null);
  const [unsupported, setUnsupported] = useState<{ kind: UnsupportedKind; reason?: string } | null>(null);
  const [subLift, setSubLift] = useState<number | null>(null);
  const [pictureH, setPictureH] = useState(0);
  /** Intrinsic frame size, so the cue font can follow the picture height. */
  const [dims, setDims] = useState({ width: 0, height: 0 });
  const [cues, setCues] = useState<Record<string, Cue[]>>({});
  const [reloadToken, setReloadToken] = useState(0);

  /* Refs the event handlers and stable callbacks read without re-binding. */
  const phaseRef = useRef<PlayerPhase>('idle');
  const positionRef = useRef(0);
  const durationRef = useRef(0);
  const volumeRef = useRef({ volume: 1, muted: false });
  const rateRef = useRef(1);
  const lockedRef = useRef(false);
  const pseudoRef = useRef(false);
  const controlsRef = useRef(true);
  const pipRef = useRef(false);
  const pointerKind = useRef<'mouse' | 'touch' | 'pen'>('mouse');
  const hideTimer = useRef<number | null>(null);
  const loadingTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const boostArmTimer = useRef<number | null>(null);
  const boosting = useRef(false);
  const rateBeforeBoost = useRef(1);
  const scrubUntil = useRef(0);
  const seekTimer = useRef<number | null>(null);
  const bufferPoll = useRef<number | null>(null);
  const attempts = useRef(0);
  const retryTimer = useRef<number | null>(null);
  const stallTimer = useRef<number | null>(null);
  const resumeRef = useRef<number | null>(null);
  const autoplay = useRef(true);
  const savedAt = useRef(0);
  const toastId = useRef(0);
  const quality = useRef({ frames: 0, at: 0, fps: 0 });
  const mounted = useRef(false);
  const readyFired = useRef(false);
  const exitRequestedRef = useRef(false);
  const exitMountedRef = useRef(true);
  const pendingReportsRef = useRef(new Set<Promise<unknown>>());
  const [prevPhase, setPrevPhase] = useState<PlayerPhase>('idle');

  useEffect(() => {
    exitMountedRef.current = true;
    return () => { exitMountedRef.current = false; };
  }, []);

  const playable = phase === 'playing' || phase === 'paused' || phase === 'ended';

  // Recheck at the final consumer: caller data is not a trusted media URL.
  const safeSourceSubtitles = useMemo(() =>
    (source.subtitles ?? []).filter((track) => Boolean(resolveSubtitlePlaybackUrl(track.src))),
    [source.subtitles]
  );

  const subtitleTracks = useMemo<TrackOption[]>(
    () =>
      safeSourceSubtitles.map((track, index) => ({
        id: index,
        label: track.label,
        hint: track.lang,
      })),
    [safeSourceSubtitles]
  );

  /* --- phase helper: keeps the ref in step for synchronous handlers ---- */
  const applyPhase = useCallback((next: PlayerPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  /* --- controls visibility (upstream `O` / `cs`) ------------------------ */
  const clearHideTimer = useCallback(() => {
    if (hideTimer.current) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  const poke = useCallback(() => {
    setControlsVisible(true);
    controlsRef.current = true;
    clearHideTimer();
    if (phaseRef.current === 'playing') {
      hideTimer.current = window.setTimeout(() => {
        hideTimer.current = null;
        setControlsVisible(false);
        controlsRef.current = false;
      }, HIDE_DELAY_MS);
    }
  }, [clearHideTimer]);

  const toggleControls = useCallback(() => {
    if (controlsRef.current) {
      clearHideTimer();
      setControlsVisible(false);
      controlsRef.current = false;
      return;
    }
    poke();
  }, [clearHideTimer, poke]);

  /* --- engine toasts (upstream `Ao`): real transitions, not fake logs --- */
  const pushToast = useCallback((text: string, terminal = false) => {
    toastId.current += 1;
    const id = toastId.current;
    setToasts((list) => [...list.slice(-6), { id, text, terminal }]);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = null;
      setToasts([]);
    }, TOAST_LINGER_MS);
  }, []);

  /**
   * Upstream `de` / `Bn`: while playing, every time update re-arms a watchdog.
   * When it fires the engine prints `slow-network` and the buffering ring gets
   * its "缓冲中…" label (`qe`), which is separate from the seek-to-end ring
   * (`wn`, our `bufferingSlow`) that deliberately shows no label.
   */
  const clearStall = useCallback(() => {
    if (stallTimer.current) {
      window.clearTimeout(stallTimer.current);
      stallTimer.current = null;
    }
    setStalled(false);
  }, []);

  const armStall = useCallback(() => {
    if (stallTimer.current) window.clearTimeout(stallTimer.current);
    stallTimer.current = window.setTimeout(() => {
      stallTimer.current = null;
      if (phaseRef.current !== 'playing') return;
      setStalled(true);
      pushToast(copy.stages.slowNetwork);
    }, STALL_MS);
  }, [copy.stages.slowNetwork, pushToast]);

  /* --- preferences: hydrate once, before the first frame --------------- */
  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;
    const nextVolume = readVolume();
    const nextMuted = readMuted();
    const nextRate = readRate();
    volumeRef.current = { volume: nextVolume, muted: nextMuted };
    rateRef.current = nextRate;
    setVolume(nextVolume);
    setMuted(nextMuted);
    setPlaybackRate(nextRate);
    setSubtitleSize(readSizeTier());
    resumeRef.current = resumeMs ?? readPosition(storageKey);
  }, [resumeMs, storageKey]);

  /* --- subtitle cue fetch + parse -------------------------------------- */
  useEffect(() => {
    let cancelled = false;
    const tracks = safeSourceSubtitles;
    if (tracks.length === 0) return;
    void (async () => {
      const next: Record<string, Cue[]> = {};
      for (const track of tracks) {
        try {
          const response = await fetch(track.src);
          if (!response.ok) continue;
          next[track.src] = parseVtt(await response.text());
        } catch {
          /* a missing cue file just leaves that track silent */
        }
      }
      if (!cancelled) setCues(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [safeSourceSubtitles]);

  /* --- track preferences (upstream `ut`), applied once tracks exist ---- */
  useEffect(() => {
    const tracks = safeSourceSubtitles;
    if (tracks.length === 0) return;
    const pref = readTrackPref(KEY_SUBTITLE_PREF);
    if (pref === OFF) {
      setSelectedSubtitleId(-1);
      return;
    }
    const matched = matchTrack(
      tracks.map((track, index) => ({ index, label: track.label, lang: track.lang })),
      pref
    );
    setSelectedSubtitleId(matched ? matched.index : 0);
  }, [safeSourceSubtitles]);

  /* --- load / reload --------------------------------------------------- */
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setReconnecting(true);
    applyPhase('loading');
    video.load();
    // Upstream's engine prints `open-file` first; opening the source is the
    // native pipeline's first observable step too.
    pushToast(copy.stages.openFile);
    return () => {
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
      if (bufferPoll.current) window.clearInterval(bufferPoll.current);
      if (stallTimer.current) window.clearTimeout(stallTimer.current);
    };
    // A reload is only triggered by the retry path bumping `reloadToken`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.url, reloadToken]);

  /* --- loading screen after 500ms of attaching (upstream `$i`) --------- */
  useEffect(() => {
    if (phase !== 'loading') {
      setShowLoading(false);
      return;
    }
    loadingTimer.current = window.setTimeout(() => setShowLoading(true), LOADING_DELAY_MS);
    return () => {
      if (loadingTimer.current) window.clearTimeout(loadingTimer.current);
    };
  }, [phase]);

  /* --- retry with backoff (upstream `Fe` / `mt`) ----------------------- */
  const retry = useCallback(
    (reason?: string) => {
      const index = attempts.current;
      if (index >= RETRY_BACKOFF_MS.length) {
        setReconnecting(false);
        // Keep a machine-readable cause only. The fallback sentence is
        // rendered from `copy` so it follows locale changes while the card is
        // still on screen.
        setNetworkError(reason ?? null);
        applyPhase('network-error');
        return;
      }
      attempts.current = index + 1;
      setReconnecting(true);
      applyPhase('reconnecting');
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
      retryTimer.current = window.setTimeout(() => {
        retryTimer.current = null;
        // Rewind a little so the failed stretch is not skipped over silently.
        const video = videoRef.current;
        const target = Math.max(0, positionRef.current - RETRY_REWIND_MS);
        resumeRef.current = target;
        if (video) video.currentTime = target / 1000;
        setReloadToken((token) => token + 1);
      }, RETRY_BACKOFF_MS[index]);
    },
    [applyPhase]
  );

  /** Upstream `_n`: the card's retry button skips the backoff entirely. */
  const retryNow = useCallback(() => {
    attempts.current = 0;
    setNetworkError(null);
    setHttpError(null);
    setUnsupported(null);
    setReconnecting(true);
    setReloadToken((token) => token + 1);
  }, []);

  /* --- playback controls ---------------------------------------------- */
  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (phaseRef.current === 'playing') {
      video.pause();
      return;
    }
    video.play().catch(() => retry());
    poke();
  }, [poke, retry]);

  const applyRate = useCallback((rate: number, persist = true) => {
    rateRef.current = rate;
    setPlaybackRate(rate);
    const video = videoRef.current;
    if (video) video.playbackRate = rate;
    if (persist && (SPEEDS as readonly number[]).includes(rate)) writeStore(KEY_RATE, String(rate));
  }, []);

  const applyVolume = useCallback((value: number) => {
    const next = clamp(value, 0, 1);
    volumeRef.current = { ...volumeRef.current, volume: next };
    setVolume(next);
    writeStore(KEY_VOLUME, String(next));
    if (next > 0 && volumeRef.current.muted) {
      volumeRef.current = { ...volumeRef.current, muted: false };
      setMuted(false);
      writeStore(KEY_MUTED, '0');
    }
    const video = videoRef.current;
    if (video) {
      video.volume = next;
      video.muted = volumeRef.current.muted;
    }
    poke();
  }, [poke]);

  const toggleMute = useCallback(() => {
    const next = !volumeRef.current.muted;
    volumeRef.current = { ...volumeRef.current, muted: next };
    setMuted(next);
    writeStore(KEY_MUTED, next ? '1' : '0');
    const video = videoRef.current;
    if (video) video.muted = next;
    poke();
  }, [poke]);

  /** Wait for `RESUME_BUFFER_MS` of runway (or 4s) before resuming. */
  const resumeAfterBuffer = useCallback(() => {
    if (bufferPoll.current) window.clearInterval(bufferPoll.current);
    const started = Date.now();
    bufferPoll.current = window.setInterval(() => {
      const video = videoRef.current;
      if (!video) {
        if (bufferPoll.current) window.clearInterval(bufferPoll.current);
        bufferPoll.current = null;
        return;
      }
      let ahead = 0;
      for (let i = 0; i < video.buffered.length; i += 1) {
        if (video.buffered.start(i) <= video.currentTime && video.buffered.end(i) >= video.currentTime) {
          ahead = video.buffered.end(i) - video.currentTime;
          break;
        }
      }
      if (ahead * 1000 >= RESUME_BUFFER_MS || Date.now() - started >= RESUME_BUFFER_MS * 2) {
        if (bufferPoll.current) window.clearInterval(bufferPoll.current);
        bufferPoll.current = null;
        video.play().catch(() => retry());
      }
    }, 100);
  }, [retry]);

  const seekTo = useCallback(
    (ms: number) => {
      const video = videoRef.current;
      const duration = durationRef.current;
      const target = clamp(ms, 0, duration > 0 ? duration : Math.max(0, ms));
      positionRef.current = target;
      setPositionMs(target);
      scrubUntil.current = Date.now() + SEEK_DEBOUNCE_MS;
      poke();
      if (!video) return;

      const wasPlaying = phaseRef.current === 'playing';
      const nearEnd = duration > 0 && duration - target < RESUME_BUFFER_MS + 500;
      if (seekTimer.current) window.clearTimeout(seekTimer.current);
      seekTimer.current = window.setTimeout(() => {
        seekTimer.current = null;
        const node = videoRef.current;
        if (!node) return;
        node.currentTime = target / 1000;
        if (wasPlaying && nearEnd) {
          setBufferingSlow(true);
          node.pause();
          resumeAfterBuffer();
        }
      }, SEEK_DEBOUNCE_MS);
    },
    [poke, resumeAfterBuffer]
  );

  /** Upstream `Cn`: paused + → steps a single frame instead of seeking 5s. */
  const stepFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const fps = quality.current.fps > 5 ? quality.current.fps : 25;
    video.pause();
    video.currentTime = Math.min(
      (durationRef.current > 0 ? durationRef.current / 1000 : Number.MAX_SAFE_INTEGER) - 0.04,
      video.currentTime + 1 / fps
    );
    poke();
  }, [poke]);

  /* --- 2x long-press boost (upstream `$t` / `Bt` / `Ln` / `Pn`) -------- */
  const startBoost = useCallback(() => {
    if (boosting.current) return;
    boosting.current = true;
    rateBeforeBoost.current = rateRef.current;
    applyRate(2, false);
  }, [applyRate]);

  const endBoost = useCallback(() => {
    if (!boosting.current) return;
    boosting.current = false;
    applyRate(rateBeforeBoost.current, false);
  }, [applyRate]);

  const armBoost = useCallback(() => {
    if (boostArmTimer.current || boosting.current) return;
    boostArmTimer.current = window.setTimeout(() => {
      boostArmTimer.current = null;
      startBoost();
    }, BOOST_ARM_MS);
  }, [startBoost]);

  const cancelBoost = useCallback(() => {
    if (boostArmTimer.current) {
      window.clearTimeout(boostArmTimer.current);
      boostArmTimer.current = null;
    }
    endBoost();
  }, [endBoost]);

  /* --- subtitle delay / size ------------------------------------------ */
  const adjustSubtitleDelay = useCallback(
    (delta: number) => {
      setSubtitleDelayMs((current) => {
        const next = clamp(current + delta, -DELAY_LIMIT_MS, DELAY_LIMIT_MS);
        return next;
      });
      poke();
    },
    [poke]
  );

  const resetSubtitleDelay = useCallback(() => {
    setSubtitleDelayMs(0);
    poke();
  }, [poke]);

  const applySubtitleSize = useCallback(
    (tier: SizeTier) => {
      setSubtitleSize(tier);
      if (isSizeTier(tier)) writeStore(KEY_SUBTITLE_SIZE, tier);
      poke();
    },
    [poke]
  );

  /* --- fullscreen (upstream `st` / `bt`) ------------------------------ */
  const applyPseudoFullscreen = useCallback((next: boolean) => {
    pseudoRef.current = next;
    setPseudoFullscreen(next);
    document.body.style.overflow = next ? 'hidden' : '';
  }, []);

  const toggleFullscreen = useCallback(() => {
    const doc = document;
    const root = rootRef.current;
    if (fullscreenElement(doc)) {
      void doc.exitFullscreen?.().catch(() => undefined);
      return;
    }
    if (pseudoRef.current) {
      applyPseudoFullscreen(false);
      poke();
      return;
    }
    if (!root) return;
    if (root.requestFullscreen) {
      root.requestFullscreen({ navigationUI: 'hide' }).catch((error: unknown) => {
        console.warn('[player] requestFullscreen 被拒,退到伪全屏:', error);
        applyPseudoFullscreen(true);
      });
    } else {
      applyPseudoFullscreen(true);
    }
    poke();
  }, [applyPseudoFullscreen, poke]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(fullscreenElement(document) === rootRef.current);
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
    };
  }, []);

  useEffect(() => () => {
    if (pseudoRef.current) document.body.style.overflow = '';
  }, []);

  /* Upstream locks touch devices to landscape while fullscreen. */
  useEffect(() => {
    if (!isTouch) return;
    // `lock()` only exists on the newer spec; older engines omit it.
    const orientation = screen.orientation as
      | (ScreenOrientation & { lock?: (o: 'landscape' | 'portrait' | string) => Promise<void> })
      | undefined;
    if (isFullscreen) orientation?.lock?.('landscape').catch(() => undefined);
    else {
      try {
        orientation?.unlock?.();
      } catch {
        /* not every browser allows unlocking outside a gesture */
      }
    }
  }, [isFullscreen, isTouch]);

  /* --- picture in picture (native, upstream uses Document PiP) -------- */
  const pipSupported = useMemo(
    () => typeof document !== 'undefined' && 'pictureInPictureEnabled' in document,
    []
  );

  // React's video typings omit the PiP events, so they are wired natively.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !pipSupported) return;
    const onEnter = () => {
      pipRef.current = true;
      setIsPip(true);
    };
    const onLeave = () => {
      pipRef.current = false;
      setIsPip(false);
    };
    video.addEventListener('enterpictureinpicture', onEnter);
    video.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      video.removeEventListener('enterpictureinpicture', onEnter);
      video.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, [pipSupported]);

  const togglePip = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !pipSupported) return;
    if (pipRef.current) {
      try {
        await document.exitPictureInPicture();
      } catch {
        /* leaving can race with the user closing the window */
      }
      pipRef.current = false;
      setIsPip(false);
      poke();
      return;
    }
    try {
      await video.requestPictureInPicture();
      pipRef.current = true;
      setIsPip(true);
    } catch (error) {
      console.warn('[player] requestPictureInPicture failed:', error);
      toast.error(copy.pipBlocked);
    }
    poke();
  }, [copy.pipBlocked, pipSupported, poke]);

  /* --- screenshot (upstream `It`) ------------------------------------- */
  const snapshot = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/png');
      const name = source.title.replace(/[^\w\u4e00-\u9fa5.-]+/g, '_').slice(0, 40);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      link.download = `${name || 'snapshot'}-${stamp}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (error) {
      console.warn('[player] snapshot failed:', error);
    }
    poke();
  }, [poke, source.title]);

  /* --- lock (upstream `ms` / `fs`) ------------------------------------ */
  const lock = useCallback(() => {
    setLocked(true);
    lockedRef.current = true;
    clearHideTimer();
    setControlsVisible(false);
    controlsRef.current = false;
  }, [clearHideTimer]);

  const unlock = useCallback(() => {
    setLocked(false);
    lockedRef.current = false;
    poke();
  }, [poke]);

  /* --- track selection ------------------------------------------------ */
  const selectSubtitle = useCallback(
    (id: number) => {
      setSelectedSubtitleId(id);
      const tracks = safeSourceSubtitles;
      const picked = tracks[id];
      writeTrackPref(KEY_SUBTITLE_PREF, id < 0 || !picked ? OFF : { lang: picked.lang, label: picked.label });
      poke();
    },
    [poke, safeSourceSubtitles]
  );

  const selectAudio = useCallback(
    (id: number) => {
      setSelectedAudioId(id);
      const video = videoRef.current;
      const list = (video as (HTMLVideoElement & { audioTracks?: NativeAudioTrackList }) | null)?.audioTracks;
      if (list) {
        for (let i = 0; i < list.length; i += 1) {
          const track = list[i];
          if (track) track.enabled = i === id;
        }
      }
      const picked = list?.[id];
      writeTrackPref(KEY_AUDIO_PREF, picked ? { lang: picked.language, label: picked.label } : null);
      poke();
    },
    [poke]
  );

  /* --- position persistence ------------------------------------------ */
  /**
   * Media timeline -> catalogue position, in milliseconds.
   *
   * The demo asset is 10s while a catalogue title can run 90 minutes, so a
   * report is scaled the same way `onLoadedMetadata` folds a resume position
   * back onto the real timeline. Once the CDN source replaces the demo the two
   * durations match and this becomes an identity mapping.
   */
  const catalogueMs = useCallback(() => {
    const video = videoRef.current;
    if (!video) return 0;
    const seconds = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const mediaDuration = Number.isFinite(video.duration) ? video.duration : 0;
    const catalogueSec =
      source.durationSec && source.durationSec > 0 ? source.durationSec : mediaDuration;
    const mapped =
      mediaDuration > 0 && catalogueSec > 0 ? (seconds / mediaDuration) * catalogueSec : seconds;
    return Math.max(0, Math.round(mapped * 1000));
  }, [source.durationSec]);

  const sendReport = useCallback((kind: 'progress' | 'stopped' | 'finished', position: number, keepalive = false) => {
    const reportSeq = nextPlaybackReportSeq();
    let request: Promise<unknown>;
    try {
      // Invoke immediately: the timeout/pagehide paths must start the keepalive
      // upload before navigation, even if an earlier heartbeat is still hung.
      request = Promise.resolve(onReport?.(kind, position, keepalive, reportSeq));
    } catch {
      request = Promise.resolve();
    }
    const settled = request.catch(() => undefined);
    pendingReportsRef.current.add(settled);
    void settled.then(() => pendingReportsRef.current.delete(settled));
    return settled;
  }, [onReport]);

  const savePosition = useCallback(
    (force = false) => {
      const video = videoRef.current;
      if (!video) return;
      const seconds = video.currentTime;
      const duration = video.duration;
      if (!Number.isFinite(seconds) || seconds <= 1) return;
      if (Number.isFinite(duration) && duration > 0 && seconds >= duration - 1.5) return;
      const now = Date.now();
      if (!force && now - savedAt.current < SAVE_INTERVAL_MS) return;
      savedAt.current = now;
      writeStore(`${POS_PREFIX}${storageKey}`, String(Math.floor(seconds)));
      // Upstream reports progress on the same heartbeat that saves the local
      // position. The tail is deliberately excluded: a finished title must not
      // reappear in "继续观看", so `onEnded` sends `finished` instead.
      if (!exitRequestedRef.current) void sendReport('progress', catalogueMs());
    },
    [catalogueMs, sendReport, storageKey]
  );

  const requestExit = useCallback(async () => {
    if (exitRequestedRef.current) return;
    exitRequestedRef.current = true;
    const ended = phaseRef.current === 'ended' || Boolean(videoRef.current?.ended);
    videoRef.current?.pause();
    savePosition(true);
    const position = catalogueMs();
    const previous = Promise.all([...pendingReportsRef.current]);
    let finalStarted = false;
    const startFinal = () => {
      if (finalStarted || !exitMountedRef.current) return Promise.resolve();
      finalStarted = true;
      // A stopped report writes played:false. Preserve the finished state when
      // leaving an ended video, including after a late progress upload.
      return sendReport(ended ? 'finished' : 'stopped', position, true);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        previous.then(startFinal),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            // Never leave the final upload queued behind a hung heartbeat.
            void startFinal();
            resolve();
          }, 2000);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (exitMountedRef.current) onExit?.();
    }
  }, [catalogueMs, onExit, savePosition, sendReport]);

  /**
   * Final report when the document goes away. `keepalive` lets the request
   * outlive the page, which is how upstream's `pagehide` upload survives a tab
   * close instead of being cancelled mid-flight.
   */
  useEffect(() => {
    if (!onReport) return;
    const onPageHide = () => {
      if (exitRequestedRef.current || phaseRef.current === 'ended') return;
      const positionMs = catalogueMs();
      if (positionMs <= 0) return;
      void sendReport('stopped', positionMs, true);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [catalogueMs, onReport, sendReport]);

  /* --- video events -------------------------------------------------- */
  const onLoadedMetadata = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const duration = Number.isFinite(video.duration) ? video.duration * 1000 : 0;
    durationRef.current = duration;
    setDurationMs(duration);
    setDims({ width: video.videoWidth, height: video.videoHeight });

    // Native audio tracks are only enumerable in some engines; when they are,
    // the audio menu upstream shows for multi-track sources lights up too.
    const list = (video as HTMLVideoElement & { audioTracks?: NativeAudioTrackList }).audioTracks;
    if (list && list.length > 0) {
      setNativeAudio(true);
      const options: TrackOption[] = [];
      let selected = 0;
      for (let i = 0; i < list.length; i += 1) {
        const track = list[i];
        if (!track) continue;
        options.push({ id: i, label: track.label || `${copy.tracks.audio} ${i + 1}`, hint: track.language });
        if (track.enabled) selected = i;
      }
      setAudioTracks(options);
      const pref = readTrackPref(KEY_AUDIO_PREF);
      const matched = pref && pref !== OFF
        ? matchTrack(
            options.map((option, index) => ({ index, label: option.label, lang: option.hint })),
            pref
          )
        : undefined;
      setSelectedAudioId(matched ? matched.index : selected);
    } else {
      setNativeAudio(false);
      setAudioTracks([{ id: 0, label: source.audioCodec ?? copy.tracks.audio }]);
      setSelectedAudioId(0);
    }

    // Keep every embedded track disabled: the cue is rendered by us so the
    // browser never paints a second copy over it.
    for (let i = 0; i < video.textTracks.length; i += 1) {
      const track = video.textTracks[i];
      if (track) track.mode = 'disabled';
    }

    let resume = resumeRef.current ?? 0;
    if (duration > 0 && resume >= duration - 2000) {
      // The catalogue position belongs to a longer cut than the demo asset.
      resume = source.durationSec && source.durationSec > 0
        ? Math.round((resume / (source.durationSec * 1000)) * duration)
        : 0;
      if (resume >= duration - 2000) resume = 0;
    }
    resumeRef.current = null;
    if (resume > 0) {
      video.currentTime = resume / 1000;
      positionRef.current = resume;
      setPositionMs(resume);
    }

    video.volume = volumeRef.current.volume;
    video.muted = volumeRef.current.muted;
    video.playbackRate = rateRef.current;
    setReconnecting(false);
    setBufferingSlow(false);
    // Upstream prints `analyze-file` once the container is parsed; the
    // terminal `ready` line waits for the first real `playing` event.
    pushToast(copy.stages.analyzeFile);
    applyPhase('paused');

    if (autoplay.current) {
      autoplay.current = false;
      video.play().catch(() => {
        /* autoplay blocked: the big play button in the chrome takes over */
      });
    }
  }, [applyPhase, copy.stages.analyzeFile, copy.tracks.audio, pushToast, source.audioCodec, source.durationSec]);

  const onTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    // Upstream's `time` branch: a real advance clears the stall ring and
    // re-arms the no-progress watchdog, but only while playing.
    if (phaseRef.current === 'playing') {
      setStalled(false);
      armStall();
    } else {
      clearStall();
    }
    if (Date.now() < scrubUntil.current) return;
    const next = video.currentTime * 1000;
    positionRef.current = next;
    setPositionMs(next);
    savePosition();
  }, [armStall, clearStall, savePosition]);

  const onProgress = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const current = video.currentTime;
    let ahead = 0;
    for (let i = 0; i < video.buffered.length; i += 1) {
      if (video.buffered.start(i) <= current && video.buffered.end(i) >= current) {
        ahead = video.buffered.end(i) - current;
        break;
      }
    }
    setBufferedMs(Math.max(0, ahead * 1000));
  }, []);

  const onError = useCallback(() => {
    const video = videoRef.current;
    const detail = video?.error;
    const reason = detail?.message || `MediaError code ${detail?.code ?? 'unknown'}`;
    setBuffering(false);
    // Code 2 is a network failure: probe the URL so a real HTTP status can
    // drive upstream's per-status card instead of the generic one.
    if (detail && (detail.code === 2 || detail.code === 4)) {
      void (async () => {
        try {
          const response = await fetch(source.url, { method: 'HEAD' });
          if (!response.ok) {
            setHttpError({ status: response.status, statusText: response.statusText, url: source.url });
            applyPhase('unsupported');
            return;
          }
        } catch {
          /* offline or CORS: fall through to the retry path */
        }
        retry(reason);
      })();
      return;
    }
    if (detail && detail.code === 3) {
      setUnsupported({ kind: 'generic', reason });
      applyPhase('unsupported');
      return;
    }
    retry(reason);
  }, [applyPhase, retry, source.url]);

  /* --- subtitle cues ------------------------------------------------- */
  const activeCue = useMemo(() => {
    if (selectedSubtitleId < 0) return null;
    const track = safeSourceSubtitles[selectedSubtitleId];
    if (!track) return null;
    const list = cues[track.src];
    if (!list || list.length === 0) return null;
    const at = positionMs / 1000 - subtitleDelayMs / 1000;
    const cue = list.find((entry) => at >= entry.start && at < entry.end);
    return cue?.text ?? null;
  }, [cues, positionMs, selectedSubtitleId, safeSourceSubtitles, subtitleDelayMs]);

  /* --- subtitle lift above the glass (upstream `Oe`) ------------------ */
  const measureSubLift = useCallback(() => {
    const root = rootRef.current;
    const cue = cueRef.current;
    if (!root || !cue) return;
    const surface = root.querySelector('[data-player-controls-surface]');
    if (!surface) return;
    const surfaceTop = surface.getBoundingClientRect().top;
    const cueBottom = cue.getBoundingClientRect().bottom;
    if (!Number.isFinite(surfaceTop) || !Number.isFinite(cueBottom)) return;
    setSubLift(Math.max(0, Math.round(cueBottom - surfaceTop)));
  }, []);

  /**
   * Height of the letterboxed picture (not the element box), because upstream
   * sizes libass text against the frame the cue is drawn over.
   */
  const measurePicture = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const boxW = video.clientWidth;
    const boxH = video.clientHeight;
    if (!boxW || !boxH) return;
    const ratio = video.videoWidth > 0 ? video.videoWidth / video.videoHeight : 16 / 9;
    const height = Number.isFinite(ratio) && ratio > 0 ? Math.min(boxH, boxW / ratio) : boxH;
    setPictureH(Math.round(height));
  }, []);

  useLayoutEffect(() => {
    if (!controlsVisible || !playable) return;
    measureSubLift();
  }, [controlsVisible, measureSubLift, playable, activeCue, durationMs]);

  useLayoutEffect(() => {
    measurePicture();
  }, [measurePicture, dims.width, dims.height, pictureH]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    let timer: number | null = null;
    const observer = new ResizeObserver(() => {
      measureSubLift();
      measurePicture();
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        measureSubLift();
        measurePicture();
      }, 250);
    });
    observer.observe(stage);
    return () => {
      if (timer) window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [measurePicture, measureSubLift]);

  /* --- controls auto-hide + play/pause flash (upstream's phase effect) -- */
  useEffect(() => {
    const previous = prevPhase;
    setPrevPhase(phase);
    if (phase === 'playing') {
      clearHideTimer();
      hideTimer.current = window.setTimeout(() => {
        hideTimer.current = null;
        setControlsVisible(false);
        controlsRef.current = false;
      }, HIDE_DELAY_MS);
      if (previous === 'paused') setFlash((current) => ({ id: (current?.id ?? 0) + 1, paused: false }));
    } else {
      clearHideTimer();
      setControlsVisible(true);
      controlsRef.current = true;
      if (phase === 'paused' && previous === 'playing') {
        setFlash((current) => ({ id: (current?.id ?? 0) + 1, paused: true }));
      }
    }
    return clearHideTimer;
  }, [clearHideTimer, phase, prevPhase]);

  /* --- keep the screen awake while playing (upstream's wake lock) ------ */
  useEffect(() => {
    if (phase !== 'playing' || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;
    let last = 0;
    const request = async () => {
      const now = Date.now();
      if (now - last < 1000) return;
      last = now;
      try {
        const granted = await navigator.wakeLock.request('screen');
        if (cancelled) {
          void granted.release();
          return;
        }
        sentinel = granted;
        granted.addEventListener?.('release', () => {
          if (!cancelled && document.visibilityState === 'visible') void request();
        });
      } catch {
        /* the OS refused; playback is unaffected */
      }
    };
    void request();
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && (!sentinel || sentinel.released)) void request();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel && !sentinel.released) void sentinel.release();
      sentinel = null;
    };
  }, [phase]);

  /* --- keyboard (upstream's window keydown/keyup pair) ---------------- */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const current = phaseRef.current;
      if ((current !== 'playing' && current !== 'paused' && current !== 'ended') || lockedRef.current) return;

      if (event.ctrlKey || event.metaKey) {
        if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          adjustSubtitleDelay(DELAY_STEP_MS);
          return;
        }
        if (event.key === '-' || event.key === '_') {
          event.preventDefault();
          adjustSubtitleDelay(-DELAY_STEP_MS);
          return;
        }
        return;
      }

      switch (event.key) {
        case ' ':
        case 'k':
        case 'K':
          event.preventDefault();
          togglePlay();
          break;
        case 'ArrowLeft':
          event.preventDefault();
          seekTo(positionRef.current - KEY_SEEK_MS);
          break;
        case 'ArrowRight':
          event.preventDefault();
          if (current === 'paused') stepFrame();
          else if (!event.repeat) {
            seekTo(positionRef.current + KEY_SEEK_MS);
            armBoost();
          }
          break;
        case 'ArrowUp':
          event.preventDefault();
          applyVolume(volumeRef.current.volume + VOLUME_STEP);
          break;
        case 'ArrowDown':
          event.preventDefault();
          applyVolume(volumeRef.current.volume - VOLUME_STEP);
          break;
        case 'f':
        case 'F':
          event.preventDefault();
          toggleFullscreen();
          break;
        case 'm':
        case 'M':
          event.preventDefault();
          toggleMute();
          break;
        case 'p':
        case 'P':
          event.preventDefault();
          snapshot();
          break;
        default:
          break;
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') cancelBoost();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    adjustSubtitleDelay,
    applyVolume,
    armBoost,
    cancelBoost,
    seekTo,
    snapshot,
    stepFrame,
    toggleFullscreen,
    toggleMute,
    togglePlay,
  ]);

  /* --- diagnostics (upstream `Vo` polls these once a second) ---------- */
  const getStats = useCallback((): PlayerStats => {
    const video = videoRef.current;
    if (!video) return {};
    let decodeFps = 0;
    const now = performance.now();
    if (typeof video.getVideoPlaybackQuality === 'function') {
      const frames = video.getVideoPlaybackQuality().totalVideoFrames;
      const previous = quality.current;
      if (previous.at > 0 && now > previous.at) {
        decodeFps = ((frames - previous.frames) * 1000) / (now - previous.at);
        quality.current = { frames, at: now, fps: decodeFps };
      } else {
        quality.current = { frames, at: now, fps: previous.fps };
        decodeFps = previous.fps;
      }
    }
    // Bandwidth, jitter and the keyframe interval belong to the MSE engine
    // upstream drives; the native pipeline does not expose them, so the panel
    // shows its em dash instead of an invented number.
    return { videoDecodeFramerate: decodeFps > 0 ? decodeFps : undefined };
  }, []);

  const getMediaInfo = useCallback((): PlayerMediaInfo => {
    const video = videoRef.current;
    const width = video?.videoWidth ?? 0;
    const height = video?.videoHeight ?? 0;
    const subtitleCount = safeSourceSubtitles.length;
    const audioCount = nativeAudio ? audioTracks.length : 1;
    // Upstream's decode headline `re`: codec · bitDepth · w×h · frameRate,
    // joined with ' · ' and with the unknown pieces dropped.
    const videoLabel =
      [
        source.videoCodec ?? (width > 0 ? copy.tracks.unknownCodec : undefined),
        width > 0 && height > 0 ? `${width}×${height}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || undefined;
    const audioLabel = nativeAudio
      ? (audioTracks.find((track) => track.id === selectedAudioId)?.label ?? copy.tracks.audio)
      : (source.audioCodec ?? undefined);

    // Upstream's `streams`: one entry per track the container offered, indexed
    // the way the file orders them (video first, then audio, then subtitles).
    // `ir` prints each row, so the fields we cannot see from a native
    // `<video>` element are simply left undefined and the row stays shorter.
    const streams: PlayerStreamInfo[] = [];
    if (width > 0 && height > 0) {
      streams.push({
        kind: 'video',
        index: 0,
        selected: true,
        codecName: source.videoCodec ?? undefined,
        width,
        height,
        supported: true,
      });
    }
    if (nativeAudio) {
      audioTracks.forEach((track, position) => {
        streams.push({
          kind: 'audio',
          index: position + 1,
          selected: track.id === selectedAudioId,
          codecName: source.audioCodec ?? undefined,
          language: track.hint || undefined,
          supported: true,
        });
      });
    } else {
      streams.push({
        kind: 'audio',
        index: 1,
        selected: true,
        codecName: source.audioCodec ?? undefined,
        supported: true,
      });
    }
    safeSourceSubtitles.forEach((track, index) => {
      streams.push({
        kind: 'subtitle',
        index: index + 2,
        selected: selectedSubtitleId === index,
        codecName: externalSubtitleCodec(track.src),
        language: track.lang || undefined,
        // Sidecar text cues are painted over the picture, never decoded.
        supported: true,
      });
    });

    return {
      format: source.url.split('.').pop()?.split('?')[0]?.toUpperCase() || undefined,
      pipeline: PIPELINE_LABELS.native,
      width,
      height,
      videoTracks: width > 0 ? 1 : 0,
      audioTracks: audioCount,
      subtitleTracks: subtitleCount,
      videoLabel,
      audioLabel,
      subtitleLabel:
        selectedSubtitleId >= 0 ? safeSourceSubtitles[selectedSubtitleId]?.label : undefined,
      hdr: null,
      subtitleRenderer: SUBTITLE_RENDERER_LABELS.dom,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      streams,
    };
  }, [audioTracks, copy.tracks.audio, copy.tracks.unknownCodec, nativeAudio, selectedAudioId, selectedSubtitleId, safeSourceSubtitles, source.url, source.audioCodec, source.videoCodec]);

  /* --- derived render state ------------------------------------------ */
  const cursorNone = phase === 'playing' && !controlsVisible;
  // Upstream multiplies the tier ratio by the picture height libass renders
  // over; before the first frame we fall back to the stage box estimate.
  const cueFontSize = Math.max(
    12,
    Math.round((SUB_RATIO[subtitleSize] ?? SUB_RATIO.medium) * (pictureH || 360))
  );
  const rootStyle: CSSProperties = {
    ...(cursorNone ? { cursor: 'none' } : {}),
    '--player-sub-fs': `${cueFontSize}px`,
    ...(subLift !== null ? { '--player-sub-lift': `${-subLift}px` } : {}),
  } as CSSProperties;

  const onRootClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!playable) return;
    if (locked) return;
    if (pointerKind.current === 'touch') return;
    if ((event.target as HTMLElement).closest('[data-player-controls]')) return;
    togglePlay();
  };

  return (
    <div
      ref={rootRef}
      className={cn(
        pseudoFullscreen ? 'fixed inset-0 z-[80]' : 'relative w-full h-full',
        'player-root bg-scrim select-none'
      )}
      style={rootStyle}
      data-controls-visible={controlsVisible ? '' : undefined}
      onPointerDownCapture={(event) => {
        pointerKind.current = (event.pointerType as 'mouse' | 'touch' | 'pen') || 'mouse';
      }}
      onPointerMoveCapture={(event) => {
        pointerKind.current = (event.pointerType as 'mouse' | 'touch' | 'pen') || 'mouse';
      }}
      onMouseMove={() => {
        if (pointerKind.current !== 'touch') poke();
      }}
      onMouseEnter={() => {
        if (pointerKind.current !== 'touch') poke();
      }}
      onClick={onRootClick}
    >
      <div ref={stageRef} data-player-stage="" className="absolute inset-0 pointer-events-none">
        <video
          ref={videoRef}
          className="h-full w-full object-contain"
          src={source.url}
          poster={source.poster}
          playsInline
          preload="auto"
          crossOrigin="anonymous"
          onLoadedMetadata={onLoadedMetadata}
          onTimeUpdate={onTimeUpdate}
          onProgress={onProgress}
          onPlay={() => {
            setBuffering(false);
            setBufferingSlow(false);
            applyPhase('playing');
          }}
          onPlaying={() => {
            setBuffering(false);
            setBufferingSlow(false);
            setReconnecting(false);
            // A retry chain only resets after playback has genuinely
            // recovered. Metadata can load successfully while `play()` still
            // fails, and resetting there would make the terminal card
            // unreachable.
            attempts.current = 0;
            applyPhase('playing');
            armStall();
            if (!readyFired.current) {
              readyFired.current = true;
              const video = videoRef.current;
              // Upstream's terminal `ready` stage carries the probed detail in
              // parentheses; ours is the resolution the native pipeline decoded.
              pushToast(`${copy.stages.ready}(${video?.videoWidth ?? 0}×${video?.videoHeight ?? 0})`, true);
            }
          }}
          onPause={() => {
            savePosition(true);
            clearStall();
            if (phaseRef.current === 'playing') applyPhase('paused');
          }}
          onWaiting={() => setBuffering(true)}
          onCanPlay={() => {
            setBuffering(false);
            clearStall();
          }}
          onEnded={() => {
            if (exitRequestedRef.current) return;
            removeStore(`${POS_PREFIX}${storageKey}`);
            setBuffering(false);
            clearStall();
            positionRef.current = durationRef.current;
            setPositionMs(durationRef.current);
            applyPhase('ended');
            // Upstream's `finished` marks the title watched server side, which
            // is what drops it from "继续观看" and advances "下一集".
            void sendReport('finished', catalogueMs(), true);
          }}
          onError={onError}
          onVolumeChange={() => {
            const video = videoRef.current;
            if (!video) return;
            volumeRef.current = { volume: video.volume, muted: video.muted };
            setVolume(video.volume);
            setMuted(video.muted);
          }}
        >
          {safeSourceSubtitles.map((track) => (
            <track key={track.src} kind="subtitles" src={track.src} srcLang={track.lang} label={track.label} />
          ))}
        </video>
      </div>

      {/* Self-rendered cue: upstream draws these through jassub into `.ASS-box`. */}
      {activeCue ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[15] flex justify-center px-6 pb-5">
          <div ref={cueRef} data-player-cue="" className="player-cue max-w-[min(92vw,1100px)] text-center">
            {activeCue.split('\n').map((line, index) => (
              <span key={`${line}-${index}`} data-text="" className="block">
                {line}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {isPip ? <PipPlaceholder copy={copy} onReturn={() => void togglePip()} /> : null}

      {isTouch && playable ? (
        <TouchGestures
          locked={locked}
          durationMs={durationMs}
          getPositionMs={() => positionRef.current}
          getVolume={() => (volumeRef.current.muted ? 0 : volumeRef.current.volume)}
          onSeekTo={seekTo}
          onSetVolume={applyVolume}
          onTogglePlay={togglePlay}
          onToggleControls={toggleControls}
          onBoostStart={startBoost}
          onBoostEnd={endBoost}
          onUnlock={unlock}
          copy={copy}
        />
      ) : null}

      {isTouch && controlsVisible && !locked ? (
        <LockButton label={copy.hud.lock} onClick={lock} />
      ) : null}

      <ReconnectingOverlay visible={reconnecting && phase === 'reconnecting'} hint={copy.hud.reconnectingHint} />
      {/* Upstream `(wn||qe)`: the ring shows for wait-buffering or a stall,
          but the "缓冲中…" label only for a stall that is not also a
          seek-to-end buffer. */}
      <BufferingOverlay
        active={(buffering || stalled) && phase !== 'loading'}
        slow={bufferingSlow}
        label={stalled && !bufferingSlow ? copy.hud.buffering : null}
      />
      <PlayPauseFlash flash={flash} onDone={() => setFlash(null)} />
      {showLoading && !reconnecting && phase === 'loading' ? <LoadingScreen phase="hw" copy={copy} /> : null}
      {phase === 'unsupported' && unsupported ? (
        <UnsupportedCard
          streamUrl={source.url}
          kind={unsupported.kind}
          reason={unsupported.reason}
          copy={copy}
          docsHref={source.docsHref}
        />
      ) : null}
      {httpError ? <HttpErrorCard error={httpError} copy={copy} onRetry={retryNow} onExit={requestExit} /> : null}
      {phase === 'network-error' ? (
        <NetworkErrorCard
          reason={networkError ?? copy.errors.interruptedBody}
          copy={copy}
          onRetry={retryNow}
          onExit={requestExit}
        />
      ) : null}

      <LoadingToasts messages={reconnecting ? [] : toasts} />

      {playable ? (
        <TopBar
          title={source.title}
          visible={controlsVisible && !locked}
          exitLabel={copy.exit}
          backLabel={copy.back}
          onRequestExit={requestExit}
        />
      ) : null}

      <NoticeCard kind={null} copy={copy} />

      <StatsPanel
        visible={showStats}
        onClose={() => setShowStats(false)}
        copy={copy}
        getStats={getStats}
        getMediaInfo={getMediaInfo}
      />

      {playable ? (
        <ControlBar
          copy={copy}
          phase={phase}
          isTouch={isTouch}
          positionMs={positionMs}
          durationMs={durationMs}
          bufferedMs={bufferedMs}
          audioTracks={audioTracks}
          subtitleTracks={subtitleTracks}
          selectedAudioId={selectedAudioId}
          selectedSubtitleId={selectedSubtitleId}
          playbackRate={playbackRate}
          volume={volume}
          muted={muted}
          isFullscreen={isFullscreen || pseudoFullscreen}
          isPip={isPip}
          pipSupported={pipSupported}
          showStats={showStats}
          visible={controlsVisible && !locked}
          subtitleDelayMs={subtitleDelayMs}
          subtitleSize={subtitleSize}
          isLive={false}
          onTogglePlay={togglePlay}
          onSeek={seekTo}
          onVolume={applyVolume}
          onToggleMute={toggleMute}
          onPlaybackRate={(rate) => {
            applyRate(rate);
            poke();
          }}
          onSelectAudio={selectAudio}
          onSelectSubtitle={selectSubtitle}
          onToggleFullscreen={toggleFullscreen}
          onSnapshot={snapshot}
          onAdjustSubtitleDelay={adjustSubtitleDelay}
          onResetSubtitleDelay={resetSubtitleDelay}
          onSubtitleSize={applySubtitleSize}
          onToggleStats={() => {
            setShowStats((value) => !value);
            poke();
          }}
          onTogglePip={() => void togglePip()}
          onSkip={(deltaMs) => seekTo(positionRef.current + deltaMs)}
        />
      ) : null}
    </div>
  );
}
