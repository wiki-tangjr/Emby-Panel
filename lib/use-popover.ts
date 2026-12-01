'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Popovers open right now. A dialog must not swallow their Escape: the inner
 * popover owns the first keypress, otherwise one Escape closes the menu *and*
 * the sheet behind it and drops a half-filled form. Radix layers behave the
 * same way (innermost first), so we mirror that with a plain counter.
 */
let openPopovers = 0;

export function isPopoverOpen() {
  return openPopovers > 0;
}

/**
 * Port of upstream's usePopover (assets/usePopover-*.js).
 *
 * Closes on outside mousedown and Escape. Listeners are only attached while
 * open, so idle popovers cost nothing.
 */
export function usePopover<T extends HTMLElement = HTMLDivElement>() {
  const [open, setOpen] = useState(false);
  const ref = useRef<T | null>(null);

  useEffect(() => {
    if (!open) return;

    openPopovers += 1;
    const onPointerDown = (event: MouseEvent) => {
      const node = ref.current;
      if (node && !node.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      openPopovers -= 1;
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return { open, setOpen, ref };
}

export default usePopover;
