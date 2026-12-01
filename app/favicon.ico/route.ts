import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { existingLocalImageOrEmpty } from '@/lib/local-assets.server';

export const dynamic = 'force-dynamic';

/**
 * Keep the browser's conventional fallback request white-label too. The root
 * metadata publishes the configured icon, but browsers and extensions may
 * still probe `/favicon.ico` before metadata is available. Redirecting to the
 * validated local upload avoids a noisy 404 and never exposes a remote URL.
 */
export async function GET(request: Request) {
  let logo = '/logo.png';
  try {
    const setting = await prisma.systemSetting.findUnique({ where: { key: 'site_logo' } });
    logo = existingLocalImageOrEmpty(setting?.value) || logo;
  } catch {
    // The local fallback remains available while the database is unavailable.
  }

  const response = NextResponse.redirect(new URL(logo, request.url), 307);
  response.headers.set('cache-control', 'no-store, max-age=0');
  return response;
}
