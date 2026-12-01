'use client';

import { useCallback, useEffect, useState } from 'react';

export type WalletUser = {
  id?: number;
  username?: string;
  balance?: number;
  email?: string | null;
  planId?: number | null;
  expireDate?: string | null;
};

type WalletState = {
  /** `undefined` until the first response lands, which drives the slab skeleton. */
  user: WalletUser | undefined;
  isPending: boolean;
  isRefetching: boolean;
  isError: boolean;
};

/**
 * Upstream's `ve()` (`useUser`, backed by react-query's `["me"]` key). The page,
 * balance slab and the 充值 email guard all read the same record, so it is fetched
 * once here and re-read on demand via `refetch`.
 */
export function useWalletUser() {
  const [state, setState] = useState<WalletState>({
    user: undefined,
    isPending: true,
    isRefetching: false,
    isError: false,
  });

  const load = useCallback(async (isRefetch: boolean) => {
    setState((prev) => ({ ...prev, isRefetching: isRefetch, isPending: prev.user === undefined }));
    try {
      const response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error(String(response.status));
      const payload = (await response.json()) as { user?: WalletUser };
      setState({ user: payload.user ?? {}, isPending: false, isRefetching: false, isError: false });
    } catch {
      setState((prev) => ({ ...prev, isPending: false, isRefetching: false, isError: prev.user === undefined }));
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const refetch = useCallback(() => load(true), [load]);

  return { ...state, refetch, balance: state.user?.balance };
}
