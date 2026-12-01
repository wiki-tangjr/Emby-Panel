import type { PointerEvent as ReactPointerEvent } from 'react';

/** Update the local CSS coordinates used by the public button highlight. */
export function updatePointerGlowPosition(event: ReactPointerEvent<HTMLElement>) {
  const eventTarget = event.target;
  if (!(eventTarget instanceof Element)) return;

  const target = eventTarget.closest<HTMLElement>('[data-pointer-glow="true"]');
  if (!target || !event.currentTarget.contains(target)) return;

  const bounds = target.getBoundingClientRect();
  target.style.setProperty('--mx', `${event.clientX - bounds.left}px`);
  target.style.setProperty('--my', `${event.clientY - bounds.top}px`);
}
