'use client';

import { useEffect, useState } from 'react';

export type PublicAccountState = {
  loading: boolean;
  loggedIn: boolean;
  hasSubscription: boolean;
};

/** Public navigation and the landing hero share one profile request. */
export function usePublicAccount(enabled = true): PublicAccountState {
  const [account, setAccount] = useState<PublicAccountState>({
    loading: true,
    loggedIn: false,
    hasSubscription: false,
  });

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();

    fetch('/api/auth/me', { cache: 'no-store', signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        if (controller.signal.aborted) return;
        const user = data?.user;
        const expiresAt = user?.expireTime ?? user?.expireDate;
        setAccount({
          loading: false,
          loggedIn: Boolean(user),
          // Match the upstream landing's active-subscription predicate. Traffic
          // and playback permissions are checked by the media service itself.
          hasSubscription: Boolean(user && !user.cancelled_at && !user.cancelledAt
            && expiresAt && new Date(expiresAt).getTime() > Date.now()),
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAccount({ loading: false, loggedIn: false, hasSubscription: false });
        }
      });

    return () => controller.abort();
  }, [enabled]);

  return account;
}
