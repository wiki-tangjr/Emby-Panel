import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Prisma, PrismaClient } from '@prisma/client';

import { withWriteRetry } from '@/lib/db-transaction';
import { assertPublicMediaUrl, PublicMediaUrlError } from '@/lib/public-media-url';

/**
 * Local catalog import boundary. The app never calls an upstream API here:
 * callers provide a JSON export from a filesystem, Emby, or Jellyfin.
 */
export type MediaIngestProvider = 'filesystem' | 'emby' | 'jellyfin' | 'snapshot';
export type MediaIngestOwnerType = 'movie' | 'episode';

export type IngestAsset = {
  remoteId?: string;
  name: string;
  displayName?: string;
  container?: string;
  duration?: number;
  fileSize?: number;
  bitRate?: number;
  width?: number;
  height?: number;
  resolution?: string;
  encoding?: string;
  profile?: string;
  videoBitRate?: number;
  pixFmt?: string;
  frameRate?: string;
  colorSpace?: string;
  colorTransfer?: string;
  colorPrimaries?: string;
  bitDepth?: number;
  videoRange?: string;
  audioTracks?: unknown[];
  subtitleTracks?: unknown[];
  playPath: string;
  downloadPath?: string;
  enabled?: boolean;
  ord?: number;
  subtitles?: Array<{ url: string; language: string; name: string; format?: string; ord?: number }>;
};

export type IngestItem = {
  remoteId: string;
  /** Optional local catalogue ID to update an existing seeded row. */
  localId?: string;
  type: 'movie' | 'tv';
  title: string;
  originTitle?: string;
  description?: string;
  releaseDate?: string;
  releaseYear?: number;
  rating?: number;
  posterPath?: string;
  fanartPath?: string;
  duration?: number;
  genres?: Array<{ id?: string; name: string; slug?: string }>;
  hot?: number;
  tagline?: string | null;
  totalSeasons?: number | null;
  assets?: IngestAsset[];
};

export type IngestEpisode = {
  remoteId: string;
  localId?: string;
  parentRemoteId: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  description?: string;
  duration?: number;
  thumbPath?: string;
  airDate?: string;
  assets?: IngestAsset[];
};

export type MediaIngestSnapshot = {
  items: IngestItem[];
  episodes?: IngestEpisode[];
};

export type MediaIngestRequest = {
  provider: MediaIngestProvider;
  sourceKey: string;
  payload?: unknown;
  filePath?: string;
  reconcileAssets?: boolean;
};

export type IngestRelease = {
  releaseKey: string;
  remoteType: 'movie' | 'tv' | 'episode';
  remoteId: string;
  localId: string;
  parentLocalId?: string;
  title: string;
  seriesTitle?: string;
  releaseDate?: string;
  releaseYear?: number;
  description?: string;
  rating?: number;
  posterPath?: string;
  fanartPath?: string;
  seasonNumber?: number;
  episodeNumber?: number;
};

export type MediaIngestResult = {
  sourceKey: string;
  provider: MediaIngestProvider;
  items: number;
  episodes: number;
  assets: number;
  removedAssets: number;
  skippedAssets: number;
  /** Only rows whose source binding did not exist before this import. */
  newReleases: IngestRelease[];
};

/** Pure adapter entry point used by import tooling and deterministic tests. */
export function normalizeMediaFeed(value: unknown, provider: MediaIngestProvider): MediaIngestSnapshot {
  return normalizeSnapshot(value, provider);
}

class IngestInputError extends Error {}

function text(value: unknown, fallback = '', max = 1000) {
  const normalized = String(value ?? fallback).trim();
  if (normalized.length > max) throw new IngestInputError(`字段长度超过 ${max}`);
  return normalized;
}

function integer(value: unknown, fallback = 0, max = 100000000) {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) return fallback;
  return Math.round(parsed);
}

function seconds(value: unknown, ticks: unknown) {
  if (value !== undefined && value !== null && value !== '') return integer(value);
  if (ticks !== undefined && ticks !== null && ticks !== '') return integer(Number(ticks) / 10_000_000);
  return 0;
}

function sourceId(sourceKey: string, type: string, remoteId: string) {
  return `ing-${type}-${createHash('sha256').update(`${sourceKey}\0${type}\0${remoteId}`).digest('hex').slice(0, 28)}`;
}

function bindingId(sourceKey: string, type: string, remoteId: string) {
  return `bind-${createHash('sha256').update(`${sourceKey}\0${type}\0${remoteId}`).digest('hex').slice(0, 38)}`;
}

function normalizePath(value: unknown, label: string, optional = false) {
  const raw = text(value);
  if (!raw && optional) return '';
  if (!raw) throw new IngestInputError(`${label}不能为空`);
  try {
    return assertPublicMediaUrl(raw, label);
  } catch (error) {
    if (error instanceof PublicMediaUrlError) throw new IngestInputError(error.message);
    throw error;
  }
}

function tracks(value: unknown) {
  return arrayValue(value).slice(0, 64);
}

function arrayValue(value: unknown): unknown[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new IngestInputError('数组字段格式无效');
  return value;
}

function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new IngestInputError('媒体库行必须是对象');
  return value as Record<string, unknown>;
}

function uniqueKeys(values: string[], label: string) {
  if (new Set(values).size !== values.length) throw new IngestInputError(`${label}存在重复 ID`);
}

function normalizeAsset(raw: unknown, index: number): IngestAsset {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new IngestInputError(`第 ${index + 1} 个播放版本无效`);
  const row = objectValue(raw);
  const streams = arrayValue(row.MediaStreams).map(objectValue);
  const video = streams.find((stream) => stream.Type === 'Video') || {};
  return {
    remoteId: text(row.remoteId ?? row.Id ?? row.id, '', 240) || undefined,
    name: text(row.name ?? row.Name ?? (typeof row.Path === 'string' ? path.basename(row.Path) : ''), '', 300) || `imported-${index + 1}`,
    displayName: text(row.displayName ?? row.DisplayName ?? row.Name, '', 160) || undefined,
    container: text(row.container ?? row.Container, 'mp4', 30).toLowerCase(),
    duration: seconds(row.duration, row.RunTimeTicks),
    fileSize: integer(row.fileSize ?? row.Size, 0, Number.MAX_SAFE_INTEGER),
    bitRate: integer(row.bitRate ?? row.Bitrate),
    width: integer(row.width ?? row.Width ?? video.Width, 0, 100000),
    height: integer(row.height ?? row.Height ?? video.Height, 0, 100000),
    resolution: text(row.resolution, '', 40),
    encoding: text(row.encoding ?? row.VideoCodec ?? video.Codec, '', 40),
    profile: text(row.profile ?? row.Profile, '', 60),
    videoBitRate: integer(row.videoBitRate ?? row.VideoBitrate),
    pixFmt: text(row.pixFmt, '', 40),
    frameRate: text(row.frameRate ?? row.RealFrameRate, '', 40),
    colorSpace: text(row.colorSpace ?? row.ColorSpace, '', 40),
    colorTransfer: text(row.colorTransfer ?? row.ColorTransfer, '', 40),
    colorPrimaries: text(row.colorPrimaries ?? row.ColorPrimaries, '', 40),
    bitDepth: integer(row.bitDepth ?? row.BitDepth, 0, 64),
    videoRange: text(row.videoRange ?? row.VideoRange, '', 40),
    audioTracks: tracks(row.audioTracks ?? row.AudioTracks ?? streams.filter((stream) => stream.Type === 'Audio').map((stream) => ({ index: stream.Index, codec_name: stream.Codec, channels: stream.Channels, channel_layout: stream.ChannelLayout, sample_rate: String(stream.SampleRate ?? ''), is_default: stream.IsDefault === true }))),
    subtitleTracks: tracks(row.subtitleTracks ?? row.SubtitleTracks),
    playPath: normalizePath(row.playPath ?? row.play_path ?? row.PlaybackUrl ?? row.DirectStreamUrl, '播放地址'),
    downloadPath: normalizePath(row.downloadPath ?? row.download_path ?? row.DownloadUrl, '下载地址', true),
    enabled: row.enabled !== false,
    ord: integer(row.ord ?? index),
    subtitles: Array.isArray(row.subtitles)
      ? row.subtitles.slice(0, 64).map((subtitle, subtitleIndex) => {
          const item = objectValue(subtitle);
          return {
            url: normalizePath(item.url ?? item.Url, `第 ${subtitleIndex + 1} 条字幕地址`),
            language: text(item.language ?? item.Language, 'und', 40),
            name: text(item.name ?? item.Name, `字幕 ${subtitleIndex + 1}`, 120),
            format: text(item.format ?? item.Format, 'vtt', 20).toLowerCase(),
            ord: integer(item.ord ?? subtitleIndex),
          };
        })
      : [],
  };
}

function normalizeSnapshot(value: unknown, provider: MediaIngestProvider): MediaIngestSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new IngestInputError('媒体库 JSON 必须是对象');
  const root = value as Record<string, unknown>;
  if (!Array.isArray(root.items) && !Array.isArray(root.Items)) throw new IngestInputError('媒体库必须包含 items 或 Items 数组');
  const rawItems = arrayValue(root.items ?? root.Items);
  if (rawItems.length + arrayValue(root.episodes).length > 2000) throw new IngestInputError('单次最多导入 2000 个内容');
  if (provider === 'snapshot' || provider === 'filesystem') {
    const items: IngestItem[] = [];
    const episodes: IngestEpisode[] = [];
    for (const [index, value] of rawItems.entries()) {
      const row = objectValue(value);
      const type = String(row.type ?? row.mediaType ?? '').toLowerCase();
      if (type === 'episode') {
        episodes.push(normalizeEpisode(objectValue(row), index));
      } else if (type === 'movie' || type === 'tv') {
        items.push(normalizeItem(row, type, index));
      } else { throw new IngestInputError(`第 ${index + 1} 个内容类型无效`); }
    }
    if (Array.isArray(root.episodes)) root.episodes.forEach((row, index) => episodes.push(normalizeEpisode(objectValue(row), index)));
    return { items, episodes };
  }
  return normalizeProviderItems(rawItems);
}

function normalizeItem(row: Record<string, unknown>, type: 'movie' | 'tv', index: number): IngestItem {
  const remoteId = text(row.remoteId ?? row.Id ?? row.id, '', 240);
  if (!remoteId) throw new IngestInputError(`第 ${index + 1} 个内容缺少远端 ID`);
  return {
    remoteId,
    localId: text(row.localId, '', 180) || undefined,
    type,
    title: text(row.title ?? row.Name, '', 300) || remoteId,
    originTitle: text(row.originTitle ?? row.OriginalTitle, '', 300) || undefined,
    description: text(row.description ?? row.Overview, '', 5000),
    releaseDate: text(row.releaseDate ?? row.PremiereDate, '', 80),
    releaseYear: integer(row.releaseYear ?? row.ProductionYear),
    rating: row.rating !== undefined && row.rating !== null ? integer(row.rating, 0, 100) : integer(Number(row.CommunityRating ?? 0) * 10, 0, 100),
    posterPath: normalizePath(row.posterPath ?? row.PrimaryImagePath, '海报地址', true),
    fanartPath: normalizePath(row.fanartPath ?? row.BackdropPath, '背景地址', true),
    duration: seconds(row.duration, row.RunTimeTicks),
    genres: arrayValue(row.genres ?? row.Genres).slice(0, 32).map((genre: unknown) => ({ name: typeof genre === 'string' ? genre : text(objectValue(genre).name ?? objectValue(genre).Name) })),
    hot: integer(row.hot, 0, 100),
    tagline: text(row.tagline, '', 500) || null,
    totalSeasons: row.totalSeasons == null ? null : integer(row.totalSeasons),
    assets: arrayValue(row.assets ?? row.MediaSources).map((asset: unknown, assetIndex: number) => normalizeAsset(asset, assetIndex)),
  };
}

function normalizeEpisode(row: Record<string, unknown>, index: number): IngestEpisode {
  const remoteId = text(row.remoteId ?? row.Id ?? row.id, '', 240);
  const parentRemoteId = text(row.parentRemoteId ?? row.SeriesId ?? row.tvRemoteId, '', 240);
  if (!remoteId || !parentRemoteId) throw new IngestInputError(`第 ${index + 1} 集缺少远端 ID 或剧集 ID`);
  return {
    remoteId,
    localId: text(row.localId, '', 180) || undefined,
    parentRemoteId,
    seasonNumber: integer(row.seasonNumber ?? row.ParentIndexNumber, 1),
    episodeNumber: integer(row.episodeNumber ?? row.IndexNumber, index + 1),
    title: text(row.title ?? row.Name, '', 300) || remoteId,
    description: text(row.description ?? row.Overview, '', 5000) || undefined,
    duration: seconds(row.duration, row.RunTimeTicks),
    thumbPath: normalizePath(row.thumbPath ?? row.PrimaryImagePath, '剧集缩略图', true) || undefined,
    airDate: text(row.airDate ?? row.PremiereDate, '', 80) || undefined,
    assets: arrayValue(row.assets ?? row.MediaSources).map((asset: unknown, assetIndex: number) => normalizeAsset(asset, assetIndex)),
  };
}

function normalizeProviderItems(rawItems: unknown[]): MediaIngestSnapshot {
  const items: IngestItem[] = [];
  const episodes: IngestEpisode[] = [];
  for (const [index, value] of rawItems.entries()) {
    const row = objectValue(value);
    const kind = String(row.Type ?? row.type ?? '').toLowerCase();
    if (kind === 'movie' || kind === 'series') items.push(normalizeItem(row, kind === 'movie' ? 'movie' : 'tv', index));
    else if (kind === 'episode') episodes.push(normalizeEpisode(objectValue(row), index));
  }
  return { items, episodes };
}

async function loadPayload(request: MediaIngestRequest) {
  if (request.payload !== undefined) return request.payload;
  if (!request.filePath) throw new IngestInputError('缺少媒体库 JSON');
  const root = process.env.MEDIA_INGEST_ROOT?.trim();
  if (!root) throw new IngestInputError('服务器未配置 MEDIA_INGEST_ROOT');
  let resolvedRoot: string;
  let resolved: string;
  try {
    resolvedRoot = await realpath(path.resolve(root));
    resolved = await realpath(path.resolve(resolvedRoot, request.filePath));
  } catch {
    throw new IngestInputError('媒体库文件不存在或无法读取');
  }
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) throw new IngestInputError('媒体库文件必须位于 MEDIA_INGEST_ROOT 内');
  let raw: string;
  try {
    if ((await stat(resolved)).size > 10 * 1024 * 1024) throw new IngestInputError('媒体库文件不能超过 10 MB');
    raw = await readFile(resolved, 'utf8');
  } catch (error) {
    if (error instanceof IngestInputError) throw error;
    throw new IngestInputError('媒体库文件不存在或无法读取');
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new IngestInputError('媒体库文件不是合法 JSON');
  }
}

type Tx = Prisma.TransactionClient;

async function binding(tx: Tx, sourceKey: string, type: string, remoteId: string, localId: string, seenAt: Date) {
  return tx.mediaIngestBinding.upsert({
    where: { sourceKey_remoteType_remoteId: { sourceKey, remoteType: type, remoteId } },
    create: { id: bindingId(sourceKey, type, remoteId), sourceKey, remoteType: type, remoteId, localId, lastSeenAt: seenAt },
    update: { localId, lastSeenAt: seenAt },
  });
}

async function upsertAsset(tx: Tx, sourceKey: string, owner: { itemId?: string; episodeId?: string; remoteKey: string }, asset: IngestAsset, index: number, seenAt: Date) {
  // Provider asset IDs are often only unique inside one title. Include the
  // owner remote ID so two titles cannot overwrite one another's version.
  const remoteId = JSON.stringify([owner.remoteKey, asset.remoteId || asset.name]);
  const id = sourceId(sourceKey, owner.itemId ? 'movie-asset' : 'episode-asset', remoteId);
  await tx.mediaAsset.upsert({
    where: { id },
    create: {
      id,
      itemId: owner.itemId,
      episodeId: owner.episodeId,
      name: asset.name,
      displayName: asset.displayName || asset.name,
      container: asset.container || 'mp4',
      duration: asset.duration || 0,
      fileSize: asset.fileSize || 0,
      bitRate: asset.bitRate || 0,
      width: asset.width || 0,
      height: asset.height || 0,
      resolution: asset.resolution || '',
      encoding: asset.encoding || '',
      profile: asset.profile || '',
      videoBitRate: asset.videoBitRate || 0,
      pixFmt: asset.pixFmt || '',
      frameRate: asset.frameRate || '',
      colorSpace: asset.colorSpace || '',
      colorTransfer: asset.colorTransfer || '',
      colorPrimaries: asset.colorPrimaries || '',
      bitDepth: asset.bitDepth || 0,
      videoRange: asset.videoRange || '',
      audioTracks: JSON.stringify(asset.audioTracks || []),
      subtitleTracks: JSON.stringify(asset.subtitleTracks || []),
      playPath: asset.playPath,
      downloadPath: asset.downloadPath || '',
      enabled: asset.enabled !== false,
      ord: asset.ord ?? index,
      subtitles: { create: (asset.subtitles || []).map((subtitle) => ({ ...subtitle, format: subtitle.format || 'vtt' })) },
    },
    update: {
      itemId: owner.itemId,
      episodeId: owner.episodeId,
      name: asset.name,
      displayName: asset.displayName || asset.name,
      container: asset.container || 'mp4', duration: asset.duration || 0, fileSize: asset.fileSize || 0,
      bitRate: asset.bitRate || 0, width: asset.width || 0, height: asset.height || 0,
      resolution: asset.resolution || '', encoding: asset.encoding || '', profile: asset.profile || '',
      videoBitRate: asset.videoBitRate || 0, pixFmt: asset.pixFmt || '', frameRate: asset.frameRate || '',
      colorSpace: asset.colorSpace || '', colorTransfer: asset.colorTransfer || '', colorPrimaries: asset.colorPrimaries || '',
      bitDepth: asset.bitDepth || 0, videoRange: asset.videoRange || '', audioTracks: JSON.stringify(asset.audioTracks || []),
      subtitleTracks: JSON.stringify(asset.subtitleTracks || []), playPath: asset.playPath, downloadPath: asset.downloadPath || '',
      enabled: asset.enabled !== false, ord: asset.ord ?? index,
      subtitles: { deleteMany: {}, create: (asset.subtitles || []).map((subtitle) => ({ ...subtitle, format: subtitle.format || 'vtt' })) },
    },
  });
  await binding(tx, sourceKey, owner.itemId ? 'movie-asset' : 'episode-asset', remoteId, id, seenAt);
  return id;
}

/** Import a provider export and reconcile only assets owned by this source key. */
export async function ingestMedia(request: MediaIngestRequest, client?: PrismaClient): Promise<MediaIngestResult> {
  if (!['filesystem', 'emby', 'jellyfin', 'snapshot'].includes(request.provider)) throw new IngestInputError('不支持的媒体库来源');
  const sourceKey = text(request.sourceKey, '', 120);
  if (!sourceKey || !/^[a-zA-Z0-9._:-]+$/.test(sourceKey)) throw new IngestInputError('sourceKey 仅支持字母、数字、点、下划线、冒号和短横线');
  const payload = await loadPayload(request);
  const snapshot = normalizeSnapshot(payload, request.provider);
  uniqueKeys(snapshot.items.map((item) => item.remoteId), '内容');
  uniqueKeys((snapshot.episodes || []).map((episode) => episode.remoteId), '剧集');
  for (const item of [...snapshot.items, ...(snapshot.episodes || [])]) {
    uniqueKeys((item.assets || []).map((asset) => asset.remoteId || asset.name), '播放版本');
    if ('type' in item && item.type === 'tv' && item.assets?.length) throw new IngestInputError('剧集播放版本必须归属到单集');
  }
  if (request.reconcileAssets) {
    const root = objectValue(payload);
    if (root.complete !== true) throw new IngestInputError('清理过期播放版本需要 complete: true 的完整快照');
    if (root.TotalRecordCount !== undefined) {
      const total = Number(root.TotalRecordCount);
      if (!Number.isFinite(total) || total !== arrayValue(root.Items).length) throw new IngestInputError('分页导出不能清理过期播放版本');
    }
  }
  const seenAt = new Date();
  const result: MediaIngestResult = {
    sourceKey,
    provider: request.provider,
    items: 0,
    episodes: 0,
    assets: 0,
    removedAssets: 0,
    skippedAssets: 0,
    newReleases: [],
  };
  const run = async (tx: Tx) => {
    result.items = result.episodes = result.assets = result.removedAssets = result.skippedAssets = 0;
    result.newReleases = [];
    const seenAssets = new Set<string>();
    const itemLocals = new Map<string, string>();
    for (const [index, item] of snapshot.items.entries()) {
      const collectionId = sourceId(sourceKey, 'collection', `${item.type}-library`);
      await tx.mediaCollection.upsert({ where: { id: collectionId }, create: { id: collectionId, name: `Imported · ${sourceKey}`, mediaType: item.type, ord: 9000 }, update: { mediaType: item.type } });
      const existing = await tx.mediaItem.findUnique({ where: { id: item.localId || item.remoteId }, select: { id: true, type: true } });
      const existingBinding = await tx.mediaIngestBinding.findUnique({
        where: { sourceKey_remoteType_remoteId: { sourceKey, remoteType: item.type, remoteId: item.remoteId } },
        select: { localId: true },
      });
      const localId = existing?.type === item.type ? existing.id : sourceId(sourceKey, item.type, item.remoteId);
      itemLocals.set(item.remoteId, localId);
      await tx.mediaItem.upsert({ where: { id: localId }, create: {
        id: localId, type: item.type, title: item.title, originTitle: item.originTitle || item.title, description: item.description || '',
        releaseDate: item.releaseDate || '', releaseYear: item.releaseYear || 0, rating: item.rating || 0,
        posterPath: item.posterPath || '', fanartPath: item.fanartPath || '', duration: item.duration || 0, hasVersions: item.assets?.length || 0,
        assetUpdatedAt: new Date().toISOString(), genres: JSON.stringify(item.genres || []), hot: item.hot || 0, tagline: item.tagline || null,
        totalSeasons: item.totalSeasons ?? null, ord: 900000 + index, collectionId,
      }, update: {
        type: item.type, title: item.title, originTitle: item.originTitle || item.title, description: item.description || '', releaseDate: item.releaseDate || '',
        releaseYear: item.releaseYear || 0, rating: item.rating || 0, posterPath: item.posterPath || '', fanartPath: item.fanartPath || '', duration: item.duration || 0,
        hasVersions: item.assets?.length || 0, assetUpdatedAt: new Date().toISOString(), genres: JSON.stringify(item.genres || []), hot: item.hot || 0, tagline: item.tagline || null, totalSeasons: item.totalSeasons ?? null,
      } });
      await binding(tx, sourceKey, item.type, item.remoteId, localId, seenAt); result.items += 1;
      if (!existingBinding) {
        result.newReleases.push({
          releaseKey: `${sourceKey}:${item.type}:${item.remoteId}`,
          remoteType: item.type,
          remoteId: item.remoteId,
          localId,
          title: item.title,
          releaseDate: item.releaseDate,
          releaseYear: item.releaseYear,
          description: item.description,
          rating: item.rating,
          posterPath: item.posterPath,
          fanartPath: item.fanartPath,
        });
      }
      for (const [assetIndex, asset] of (item.assets || []).entries()) { seenAssets.add(await upsertAsset(tx, sourceKey, { itemId: localId, remoteKey: item.remoteId }, asset, assetIndex, seenAt)); result.assets += 1; }
    }
    for (const [index, episode] of (snapshot.episodes || []).entries()) {
      const tvId = itemLocals.get(episode.parentRemoteId) || (await tx.mediaIngestBinding.findUnique({ where: { sourceKey_remoteType_remoteId: { sourceKey, remoteType: 'tv', remoteId: episode.parentRemoteId } } }))?.localId;
      if (!tvId || !(await tx.mediaItem.findFirst({ where: { id: tvId, type: 'tv' } }))) throw new IngestInputError('剧集缺少对应的 Series/tv 内容');
      // The media-state resolver uses this season suffix and the episode's
      // series prefix, so imported identities retain that public contract.
      const seasonId = `${tvId}-s${String(episode.seasonNumber).padStart(2, '0')}`;
      await tx.mediaSeason.upsert({ where: { id: seasonId }, create: { id: seasonId, tvId, seasonNumber: episode.seasonNumber, totalEpisodes: 0 }, update: {} });
      const episodeCandidate = episode.localId || episode.remoteId;
      const existingEpisode = await tx.mediaEpisode.findUnique({ where: { id: episodeCandidate }, include: { season: { select: { tvId: true } } } });
      const existingBinding = await tx.mediaIngestBinding.findUnique({
        where: { sourceKey_remoteType_remoteId: { sourceKey, remoteType: 'episode', remoteId: episode.remoteId } },
        select: { localId: true },
      });
      const localId = existingEpisode?.season.tvId === tvId ? existingEpisode.id : `${tvId}:${sourceId(sourceKey, 'episode', episode.remoteId)}`;
      await tx.mediaEpisode.upsert({ where: { id: localId }, create: { id: localId, seasonId, seasonNumber: episode.seasonNumber, episodeNumber: episode.episodeNumber, title: episode.title, description: episode.description || null, duration: episode.duration || 0, thumbPath: episode.thumbPath || null, airDate: episode.airDate || null, hasVersions: episode.assets?.length || 0 }, update: { seasonId, seasonNumber: episode.seasonNumber, episodeNumber: episode.episodeNumber, title: episode.title, description: episode.description || null, duration: episode.duration || 0, thumbPath: episode.thumbPath || null, airDate: episode.airDate || null, hasVersions: episode.assets?.length || 0 } });
      await binding(tx, sourceKey, 'episode', episode.remoteId, localId, seenAt); result.episodes += 1;
      if (!existingBinding) {
        const parent = await tx.mediaItem.findUnique({ where: { id: tvId }, select: { title: true, posterPath: true, fanartPath: true, releaseYear: true } });
        result.newReleases.push({
          releaseKey: `${sourceKey}:episode:${episode.remoteId}`,
          remoteType: 'episode',
          remoteId: episode.remoteId,
          localId,
          parentLocalId: tvId,
          title: episode.title,
          seriesTitle: parent?.title,
          releaseDate: episode.airDate,
          releaseYear: parent?.releaseYear || undefined,
          description: episode.description,
          posterPath: episode.thumbPath || parent?.posterPath || undefined,
          fanartPath: parent?.fanartPath || undefined,
          seasonNumber: episode.seasonNumber,
          episodeNumber: episode.episodeNumber,
        });
      }
      for (const [assetIndex, asset] of (episode.assets || []).entries()) { seenAssets.add(await upsertAsset(tx, sourceKey, { episodeId: localId, remoteKey: episode.remoteId }, asset, assetIndex, seenAt)); result.assets += 1; }
      void index;
    }
    if (request.reconcileAssets) {
      const stale = await tx.mediaIngestBinding.findMany({ where: { sourceKey, remoteType: { in: ['movie-asset', 'episode-asset'] } }, select: { id: true, localId: true } });
      for (const row of stale) {
        if (seenAssets.has(row.localId)) continue;
        const otherOwner = await tx.mediaIngestBinding.findFirst({ where: { localId: row.localId, sourceKey: { not: sourceKey } }, select: { id: true } });
        if (!otherOwner) { await tx.mediaAsset.deleteMany({ where: { id: row.localId } }); result.removedAssets += 1; }
        await tx.mediaIngestBinding.delete({ where: { id: row.id } });
      }
    }
    const managedItems = await tx.mediaIngestBinding.findMany({ where: { sourceKey, remoteType: { in: ['movie', 'tv'] } } });
    for (const row of managedItems) {
      if (row.remoteType === 'movie') await tx.mediaItem.updateMany({ where: { id: row.localId }, data: { hasVersions: await tx.mediaAsset.count({ where: { itemId: row.localId, enabled: true } }) } });
      else {
        const seasons = await tx.mediaSeason.findMany({ where: { tvId: row.localId }, include: { episodes: true } });
        let versions = 0;
        for (const season of seasons) {
          for (const episode of season.episodes) {
            const count = await tx.mediaAsset.count({ where: { episodeId: episode.id, enabled: true } });
            versions += count;
            await tx.mediaEpisode.update({ where: { id: episode.id }, data: { hasVersions: count } });
          }
          await tx.mediaSeason.update({ where: { id: season.id }, data: { totalEpisodes: season.episodes.length } });
        }
        await tx.mediaItem.updateMany({ where: { id: row.localId }, data: { totalSeasons: seasons.length, hasVersions: versions } });
      }
    }
    for (const type of ['movie', 'tv']) {
      const id = sourceId(sourceKey, 'collection', `${type}-library`);
      await tx.mediaCollection.updateMany({ where: { id }, data: { itemCount: await tx.mediaItem.count({ where: { collectionId: id } }) } });
    }
  };
  if (client) await client.$transaction(run, { timeout: 15000 }); else await withWriteRetry(run);
  return result;
}

export { IngestInputError };
