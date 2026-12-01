'use client';

import axios, { type AxiosResponse } from 'axios';

import type { Locale } from '@/locales/dictionary';
import { localizedApiError } from '@/lib/localized-api-error';

/**
 * Browser-side reading of our API envelope.
 *
 * Upstream's client (`t` in api-DcHtON_4.js) never rejects on a business
 * failure: it resolves `{ ok: false, msg }` so dialogs can surface the server's
 * own wording. Our routes instead answer HTTP 4xx with `{ error, msg }`, which
 * makes axios reject with a generic English message
 * ("Request failed with status code 400"). Every dialog therefore has to dig
 * the real `msg` back out, and this module is the single place that knows how.
 *
 * Getting this wrong is user-visible: the toast would read as a technical error
 * instead of 「当前密码不正确」.
 */

export type ApiEnvelope<T> = { ok?: boolean; data?: T; msg?: string; error?: string; error_code?: string | null };

/**
 * The server's own wording for a failure, localised for the active member UI.
 *
 * `locale` intentionally defaults to `zh`: this module is also shared by the
 * Chinese-only admin console, while every member-facing caller passes the
 * active locale explicitly.
 */
export function apiMessage(error: unknown, fallback: string, locale: Locale = 'zh'): string {
  if (axios.isAxiosError<ApiEnvelope<unknown>>(error)) {
    const data = error.response?.data;
    const message = data?.error || data?.msg || (error.message && !isGenericAxiosMessage(error.message) ? error.message : '');
    return localizedApiError(message || error, locale, fallback);
  }
  return localizedApiError(error, locale, fallback);
}

/** axios' own status text carries no information for a user. */
function isGenericAxiosMessage(message: string) {
  return message.startsWith('Request failed with status code');
}

/**
 * Upstream's `J()`: return `data`, or throw an Error carrying the server's
 * `msg` so a caller's `run()` wrapper can toast it verbatim.
 */
export function unwrapEnvelope<T>(res: AxiosResponse<ApiEnvelope<T>>, fallback: string, locale: Locale = 'zh'): T {
  const envelope = res.data;
  if (!envelope?.ok || envelope.data === undefined) {
    throw new Error(localizedApiError(envelope?.msg || envelope?.error, locale, fallback));
  }
  return envelope.data as T;
}

/**
 * Upstream's `M()`: like `unwrapEnvelope`, but for endpoints whose success
 * carries no payload. A rejected status becomes the server's `msg`.
 */
export async function expectOk<T>(
  request: Promise<AxiosResponse<ApiEnvelope<T>>>,
  fallback: string,
  locale: Locale = 'zh',
): Promise<void> {
  const res = await request.catch((error: unknown) => {
    throw new Error(apiMessage(error, fallback, locale));
  });
  if (res.data && res.data.ok === false) {
    throw new Error(localizedApiError(res.data.msg || res.data.error, locale, fallback));
  }
}

/**
 * Upstream's `J()`: await the request, then return `data`.
 *
 * A rejected status is converted into an Error carrying the server's own `msg`,
 * so a dialog's `run()` wrapper toasts 「当前密码不正确」 rather than axios'
 * generic English status text.
 */
export async function unwrapOk<T>(
  request: Promise<AxiosResponse<ApiEnvelope<T>>>,
  fallback: string,
  locale: Locale = 'zh',
): Promise<T> {
  const res = await request.catch((error: unknown) => {
    throw new Error(apiMessage(error, fallback, locale));
  });
  return unwrapEnvelope(res, fallback, locale);
}
