'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/**
 * Upstream's `q` (assets/media-request-topic-drawer-*.js): on `sm` and up the
 * topic opens as a right-hand sheet driven by a `?topic=` param, below `sm` it
 * becomes a real route so the browser back button still works.
 */
const DESKTOP_QUERY = '(min-width: 640px)';

/** Where the mobile topic route should return to (upstream's `state.from`). */
export const TOPIC_FROM_KEY = 'mr-topic-from';

function subscribe(callback: () => void) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

export function useIsDesktop() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true,
  );
}

export function useTopicDrawer() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const isDesktop = useIsDesktop();
  const topic = params.get('topic');
  /** True while the drawer owns the extra history entry it pushed. */
  const pushed = useRef(false);

  useEffect(() => {
    if (!topic) pushed.current = false;
  }, [topic]);

  // Narrowed below `sm` while a topic is open: move to the real route.
  useEffect(() => {
    if (isDesktop || !topic) return;
    router.replace(`/user/help/media-requests/topics/${topic}`);
  }, [isDesktop, topic, router]);

  const openTopic = useCallback(
    (id: string) => {
      if (!isDesktop) {
        sessionStorage.setItem(TOPIC_FROM_KEY, `${pathname}${params.toString() ? `?${params}` : ''}`);
        router.push(`/user/help/media-requests/topics/${id}`);
        return;
      }
      const next = new URLSearchParams(params.toString());
      next.set('topic', id);
      router.push(`${pathname}?${next.toString()}`, { scroll: false });
      pushed.current = true;
    },
    [isDesktop, params, pathname, router],
  );

  const closeTopic = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      router.back();
      return;
    }
    const next = new URLSearchParams(params.toString());
    next.delete('topic');
    const suffix = next.toString();
    router.replace(suffix ? `${pathname}?${suffix}` : pathname, { scroll: false });
  }, [params, pathname, router]);

  return { topicID: isDesktop ? topic : null, openTopic, closeTopic };
}
