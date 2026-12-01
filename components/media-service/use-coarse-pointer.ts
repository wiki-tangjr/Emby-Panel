'use client';

import { useSyncExternalStore } from 'react';

/**
 * Port of upstream's `Pr` (play chunk): a coarse-pointer media query shared by
 * the pre-play screen and the player, so touch builds get the always-visible
 * controls and the tap-sized buttons upstream uses.
 */
const QUERY = '(pointer: coarse)';

function subscribe(onChange: () => void) {
  const list = window.matchMedia(QUERY);
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
}

export function useCoarsePointer() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false
  );
}

export default useCoarsePointer;
