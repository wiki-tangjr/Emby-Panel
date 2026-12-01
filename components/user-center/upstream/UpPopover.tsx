'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { usePopover } from '@/lib/use-popover';

const CONTENT_CLASS =
  'absolute z-50 origin-top rounded-md border bg-popover p-4 text-popover-foreground shadow-md outline-hidden animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150';

interface UpPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: (props: { ref: React.Ref<HTMLButtonElement>; onClick: () => void }) => ReactNode;
  align?: 'start' | 'end';
  className?: string;
  children: ReactNode;
}

/**
 * Upstream's Popover content (assets/popover-*.js) with a plain
 * `usePopover` instead of radix. Callers pass the media-request menu overrides
 * (`w-44 rounded-xl p-1.5`) exactly as upstream does.
 */
export default function UpPopover({
  open,
  onOpenChange,
  trigger,
  align = 'end',
  className,
  children,
}: UpPopoverProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMaxHeight(Math.max(120, Math.floor(window.innerHeight - rect.bottom - 12)));
  }, [open]);

  return (
    <div ref={wrapperRef} className="relative inline-flex">
      {trigger({
        ref: triggerRef,
        onClick: () => onOpenChange(!open),
      })}
      {open ? (
        <div
          data-slot="popover-content"
          data-state="open"
          style={{ maxHeight }}
          className={cn(
            CONTENT_CLASS,
            align === 'end' ? 'right-0' : 'left-0',
            'top-[calc(100%+4px)]',
            className,
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** Convenience: the popover hook upstream menus pair with this component. */
export { usePopover };
