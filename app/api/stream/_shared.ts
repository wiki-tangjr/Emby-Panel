import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { parsePagination } from '@/lib/pagination';
import { stateOverlay } from '@/lib/media-state';
import type { StateOverlay } from '@/lib/media/state-overlay';
import { normalizeSortKey, normalizeSortOrder } from '@/lib/media/sort';
import type { SortKey, SortOrder } from '@/lib/media/types';
import type { MediaStateError } from '@/lib/media-state';
import { MEDIA_ACCESS_DENIED_MESSAGE } from '@/lib/media/access';

/**
 * Shared plumbing for the `/api/stream/me/*` and `/api/stream/playback/*`
 * routes.
 *
 * Upstream answers every media-state call with the `{ ok, data }` envelope and
 * keeps business failures on HTTP 200, so a logged-in account that hits a bad
 * id gets `{ ok: false, msg }` rather than a 4xx the player would treat as a
 * dropped session. Only an expired login returns 401, which is what tells the
 * client to clear its state and bounce to `/login`.
 */

export const EXPIRED_MSG = '登录已过期，请重新登录';

/** Upstream answers an unknown id with a business failure, not a 404. */
export const NOT_FOUND_MSG = '媒体不存在';
/** A catalogue read failed on the server; never make this look like an empty shelf. */
export const CATALOG_UNAVAILABLE_MSG = '媒体目录暂时不可用，请稍后重试';

export async function requireMediaUser(): Promise<{ id: number } | null> {
  const session = await getSession();
  return session?.id != null ? { id: session.id } : null;
}

export function expired() {
  return NextResponse.json({ ok: false, msg: EXPIRED_MSG }, { status: 401 });
}

export function mediaAccessDenied() {
  return NextResponse.json({ ok: false, msg: MEDIA_ACCESS_DENIED_MESSAGE }, { status: 403 });
}

/**
 * Transport failure for a catalogue read. This keeps the media envelope while
 * making the browser query enter its retryable error state.
 */
export function catalogUnavailable() {
  return NextResponse.json({ ok: false, msg: CATALOG_UNAVAILABLE_MSG }, { status: 503 });
}

export function ok<T>(data: T) {
  return NextResponse.json({ ok: true, data });
}

/** `{ ok: false, msg }` on HTTP 200, matching upstream's business-failure shape. */
export function fail(error: MediaStateError) {
  return NextResponse.json({ ok: false, msg: error.msg });
}

/**
 * The signed-in account plus its catalogue overlay.
 *
 * Upstream bakes the member's own `user_state` into every `/stream/library/*`
 * payload, so the catalogue routes resolve both in one step and hand the
 * overlay to `decorateItems` / `decorateWithState`. Entitlement is deliberately
 * not checked here: an expired subscription hides the library in the UI (and
 * blocks the CDN) but must not erase the history the account already owns.
 */
export async function catalogUser(): Promise<{ id: number; overlay: StateOverlay } | null> {
  const user = await requireMediaUser();
  if (!user) return null;
  return { id: user.id, overlay: await stateOverlay(user.id) };
}

/** Business failure for an id that is not in the catalogue. */
export function notFound() {
  return fail({ ok: false, status: 404, msg: NOT_FOUND_MSG });
}

/** Page params shared with upstream's `?page=&page_size=` reads. */
export function readPaging(url: URL, defaultSize = 20, maxSize = 100) {
  return parsePagination(
    url.searchParams.get('page'),
    url.searchParams.get('page_size'),
    { fallbackPageSize: defaultSize, maxPageSize: maxSize },
  );
}

/** Body reader that never throws: a malformed payload becomes `{}`. */
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => ({}));
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

/**
 * Upstream's `?sort_by=&sort_order=` pair.
 *
 * The order falls back to upstream's `w(sortBy)` rule (ascending only for the
 * title sort) when the client omits it or sends something unrecognised, so a
 * hand-written URL still sorts the way the page does.
 */
export function readSort(url: URL): { sortBy: SortKey; sortOrder: SortOrder } {
  const sortBy = normalizeSortKey(url.searchParams.get('sort_by'));
  return { sortBy, sortOrder: normalizeSortOrder(url.searchParams.get('sort_order'), sortBy) };
}
