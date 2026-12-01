import { NextResponse } from 'next/server';

/**
 * A deliberately small unauthenticated liveness probe for the reverse proxy.
 * Detailed database and upstream checks remain behind the administrator-only
 * `/api/admin/health` endpoint and are not exposed to load balancers.
 */
export function GET() {
  return NextResponse.json(
    { ok: true, service: 'emby-panel' },
    {
      headers: {
        'cache-control': 'no-store, max-age=0',
      },
    },
  );
}
