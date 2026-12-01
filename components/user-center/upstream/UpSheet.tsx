"use client";

import { type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";
import { useDialogAccessibility } from "@/lib/use-dialog-accessibility";
import UserDialogPortal from "@/components/user-center/UserDialogPortal";
import { useUiCopy } from "@/context/useUiCopy";

interface UpSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  className?: string;
  children: ReactNode;
  showCloseButton?: boolean;
}

/**
 * Upstream's right-side Sheet, as used by the media-request topic drawer
 * (assets/sheet-*.js plus the drawer's override classes). Radix is not a
 * dependency here, so the slide/fade runs on framer-motion while every static
 * class stays verbatim.
 */
export default function UpSheet({
  open,
  onClose,
  title,
  className,
  children,
  showCloseButton = true,
}: UpSheetProps) {
  const reduceMotion = useReducedMotion();
  const copy = useUiCopy();
  const resolvedTitle = title ?? copy.ui_sheet_topic_title;
  const panelRef = useDialogAccessibility<HTMLDivElement>(open, onClose);
  return (
    <UserDialogPortal>
    <AnimatePresence>
      {open ? (
        <motion.div
          key="sheet-overlay"
          className="fixed inset-0 z-50 bg-black/50"
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.3, ease: "easeInOut" }}
          onClick={onClose}
          aria-hidden="true"
        />
      ) : null}
      {open ? (
        <motion.div
          key="sheet-content"
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={resolvedTitle}
          tabIndex={-1}
          data-slot="sheet-content"
          data-state="open"
          initial={reduceMotion ? false : { x: "100%" }}
          animate={{ x: 0 }}
          exit={reduceMotion ? { opacity: 0 } : { x: "100%" }}
          transition={{ duration: 0.5, ease: [0.32, 0.72, 0, 1] }}
          className={cn(
            "bg-background fixed z-50 flex flex-col gap-4 shadow-lg inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm",
            className,
          )}
        >
          <h2 className="sr-only">{resolvedTitle}</h2>
          {children}
          {showCloseButton ? (
            <button
              type="button"
              data-slot="sheet-close"
              onClick={onClose}
              className="ring-offset-background focus:ring-ring absolute top-4 right-4 z-10 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none"
            >
              <X className="size-4" />
              <span className="sr-only">{copy.ui_sheet_close_aria}</span>
            </button>
          ) : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
    </UserDialogPortal>
  );
}
