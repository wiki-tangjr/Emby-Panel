import type { MouseEvent as ReactMouseEvent } from 'react';

/**
 * Port of upstream's ripple helper (assets/ripple-Jb5Z2Opj.js).
 *
 * Records the pointer position as CSS custom properties so the glass buttons
 * can paint their radial highlight under the cursor. Upstream attaches this to
 * every `.btn-glass*` via onMouseMove; the values are consumed by the
 * `::before` spotlight in globals.css.
 */
export function onGlassMouseMove(event: ReactMouseEvent<HTMLElement>) {
  const node = event.currentTarget;
  const bounds = node.getBoundingClientRect();
  node.style.setProperty('--mx', `${event.clientX - bounds.left}px`);
  node.style.setProperty('--my', `${event.clientY - bounds.top}px`);
}

export default onGlassMouseMove;
