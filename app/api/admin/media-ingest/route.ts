import { NextResponse } from 'next/server';

import { requireContentAdminActor } from '@/lib/admin-security';
import { ingestMedia, IngestInputError, type MediaIngestProvider } from '@/lib/media/ingest';
import { readJsonBody } from '@/lib/request-json';
import { broadcastMediaReleases } from '@/lib/telegram-broadcast';

export const dynamic = 'force-dynamic';

const PROVIDERS = new Set<MediaIngestProvider>(['filesystem', 'emby', 'jellyfin', 'snapshot']);

/**
 * POST /api/admin/media-ingest
 *
 * Import a local JSON export. `payload` is preferred for an uploaded file;
 * `file_path` is resolved beneath MEDIA_INGEST_ROOT for scheduled/local jobs.
 * The route deliberately does not fetch arbitrary URLs or call an upstream API.
 */
export async function POST(request: Request) {
  if (!(await requireContentAdminActor())) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;
  try {
    const body = parsed.body as Record<string, unknown>;
    if (JSON.stringify(body).length > 10 * 1024 * 1024) {
      return NextResponse.json({ error: '媒体库 JSON 不能超过 10 MB' }, { status: 413 });
    }
    const provider = String(body.provider ?? body.source_type ?? 'snapshot') as MediaIngestProvider;
    if (!PROVIDERS.has(provider)) return NextResponse.json({ error: '不支持的媒体库来源' }, { status: 400 });
    const result = await ingestMedia({
      provider,
      sourceKey: String(body.source_key ?? body.sourceKey ?? '').trim(),
      payload: body.payload,
      filePath: typeof body.file_path === 'string' ? body.file_path : undefined,
      reconcileAssets: body.reconcile_assets === true,
    });
    const { newReleases, ...publicResult } = result;
    let broadcast = { sent: 0, failed: 0, skipped: 0, attempted: 0 };
    try {
      // `ingestMedia` determines novelty inside the same transaction. This is
      // important for file imports and prevents a repeated snapshot from
      // replaying every existing title to every group.
      broadcast = await broadcastMediaReleases(newReleases);
    } catch (error) {
      // A Telegram outage must never roll back an otherwise successful local
      // media import. The delivery ledger retains failures when available.
      console.error('Telegram media broadcast failed:', error);
      broadcast = { sent: 0, failed: newReleases.length, skipped: 0, attempted: 0 };
    }
    return NextResponse.json({ success: true, result: publicResult, broadcast });
  } catch (error) {
    if (error instanceof IngestInputError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error('Media ingest failed:', error);
    return NextResponse.json({ error: '媒体库同步失败' }, { status: 500 });
  }
}
