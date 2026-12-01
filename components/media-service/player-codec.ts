/**
 * Codec / pipeline label tables transcribed from upstream's play chunk.
 *
 * Upstream keeps these outside its locale tables on purpose: `$o` is a single
 * Chinese-flavoured map ("EAC3(杜比数字+)") that the diagnostics panel prints
 * no matter which UI language is active, and the pipeline strings are engine
 * identifiers rather than prose. Mirroring that split keeps our labels
 * byte-identical to upstream's without touching the five locale copies.
 */

/** Upstream `$o`: codec tag -> display name. */
export const CODEC_LABELS: Record<string, string> = {
  'ec-3': 'EAC3(杜比数字+)',
  'ac-3': 'AC3(杜比数字)',
  dtsc: 'DTS',
  dtse: 'DTS Express',
  dtsh: 'DTS-HD',
  dtsl: 'DTS-HD 无损',
  mlpa: 'TrueHD',
  mp4a: 'AAC',
  hvc1: 'HEVC',
  hev1: 'HEVC',
  avc1: 'H.264',
  av01: 'AV1',
  vp09: 'VP9',
};

/** Upstream `Ke`: the numeric codec ids libmedia reports. */
export const CODEC_IDS: Record<number, string> = {
  27: 'H.264',
  173: 'HEVC',
  167: 'VP9',
  225: 'AV1',
  12: 'MPEG-4',
  2: 'MPEG-2',
  86018: 'AAC',
  86019: 'AC3',
  86056: 'EAC3',
  86076: 'Opus',
  86028: 'FLAC',
  86017: 'MP3',
  65536: 'PCM',
};

/**
 * Upstream's `v.pipeline` branches. Only the first is reachable for us -- the
 * web player runs the browser's native decode path -- but the table is kept
 * whole so the diagnostics panel can label a route the moment one exists.
 */
export const PIPELINE_LABELS = {
  native: 'mse(原生 video,HDR 直通)',
  wasmSoft: 'wasm(软解,canvas/SDR 输出)',
  wasmFallback: 'wasm(软解回落,canvas/SDR 输出)',
  webcodecs: 'webcodecs(硬解,canvas/SDR 输出)',
  unknown: '—',
} as const;

/** Upstream's `v.subtitleRenderer` branches (`dom` is ours: we paint the cue). */
export const SUBTITLE_RENDERER_LABELS = {
  dom: 'dom',
  domLoading: 'dom(libass 加载中)',
  domFailed: 'dom(libass 起不来)',
  libass: 'libass',
} as const;

/**
 * Upstream `Bo`: colour transfer -> HDR tag. 16 is PQ (HDR10), 18 is HLG.
 */
export function hdrTagFromTransfer(transfer?: number | null): string | null {
  if (transfer === 16) return 'HDR10(PQ)';
  if (transfer === 18) return 'HLG';
  return null;
}

/**
 * Dolby Vision profiles the web player cannot colour-manage. Upstream `Ua`
 * refuses to start playback on these and shows the unsupported card instead of
 * painting a green/purple picture; profiles with an HDR10 base layer (8.x) are
 * playable and only earn the one-shot notice.
 */
export const UNPLAYABLE_DV_PROFILES = new Set([5, 7]);

export type DolbyVisionInput = {
  profile?: unknown;
  video_range?: unknown;
  dolby_vision?: unknown;
  dv_profile?: unknown;
  dv_bl_signal_compatibility_id?: unknown;
  bl_signal_compatibility_id?: unknown;
  dv_el_present_flag?: unknown;
  el_present_flag?: unknown;
};

export type DolbyVisionInfo = {
  detected: boolean;
  playable: boolean;
  label?: string;
  reason?: string;
  profile?: number;
};

function finiteNumber(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** Normalize ffprobe metadata and the compact fields emitted by newer assets. */
export function dolbyVisionMetadata(input: DolbyVisionInput): {
  profile?: number;
  blSignalCompatibilityId?: number;
  elPresent?: boolean;
} | null {
  const nested = objectValue(input.dolby_vision);
  const raw = nested ?? input;
  const profile = finiteNumber(raw.dv_profile ?? raw.profile);
  const blSignalCompatibilityId = finiteNumber(
    raw.dv_bl_signal_compatibility_id ?? raw.bl_signal_compatibility_id
  );
  const elFlag = finiteNumber(raw.dv_el_present_flag ?? raw.el_present_flag);
  const range = String(input.video_range ?? '').toLowerCase();
  const profileText = String(input.profile ?? '').toLowerCase();
  const detectedByLabel = /dolby\s*vision|dovi|(^|\W)dv($|\W)/i.test(`${profileText} ${range}`);
  if (profile == null && !detectedByLabel && !nested) return null;
  return {
    profile,
    blSignalCompatibilityId,
    elPresent: elFlag == null ? undefined : elFlag !== 0,
  };
}

/** Exact upstream compatibility gate for browser Dolby Vision playback. */
export function getDolbyVisionInfo(input?: DolbyVisionInput | null): DolbyVisionInfo {
  if (!input) return { detected: false, playable: true };
  const metadata = dolbyVisionMetadata(input);
  if (!metadata) return { detected: false, playable: true };

  const profile = metadata.profile;
  const suffix = profile === 8 && metadata.blSignalCompatibilityId != null
    ? `.${metadata.blSignalCompatibilityId}`
    : '';
  const label = profile == null ? 'Dolby Vision' : `Dolby Vision Profile ${profile}${suffix}`;
  if (profile == null) return { detected: true, playable: true, label };
  if (profile !== 8) {
    const reason = profile === 5
      ? '在网页端解出来颜色不正确'
      : profile === 4 || profile === 7
        ? '是双层片源,网页端只能解基础层,画面不完整'
        : '尚未在网页端放行';
    return { detected: true, playable: false, label, profile, reason: `${label} ${reason},请用桌面客户端播放` };
  }
  if (metadata.blSignalCompatibilityId !== 1) {
    const reason = metadata.blSignalCompatibilityId == null
      ? '杜比视界基础层兼容性信息缺失,无法确认能否按 HDR10 播放'
      : `${label} 的基础层不是 HDR10,尚未在网页端放行`;
    return { detected: true, playable: false, label, profile, reason };
  }
  if (metadata.elPresent) {
    return {
      detected: true,
      playable: false,
      label,
      profile,
      reason: '该杜比视界片源带增强层,网页端只能解基础层,画面不完整',
    };
  }
  return { detected: true, playable: true, label, profile };
}

export function isUnplayableDolbyVision(profile?: number | DolbyVisionInput | null): boolean {
  if (typeof profile === 'number') return UNPLAYABLE_DV_PROFILES.has(profile);
  return Boolean(profile && !getDolbyVisionInfo(profile).playable);
}

/** Pretty codec name: table hit first, then the raw tag, then the fallback. */
export function codecLabel(tag: string | undefined | null, fallback = '未知编码'): string {
  if (!tag) return fallback;
  const key = tag.toLowerCase();
  return CODEC_LABELS[key] ?? tag;
}

/**
 * Codec tags upstream prints for sidecar subtitle flavours. Our tracks are
 * files on the CDN, so the extension is the only honest source of this.
 */
const EXTERNAL_SUBTITLE_CODECS: Record<string, string> = {
  vtt: 'webvtt',
  ass: 'ass',
  ssa: 'ssa',
  srt: 'srt',
  sup: 'hdmv_pgs_subtitle',
};

export function externalSubtitleCodec(src: string): string | undefined {
  const ext = src.split('.').pop()?.split('?')[0]?.toLowerCase();
  return ext ? EXTERNAL_SUBTITLE_CODECS[ext] : undefined;
}

export type TrackLine = {
  /** `video` / `audio` / `subtitle` ... keyed by the locale's `tracks` labels. */
  kindLabel: string;
  codecName?: string;
  width?: number;
  height?: number;
  channels?: number;
  sampleRate?: number;
  language?: string;
  supported?: boolean;
};

/**
 * Upstream `ir`: `视频 H.264 · 1280×720 · 2 声道 · 48.0kHz · zh` plus the
 * ` · 无法解码` suffix for tracks the browser cannot decode. Zero-valued
 * fields are dropped exactly like upstream's truthiness checks.
 */
export function trackLine(track: TrackLine, undecodableSuffix: string, unknownCodec: string): string {
  const parts: string[] = [];
  if (track.width && track.height) parts.push(`${track.width}×${track.height}`);
  if (track.channels) parts.push(`${track.channels} 声道`);
  if (track.sampleRate) parts.push(`${(track.sampleRate / 1e3).toFixed(1)}kHz`);
  if (track.language) parts.push(track.language);
  const detail = parts.length > 0 ? ` · ${parts.join(' · ')}` : '';
  const tail = track.supported === false ? undecodableSuffix : '';
  return `${track.kindLabel} ${track.codecName ?? unknownCodec}${detail}${tail}`;
}
