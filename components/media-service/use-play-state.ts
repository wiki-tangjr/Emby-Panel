'use client';

import { useEffect, useState } from 'react';
import { titleFavoriteIds } from '@/lib/media-state-client';
import type { MediaUserState } from '@/lib/media/types';

/**
 * Re-renders a view whenever the local watch-state overlay changes.
 *
 * Upstream refetches the title after every playSession mutation, so toggling
 * "已观看" repaints the hero button, the resume pill and every episode row.
 * Ours is stored in localStorage and broadcasts `shiyu:playstate`; bumping a
 * counter on that event gives the same effect without a network layer.
 */
export function usePlayStateVersion() {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    window.addEventListener('shiyu:playstate', bump);
    window.addEventListener('shiyu:favorites', bump);
    return () => {
      window.removeEventListener('shiyu:playstate', bump);
      window.removeEventListener('shiyu:favorites', bump);
    };
  }, []);

  return version;
}

/** Local favourite ids kept in sync with the `shiyu:favorites` broadcast. */
export function useFavoriteIds() {
  const [ids, setIds] = useState<string[]>([]);

  useEffect(() => {
    const sync = () => setIds(titleFavoriteIds());
    sync();
    window.addEventListener('shiyu:favorites', sync);
    return () => window.removeEventListener('shiyu:favorites', sync);
  }, []);

  return ids;
}

/** Upstream's partially watched test: unplayed but with a position. */
export function isWatching(state?: MediaUserState | null) {
  return !!state && !state.played && (state.progress_pct ?? 0) > 0;
}
