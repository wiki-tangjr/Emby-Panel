'use client';

import { useEffect, useRef } from 'react';

import { isPopoverOpen } from '@/lib/use-popover';

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function useDialogAccessibility<T extends HTMLElement = HTMLDivElement>(
  isOpen: boolean,
  onClose: () => void,
  /**
   * Upstream's danger dialogs (`onEscapeKeyDown` with `preventDefault`) keep
   * Escape inert so an accidental keypress cannot drop a half-filled
   * destructive form; only the explicit close button ends them.
   */
  dismissOnEscape = true,
) {
  const dialogRef = useRef<T>(null);
  const closeRef = useRef(onClose);
  const escapeRef = useRef(dismissOnEscape);

  useEffect(() => {
    escapeRef.current = dismissOnEscape;
  }, [dismissOnEscape]);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const dialog = dialogRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    const getFocusable = () => Array.from(
      dialog?.querySelectorAll<HTMLElement>(focusableSelector) ?? [],
    );
    const focusFrame = window.requestAnimationFrame(() => {
      const firstFocusable = getFocusable()[0];
      if (firstFocusable) firstFocusable.focus();
      else dialog?.focus();
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // An open popover inside this dialog owns the first Escape (it closes
        // the menu, not the dialog). Without this the sheet and the menu would
        // both dismiss on one keypress and lose whatever the user typed.
        if (isPopoverOpen()) return;
        event.preventDefault();
        if (escapeRef.current) closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = getFocusable();
      if (!focusable.length) {
        event.preventDefault();
        dialog?.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
      previousFocus?.focus();
    };
  }, [isOpen]);

  return dialogRef;
}
