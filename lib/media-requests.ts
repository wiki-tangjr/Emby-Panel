import { randomUUID } from 'crypto';

import { getSession } from '@/lib/auth';
import { getMedia, searchItems } from '@/lib/media/catalog';
import { prisma } from '@/lib/prisma';

/**
 * Server-side helpers for the media-request (求片/追新/资源反馈) feature.
 *
 * Shapes mirror upstream's `/api/v1/media-requests` payloads so the copied UI
 * keeps working unchanged: every route answers with `{ ok, data }` on success
 * and `{ ok: false, msg }` on a business failure.
 */

import { REQUEST_STATUSES, REQUEST_TYPES, TERMINAL_STATUSES, isRequestStatus, isRequestType } from './media-requests-types';

export { REQUEST_STATUSES, REQUEST_TYPES, TERMINAL_STATUSES, isRequestStatus, isRequestType };
import type {
  HandlingRecordPayload,
  ItemPayload,
  MediaPayload,
  RequestStatus,
  RequestType,
  SearchResult,
  TopicPayload,
} from './media-requests-types';

export type {
  HandlingRecordPayload,
  ItemPayload,
  MediaPayload,
  RequestStatus,
  RequestType,
  SearchResult,
  TopicPayload,
};

export type SessionPayload = { id: number; role?: string; username?: string };

/**
 * Read the signed-in user. `id` can legitimately be 0 for the seeded admin, so
 * only `== null` means "no session".
 */
export async function requireUser(): Promise<
  { user: SessionPayload; isAdmin: boolean } | null
> {
  const session = (await getSession()) as SessionPayload | null;
  if (!session || session.id == null) return null;
  const isAdmin = session.role === 'admin';
  return { user: session, isAdmin };
}

/** The subscription gate upstream applies to every media-request page. */
export async function hasActiveSubscription(userId: number): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, expireDate: true },
  });
  if (!user) return false;
  if (user.role === 'admin') return true;
  return Boolean(user.expireDate && new Date(user.expireDate).getTime() > Date.now());
}

export function activeRestrictionWhere(kind: 'title' | 'user', key: string) {
  const now = new Date();
  return {
    kind,
    ...(kind === 'title' ? { tmdbId: key } : { userName: key }),
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };
}

export async function findActiveRestriction(kind: 'title' | 'user', key: string) {
  if (!key) return null;
  return prisma.mediaRequestRestriction.findFirst({
    where: activeRestrictionWhere(kind, key),
    orderBy: { createdAt: 'desc' },
  });
}

/** `YYYY-MM-DD HH:mm:ss` in local time, matching upstream's request format. */
export function parseServerDateTime(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim().replace('T', ' ').replace(/\.\d+.*$/, '');
  const direct = new Date(normalized.includes(' ') ? normalized.replace(' ', 'T') : normalized);
  if (!Number.isNaN(direct.getTime())) return direct;
  const fallback = new Date(value.trim());
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

export function toMediaPayload(topic: {
  mediaType: string;
  tmdbId: string;
  title: string;
  originalTitle: string | null;
  posterPath: string | null;
  year: number | null;
  libraryMediaId: string | null;
}): MediaPayload {
  return {
    title: topic.title,
    original_title: topic.originalTitle,
    poster_path: topic.posterPath,
    media_type: topic.mediaType,
    year: topic.year,
    tmdb_id: topic.tmdbId,
    exists_in_library: Boolean(topic.libraryMediaId),
    library_media_id: topic.libraryMediaId,
  };
}

type TopicRow = Awaited<ReturnType<typeof prisma.mediaRequestTopic.findUnique>> & object;

export function buildTopicPayload(
  topic: NonNullable<TopicRow>,
  items: Array<{
    id: string;
    requestType: string;
    status: string;
    content: string;
    userName: string;
    autoComplete: boolean;
    createdAt: Date;
    records?: Array<{ id: string; actorName: string | null; toStatus: string; reason: string; createdAt: Date }>;
  }>,
  options: { includeItems?: boolean } = {},
): TopicPayload {
  const counts = { missing: 0, refresh: 0, feedback: 0 };
  let open = 0;
  for (const item of items) {
    if (item.requestType in counts) counts[item.requestType as keyof typeof counts] += 1;
    if (!TERMINAL_STATUSES.includes(item.status as RequestStatus)) open += 1;
  }

  return {
    id: topic.id,
    media: toMediaPayload(topic),
    total_item_count: items.length,
    open_item_count: open,
    missing_count: counts.missing,
    refresh_count: counts.refresh,
    feedback_count: counts.feedback,
    ...(options.includeItems
      ? {
          items: items.map((item) => ({
            id: item.id,
            request_type: item.requestType,
            status: item.status,
            content: item.content,
            created_at: item.createdAt.toISOString(),
            created_by: item.userName,
            auto_complete: item.requestType === 'missing' ? item.autoComplete : undefined,
            handling_records: (item.records || []).map((record) => ({
              id: record.id,
              actor_name: record.actorName,
              to_status: record.toStatus,
              reason: record.reason,
              created_at: record.createdAt.toISOString(),
            })),
          })),
        }
      : {}),
  };
}

export async function loadTopicPayload(topicId: string, options: { includeItems?: boolean } = {}) {
  const topic = await prisma.mediaRequestTopic.findUnique({ where: { id: topicId } });
  if (!topic) return null;
  const items = await prisma.mediaRequestItem.findMany({
    where: { topicId },
    orderBy: { createdAt: 'desc' },
    ...(options.includeItems
      ? { include: { records: { orderBy: { createdAt: 'desc' } } } }
      : {}),
  });
  return buildTopicPayload(
    topic,
    items.map((item) => ({
      id: item.id,
      requestType: item.requestType,
      status: item.status,
      content: item.content,
      userName: item.userName,
      autoComplete: item.autoComplete,
      createdAt: item.createdAt,
      records: 'records' in item ? (item.records as never) : undefined,
    })),
    options,
  );
}

/* ------------------------------------------------------------------ */
/* Search                                                             */
/* ------------------------------------------------------------------ */

/**
 * Synthetic (库外) candidate ids look like `x-<hash>-<n>` so they can never be
 * mistaken for a real library id (`m-0001`).
 */
function syntheticId(mediaType: string, keyword: string, index: number) {
  let hash = 2166136261;
  const raw = `${mediaType}|${keyword}`.toLowerCase();
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `x-${(hash >>> 0).toString(36)}-${index}`;
}

const SYNTHETIC_POSTERS = [
  '/assets/posters/p1a.jpg',
  '/assets/posters/p2b.jpg',
  '/assets/posters/p3a.jpg',
  '/assets/posters/p4b.jpg',
  '/assets/posters/p5a.jpg',
  '/assets/posters/p6b.jpg',
];

/**
 * Our catalogue is local, so a keyword that matches nothing in the library still
 * has to produce something to 求片. Upstream proxies TMDB here; we derive a
 * small set of deterministic 库外 candidates from the keyword instead.
 */
function syntheticCandidates(keyword: string, requestType: RequestType, limit: number): SearchResult[] {
  if (requestType !== 'missing') return [];
  const clean = keyword.trim().slice(0, 60);
  if (!clean) return [];
  const variants = [clean, `${clean} · 剧场版`, `${clean} 第二季`].slice(0, limit);
  return variants.map((title, index) => {
    const seed = title.length + index * 7;
    return {
      title,
      original_title: title,
      year: 2019 + (seed % 8),
      media_type: index % 2 === 0 ? 'movie' : 'tv',
      tmdb_id: syntheticId(index % 2 === 0 ? 'movie' : 'tv', clean, index),
      poster_path: SYNTHETIC_POSTERS[seed % SYNTHETIC_POSTERS.length],
      exists_in_library: false,
      topic_id: null,
      allowed_to_create: true,
    };
  });
}

async function libraryResults(keyword: string, limit: number): Promise<SearchResult[]> {
  const items = await searchItems(keyword, limit);
  return items.map((item) => ({
    title: item.title,
    original_title: item.origin_title || null,
    year: item.release_year || null,
    media_type: item.type,
    tmdb_id: item.id,
    poster_path: item.poster_path || null,
    exists_in_library: true,
    topic_id: null,
    allowed_to_create: true,
  }));
}

export async function searchMedia(options: {
  keyword: string;
  requestType: RequestType;
  userName: string;
  limit?: number;
}): Promise<SearchResult[]> {
  const limit = Math.min(24, Math.max(1, options.limit ?? 12));
  const keyword = options.keyword.trim();
  if (!keyword) return [];

  const found = await libraryResults(keyword, limit);
  const results = [...found, ...syntheticCandidates(keyword, options.requestType, Math.max(0, limit - found.length))].slice(0, limit);
  if (!results.length) return [];

  const topics = await prisma.mediaRequestTopic.findMany({
    where: {
      tmdbId: { in: results.map((result) => result.tmdb_id) },
    },
    select: {
      id: true,
      tmdbId: true,
      mediaType: true,
      items: {
        where: { userName: options.userName, requestType: options.requestType },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { status: true },
      },
    },
  });
  const byKey = new Map(topics.map((topic) => [`${topic.mediaType}:${topic.tmdbId}`, topic]));

  const now = new Date();
  const blocks = await prisma.mediaRequestRestriction.findMany({
    where: {
      kind: 'title',
      tmdbId: { in: results.map((result) => result.tmdb_id) },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { createdAt: 'desc' },
    select: { tmdbId: true, reason: true, expiresAt: true },
  });
  const blockByKey = new Map(blocks.map((block) => [String(block.tmdbId), block]));
  const out: SearchResult[] = [];

  for (const result of results) {
    const next: SearchResult = { ...result };
    const topic = byKey.get(`${next.media_type}:${next.tmdb_id}`);
    if (topic) {
      next.topic_id = topic.id;
      const existing = topic.items[0];
      if (existing) next.existing_item = { status: existing.status };
    }

    // 求片 is blocked when the title is already in the library; 追新/资源反馈
    // only make sense for titles that are.
    if (options.requestType === 'missing' && next.exists_in_library) {
      next.blocked_reason = 'already_exists';
      next.allowed_to_create = false;
    } else if (options.requestType !== 'missing' && !next.exists_in_library) {
      next.blocked_reason = 'not_in_library';
      next.allowed_to_create = false;
    } else if (existingOpen(next.existing_item?.status)) {
      next.blocked_reason = 'request_exists';
      next.allowed_to_create = false;
    } else if (options.requestType === 'missing') {
      const block = blockByKey.get(next.tmdb_id);
      if (block) {
        next.blocked_reason = 'title_blocked';
        next.block_message = block.reason;
        next.block_expires_at = block.expiresAt ? block.expiresAt.toISOString() : null;
        next.allowed_to_create = false;
      }
    }

    out.push(next);
  }

  return out;
}

function existingOpen(status?: string | null) {
  return Boolean(status && !TERMINAL_STATUSES.includes(status as RequestStatus));
}

/** Catalogue-backed metadata for one media request, as cached on its topic row. */
export type ResolvedMedia = {
  mediaType: string;
  tmdbId: string;
  title: string;
  originalTitle: string | null;
  posterPath: string | null;
  year: number | null;
  libraryMediaId: string | null;
};

/** Resolve media metadata for a create request, preferring the local catalogue. */
export async function resolveMedia(input: {
  media_type: string;
  tmdb_id: string;
  title?: unknown;
  original_title?: unknown;
  year?: unknown;
  poster_path?: unknown;
}): Promise<ResolvedMedia | null> {
  const mediaType = input.media_type === 'tv' ? 'tv' : 'movie';
  const tmdbId = String(input.tmdb_id || '').trim().slice(0, 64);
  if (!tmdbId) return null;

  const item = await getMedia(tmdbId, mediaType as 'movie' | 'tv');
  if (item) {
    return {
      mediaType: item.type,
      tmdbId: item.id,
      title: item.title,
      originalTitle: item.origin_title || null,
      posterPath: item.poster_path || null,
      year: item.release_year || null,
      libraryMediaId: item.id,
    };
  }

  // Synthetic 库外 candidates: metadata is only known to the client, so it is
  // validated and clamped here rather than trusted verbatim.
  const title = String(input.title || '').trim().slice(0, 120);
  if (!title) return null;
  const originalTitle = String(input.original_title || '').trim().slice(0, 160) || null;
  const posterPath = String(input.poster_path || '').trim().startsWith('/assets/posters/')
    ? String(input.poster_path).trim().slice(0, 160)
    : null;
  const rawYear = Number(input.year);
  const year = Number.isFinite(rawYear) && rawYear > 1800 && rawYear < 2200 ? Math.round(rawYear) : null;

  return {
    mediaType,
    tmdbId,
    title,
    originalTitle,
    posterPath,
    year,
    libraryMediaId: null,
  };
}

export async function findOrCreateTopic(media: ResolvedMedia) {
  const existing = await prisma.mediaRequestTopic.findUnique({
    where: { mediaType_tmdbId: { mediaType: media.mediaType, tmdbId: media.tmdbId } },
  });
  if (existing) return existing;
  return prisma.mediaRequestTopic.create({
    data: {
      id: randomUUID(),
      mediaType: media.mediaType,
      tmdbId: media.tmdbId,
      title: media.title,
      originalTitle: media.originalTitle,
      posterPath: media.posterPath,
      year: media.year,
      libraryMediaId: media.libraryMediaId,
    },
  });
}

/** Keep cached library metadata in sync when the catalogue changes underneath us. */
export async function refreshTopicLibraryState(topicId: string) {
  const topic = await prisma.mediaRequestTopic.findUnique({ where: { id: topicId } });
  if (!topic) return;
  const item = await getMedia(topic.tmdbId, topic.mediaType as 'movie' | 'tv');
  const libraryMediaId = item ? item.id : null;
  if (libraryMediaId !== topic.libraryMediaId) {
    await prisma.mediaRequestTopic.update({
      where: { id: topicId },
      data: { libraryMediaId, posterPath: item?.poster_path || topic.posterPath },
    });
  }
}

/* ------------------------------------------------------------------ */
/* Library ingestion hooks                                            */
/* ------------------------------------------------------------------ */

/** Media ingestion completes outstanding `auto_complete` requests. */
export async function completeMissingRequestsForLibraryItem(libraryMediaId: string) {
  const topic = await prisma.mediaRequestTopic.findFirst({ where: { libraryMediaId } });
  if (!topic) return;
  const items = await prisma.mediaRequestItem.findMany({
    where: {
      topicId: topic.id,
      autoComplete: true,
      status: { notIn: TERMINAL_STATUSES },
    },
    select: { id: true },
  });
  if (!items.length) return;
  await prisma.mediaRequestHandlingRecord.createMany({
    data: items.map((item) => ({
      id: randomUUID(),
      itemId: item.id,
      actorName: null,
      toStatus: 'succeeded',
      reason: '已入库，可在库内搜索观看',
    })),
  });
  await prisma.mediaRequestItem.updateMany({
    where: { id: { in: items.map((item) => item.id) } },
    data: { status: 'succeeded' },
  });
}
