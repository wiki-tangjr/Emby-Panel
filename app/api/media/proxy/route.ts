import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { assertPublicMediaUrl, PublicMediaUrlError } from '@/lib/public-media-url';
import { hasMediaAccess, MEDIA_ACCESS_DENIED_MESSAGE } from '@/lib/media/access';
import {
  playbackProviderHeaders,
  resolvePlaybackTarget,
  verifyPlaybackResourceToken,
  verifyPlaybackProxyToken,
} from '@/lib/media/playback-proxy';
import { findConfiguredMediaLine, resolveMediaLineSource } from '@/lib/media/line-config';
import { rewriteManifest } from '@/lib/media/manifest';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const GENERIC_ERROR = '播放线路暂时不可用';

function fail(status: number) {
  return NextResponse.json({ ok: false, msg: GENERIC_ERROR }, { status });
}

function denyAccess() {
  return NextResponse.json({ ok: false, msg: MEDIA_ACCESS_DENIED_MESSAGE }, { status: 403 });
}

function proxyResponse(upstream: Response) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
  });
  for (const name of ['content-type', 'content-length', 'content-range', 'last-modified']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers,
  });
}

function isManifest(target: URL, contentType: string | null) {
  return /mpegurl|dash\+xml/i.test(contentType || '') || /\.(?:m3u8|mpd)(?:$|[?#])/i.test(target.pathname);
}

async function handle(request: Request) {
  const session = await getSession();
  if (!session || typeof session.id !== 'number') return fail(401);

  const token = verifyPlaybackProxyToken(new URL(request.url).searchParams.get('token'));
  if (!token || token.userId !== session.id) return fail(403);

  const requestUrl = new URL(request.url);
  const selectedLineId = requestUrl.searchParams.get('line')?.trim() || '';
  const selectedLine = selectedLineId ? await findConfiguredMediaLine(selectedLineId) : null;
  if (selectedLineId && !selectedLine) return fail(404);
  const resourceParam = requestUrl.searchParams.get('resource');
  const resource = verifyPlaybackResourceToken(resourceParam);
  if (resourceParam !== null && !resource) return fail(403);
  if (resource && (resource.userId !== token.userId || resource.assetId !== token.assetId || resource.kind !== token.kind || resource.subtitleId !== token.subtitleId || resource.lineId !== selectedLineId)) return fail(403);

  const owner = await prisma.user.findUnique({
    where: { id: session.id },
    select: { role: true, trafficLimit: true, expireDate: true, uhdMemberId: true },
  });
  if (!owner) return fail(401);
  if (!hasMediaAccess(owner)) return denyAccess();

  const asset = await prisma.mediaAsset.findUnique({
    where: { id: token.assetId },
    include: { subtitles: true },
  });
  if (!asset || !asset.enabled) return fail(404);

  let source = token.kind === 'download' ? (asset.downloadPath || asset.playPath) : asset.playPath;
  if (token.kind === 'subtitle') {
    const subtitle = asset.subtitles.find((item) => item.id === token.subtitleId);
    if (!subtitle) return fail(404);
    source = subtitle.url;
  }

  const rootSource = selectedLine ? resolveMediaLineSource(source, selectedLine.target) : source;
  const routedSource = resource?.target || rootSource;
  const isLocalRoot = rootSource.startsWith('/') && !rootSource.startsWith('//') && !rootSource.startsWith('/\\');
  const rootTarget = resolvePlaybackTarget(rootSource, request.url);
  const target = resolvePlaybackTarget(routedSource, request.url);
  if (!rootTarget || !target || target.username || target.password) return fail(502);
  try {
    // A configured line may be an operator-owned internal origin. Its root
    // target is trusted, but a manifest from that origin is not allowed to
    // pick *another* private host through an encrypted resource token.
    const sameAuthorizedOrigin = Boolean(resource && (selectedLine || isLocalRoot) && rootTarget.origin === target.origin);
    if (resource) {
      if (!sameAuthorizedOrigin) assertPublicMediaUrl(routedSource, '播放地址');
    } else if (!selectedLine && !isLocalRoot) {
      assertPublicMediaUrl(routedSource, '播放地址');
    }
  } catch (error) {
    if (!(error instanceof PublicMediaUrlError)) console.error('Media proxy target rejected:', error);
    return fail(502);
  }
  // Relative local roots can legitimately contain same-origin HLS segments.
  // Those hops must not inherit a provider member identity or credentials.
  const localSource = rootTarget.origin === new URL(request.url).origin
    && target.origin === rootTarget.origin;

  // An external source must have an explicit mapped upstream member. Local
  // assets are allowed without one; external playback otherwise could consume
  // an operator account's traffic by accident.
  if (!localSource && !owner.uhdMemberId) return fail(403);
  // Local paths are resolved against this service and must never receive the
  // provider credentials/member identity used for an external media hop.
  const headers = localSource ? new Headers() : playbackProviderHeaders(target, owner.uhdMemberId);
  const range = request.headers.get('range');
  if (range) headers.set('range', range);
  const ifRange = request.headers.get('if-range');
  if (ifRange) headers.set('if-range', ifRange);

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch (error) {
    console.error('Media proxy fetch failed:', error instanceof Error ? error.message : 'unknown error');
    return fail(502);
  }

  // Never forward a provider redirect or its body/headers to the browser.
  if (upstream.status >= 300 && upstream.status < 400) return fail(502);
  if (!(upstream.ok || upstream.status === 416)) return fail(502);
  if (isManifest(target, upstream.headers.get('content-type'))) {
    const body = await upstream.text();
    const rewritten = rewriteManifest(body, target, token, requestUrl.searchParams.get('token') || '', selectedLineId);
    const headers = new Headers({
      'Cache-Control': 'private, no-store, max-age=0',
      'Content-Type': upstream.headers.get('content-type') || 'application/vnd.apple.mpegurl',
      'X-Content-Type-Options': 'nosniff',
    });
    return new Response(rewritten, { status: upstream.status, headers });
  }
  return proxyResponse(upstream);
}

export async function GET(request: Request) {
  return handle(request);
}

export async function HEAD(request: Request) {
  return handle(request);
}
