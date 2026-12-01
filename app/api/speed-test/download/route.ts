import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import {
  cancelSpeedSession,
  DOWNLOAD_CHUNK_BYTES,
  MIB,
  resolveDownloadSession,
  setSpeedSessionServerBytes,
} from '@/lib/speed-test';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Reused for every response: the client measures throughput, not entropy, and
 * allocating a fresh 256 KiB of random bytes per pull would dominate the timing
 * on a fast link. Random content still defeats transfer compression.
 */
const CHUNK = randomChunk();

function randomChunk() {
  const buffer = new Uint8Array(DOWNLOAD_CHUNK_BYTES);
  for (let i = 0; i < buffer.length; i += 1) buffer[i] = Math.floor(Math.random() * 256);
  return buffer;
}

/**
 * Streams `size_mb` MiB of measured payload.
 *
 * `Content-Length` is set because the client falls back to the requested size
 * only when it is absent, and progress would then be a guess. Every byte written
 * is counted here, and the count is persisted on both completion and abort - the
 * cancelled case still consumed real traffic and has to be billed.
 */
export async function GET(req: Request) {
  const session = await getSession();
  if (typeof session?.id !== 'number') {
    return NextResponse.json({ ok: false, msg: '登录已过期，请重新登录' }, { status: 401 });
  }

  const url = new URL(req.url);
  const sessionId = url.searchParams.get('session_id');
  const resolved = await resolveDownloadSession(sessionId, session.id);
  if (!resolved.ok) {
    const status = resolved.status === 404 ? 403 : resolved.status;
    return NextResponse.json({ ok: false, msg: '当前线路或流量不可用' }, { status });
  }

  const { id, sizeMib } = resolved.row;
  const totalBytes = sizeMib * MIB;
  let written = 0;
  let settled = false;

  /**
   * Writes the final tally, then settles the session.
   *
   * Awaited before `controller.close()` so the client's report cannot overtake
   * it: `recordSpeedReport` prefers the server count, and closing first would
   * leave a race where the report lands on a null tally.
   */
  const finish = async (cancelled: boolean) => {
    if (settled) return;
    settled = true;
    await setSpeedSessionServerBytes(id, written).catch(() => undefined);
    if (cancelled) await cancelSpeedSession(id, session.id).catch(() => undefined);
  };

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (written >= totalBytes) {
        await finish(false);
        controller.close();
        return;
      }
      const remaining = totalBytes - written;
      const slice = remaining < CHUNK.length ? CHUNK.subarray(0, remaining) : CHUNK;
      written += slice.length;
      controller.enqueue(slice);
      if (written >= totalBytes) {
        await finish(false);
        controller.close();
      }
    },
    async cancel() {
      // Client aborted mid-transfer: keep the partial count and charge it.
      await finish(true);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(totalBytes),
      'Cache-Control': 'no-store, max-age=0',
      'Content-Disposition': `attachment; filename="speedtest-${sizeMib}mib.bin"`,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
