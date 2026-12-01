'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { useLanguage } from '@/context/LanguageContext';
import { GENERIC_REQUEST_FAILED, localizedApiError } from '@/lib/localized-api-error';

/**
 * Minimal stand-in for the react-query bits upstream's media-request bundle
 * uses. Our API answers `{ ok, data }` / `{ ok: false, msg }`, so the hook
 * keeps the whole envelope and lets pages branch on `data.ok` exactly like the
 * copied markup does (`m.data?.ok ? m.data.data : undefined`).
 */

export type UpEnvelope<T> = { ok: true; data: T } | { ok: false; msg: string };

type QueryState<T> = {
  data: UpEnvelope<T> | undefined;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  dataUpdatedAt: number;
};

type QueryArgs<T> = {
  /** POST body; omit for GET. Changing it refetches. */
  body?: unknown;
  /** Skip the request entirely (keeps `isPending` false). */
  enabled?: boolean;
  url: string;
  transform?: (raw: unknown) => T;
};

/** Stable JSON key so object identities do not retrigger fetches. */
function bodyKey(body: unknown) {
  try {
    return JSON.stringify(body ?? null);
  } catch {
    return String(body);
  }
}

export function useUpQuery<T>({ url, body, enabled = true, transform }: QueryArgs<T>) {
  const { locale } = useLanguage();
  const [state, setState] = useState<QueryState<T>>({
    data: undefined,
    isPending: enabled,
    isError: false,
    isFetching: enabled,
    dataUpdatedAt: 0,
  });
  const [nonce, setNonce] = useState(0);
  const key = bodyKey(body);
  const requestId = useRef(0);

  const refetch = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) {
      setState((prev) => ({ ...prev, isPending: false, isFetching: false }));
      return;
    }
    const id = ++requestId.current;
    setState((prev) => ({ ...prev, isFetching: true, isPending: prev.data === undefined }));

    (async () => {
      try {
        const response = await fetch(url, {
          method: body === undefined ? 'GET' : 'POST',
          credentials: 'same-origin',
          headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : key,
        });
        const payload = (await response.json()) as UpEnvelope<T>;
        if (id !== requestId.current) return;
        const localised = localiseEnvelope(payload, locale);
        setState({
          data: transform ? remap(localised, transform) : localised,
          isPending: false,
          isError: !response.ok && response.status >= 500,
          isFetching: false,
          dataUpdatedAt: Date.now(),
        });
      } catch {
        if (id !== requestId.current) return;
        setState((prev) => ({ ...prev, isPending: false, isFetching: false, isError: true }));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, key, nonce, enabled, locale]);

  return { ...state, refetch };
}

function remap<T>(payload: UpEnvelope<T>, transform: (raw: unknown) => T): UpEnvelope<T> {
  return payload.ok ? { ok: true, data: transform(payload.data) } : payload;
}

type MutationArgs<TReq, TRes> = {
  method?: 'POST' | 'PUT' | 'DELETE';
  url: (input: TReq) => string;
  body?: (input: TReq) => unknown;
};

/** Mirrors the `mutateAsync` calls upstream makes for create/update/delete. */
export function useUpMutation<TReq, TRes>({ method = 'POST', url, body }: MutationArgs<TReq, TRes>) {
  const { locale } = useLanguage();
  const [isPending, setPending] = useState(false);
  const [data, setData] = useState<UpEnvelope<TRes> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const mutateAsync = useCallback(
    async (input: TReq): Promise<UpEnvelope<TRes>> => {
      setPending(true);
      try {
        const requestBody = body?.(input);
        const response = await fetch(url(input), {
          method,
          credentials: 'same-origin',
          headers: requestBody === undefined ? undefined : { 'Content-Type': 'application/json' },
          body: requestBody === undefined ? undefined : JSON.stringify(requestBody),
        });
        const payload = localiseEnvelope((await response.json()) as UpEnvelope<TRes>, locale);
        if (mounted.current) setData(payload);
        return payload;
      } catch (error) {
        const failed: UpEnvelope<TRes> = {
          ok: false,
          msg: localizedApiError(error, locale, GENERIC_REQUEST_FAILED[locale]),
        };
        if (mounted.current) setData(failed);
        return failed;
      } finally {
        if (mounted.current) setPending(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [method, url, body, locale],
  );

  /** Mirrors react-query's `reset`: drop the last response (used on tab change). */
  const reset = useCallback(() => setData(undefined), []);

  return { mutateAsync, isPending, data, reset };
}

/** Localise the legacy `ok:false,msg` envelope before any component sees it. */
function localiseEnvelope<T>(payload: UpEnvelope<T>, locale: ReturnType<typeof useLanguage>['locale']): UpEnvelope<T> {
  if (payload.ok || typeof payload.msg !== 'string') return payload;
  return { ...payload, msg: localizedApiError(payload.msg, locale, GENERIC_REQUEST_FAILED[locale]) };
}
