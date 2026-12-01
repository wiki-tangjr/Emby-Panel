/** Server-only database and capability projection for media assets. */
import 'server-only';

import type { Prisma } from '@prisma/client';

import { prisma } from '@/lib/prisma';
import { createPlaybackProxyUrl } from '@/lib/media/playback-proxy';
import { isValidServerMediaTarget } from '@/lib/media/line-config';
import { whiteLabelText } from '@/lib/white-label-text';
import type { MediaAssets, MediaAudioTrack, MediaSubtitleAsset, MediaVideoAsset } from '@/lib/media/assets';

type AssetRow = Prisma.MediaAssetGetPayload<{ include: { subtitles: true } }>;

/** A malformed JSON column must not take the whole assets endpoint down. */
function parseTracks(raw: string): MediaAudioTrack[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((track): track is Record<string, unknown> => Boolean(track && typeof track === 'object'))
      .map((track) => ({
        index: Number.isFinite(Number(track.index)) ? Number(track.index) : 0,
        codec_name: String(track.codec_name ?? ''),
        channels: Number.isFinite(Number(track.channels)) ? Number(track.channels) : 0,
        channel_layout: String(track.channel_layout ?? ''),
        sample_rate: String(track.sample_rate ?? ''),
        is_default: Boolean(track.is_default),
      }));
  } catch {
    return [];
  }
}

function toVideoAsset(row: AssetRow, userId: number): MediaVideoAsset {
  return {
    asset_id: row.id,
    media_id: row.itemId ?? row.episodeId ?? '',
    name: row.name,
    display_name: row.displayName,
    container: row.container,
    duration: row.duration,
    file_size: row.fileSize,
    bit_rate: row.bitRate,
    width: row.width,
    height: row.height,
    resolution: row.resolution,
    encoding: row.encoding,
    profile: row.profile,
    video_bit_rate: row.videoBitRate,
    pix_fmt: row.pixFmt,
    frame_rate: row.frameRate,
    color_space: row.colorSpace,
    color_transfer: row.colorTransfer,
    color_primaries: row.colorPrimaries,
    bit_depth: row.bitDepth,
    video_range: row.videoRange,
    audio_tracks: parseTracks(row.audioTracks),
    subtitle_tracks: parseTracks(row.subtitleTracks),
    // Provider URLs and download paths are server-side capabilities. A member
    // receives only an opaque same-origin proxy URL bound to their session.
    play_path: createPlaybackProxyUrl({ assetId: row.id, userId, kind: 'video' }),
    download_path: createPlaybackProxyUrl({ assetId: row.id, userId, kind: 'download' }),
  };
}

/**
 * Enabled versions for one owner, in console order. Returns `null` when the
 * owner has no real rows, which is the caller's signal to use `demoAssets()`.
 */
export async function readMediaAssets(owner: {
  itemId?: string | null;
  episodeId?: string | null;
  userId: number;
}): Promise<MediaAssets | null> {
  if (!owner.itemId && !owner.episodeId) return null;
  const rows = await prisma.mediaAsset.findMany({
    where: {
      enabled: true,
      ...(owner.itemId ? { itemId: owner.itemId } : { episodeId: owner.episodeId }),
    },
    include: { subtitles: { orderBy: [{ ord: 'asc' }, { createdAt: 'asc' }] } },
    orderBy: [{ ord: 'asc' }, { createdAt: 'asc' }],
  });
  if (!rows.length) return null;

  const seen = new Set<string>();
  const subtitles: MediaSubtitleAsset[] = [];
  for (const row of rows) {
    for (const subtitle of row.subtitles) {
      // A proxy hides the source URL from the browser. Validate it at the
      // server-side fetch boundary rather than with the browser URL policy,
      // because a legitimate provider URL may be an upstream/operator host.
      if (!isValidServerMediaTarget(subtitle.url)) continue;
      const key = `${subtitle.url}\u0000${subtitle.language}\u0000${subtitle.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      subtitles.push({
        url: createPlaybackProxyUrl({
          assetId: row.id,
          userId: owner.userId,
          kind: 'subtitle',
          subtitleId: subtitle.id,
        }),
        language: subtitle.language,
        // Provider-supplied names can identify the upstream even when the URL
        // has been hidden behind a signed local capability.
        name: /^https?:\/\//i.test(subtitle.url)
          ? (/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8}){0,2}$/i.test(subtitle.language) ? subtitle.language.toUpperCase() : '字幕')
          : (whiteLabelText(subtitle.name) || '字幕'),
        format: subtitle.format,
      });
    }
  }

  return { videos: rows.map((row) => toVideoAsset(row, owner.userId)), subtitles };
}
