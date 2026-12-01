import { prisma } from '@/lib/prisma';
import { safeMediaHref, safeSiteUrl } from '@/lib/safe-link';
import { whiteLabelText } from '@/lib/white-label-text';
import {
  getTelegramConfig,
  sendTelegramMessage,
  sendTelegramPhoto,
  type TelegramMessageOptions,
} from '@/lib/telegram';

export type BroadcastRelease = {
  releaseKey: string;
  remoteType?: 'movie' | 'tv' | 'episode';
  remoteId?: string;
  localId?: string;
  parentLocalId?: string;
  title?: unknown;
  seriesTitle?: unknown;
  type?: unknown;
  releaseDate?: unknown;
  releaseYear?: unknown;
  description?: unknown;
  rating?: unknown;
  posterPath?: unknown;
  fanartPath?: unknown;
  seasonNumber?: unknown;
  episodeNumber?: unknown;
};

type BroadcastTarget = {
  chatId: string;
  threadId?: number;
  label?: string;
  disableNotification?: boolean;
  targetKey: string;
};

type BroadcastSettings = {
  enabled: boolean;
  targets: BroadcastTarget[];
  template: string;
  maxAttempts: number;
  retryBaseMs: number;
};

type BroadcastResult = {
  sent: number;
  failed: number;
  skipped: number;
  attempted: number;
};

const DEFAULT_TEMPLATE =
  '🎬 {title}\n类型：{type}\n年份：{year}\n评分：{rating}\n上映：{release_date}\n{description}\n▶️ 播放：{play_url}';
const MAX_RELEASES_PER_RUN = 100;
const MAX_TARGETS = 100;
const MAX_TEMPLATE_LENGTH = 3800;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 1000;

function asText(value: unknown, fallback = '') {
  const text = whiteLabelText(value);
  return text || fallback;
}

function parseThreadId(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 2_147_483_647 ? parsed : undefined;
}

function normalizeTarget(value: unknown, fallbackLabel?: string): BroadcastTarget | null {
  if (typeof value === 'string' || typeof value === 'number') {
    const chatId = String(value).trim();
    if (!chatId || /[\u0000-\u0020]/.test(chatId) || chatId.length > 128) return null;
    return { chatId, targetKey: `${chatId}:` };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const chatId = String(row.chatId ?? row.chat_id ?? row.id ?? '').trim();
  if (!chatId || /[\u0000-\u0020]/.test(chatId) || chatId.length > 128) return null;
  const threadId = parseThreadId(row.threadId ?? row.thread_id ?? row.messageThreadId ?? row.message_thread_id);
  const label = asText(row.label ?? row.title ?? fallbackLabel).slice(0, 120) || undefined;
  const disableNotification = row.disableNotification === true || row.disable_notification === true;
  return {
    chatId,
    threadId,
    label,
    disableNotification,
    targetKey: `${chatId}:${threadId ?? ''}`,
  };
}

function parseTargets(raw: string): BroadcastTarget[] {
  const value = raw.trim();
  if (!value) return [];
  const values: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) values.push(...parsed);
    else values.push(parsed);
  } catch {
    for (const line of value.split(/[\n,]+/)) {
      const cleaned = line.trim();
      if (!cleaned) continue;
      // Backwards-compatible line format: chat_id or chat_id|message_thread_id.
      const [chatId, threadId] = cleaned.split('|', 2);
      values.push(threadId ? { chatId, threadId } : chatId);
    }
  }
  const deduped = new Map<string, BroadcastTarget>();
  for (const [index, item] of values.entries()) {
    const target = normalizeTarget(item, `目标 ${index + 1}`);
    if (target) deduped.set(target.targetKey, target);
  }
  return [...deduped.values()].slice(0, MAX_TARGETS);
}

function numberSetting(value: string | undefined, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

async function readBroadcastSettings(): Promise<BroadcastSettings> {
  const rows = await prisma.systemSetting.findMany({
    where: {
      key: {
        in: [
          'tg_broadcast_enabled',
          'tg_broadcast_targets',
          'tg_broadcast_template',
          'tg_broadcast_max_attempts',
          'tg_broadcast_retry_seconds',
        ],
      },
    },
  });
  const map = Object.fromEntries(rows.map((row) => [row.key, (row.value || '').trim()]));
  const envRetryMs = Number(process.env.TELEGRAM_BROADCAST_RETRY_BASE_MS);
  const retryBaseMs = Number.isFinite(envRetryMs)
    ? Math.min(3_600_000, Math.max(0, Math.trunc(envRetryMs)))
    : numberSetting(map.tg_broadcast_retry_seconds, DEFAULT_RETRY_BASE_MS / 1000, 0, 3600) * 1000;
  return {
    enabled: map.tg_broadcast_enabled === 'true',
    targets: parseTargets(map.tg_broadcast_targets || ''),
    template: (map.tg_broadcast_template || DEFAULT_TEMPLATE).slice(0, MAX_TEMPLATE_LENGTH),
    maxAttempts: numberSetting(map.tg_broadcast_max_attempts, DEFAULT_MAX_ATTEMPTS, 1, 5),
    retryBaseMs,
  };
}

function publicAssetUrl(value: unknown, siteUrl: string) {
  const path = safeMediaHref(value);
  if (!path) return '';
  if (path.startsWith('/')) return siteUrl ? `${siteUrl}${path}` : '';
  return path;
}

function playPath(release: BroadcastRelease) {
  const localId = encodeURIComponent(String(release.localId || '').trim());
  const parentId = encodeURIComponent(String(release.parentLocalId || '').trim());
  if (release.remoteType === 'episode' && parentId) return `/stream/tv/${parentId}${localId ? `?episode=${localId}` : ''}`;
  if (release.remoteType === 'tv') return localId ? `/stream/tv/${localId}` : '/stream';
  return localId ? `/stream/movies/${localId}` : '/stream';
}

function displayType(release: BroadcastRelease) {
  if (release.remoteType === 'episode') return '剧集单集';
  if (release.remoteType === 'tv' || String(release.type || '').toLowerCase() === 'tv') return '剧集';
  return '电影';
}

function displayTitle(release: BroadcastRelease) {
  const title = asText(release.title, '新片源');
  if (release.remoteType !== 'episode') return title;
  const series = asText(release.seriesTitle);
  const season = Number(release.seasonNumber);
  const episode = Number(release.episodeNumber);
  const marker = Number.isInteger(season) && Number.isInteger(episode) ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '';
  return [series, marker, title].filter(Boolean).join(' · ');
}

function render(template: string, release: BroadcastRelease, siteUrl: string) {
  const playUrl = siteUrl ? `${siteUrl}${playPath(release)}` : playPath(release);
  const releaseYear = Number(release.releaseYear);
  const ratingNumber = Number(release.rating);
  const values: Record<string, string> = {
    title: displayTitle(release),
    type: displayType(release),
    release_date: asText(release.releaseDate, '未知'),
    year: Number.isFinite(releaseYear) && releaseYear > 0 ? String(Math.trunc(releaseYear)) : '未知',
    rating: Number.isFinite(ratingNumber) && ratingNumber > 0 ? (ratingNumber / 10).toFixed(1) : '暂无',
    description: asText(release.description, '暂无简介').slice(0, 1400),
    poster_url: publicAssetUrl(release.posterPath, siteUrl),
    fanart_url: publicAssetUrl(release.fanartPath, siteUrl),
    play_url: playUrl,
    site_url: siteUrl ? `${siteUrl}/stream` : '/stream',
  };
  return template
    .replace(/\\n/g, '\n')
    .replace(/\{(title|type|release_date|description|site_url|year|rating|poster_url|fanart_url|play_url)\}/g, (_, key: string) => values[key]);
}

function messageOptions(target: BroadcastTarget): TelegramMessageOptions {
  return {
    ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
    ...(target.disableNotification === undefined ? {} : { disableNotification: target.disableNotification }),
  };
}

function wait(ms: number) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

async function claimDelivery(
  release: BroadcastRelease,
  target: BroadcastTarget,
  text: string,
  photoUrl: string,
  maxAttempts: number,
) {
  const releaseKey = String(release.releaseKey || '').trim().slice(0, 300);
  if (!releaseKey) return null;
  const existing = await prisma.telegramBroadcastDelivery.upsert({
    where: { releaseKey_targetKey: { releaseKey, targetKey: target.targetKey } },
    create: {
      releaseKey,
      targetKey: target.targetKey,
      chatId: target.chatId,
      threadId: target.threadId,
      targetLabel: target.label,
      title: displayTitle(release).slice(0, 300),
      text,
      photoUrl: photoUrl || null,
      releaseJson: JSON.stringify(release),
      status: 'pending',
    },
    update: {
      // Keep the first audit payload, but refresh a pending/failed delivery when
      // the operator edited the template before the retry became due.
      ...(photoUrl || text ? { text, photoUrl: photoUrl || null, releaseJson: JSON.stringify(release) } : {}),
    },
  });
  const now = new Date();
  if (existing.status === 'sent' || existing.attempts >= maxAttempts) return null;
  if (existing.nextAttemptAt && existing.nextAttemptAt > now) return null;
  const lockedUntil = new Date(now.getTime() + 10 * 60 * 1000);
  const claimed = await prisma.telegramBroadcastDelivery.updateMany({
    where: {
      id: existing.id,
      status: { not: 'sent' },
      attempts: { lt: maxAttempts },
      OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
      AND: [{ OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] }],
    },
    data: {
      status: 'processing',
      attempts: { increment: 1 },
      lockedUntil,
      lastError: null,
    },
  });
  return claimed.count === 1 ? { id: existing.id, attempt: existing.attempts + 1 } : null;
}

async function recordFailure(id: string, error: unknown, retryAt: Date | null) {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  await prisma.telegramBroadcastDelivery.update({
    where: { id },
    data: {
      status: retryAt ? 'failed' : 'failed',
      nextAttemptAt: retryAt,
      lockedUntil: null,
      lastError: message,
    },
  });
}

async function deliver(
  release: BroadcastRelease,
  target: BroadcastTarget,
  settings: BroadcastSettings,
  text: string,
  photoUrl: string,
): Promise<'sent' | 'failed' | 'skipped'> {
  const claim = await claimDelivery(release, target, text, photoUrl, settings.maxAttempts);
  if (!claim) return 'skipped';
  const row = await prisma.telegramBroadcastDelivery.findUnique({ where: { id: claim.id }, select: { attempts: true } });
  let attempts = row?.attempts || claim.attempt;
  while (attempts <= settings.maxAttempts) {
    try {
      const options = messageOptions(target);
      if (photoUrl) {
        // Telegram captions are capped at 1024 chars; the audit keeps the full
        // rendered text, while the operator-facing caption remains valid.
        await sendTelegramPhoto(target.chatId, photoUrl, text.slice(0, 1024), options);
      } else {
        await sendTelegramMessage(target.chatId, text, undefined, options);
      }
      await prisma.telegramBroadcastDelivery.update({
        where: { id: claim.id },
        data: { status: 'sent', sentAt: new Date(), nextAttemptAt: null, lockedUntil: null, lastError: null },
      });
      return 'sent';
    } catch (error) {
      if (attempts >= settings.maxAttempts) {
        await recordFailure(claim.id, error, null);
        return 'failed';
      }
      const delay = settings.retryBaseMs * 2 ** Math.max(0, attempts - 1);
      const retryAt = new Date(Date.now() + delay);
      await recordFailure(claim.id, error, retryAt);
      await wait(delay);
      const retryClaim = await prisma.telegramBroadcastDelivery.updateMany({
        where: {
          id: claim.id,
          status: 'failed',
          attempts: { lt: settings.maxAttempts },
          OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }],
        },
        data: { status: 'processing', attempts: { increment: 1 }, lockedUntil: new Date(Date.now() + 10 * 60 * 1000), nextAttemptAt: null },
      });
      if (retryClaim.count !== 1) return 'skipped';
      attempts += 1;
    }
  }
  return 'failed';
}

/**
 * Broadcast only the release candidates produced by the current import. The
 * durable ledger, not the caller's payload, is the idempotency boundary.
 */
export async function broadcastMediaReleases(releases: BroadcastRelease[]): Promise<BroadcastResult> {
  if (!releases.length) return { sent: 0, failed: 0, skipped: 0, attempted: 0 };
  const config = await getTelegramConfig();
  if (!config.botToken) return { sent: 0, failed: 0, skipped: releases.length, attempted: 0 };
  const settings = await readBroadcastSettings();
  if (!settings.enabled || !settings.targets.length) return { sent: 0, failed: 0, skipped: releases.length, attempted: 0 };
  const siteUrl = safeSiteUrl(config.siteUrl || '');
  const result: BroadcastResult = { sent: 0, failed: 0, skipped: 0, attempted: 0 };
  for (const release of releases.slice(0, MAX_RELEASES_PER_RUN)) {
    const text = render(settings.template, release, siteUrl);
    const photoUrl = publicAssetUrl(release.posterPath, siteUrl);
    for (const target of settings.targets) {
      const status = await deliver(release, target, settings, text, photoUrl);
      if (status === 'sent') result.sent += 1;
      else if (status === 'failed') result.failed += 1;
      else result.skipped += 1;
      if (status !== 'skipped') result.attempted += 1;
    }
  }
  return result;
}

export { DEFAULT_TEMPLATE, parseTargets, render };
