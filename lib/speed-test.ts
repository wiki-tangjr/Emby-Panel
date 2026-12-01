import { randomBytes, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import { prisma } from '@/lib/prisma';
import { withWriteRetry } from '@/lib/db-transaction';
import { listConfiguredMediaLines, toPublicMediaLine } from '@/lib/media/line-config';
import { normalizeIp } from '@/lib/sessions';

/**
 * Server side of the /speed page.
 *
 * Upstream runs the download against each configured playback domain and only
 * keeps the numbers on its own edge. Our lines are ours to serve, so the
 * measured bytes come out of this process and the finished report is persisted
 * in `SpeedTestSession` - that is what makes a test auditable later and what
 * stops a `report_token` from being replayed.
 */

/** Same-origin fallback line id. Configured lines keep their own ids. */
export const LOCAL_LINE_ID = 'local';

/** Bytes per MiB; the contract with the client is MiB in, bytes on the wire. */
export const MIB = 1024 * 1024;

/** Upstream's size picker: `const lT=[32,64,100]`. */
export const SPEED_SIZES_MIB = [32, 64, 100] as const;

/** A minted session is only claimable for this long before it is pruned. */
const SESSION_TTL_MS = 60 * 60 * 1000;

/** Chunk written per `ReadableStream` pull: 256 KiB keeps throughput high. */
export const DOWNLOAD_CHUNK_BYTES = 256 * 1024;

export type SpeedLine = {
  id: string;
  name: string;
  description: string;
  enabled?: boolean;
};

export type SpeedAccess =
  | { ok: true }
  | { ok: false; status: 401 | 403; msg: string };

const FALLBACK_LINE: SpeedLine = {
  id: LOCAL_LINE_ID,
  name: '本站直连',
  description: '由本站服务器直接下发测速数据',
  enabled: true,
};

/**
 * Lines the speed page can test.
 *
 * Reuses the media-line configuration the stream shell already reads, but never
 * returns an empty list: without a playable line configured the page still has
 * something honest to measure (this origin), which is what keeps the control bar
 * from rendering a permanently disabled button.
 */
export async function listSpeedLines(): Promise<SpeedLine[]> {
  const lines = (await listConfiguredMediaLines()).map(toPublicMediaLine);
  return lines.length > 0 ? [...lines, FALLBACK_LINE] : [FALLBACK_LINE];
}

/**
 * Subscription gate shared by every speed endpoint.
 *
 * Mirrors `MediaServiceProvider.hasAccess` so the page and the API can never
 * disagree: agents and admins are always allowed, everyone else needs an
 * unexpired plan with a positive traffic allowance and enough left for the file
 * they asked for. Upstream answers 403 with 「当前线路或流量不可用」 here.
 */
export async function checkSpeedAccess(
  userId: number,
  sizeMib: number
): Promise<SpeedAccess> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, trafficLimit: true, trafficUsed: true, expireDate: true },
  });
  if (!user) return { ok: false, status: 401, msg: '登录已过期，请重新登录' };

  if (user.role === 'agent' || user.role === 'admin') return { ok: true };

  const expiresAt = user.expireDate ? new Date(user.expireDate).getTime() : 0;
  const limitMb = Number(user.trafficLimit || 0);
  if (!expiresAt || expiresAt <= Date.now() || limitMb <= 0) {
    return { ok: false, status: 403, msg: '当前线路或流量不可用' };
  }

  const usedMb = Number(user.trafficUsed || 0);
  if (limitMb * 1024 - usedMb < sizeMib) {
    return { ok: false, status: 403, msg: '当前线路或流量不可用' };
  }

  return { ok: true };
}

/** Drops minted-but-never-reported sessions so the table cannot grow forever. */
export async function pruneSpeedSessions() {
  const cutoff = new Date(Date.now() - SESSION_TTL_MS);
  await prisma.speedTestSession
    .deleteMany({ where: { status: 'created', createdAt: { lt: cutoff } } })
    .catch(() => undefined);
}

export type MintedSession = {
  session_id: string;
  report_token: string;
};

/** Mints the pair the client needs: an id for the download, a token for the report. */
export async function mintSpeedSession(input: {
  userId: number;
  lineId: string | null;
  sizeMib: number;
  ip: string | null;
  userAgent: string | null;
}): Promise<MintedSession> {
  await pruneSpeedSessions();

  const id = randomUUID();
  const reportToken = randomBytes(24).toString('hex');
  await prisma.speedTestSession.create({
    data: {
      id,
      reportToken,
      userId: input.userId,
      lineId: input.lineId,
      sizeMib: input.sizeMib,
      ip: input.ip,
      userAgent: input.userAgent,
    },
  });

  return { session_id: id, report_token: reportToken };
}

/**
 * Validates a download request against its session.
 *
 * The session must exist, still be pending, belong to the caller and be inside
 * its TTL. `sizeMib` is returned from the row rather than trusted from the
 * query string, so a client cannot ask for a larger file than it was granted.
 */
export async function resolveDownloadSession(
  sessionId: string | null,
  userId: number
): Promise<{ ok: true; row: { id: string; sizeMib: number } } | { ok: false; status: 401 | 403 | 404 }> {
  if (!sessionId) return { ok: false, status: 403 };

  const row = await prisma.speedTestSession.findUnique({
    where: { id: sessionId },
    select: { id: true, userId: true, sizeMib: true, status: true, createdAt: true },
  });
  if (!row) return { ok: false, status: 404 };
  if (row.userId !== userId) return { ok: false, status: 403 };
  if (row.status !== 'created') return { ok: false, status: 403 };
  if (Date.now() - new Date(row.createdAt).getTime() > SESSION_TTL_MS) return { ok: false, status: 403 };

  return { ok: true, row: { id: row.id, sizeMib: row.sizeMib } };
}

export type SpeedReportInput = {
  session_id: string;
  report_token: string;
  average_mbps?: number;
  peak_mbps?: number;
  elapsed_ms?: number;
  sample_count?: number;
  server_downloaded_bytes?: number;
};

/**
 * Add measured traffic without deriving an absolute total from a stale read.
 * `trafficUsed` predates the speed-test feature and is nullable in old rows, so
 * the first charge initializes it and later charges use Prisma's atomic
 * increment operation. The caller must already be inside the write transaction
 * that claimed the one-shot session.
 */
async function addMeasuredTraffic(
  tx: Prisma.TransactionClient,
  userId: number,
  addedMb: number,
) {
  if (!(addedMb > 0)) return;
  const account = await tx.user.findUnique({
    where: { id: userId },
    select: { trafficUsed: true },
  });
  if (!account) return;

  if (account.trafficUsed == null) {
    await tx.user.update({ where: { id: userId }, data: { trafficUsed: addedMb } });
    return;
  }

  await tx.user.update({
    where: { id: userId },
    data: { trafficUsed: { increment: addedMb } },
  });
}

/**
 * Records a finished test. One-shot by design: the row flips to `completed`, so
 * a replayed token is refused with upstream's 「测速上报已失效」.
 */
export async function recordSpeedReport(
  input: SpeedReportInput,
  userId: number
): Promise<{ ok: true } | { ok: false; status: 401 | 403 }> {
  if (!input.session_id || !input.report_token) return { ok: false, status: 403 };

  return withWriteRetry(async (tx) => {
    const row = await tx.speedTestSession.findUnique({
      where: { id: input.session_id },
      select: {
        id: true,
        userId: true,
        reportToken: true,
        status: true,
        serverBytes: true,
      },
    });
    if (!row) return { ok: false, status: 403 } as const;
    if (row.userId !== userId) return { ok: false, status: 401 } as const;
    if (row.reportToken !== input.report_token || row.status !== 'created') {
      return { ok: false, status: 403 } as const;
    }

    // Claim the token and bill its bytes in the same transaction. A concurrent
    // report sees `status != created` and cannot charge or overwrite this row.
    const serverBytes =
      row.serverBytes != null
        ? clampInt(row.serverBytes, 0, 4096 * MIB) ?? 0
        : clampInt(input.server_downloaded_bytes, 0, 4096 * MIB) ?? 0;
    const addedMb = serverBytes > 0 ? Number((serverBytes / MIB).toFixed(2)) : 0;
    const claimed = await tx.speedTestSession.updateMany({
      where: {
        id: row.id,
        userId,
        reportToken: input.report_token,
        status: 'created',
      },
      data: {
        status: 'completed',
        peakMbps: clampFloat(input.peak_mbps, 0, 5000),
        averageMbps: clampFloat(input.average_mbps, 0, 5000),
        elapsedMs: clampInt(input.elapsed_ms, 0, 24 * 60 * 60 * 1000),
        sampleCount: clampInt(input.sample_count, 0, 100000),
        serverBytes,
        reportedAt: new Date(),
      },
    });
    if (claimed.count !== 1) return { ok: false, status: 403 } as const;

    // The measured bytes really left the server, so they are billed like any
    // other traffic. `trafficLimit` is in GB and `trafficUsed` in MB.
    await addMeasuredTraffic(tx, userId, addedMb);
    return { ok: true } as const;
  });
}

/**
 * Publishes the byte count the download stream actually wrote.
 *
 * Called on completion *and* on abort, so a cancelled test still bills the
 * partial transfer instead of losing it.
 */
export async function setSpeedSessionServerBytes(sessionId: string, bytes: number) {
  await prisma.speedTestSession
    .update({
      where: { id: sessionId },
      data: { serverBytes: clampInt(bytes, 0, 4096 * MIB) },
    })
    .catch(() => undefined);
}

/**
 * Settles an abandoned session.
 *
 * Upstream reports only on completion, so a cancelled download would otherwise
 * vanish: we served real bytes but never billed them. The row is kept as
 * `cancelled` with its byte count instead of being deleted, and the partial
 * transfer is charged exactly like a finished one.
 */
export async function cancelSpeedSession(sessionId: string, userId: number) {
  await withWriteRetry(async (tx) => {
    const row = await tx.speedTestSession.findUnique({
      where: { id: sessionId },
      select: { id: true, userId: true, status: true, serverBytes: true },
    });
    if (!row || row.userId !== userId || row.status !== 'created') return;

    const bytes = Number(row.serverBytes || 0);
    const addedMb = bytes > 0 ? Number((bytes / MIB).toFixed(2)) : 0;
    const claimed = await tx.speedTestSession.updateMany({
      where: { id: row.id, userId, status: 'created' },
      data: { status: 'cancelled' },
    });
    if (claimed.count !== 1) return;

    // Cancellation also represents real bytes sent. Claiming the row first
    // prevents a racing report from billing the same transfer a second time.
    await addMeasuredTraffic(tx, userId, addedMb);
  }).catch(() => undefined);
}

/**
 * Location and ISP for the network-info card.
 *
 * There is no GeoIP database in this deployment, so public addresses report
 * nothing rather than an invented city. Loopback and private ranges are named
 * for what they factually are, which is what a local test actually sees.
 */
export function describeNetwork(ip: string | null): {
  ip: string;
  display_location: string | null;
  isp: string | null;
} {
  const value = ip && ip !== '--' ? normalizeIp(ip) : '--';
  if (value === '--') return { ip: value, display_location: null, isp: null };

  if (isLoopback(value)) return { ip: value, display_location: '本机回环', isp: '本机网络' };
  if (isPrivate(value)) return { ip: value, display_location: '局域网', isp: '内网直连' };
  return { ip: value, display_location: null, isp: null };
}

function isLoopback(ip: string) {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
}

function isPrivate(ip: string) {
  if (ip.includes(':')) {
    const lower = ip.toLowerCase();
    return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
  }
  const [a, b] = ip.split('.').map((part) => Number(part));
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function clampFloat(value: unknown, min: number, max: number): number | null {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Number(Math.min(Math.max(num, min), max).toFixed(3));
}

function clampInt(value: unknown, min: number, max: number): number | null {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.min(Math.max(Math.round(num), min), max);
}
