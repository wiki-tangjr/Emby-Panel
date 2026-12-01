'use client';

import { useEffect } from 'react';
import { createSmoothScroll, destroySmoothScroll } from '@/lib/smooth-scroll';

/**
 * Mounts Lenis smooth scrolling, matching upstream's <SmoothScroll /> which is
 * rendered once at the top of the landing route.
 *
 * Upstream pumps Lenis from the GSAP ticker; we use a rAF loop with the same
 * per-frame call (`lenis.raf(time * 1000)`), so the feel is identical without
 * pulling GSAP into the bundle. `prefers-reduced-motion` keeps native
 * scrolling instead.
 */
export default function SmoothScroll() {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const lenis = createSmoothScroll();
    let frame = 0;

    const loop = (time: number) => {
      lenis.raf(time);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      destroySmoothScroll(lenis);
    };
  }, []);

  return null;
}
