'use client';

/**
 * /stream/play entry, transcribed from upstream's `Ml` (assets/play-*.js).
 *
 * Upstream renders two phases: a pre-play screen (`Ki`) over the fan art with
 * the hover-expanding resume/from-start pill, and only after the user commits
 * does it swap in the player and flip the shell to `fixed inset-0 z-[60]`.
 *
 * Upstream decodes a `session` token from the query string and gets the whole
 * playback bundle out of it in one step; our `?media=` (+ `?ep=` for a series)
 * only carries ids, so the same bundle is assembled from the catalogue API and
 * the account's watch state. Everything below the data layer - markup, motion,
 * reporting - is upstream verbatim.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Play, RotateCcw } from 'lucide-react';
import { cn } from '@/lib/cn';
import { MediaAccessGate, useMediaService } from './MediaServiceShell';
import { useLanguage } from '@/context/LanguageContext';
import { playerCopy } from './player-copy';
import { TICKS_PER_MS, reportPlayback } from '@/lib/media-state-client';
import { usePlayStateVersion } from './use-play-state';
import { useCatalogQuery } from './use-catalog-query';
import { useCoarsePointer } from './use-coarse-pointer';
import { safeHref, safeMediaHref } from '@/lib/safe-link';
import { useSpotlight } from './use-spotlight';
import { onGlassMouseMove } from '@/lib/ripple';
import {
  fetchAllEpisodes,
  fetchEpisodeAssets,
  fetchMediaAuto,
  fetchMovieAssets,
} from '@/lib/media/catalog-store';
import { DEMO_ASSET_ID, DEMO_PLAY_PATH, type MediaAssets } from '@/lib/media/assets';
import { resolvePlaybackUrl, resolveSubtitlePlaybackUrl, selectPlayableVideo, versionTags } from '@/lib/media/play-source';
import { formatDuration, formatTicks, mediaHref, mediaImage } from '@/lib/media/format';
import type { MediaEpisode, MediaLibraryItem } from '@/lib/media/types';
import WebPlayer, { type PlayerSource } from './WebPlayer';

/** The assets routes serve this bundle only when no real version is configured. */
const FALLBACK_SUBS = [
  { src: '/assets/demo/bbb-zh.vtt', label: '简体中文', lang: 'zh' },
  { src: '/assets/demo/bbb-en.vtt', label: 'English', lang: 'en' },
];
/** Upstream `Xi`: bits/s -> "2.5 Mbps" (no decimals above 10 Mbps). */
function formatMbps(bitrate: number) {
  if (!bitrate || bitrate <= 0) return '';
  return `${(bitrate / 1e6).toFixed(bitrate >= 1e7 ? 0 : 1)} Mbps`;
}

type PlayTarget = {
  key: string;
  title: string;
  /** Detail-page back link, upstream's `onRequestExit` target. */
  detailHref: string;
  poster: string;
  durationSec: number;
  positionTicks: number;
  /** "电影" / "剧集" eyebrow, from upstream's `item_type`. */
  kind: 'movie' | 'episode';
  /** Upstream's playback-report pair: the catalogue id and its `item_type`. */
  reportId: string;
  reportType: 'movie' | 'episode';
  /** Version the progress belongs to, upstream's `asset_id`. */
  assetId: string | null;
  /** Version display name, upstream's `video.display_name || video.name`. */
  versionName: string;
  tags: string[];
  /** Real native-video source and its technical metadata. */
  playPath: string;
  bitRate: number;
  videoCodec: string;
  audioCodec: string;
  subtitles: { src: string; label: string; lang: string }[];
};

/** Version corner, upstream's `[resolution, video_range, encoding]` triple. */
const DEMO_TAGS = ['720P', 'SDR', 'H264'];

/** Shared by both branches: the movie/series payload as a playable target. */
function titleTarget(item: MediaLibraryItem): PlayTarget {
  return {
    key: item.id,
    title: item.title,
    detailHref: mediaHref(item),
    poster: mediaImage(item.fanart_path || item.poster_path),
    durationSec: item.duration,
    positionTicks: item.user_state.position_ticks,
    kind: 'movie',
    reportId: item.id,
    reportType: 'movie',
    assetId: DEMO_ASSET_ID,
    versionName: `${item.title} · 720P`,
    tags: DEMO_TAGS,
    playPath: DEMO_PLAY_PATH,
    bitRate: 775361,
    videoCodec: 'H264',
    audioCodec: 'AAC',
    subtitles: FALLBACK_SUBS,
  };
}

function codecLabel(value: string) {
  const normalized = value.trim().toLowerCase().replace(/[._-]/g, '');
  if (!normalized) return '';
  const labels: Record<string, string> = {
    // Diagnostics follow the upstream codec labels (H.264), while the
    // pre-play version tag remains the compact `H264` display string.
    h264: 'H.264',
    avc: 'H.264',
    h265: 'HEVC',
    hevc: 'HEVC',
    av1: 'AV1',
    vp9: 'VP9',
    aac: 'AAC',
    ac3: 'AC3',
    eac3: 'EAC3',
    opus: 'OPUS',
    flac: 'FLAC',
    truehd: 'TrueHD',
    dts: 'DTS',
  };
  return labels[normalized] ?? value.trim().toUpperCase();
}

/** Bind the requested (or first web-playable) asset sheet to the catalogue target. */
function withAsset(base: PlayTarget, assets: MediaAssets, requestedAssetId?: string, lineId = ''): PlayTarget {
  const video = selectPlayableVideo(assets, requestedAssetId);
  if (!video) return base;
  const playPath = safeMediaHref(resolvePlaybackUrl(video.play_path, lineId));
  if (!playPath) return base;

  const defaultAudio = video.audio_tracks.find((track) => track.is_default) ?? video.audio_tracks[0];
  const tags = versionTags(video).map((tag) =>
    tag.toLowerCase() === video.encoding.toLowerCase() ? codecLabel(tag) : tag
  );

  return {
    ...base,
    assetId: video.asset_id,
    versionName: video.display_name || video.name || base.versionName,
    tags,
    playPath,
    bitRate: video.bit_rate || video.video_bit_rate,
    videoCodec: codecLabel(video.encoding) || base.videoCodec,
    audioCodec: codecLabel(defaultAudio?.codec_name ?? '') || base.audioCodec,
    subtitles: assets.subtitles.flatMap((subtitle) => {
      const src = safeMediaHref(resolveSubtitlePlaybackUrl(subtitle.url, lineId));
      return src
        ? [{ src, label: subtitle.name || subtitle.language.toUpperCase(), lang: subtitle.language }]
        : [];
    }),
    durationSec: video.duration > 0 ? video.duration : base.durationSec,
  };
}

/**
 * Assembles upstream's session bundle: the title, and for a series the episode
 * to play.
 *
 * Episode choice is upstream's own order - the requested `ep`, else the first
 * unwatched one, else episode one - and a series with no episodes at all falls
 * back to playing the title itself rather than dead-ending on the invalid card.
 *
 * `?media=` carries no type (upstream's token did), so `fetchMediaAuto` tries
 * both routes; a miss resolves to `null`, which is what renders the card.
 */
async function resolveTarget(
  mediaId: string | undefined,
  episodeId: string | undefined,
  assetId?: string,
  lineId = '',
): Promise<PlayTarget | null> {
  if (!mediaId) return null;
  const item = await fetchMediaAuto(mediaId).catch(() => null);
  if (!item) return null;
  const base = titleTarget(item);
  if (item.type !== 'tv') {
    const assets = await fetchMovieAssets(item.id).catch(() => null);
    return assets ? withAsset(base, assets, assetId, lineId) : base;
  }

  const episodes = await fetchAllEpisodes(item.id).catch(() => [] as MediaEpisode[]);
  const picked =
    (episodeId ? episodes.find((entry) => entry.id === episodeId) : undefined) ??
    episodes.find((entry) => !entry.user_state.played) ??
    episodes[0];
  if (!picked) return base;

  const episodeTarget: PlayTarget = {
    ...base,
    key: picked.id,
    title: `${item.title} ${picked.season_number}x${String(picked.episode_number).padStart(2, '0')} ${picked.title}`,
    poster: mediaImage(picked.thumb_path) || base.poster,
    durationSec: picked.duration,
    positionTicks: picked.user_state.position_ticks,
    kind: 'episode',
    reportId: picked.id,
    reportType: 'episode',
    versionName: `${picked.title} · 720P`,
  };
  const assets = await fetchEpisodeAssets(picked.id).catch(() => null);
  return assets ? withAsset(episodeTarget, assets, assetId, lineId) : episodeTarget;
}

export default function StreamPlay({
  mediaId,
  episodeId,
  assetId,
  lineId,
}: {
  mediaId?: string;
  episodeId?: string;
  assetId?: string;
  lineId?: string;
}) {
  const router = useRouter();
  const { config, hasAccess, loading, lines, user } = useMediaService();
  const { locale } = useLanguage();
  const hud = playerCopy[locale].hud;
  const copy = hud.preplay;

  // Same fallback chain as the header: configured docs site, then help, then
  // our own in-app docs page. The player's unsupported card links here.
  const docsHref = safeHref(config.site_docs_url || config.site_help_url) || '/docs';

  const [started, setStarted] = useState(false);
  /** Upstream's `m`: "从头播放" drops the saved position for this session. */
  const [fromStart, setFromStart] = useState(false);

  // The watch-state mirror arrives after hydration (and changes on every
  // favourite/played toggle), so the resume position below has to be recomputed
  // when it does, exactly like upstream refetching the title after a mutation.
  const playStateVersion = usePlayStateVersion();

  // Upstream decodes a `session` token from the query string; we resolve the
  // same bundle out of the catalogue instead (see `resolveTarget`). The server
  // resolves the selected line id, so no destination is needed in the client.
  const targetQuery = useCatalogQuery(() => resolveTarget(mediaId, episodeId, assetId, lineId), {
    enabled: Boolean(mediaId),
    deps: [mediaId, episodeId, assetId, lineId, playStateVersion],
  });
  const target = targetQuery.data ?? null;

  const source = useMemo<PlayerSource | null>(() => {
    if (!target) return null;
    return {
      url: target.playPath,
      title: target.title,
      subtitleLine: formatDuration(target.durationSec),
      poster: target.poster,
      subtitles: target.subtitles,
      resumeAt: target.positionTicks > 0 ? Math.floor(target.positionTicks / 1e4 / 1000) : undefined,
      detailHref: target.detailHref,
      // The demo asset is folded back onto the catalogue timeline by WebPlayer;
      // configured assets use their own duration from the asset sheet.
      durationSec: target.durationSec,
      videoCodec: target.videoCodec,
      audioCodec: target.audioCodec,
      docsHref,
    };
  }, [target, docsHref]);

  const exit = useCallback(() => {
    // Upstream pops history (`navigate(-1)`); fall back to the detail page.
    if (window.history.length > 1) router.back();
    else if (target) router.push(target.detailHref);
  }, [router, target]);

  /**
   * Upstream's playback reporting. The player hands over a media-timeline
   * position; here it becomes the catalogue pair (`item_type` + `item_id`) and
   * Emby ticks, which is what `/api/stream/playback/*` expects.
   *
   * Reports are mirrored optimistically by the client store, so the "继续观看"
   * row behind the player moves without waiting on the round trip.
   */
  const report = useCallback(
    (kind: 'progress' | 'stopped' | 'finished', positionMs: number, keepalive?: boolean, reportSeq?: string) => {
      if (!target) return;
      return reportPlayback(
        kind,
        {
          item_type: target.reportType,
          item_id: target.reportId,
          asset_id: target.assetId,
          position_ticks: Math.round(positionMs * TICKS_PER_MS),
          report_seq: reportSeq,
        },
        { keepalive, accountId: user?.id ?? null }
      );
    },
    [target, user?.id]
  );

  if (loading) return null;
  if (!hasAccess) return <MediaAccessGate />;

  // The bundle is two round trips wide (title, then its episodes), so a cold
  // load shows the fan-art-shaped placeholder rather than the invalid card.
  if (!target || !source) {
    if (targetQuery.pending) return <PreplaySkeleton />;
    // Upstream's session-invalid card, shown when the token no longer resolves.
    return (
      <div className="flex min-h-[calc(100vh-var(--header-h))] flex-col items-center justify-center gap-4 px-6 pt-[var(--header-h)] text-center">
        <div className="text-lg font-semibold text-content">{hud.sessionInvalid.title}</div>
        <p className="text-sm text-content-muted">{hud.sessionInvalid.body}</p>
        <Link href="/stream" className="btn-glass px-5 py-2.5 text-sm">
          {hud.sessionInvalid.home}
        </Link>
      </div>
    );
  }

  return (
    <div
      className={started ? 'fixed inset-0 z-[60] bg-scrim' : 'bg-scrim'}
      style={started ? undefined : { height: '100dvh' }}
    >
      <div className="relative h-full w-full">
        {started ? (
          <WebPlayer
            key={`${user?.id ?? 'anonymous'}:${target.key}`}
            source={source}
            storageKey={`${user?.id ?? 'anonymous'}:${target.key}`}
            // Upstream `Ml`: `position_ticks / 1e4` ms, dropped when the user
            // explicitly picked "从头播放".
            resumeMs={
              fromStart
                ? 0
                : target.positionTicks > 0
                  ? Math.floor(target.positionTicks / 1e4)
                  : 0
            }
            onExit={exit}
            onReport={report}
          />
        ) : (
          <PreplayScreen
            target={target}
            copy={copy}
            onPlay={() => setStarted(true)}
            onPlayFromStart={() => {
              setFromStart(true);
              setStarted(true);
            }}
            onBack={exit}
          />
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Pre-play screen (upstream `Ki`)                                     */
/* ------------------------------------------------------------------ */

type PreplayCopy = {
  back: string;
  start: string;
  resume: string;
  fromStart: string;
  resumeFrom: (time: string) => string;
  movie: string;
  episode: string;
};

function PreplayScreen({
  target,
  copy,
  onPlay,
  onPlayFromStart,
  onBack,
}: {
  target: PlayTarget;
  copy: PreplayCopy;
  onPlay: () => void;
  onPlayFromStart: () => void;
  onBack: () => void;
}) {
  const durationLabel = formatDuration(target.durationSec);
  const resumeLabel = target.positionTicks > 0 ? formatTicks(target.positionTicks) : null;
  /** Upstream's `d`: which half of the split pill the pointer is over. */
  const [hovered, setHovered] = useState<'resume' | 'start' | null>(null);
  const isTouch = useCoarsePointer();
  const { setOverlay, onMouseMove: onSpotlightMove, onMouseLeave: onSpotlightLeave } = useSpotlight(0.18);

  return (
    <div className="absolute inset-0 bg-canvas">
      {target.poster ? (
        <img
          src={target.poster}
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-55"
          onError={(event) => {
            event.currentTarget.style.display = 'none';
          }}
        />
      ) : null}
      <div className="lib-preplay-floor absolute inset-0" />
      <div className="lib-preplay-ceiling pointer-events-none absolute inset-x-0 top-0 h-32" />

      {/* Back: touch builds get a plain pill, desktop gets the hover-widening one. */}
      {isTouch ? (
        <button
          type="button"
          onClick={onBack}
          className="absolute left-[max(1.25rem,env(safe-area-inset-left))] z-10 flex h-11 items-center gap-2 rounded-full border border-wash/15 bg-wash/[0.07] px-4 text-caption font-medium text-content backdrop-blur-md transition-transform active:scale-95"
          style={{ top: 'calc(var(--header-h) + 1rem)' }}
        >
          <BackIcon className="h-4 w-4" />
          {copy.back}
        </button>
      ) : (
        <BackExpandButton label={copy.back} onClick={onBack} />
      )}

      {/* Centre: the resume / from-start split pill, or a solo play button. */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        {isTouch ? (
          <div className="pointer-events-auto flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={onPlay}
              data-preplay-action="resume"
              className="flex h-14 items-center gap-2.5 rounded-full border border-brand-strong/35 bg-brand-deep/[0.12] px-8 text-control font-medium text-content-strong shadow-[0_16px_40px_-16px_rgba(0,0,0,0.8)] backdrop-blur-md transition-transform active:scale-95"
            >
              <Play className="h-[18px] w-[18px] fill-current" />
              {resumeLabel ? copy.resume : copy.start}
            </button>
            {resumeLabel ? (
              <button
                type="button"
                onClick={onPlayFromStart}
                data-preplay-action="start"
                className="flex h-11 items-center gap-2 rounded-full border border-wash/15 bg-wash/[0.07] px-5 text-body font-medium text-content-secondary backdrop-blur-md transition-transform active:scale-95"
              >
                <RotateCcw className="h-[14px] w-[14px]" />
                {copy.fromStart}
              </button>
            ) : null}
          </div>
        ) : resumeLabel ? (
          <div
            className={cn(
              'pointer-events-auto relative inline-flex items-center overflow-hidden rounded-full',
              'border backdrop-blur-md shadow-[0_16px_40px_-16px_rgba(0,0,0,0.8)]',
              'transition-colors duration-layout cursor-pointer',
              hovered === 'resume'
                ? 'border-brand-strong/35 bg-brand-deep/[0.12]'
                : hovered === 'start'
                  ? 'border-wash/25 bg-wash/[0.10]'
                  : 'border-wash/15 bg-wash/[0.07]'
            )}
            onMouseLeave={() => {
              setHovered(null);
              onSpotlightLeave();
            }}
            onMouseMove={onSpotlightMove}
          >
            <div
              ref={setOverlay}
              className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-layout"
            />
            <button
              type="button"
              onMouseEnter={() => setHovered('resume')}
              onClick={onPlay}
              data-preplay-action="resume"
              onMouseMove={onGlassMouseMove}
              className={cn(
                'flex items-center justify-center h-14 overflow-hidden cursor-pointer',
                'transition-all duration-layout ease-standard',
                hovered === 'resume' ? 'text-content-strong' : 'text-content-secondary'
              )}
              style={{ width: hovered === 'resume' ? '10.5rem' : hovered === 'start' ? '0' : '3.5rem' }}
            >
              <div
                className={cn(
                  'flex items-center gap-2.5 shrink-0 transition-[padding] duration-layout',
                  hovered === 'resume' ? 'pl-5 pr-3' : ''
                )}
              >
                <Play className="h-[18px] w-[18px] fill-current shrink-0" />
                <span
                  className={cn(
                    'whitespace-nowrap text-control font-medium overflow-hidden transition-all duration-base',
                    hovered === 'resume' ? 'opacity-100 max-w-[8rem]' : 'opacity-0 max-w-0'
                  )}
                >
                  {copy.resume}
                </span>
              </div>
            </button>
            <div
              className={cn(
                'h-4 bg-wash/20 shrink-0 transition-all duration-base',
                hovered ? 'w-0 opacity-0' : 'w-px opacity-100'
              )}
            />
            <button
              type="button"
              onMouseEnter={() => setHovered('start')}
              onClick={onPlayFromStart}
              data-preplay-action="start"
              className={cn(
                'flex flex-row-reverse items-center justify-center h-14 overflow-hidden cursor-pointer',
                'transition-all duration-layout ease-standard',
                hovered === 'start'
                  ? 'text-content-strong'
                  : hovered === 'resume'
                    ? 'opacity-0'
                    : 'text-content-muted opacity-50'
              )}
              style={{ width: hovered === 'start' ? '10.5rem' : hovered === 'resume' ? '0' : '3.5rem' }}
            >
              <div
                className={cn(
                  'flex flex-row-reverse items-center gap-2.5 shrink-0 transition-[padding] duration-layout',
                  hovered === 'start' ? 'pr-5 pl-3' : ''
                )}
              >
                <RotateCcw className="h-[15px] w-[15px] shrink-0" />
                <span
                  className={cn(
                    'whitespace-nowrap text-control font-medium overflow-hidden transition-all duration-base',
                    hovered === 'start' ? 'opacity-100 max-w-[8rem]' : 'opacity-0 max-w-0'
                  )}
                >
                  {copy.fromStart}
                </span>
              </div>
            </button>
          </div>
        ) : (
          <SoloPlayButton label={copy.start} onClick={onPlay} />
        )}
      </div>

      {/* Bottom: title block left, version + tags right. */}
      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between px-7 pb-7 select-none">
        <div className="pointer-events-none min-w-0 pr-6">
          <div className="mb-1.5 text-label font-bold uppercase tracking-[.2em] text-content-muted">
            {target.kind === 'episode' ? copy.episode : copy.movie}
            {durationLabel ? (
              <>
                <span className="mx-1.5 font-normal normal-case tracking-normal">·</span>
                <span className="font-normal normal-case tracking-normal">{durationLabel}</span>
              </>
            ) : null}
            {resumeLabel ? (
              <>
                <span className="mx-1.5 font-normal normal-case tracking-normal">·</span>
                <span className="font-normal normal-case tracking-normal text-brand/90">
                  {copy.resumeFrom(resumeLabel)}
                </span>
              </>
            ) : null}
          </div>
          <h1 className="lib-preplay-title text-title font-bold leading-tight tracking-tight text-content-strong">
            {target.title}
          </h1>
        </div>
        {target.tags.length > 0 || target.versionName ? (
          <div className="pointer-events-none shrink-0 flex flex-col items-end gap-1.5">
            <div className="lib-preplay-version text-caption font-semibold text-content">
              {target.versionName}
            </div>
            <div className="flex flex-wrap justify-end items-center gap-1.5">
              {target.tags.map((tag) => (
                <span
                  key={tag}
                  className="lib-preplay-chip rounded-tight border px-1.5 py-[2px] text-label font-bold uppercase leading-none tracking-[.1em] text-content backdrop-blur-sm"
                >
                  {tag}
                </span>
              ))}
              {formatMbps(target.bitRate) ? (
                <span className="text-meta tabular-nums text-content-muted">
                  {formatMbps(target.bitRate)}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Cold-load placeholder: the pre-play screen's silhouette (fan art, back
 * button, centred pill, corner block) so nothing jumps when the data lands.
 */
function PreplaySkeleton() {
  return (
    <div className="absolute inset-0 bg-canvas" style={{ height: '100dvh' }}>
      <div className="lib-skeleton absolute inset-0 opacity-60 animate-pulse" />
      <div className="lib-preplay-floor absolute inset-0" />
      <div className="lib-skeleton absolute left-5 h-10 w-10 animate-pulse rounded-full" style={{ top: 'calc(var(--header-h) + 1rem)' }} />
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="lib-skeleton h-14 w-14 animate-pulse rounded-full" />
      </div>
      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between px-7 pb-7">
        <div className="min-w-0 pr-6">
          <div className="lib-skeleton mb-2 h-3 w-40 animate-pulse rounded" />
          <div className="lib-skeleton h-8 w-64 max-w-full animate-pulse rounded" />
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <div className="lib-skeleton h-3 w-24 animate-pulse rounded" />
          <div className="lib-skeleton h-4 w-32 animate-pulse rounded" />
        </div>
      </div>
    </div>
  );
}

/** Upstream `tn`: the back chevron. */
function BackIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="m12 19-7-7 7-7" />
      <path d="M19 12H5" />
    </svg>
  );
}

/** Desktop back button: a circle that widens into a labelled pill on hover. */
function BackExpandButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group/back absolute left-5 flex items-center justify-center overflow-hidden rounded-full',
        'h-10 w-10 hover:w-28 cursor-pointer border border-wash/15 bg-wash/[0.07] backdrop-blur-md',
        'text-content-secondary hover:text-content-strong',
        'transition-[width,color] duration-layout ease-standard'
      )}
      style={{ top: 'calc(var(--header-h) + 1rem)' }}
    >
      <div className="relative flex items-center shrink-0 gap-0 group-hover/back:gap-2 group-hover/back:pl-3 group-hover/back:pr-4 transition-all duration-layout">
        <BackIcon className="h-4 w-4 shrink-0" />
        <span className="whitespace-nowrap text-caption font-medium max-w-0 opacity-0 overflow-hidden group-hover/back:max-w-[5rem] group-hover/back:opacity-100 transition-all duration-base">
          {label}
        </span>
      </div>
    </button>
  );
}

/** No saved position: one spotlight button that widens on hover. */
function SoloPlayButton({ label, onClick }: { label: string; onClick: () => void }) {
  const { setOverlay, onMouseMove: onSpotlightMove, onMouseLeave: onSpotlightLeave } = useSpotlight(0.22, '70%');
  return (
    <button
      type="button"
      onClick={onClick}
      data-preplay-action="start"
      onMouseMove={(event) => {
        onSpotlightMove(event);
        onGlassMouseMove(event);
      }}
      onMouseLeave={onSpotlightLeave}
      className={cn(
        'pointer-events-auto group/solo relative flex items-center justify-center overflow-hidden rounded-full h-14',
        'border border-brand-strong/35 bg-brand-deep/[0.12] backdrop-blur-md text-content-strong',
        'shadow-[0_16px_40px_-16px_rgba(0,0,0,0.8)]',
        'w-14 hover:w-44 transition-[width] duration-layout ease-standard',
        'cursor-pointer'
      )}
    >
      <div
        ref={setOverlay}
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-layout"
      />
      <div className="relative flex items-center shrink-0 gap-0 group-hover/solo:gap-2.5 group-hover/solo:pl-5 group-hover/solo:pr-4 transition-all duration-layout">
        <Play className="h-[18px] w-[18px] fill-current shrink-0" />
        <span className="whitespace-nowrap text-control font-medium max-w-0 opacity-0 overflow-hidden group-hover/solo:max-w-[8rem] group-hover/solo:opacity-100 transition-all duration-base">
          {label}
        </span>
      </div>
    </button>
  );
}
