'use client';

import { useCallback, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';

/**
 * Port of upstream's useSpotlight (assets/useSpotlight-SLIE06Fo.js).
 *
 * Tracks the pointer inside the parent element and paints a radial highlight
 * onto `setOverlay` as percentage coordinates, throttled to one write per
 * animation frame exactly like upstream.
 *
 * `setOverlay` is a callback ref (not a ref object) so consumers never read a
 * ref value during render; the element itself is only touched inside handlers.
 */
export function useSpotlight<T extends HTMLElement = HTMLDivElement>(alpha = 0.18, spread = '65%') {
  const element = useRef<T | null>(null);
  const frame = useRef(0);

  const setOverlay = useCallback((node: T | null) => {
    element.current = node;
  }, []);

  const onMouseMove = useCallback(
    (event: ReactMouseEvent) => {
      const { clientX, clientY } = event;
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const overlay = element.current;
        const bounds = overlay?.parentElement?.getBoundingClientRect();
        if (!bounds || !overlay) return;
        const x = ((clientX - bounds.left) / bounds.width) * 100;
        const y = ((clientY - bounds.top) / bounds.height) * 100;
        overlay.style.background = `radial-gradient(circle at ${x}% ${y}%, var(--lib-spotlight, rgba(255,255,255,${alpha})) 0%, transparent ${spread})`;
        overlay.style.opacity = '1';
      });
    },
    [alpha, spread]
  );

  const onMouseLeave = useCallback(() => {
    cancelAnimationFrame(frame.current);
    if (element.current) element.current.style.opacity = '0';
  }, []);

  return { setOverlay, onMouseMove, onMouseLeave };
}

export default useSpotlight;
