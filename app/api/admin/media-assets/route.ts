import { NextResponse } from 'next/server';

import { requireContentAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { assertPublicMediaUrl, PublicMediaUrlError } from '@/lib/public-media-url';
import { readJsonBody } from '@/lib/request-json';

export const dynamic = 'force-dynamic';

type OwnerType = 'movie' | 'episode';

type AssetInput = {
  owner_type: OwnerType;
  owner_id: string;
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
  audio_tracks: unknown[];
  subtitle_tracks: unknown[];
  play_path: string;
  download_path: string;
  enabled: boolean;
  ord: number;
  subtitles: Array<{ url: string; language: string; name: string; format: string; ord?: number }>;
};

class AssetInputError extends Error {}

function text(value: unknown, label: string, max = 240, required = true): string {
  const normalized = String(value ?? '').trim();
  if (required && !normalized) throw new AssetInputError(`${label}不能为空`);
  if (normalized.length > max) throw new AssetInputError(`${label}不能超过 ${max} 个字符`);
  return normalized;
}

function number(value: unknown, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new AssetInputError(`${label}必须在 ${min} 到 ${max} 之间`);
  }
  return parsed;
}

function jsonArray(value: unknown, label: string): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      throw new AssetInputError(`${label}必须是合法 JSON 数组`);
    }
  }
  throw new AssetInputError(`${label}必须是 JSON 数组`);
}

function mediaPath(value: unknown, label: string): string {
  const path = text(value, label, 2048);
  try {
    return assertPublicMediaUrl(path, label);
  } catch (error) {
    if (error instanceof PublicMediaUrlError) throw new AssetInputError(error.message);
    throw error;
  }
}

function normalizeSubtitles(value: unknown) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new AssetInputError('字幕必须是数组');
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new AssetInputError(`第 ${index + 1} 条字幕无效`);
    const row = entry as Record<string, unknown>;
    return {
      url: mediaPath(row.url, `第 ${index + 1} 条字幕地址`),
      language: text(row.language, `第 ${index + 1} 条字幕语言`, 40),
      name: text(row.name, `第 ${index + 1} 条字幕名称`, 120),
      format: text(row.format || 'vtt', `第 ${index + 1} 条字幕格式`, 20).toLowerCase(),
      ord: number(row.ord ?? index, `第 ${index + 1} 条字幕排序`, 0, 100000),
    };
  });
}

function normalizeInput(value: unknown): AssetInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AssetInputError('请求内容无效');
  const body = value as Record<string, unknown>;
  const ownerType = String(body.owner_type ?? '').trim();
  if (ownerType !== 'movie' && ownerType !== 'episode') throw new AssetInputError('内容类型必须是 movie 或 episode');
  return {
    owner_type: ownerType,
    owner_id: text(body.owner_id, '内容 ID', 180),
    name: text(body.name, '文件名', 300),
    display_name: text(body.display_name, '版本名称', 160),
    container: text(body.container || 'mp4', '容器格式', 30).toLowerCase(),
    duration: number(body.duration, '时长', 0, 1000000),
    file_size: number(body.file_size, '文件大小', 0, Number.MAX_SAFE_INTEGER),
    bit_rate: number(body.bit_rate, '总码率', 0, Number.MAX_SAFE_INTEGER),
    width: number(body.width, '宽度', 0, 100000),
    height: number(body.height, '高度', 0, 100000),
    resolution: text(body.resolution, '分辨率标签', 40),
    encoding: text(body.encoding, '视频编码', 40),
    profile: text(body.profile, '编码档位', 60, false),
    video_bit_rate: number(body.video_bit_rate, '视频码率', 0, Number.MAX_SAFE_INTEGER),
    pix_fmt: text(body.pix_fmt, '像素格式', 40, false),
    frame_rate: text(body.frame_rate, '帧率', 40, false),
    color_space: text(body.color_space, '色彩空间', 40, false),
    color_transfer: text(body.color_transfer, '色彩传递', 40, false),
    color_primaries: text(body.color_primaries, '色彩原色', 40, false),
    bit_depth: number(body.bit_depth, '位深', 0, 64),
    video_range: text(body.video_range, '动态范围', 40, false),
    audio_tracks: jsonArray(body.audio_tracks ?? [], '音轨'),
    subtitle_tracks: jsonArray(body.subtitle_tracks ?? [], '内嵌字幕'),
    play_path: mediaPath(body.play_path, '播放地址'),
    download_path: body.download_path ? mediaPath(body.download_path, '下载地址') : '',
    enabled: body.enabled !== false,
    ord: number(body.ord, '排序', -100000, 100000),
    subtitles: normalizeSubtitles(body.subtitles),
  };
}

async function ownerExists(type: OwnerType, id: string) {
  if (type === 'movie') {
    return prisma.mediaItem.findFirst({ where: { id, type: 'movie' }, select: { id: true } });
  }
  return prisma.mediaEpisode.findUnique({ where: { id }, select: { id: true } });
}

function toAssetPayload(row: {
  id: string;
  itemId: string | null;
  episodeId: string | null;
  name: string;
  displayName: string;
  container: string;
  duration: number;
  fileSize: number;
  bitRate: number;
  width: number;
  height: number;
  resolution: string;
  encoding: string;
  profile: string;
  videoBitRate: number;
  pixFmt: string;
  frameRate: string;
  colorSpace: string;
  colorTransfer: string;
  colorPrimaries: string;
  bitDepth: number;
  videoRange: string;
  audioTracks: string;
  subtitleTracks: string;
  playPath: string;
  downloadPath: string;
  enabled: boolean;
  ord: number;
  subtitles: Array<{ id: string; url: string; language: string; name: string; format: string; ord: number }>;
}) {
  const parse = (raw: string) => {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  return {
    id: row.id,
    owner_type: row.itemId ? 'movie' : 'episode',
    owner_id: row.itemId ?? row.episodeId ?? '',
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
    audio_tracks: parse(row.audioTracks),
    subtitle_tracks: parse(row.subtitleTracks),
    play_path: row.playPath,
    download_path: row.downloadPath,
    enabled: row.enabled,
    ord: row.ord,
    subtitles: row.subtitles,
  };
}

export async function GET(request: Request) {
  if (!(await requireContentAdminActor())) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const url = new URL(request.url);
  const ownerType = url.searchParams.get('owner_type');
  const ownerId = url.searchParams.get('owner_id')?.trim();
  const query = url.searchParams.get('query')?.trim() ?? '';

  if ((ownerType === 'movie' || ownerType === 'episode') && ownerId) {
    const owner = await ownerExists(ownerType, ownerId);
    if (!owner) return NextResponse.json({ error: '内容不存在' }, { status: 404 });
    const rows = await prisma.mediaAsset.findMany({
      where: ownerType === 'movie' ? { itemId: ownerId } : { episodeId: ownerId },
      include: { subtitles: { orderBy: [{ ord: 'asc' }, { createdAt: 'asc' }] } },
      orderBy: [{ ord: 'asc' }, { createdAt: 'asc' }],
    });
    return NextResponse.json({ owner_type: ownerType, owner_id: ownerId, assets: rows.map(toAssetPayload) });
  }

  const [movies, episodes] = await Promise.all([
    prisma.mediaItem.findMany({
      where: {
        type: 'movie',
        ...(query ? { title: { contains: query } } : {}),
      },
      select: { id: true, title: true, releaseYear: true, _count: { select: { assets: true } } },
      orderBy: { ord: 'asc' },
      take: 30,
    }),
    prisma.mediaEpisode.findMany({
      where: query
        ? {
            OR: [
              { title: { contains: query } },
              { season: { tv: { title: { contains: query } } } },
            ],
          }
        : undefined,
      select: {
        id: true,
        title: true,
        seasonNumber: true,
        episodeNumber: true,
        season: { select: { tv: { select: { title: true } } } },
        _count: { select: { assets: true } },
      },
      orderBy: [{ season: { tvId: 'asc' } }, { seasonNumber: 'asc' }, { episodeNumber: 'asc' }],
      take: 30,
    }),
  ]);

  return NextResponse.json({
    owners: [
      ...movies.map((row) => ({
        owner_type: 'movie',
        owner_id: row.id,
        title: row.title,
        subtitle: row.releaseYear ? `${row.releaseYear} · 电影` : '电影',
        asset_count: row._count.assets,
      })),
      ...episodes.map((row) => ({
        owner_type: 'episode',
        owner_id: row.id,
        title: row.season.tv.title,
        subtitle: `S${String(row.seasonNumber).padStart(2, '0')}E${String(row.episodeNumber).padStart(2, '0')} · ${row.title}`,
        asset_count: row._count.assets,
      })),
    ],
  });
}

export async function POST(request: Request) {
  if (!(await requireContentAdminActor())) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  try {
    const input = normalizeInput(parsed.body);
    if (!(await ownerExists(input.owner_type, input.owner_id))) {
      return NextResponse.json({ error: '内容不存在' }, { status: 404 });
    }
    const id = `asset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const row = await prisma.mediaAsset.create({
      data: {
        id,
        itemId: input.owner_type === 'movie' ? input.owner_id : null,
        episodeId: input.owner_type === 'episode' ? input.owner_id : null,
        name: input.name,
        displayName: input.display_name,
        container: input.container,
        duration: input.duration,
        fileSize: input.file_size,
        bitRate: input.bit_rate,
        width: input.width,
        height: input.height,
        resolution: input.resolution,
        encoding: input.encoding,
        profile: input.profile,
        videoBitRate: input.video_bit_rate,
        pixFmt: input.pix_fmt,
        frameRate: input.frame_rate,
        colorSpace: input.color_space,
        colorTransfer: input.color_transfer,
        colorPrimaries: input.color_primaries,
        bitDepth: input.bit_depth,
        videoRange: input.video_range,
        audioTracks: JSON.stringify(input.audio_tracks),
        subtitleTracks: JSON.stringify(input.subtitle_tracks),
        playPath: input.play_path,
        downloadPath: input.download_path,
        enabled: input.enabled,
        ord: input.ord,
        subtitles: { create: input.subtitles.map((subtitle) => ({ ...subtitle })) },
      },
      include: { subtitles: { orderBy: [{ ord: 'asc' }, { createdAt: 'asc' }] } },
    });
    return NextResponse.json({ success: true, asset: toAssetPayload(row) });
  } catch (error) {
    if (error instanceof AssetInputError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error('Create media asset failed:', error);
    return NextResponse.json({ error: '创建媒体资产失败' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  if (!(await requireContentAdminActor())) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const id = new URL(request.url).searchParams.get('id')?.trim();
  if (!id) return NextResponse.json({ error: '缺少资产 ID' }, { status: 400 });
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  try {
    const input = normalizeInput(parsed.body);
    const existing = await prisma.mediaAsset.findUnique({ where: { id }, select: { id: true } });
    if (!existing) return NextResponse.json({ error: '媒体资产不存在' }, { status: 404 });
    if (!(await ownerExists(input.owner_type, input.owner_id))) {
      return NextResponse.json({ error: '内容不存在' }, { status: 404 });
    }
    const row = await prisma.mediaAsset.update({
      where: { id },
      data: {
        itemId: input.owner_type === 'movie' ? input.owner_id : null,
        episodeId: input.owner_type === 'episode' ? input.owner_id : null,
        name: input.name,
        displayName: input.display_name,
        container: input.container,
        duration: input.duration,
        fileSize: input.file_size,
        bitRate: input.bit_rate,
        width: input.width,
        height: input.height,
        resolution: input.resolution,
        encoding: input.encoding,
        profile: input.profile,
        videoBitRate: input.video_bit_rate,
        pixFmt: input.pix_fmt,
        frameRate: input.frame_rate,
        colorSpace: input.color_space,
        colorTransfer: input.color_transfer,
        colorPrimaries: input.color_primaries,
        bitDepth: input.bit_depth,
        videoRange: input.video_range,
        audioTracks: JSON.stringify(input.audio_tracks),
        subtitleTracks: JSON.stringify(input.subtitle_tracks),
        playPath: input.play_path,
        downloadPath: input.download_path,
        enabled: input.enabled,
        ord: input.ord,
        subtitles: {
          deleteMany: {},
          create: input.subtitles.map((subtitle) => ({ ...subtitle })),
        },
      },
      include: { subtitles: { orderBy: [{ ord: 'asc' }, { createdAt: 'asc' }] } },
    });
    return NextResponse.json({ success: true, asset: toAssetPayload(row) });
  } catch (error) {
    if (error instanceof AssetInputError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error('Update media asset failed:', error);
    return NextResponse.json({ error: '更新媒体资产失败' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!(await requireContentAdminActor())) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const id = new URL(request.url).searchParams.get('id')?.trim();
  if (!id) return NextResponse.json({ error: '缺少资产 ID' }, { status: 400 });
  try {
    await prisma.mediaAsset.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: '媒体资产不存在' }, { status: 404 });
  }
}
