'use client';

import Lenis from 'lenis';

/*
 * Port of upstream's smooth-scroll module (assets/smooth-scroll-*.js).
 *
 * Upstream constructs `new Lenis({ lerp: 0.1, smoothWheel: true })` and pumps
 * it from the GSAP ticker; we drive the same instance from a plain rAF loop so
 * the motion is identical without adding GSAP as a dependency.
 */

let instance: Lenis | null = null;

export function createSmoothScroll(): Lenis {
  const lenis = new Lenis({ lerp: 0.1, smoothWheel: true });
  instance = lenis;
  return lenis;
}

export function destroySmoothScroll(lenis: Lenis) {
  lenis.destroy();
  if (instance === lenis) instance = null;
}

/**
 * Scrolls to a section by id (or element) with upstream's anchor behaviour:
 * an -88px offset for the fixed header and a 1.1s eased move. Falls back to
 * native smooth scrolling when Lenis is not mounted on this route.
 */
export function scrollToSection(target: string | HTMLElement, offset = -88) {
  const element = typeof target === 'string' ? document.getElementById(target) : target;
  if (!element) return;

  const lenis = instance;
  if (lenis) {
    lenis.scrollTo(element, { offset, duration: 1.1 });
    return;
  }

  const top = element.getBoundingClientRect().top + window.scrollY + offset;
  window.scrollTo({ top, behavior: 'smooth' });
}
