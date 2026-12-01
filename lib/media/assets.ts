/**
 * Playback asset payloads - `/api/v1/stream/movies/:id/assets` and
 * `/api/v1/stream/episodes/:id/assets`.
 *
 * Upstream answers these with every version of a title, each carrying the full
 * ffprobe-shaped technical sheet (container, bit depth, colour metadata, audio
 * and subtitle tracks, play/download paths). Real versions live in
 * `MediaAsset` / `MediaSubtitle` and are managed from the admin console.
 *
 * The bundled Big Buck Bunny clip remains a deliberate preview fallback for
 * catalogue rows that have not received a real file yet. It is only used when
 * the database has zero enabled assets for that title/episode; it can never
 * shadow a configured version.
 */

/** Reported as `asset_id` in every playback report (matches `StreamPlay`). */
export const DEMO_ASSET_ID = 'demo-bbb-720';

/** The only stream the demo library serves. */
export const DEMO_PLAY_PATH = '/assets/demo/bbb-720-10s.mp4';

/** Byte-exact size of the bundled clip, so the info sheet is not lying. */
const DEMO_FILE_SIZE = 969201;
/** ~10 s clip: 969201 * 8 / 10. */
const DEMO_BIT_RATE = 775361;

/** Upstream's audio track shape, taken verbatim from a live `assets` response. */
export type MediaAudioTrack = {
  index: number;
  codec_name: string;
  channels: number;
  channel_layout: string;
  sample_rate: string;
  is_default: boolean;
};

/** External subtitle file the player can load beside the video. */
export type MediaSubtitleAsset = {
  url: string;
  language: string;
  name: string;
  format: string;
};

export type MediaVideoAsset = {
  asset_id: string;
  media_id: string;
  name: string;
  display_name: string;
  container: string;
  duration: number;
  file_size: number;
  bit_rate: number;
  width: number;
  height: number;
  resolution: string;
  encoding: string;
  profile: string;
  video_bit_rate: number;
  pix_fmt: string;
  frame_rate: string;
  color_space: string;
  color_transfer: string;
  color_primaries: string;
  bit_depth: number;
  video_range: string;
  /** Optional ffprobe fields used by the browser Dolby Vision gate. */
  dolby_vision?: Record<string, unknown> | null;
  dv_profile?: number | string | null;
  dv_bl_signal_compatibility_id?: number | string | null;
  bl_signal_compatibility_id?: number | string | null;
  dv_el_present_flag?: number | string | null;
  el_present_flag?: number | string | null;
  audio_tracks: MediaAudioTrack[];
  subtitle_tracks: MediaAudioTrack[];
  play_path: string;
  download_path: string;
};

export type MediaAssets = {
  videos: MediaVideoAsset[];
  subtitles: MediaSubtitleAsset[];
};

/** The two demo caption tracks, in the order the player lists them. */
const DEMO_SUBTITLES: MediaSubtitleAsset[] = [
  { url: '/assets/demo/bbb-zh.vtt', language: 'zh', name: '简体中文', format: 'vtt' },
  { url: '/assets/demo/bbb-en.vtt', language: 'en', name: 'English', format: 'vtt' },
];

/**
 * One DEMO version for a title or episode.
 *
 * `durationSec` is the *catalogue* duration, not the clip length: the player
 * folds a longer catalogue position back onto the short demo timeline, and the
 * info sheet should show the runtime the poster promised.
 */
export function demoAssets(mediaId: string, name: string, durationSec: number): MediaAssets {
  const video: MediaVideoAsset = {
    asset_id: DEMO_ASSET_ID,
    media_id: mediaId,
    name,
    display_name: '720p SDR H264',
    container: 'mp4',
    duration: Math.max(0, Math.round(durationSec || 0)),
    file_size: DEMO_FILE_SIZE,
    bit_rate: DEMO_BIT_RATE,
    width: 1280,
    height: 720,
    resolution: '720p',
    encoding: 'h264',
    profile: 'High',
    video_bit_rate: DEMO_BIT_RATE,
    pix_fmt: 'yuv420p',
    frame_rate: '25/1',
    color_space: 'bt709',
    color_transfer: 'bt709',
    color_primaries: 'bt709',
    bit_depth: 8,
    video_range: 'SDR',
    audio_tracks: [
      {
        index: 1,
        codec_name: 'aac',
        channels: 2,
        channel_layout: 'stereo',
        sample_rate: '44100',
        is_default: true,
      },
    ],
    subtitle_tracks: [],
    play_path: DEMO_PLAY_PATH,
    download_path: DEMO_PLAY_PATH,
  };
  return { videos: [video], subtitles: DEMO_SUBTITLES };
}

/** Upstream's file-name convention: `{title} ({year}) - {resolution} - WEB-DL.{ext}`. */
export function demoAssetName(title: string, year?: number | null) {
  const stamp = year && year > 0 ? ` (${year})` : '';
  return `${title}${stamp} - 720p - WEB-DL.mp4`;
}
