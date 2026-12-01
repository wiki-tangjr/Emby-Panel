'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Replicates the upstream root-level route crossfade using the View
 * Transitions API (420ms, cubic-bezier(.4,0,.2,1) via CSS). Intercepts
 * same-origin internal link clicks and wraps the router navigation in
 * document.startViewTransition so the old/new page crossfade like upstream.
 */
export default function RouteTransitionListener() {
  const router = useRouter();

  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const handleClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const target = (event.target as HTMLElement | null)?.closest?.('a[href]');
      if (!target) return;

      const href = target.getAttribute('href') || '';
      // Only same-origin, internal, non-hash routes.
      if (!href.startsWith('/') || href.startsWith('//')) return;
      if (href.includes('#')) return;
      if (target.getAttribute('target') === '_blank') return;
      if (target.hasAttribute('download')) return;

      const doc = document as Document & {
        startViewTransition?: (update: () => void) => { ready: Promise<void>; finished: Promise<void> };
      };
      if (!doc.startViewTransition || reduceMotion.matches) return;

      event.preventDefault();
      const transition = doc.startViewTransition(() => {
        router.push(href);
      });
      // A viewport change or a second navigation may skip only the animation.
      // Keep navigation working without an unhandled `ready` rejection.
      void transition.ready.catch(() => {});
      void transition.finished.catch((error: unknown) => {
        console.error('Route transition update failed:', error);
      });
    };

    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, [router]);

  return null;
}
