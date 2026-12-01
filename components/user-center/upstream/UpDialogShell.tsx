'use client';

import { createContext, useContext, useId, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';
import UserDialogPortal from '@/components/user-center/UserDialogPortal';

/**
 * Upstream's shadcn Dialog shell (assets/dialog-*.js). Radix is not a
 * dependency here, so the zoom/fade runs on framer-motion: the centring
 * `translate-x/y-[-50%]` is expressed as motion `x`/`y` because framer owns
 * the transform property. Every other class is verbatim, so callers can pass
 * the same overrides upstream does (`gap-0 p-0 rounded-2xl bg-popover/95 ...`).
 */

/** Lets `UpDialogTitle` announce itself to the shell's `aria-labelledby`. */
const DialogTitleIdContext = createContext<string | null>(null);

const OVERLAY_CLASS = 'fixed inset-0 z-50 bg-black/50';
const CONTENT_CLASS =
  'fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] gap-4 rounded-lg border bg-background p-6 shadow-lg duration-200 outline-none sm:max-w-lg';
const CLOSE_CLASS =
  'absolute top-4 right-4 z-50 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4';

interface UpDialogShellProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className?: string;
  children: ReactNode;
  showCloseButton?: boolean;
  labelledBy?: string;
  /** Accessible label for the close button; defaults to upstream's English copy. */
  closeLabel?: string;
  /**
   * Upstream's recharge dialog sets `onInteractOutside={preventDefault}`, so a
   * stray click on the scrim must not drop a half-paid order. Pass
   * `dismissible={false}` there; the close button and Escape still work.
   */
  dismissible?: boolean;
}

export function UpDialogShell({
  open,
  onOpenChange,
  className,
  children,
  showCloseButton = true,
  labelledBy,
  closeLabel = 'Close',
  dismissible = true,
}: UpDialogShellProps) {
  const reduceMotion = useReducedMotion();
  const fallbackId = useId();
  const titleId = labelledBy ?? `up-dialog-title-${fallbackId}`;
  const dialogRef = useDialogAccessibility<HTMLDivElement>(open, () => onOpenChange(false));

  return (
    <DialogTitleIdContext.Provider value={titleId}>
    <UserDialogPortal>
    <AnimatePresence>
      {open ? (
        <motion.div
          key="overlay"
          className={OVERLAY_CLASS}
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={dismissible ? () => onOpenChange(false) : undefined}
          aria-hidden="true"
        />
      ) : null}
      {open ? (
        <motion.div
          key="content"
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-slot="dialog-content"
          data-state="open"
          initial={reduceMotion ? false : { opacity: 0, scale: 0.95, x: '-50%', y: '-50%' }}
          animate={{ opacity: 1, scale: 1, x: '-50%', y: '-50%' }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.95, x: '-50%', y: '-50%' }}
          transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
          className={cn(CONTENT_CLASS, className)}
        >
          {children}
          {showCloseButton ? (
            <button
              type="button"
              data-slot="dialog-close"
              data-state="open"
              onClick={() => onOpenChange(false)}
              className={CLOSE_CLASS}
            >
              <X />
              <span className="sr-only">{closeLabel}</span>
            </button>
          ) : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
    </UserDialogPortal>
    </DialogTitleIdContext.Provider>
  );
}

export function UpDialogHeader({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div data-slot="dialog-header" className={cn('flex flex-col gap-2 text-center sm:text-left', className)}>
      {children}
    </div>
  );
}

export function UpDialogTitle({ className, children }: { className?: string; children: ReactNode }) {
  const titleId = useContext(DialogTitleIdContext);
  return (
    <h2 id={titleId ?? undefined} data-slot="dialog-title" className={cn('text-lg leading-none font-semibold', className)}>
      {children}
    </h2>
  );
}

export function UpDialogDescription({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <p data-slot="dialog-description" className={cn('text-sm text-muted-foreground', className)}>
      {children}
    </p>
  );
}

export function UpDialogFooter({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div data-slot="dialog-footer" className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}>
      {children}
    </div>
  );
}

/** Upstream's popover menu row (`H` in media-request-detail). */
export function UpMenuItem({
  danger = false,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { danger?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        'flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
        danger && 'text-destructive hover:bg-destructive/10',
        className,
      )}
      {...props}
    />
  );
}

/** Upstream's labelled form field wrapper (`q` in media-request-detail). */
export function UpDialogField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">
      <span>{label}</span>
      {children}
    </div>
  );
}

/**
 * Upstream's restriction-page variant (`N` in media-request-restriction-page):
 * a real `<label>` element and no `min-w-0`, so the wrapped input takes its
 * accessible name from the label text instead of needing an `aria-label`.
 */
export function UpLabelField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">
      <span>{label}</span>
      {children}
    </label>
  );
}
