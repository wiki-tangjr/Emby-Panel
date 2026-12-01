'use client';

import { useEffect, useState } from 'react';

import { useMediaService } from './MediaServiceShell';

/**
 * The page-level read pattern the ported library views share.
 *
 * Upstream wraps every catalogue call in react-query (`useQuery` /
 * `useInfiniteQuery`) with a key and a `staleTime`; we do not ship that
 * dependency, but the three behaviours its pages actually rely on are worth
 * keeping, and each one was being hand-written per file:
 *
 * 1. `enabled` - the request waits for the shell to settle the session, so an
 *    expired login renders `MediaAccessGate` instead of firing a 401.
 * 2. `isLoading` - the skeleton the page shows on a cold key (`pending`), which
 *    is only true while the call is actually enabled and in flight.
 * 3. A stable `data` reference across re-renders, so `useMemo` keyed on it does
 *    not recompute on every parent paint.
 *
 * Failures keep the previous value rather than clearing the view, and are
 * exposed to the caller so a transient network blip is honest and retryable
 * instead of becoming a misleading empty state.
 */
export function useCatalogQuery<T>(
  load: () => Promise<T>,
  options: { enabled?: boolean; deps?: React.DependencyList; initial?: T } = {}
) {
  const { hasAccess, loading, user } = useMediaService();
  const accountId = user?.id ?? null;
  const [result, setResult] = useState<{ accountId: number | null; data: T | undefined }>(
    { accountId, data: options.initial },
  );
  // Keeping stale data on a transient failure is valid only within one account.
  const data = result.accountId === accountId ? result.data : undefined;
  const [inFlight, setInFlight] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const deps = options.deps ?? [];
  const enabled = options.enabled !== false && !loading && hasAccess;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setInFlight(true);
    setError(null);
    load()
      .then((next) => {
        if (alive) {
          setResult({ accountId, data: next });
          setError(null);
        }
      })
      .catch((reason) => {
        // Keep the previous data visible, but expose the failure so callers can
        // replace a misleading empty state with a localized retry panel.
        if (alive) setError(reason);
      })
      .finally(() => {
        if (alive) setInFlight(false);
      });
    return () => {
      alive = false;
    };
    // `load` is re-created on every render by design (it closes over the
    // caller's params); `deps` is the caller's explicit key, like upstream's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, accountId, retryNonce, ...deps]);

  // react-query reports a disabled query as *not* loading (`isLoading` is
  // `isPending && isFetching`), and the ported pages lean on that: a header
  // search that has not been opened must not paint its skeleton.
  return {
    data,
    pending: enabled && inFlight,
    error,
    retry: () => setRetryNonce((value) => value + 1),
    hasAccess,
    loading,
  };
}
