'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '@/lib/cn';
import { usePopover } from '@/lib/use-popover';

export interface UpSelectOption {
  value: string;
  label: string;
  /** Upstream's `disabled:!f?.email` rows (「清除邮箱」 etc.). */
  disabled?: boolean;
}

interface UpSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: UpSelectOption[];
  /** Shown when no option matches, e.g. `全部类型`. */
  placeholder?: string;
  ariaLabel?: string;
  triggerClassName?: string;
  /** Extra classes for the positioning wrapper, e.g. `w-full` inside a drawer. */
  className?: string;
  size?: 'default' | 'sm';
  disabled?: boolean;
}

const TRIGGER_CLASS =
  "flex w-fit items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-[size=default]:h-9 data-[size=sm]:h-8 dark:bg-input/30 dark:hover:bg-input/50 [&_svg]:pointer-events-none [&_svg]:shrink-0";
const CONTENT_CLASS =
  'absolute left-0 top-[calc(100%+4px)] z-50 min-w-[8rem] overflow-x-hidden overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-md animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150';
const ITEM_CLASS =
  'relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground hover:bg-accent hover:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50';

/**
 * Upstream's shadcn Select (assets/select-*.js). Radix is not a dependency
 * here, so the popover is driven by our `usePopover`; the trigger, content and
 * item class strings stay verbatim, including the check indicator on the
 * selected row.
 */
export default function UpSelect({
  value,
  onValueChange,
  options,
  placeholder,
  ariaLabel,
  triggerClassName,
  className,
  size = 'default',
  disabled,
}: UpSelectProps) {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  const [minWidth, setMinWidth] = useState<number | undefined>(undefined);
  const selected = options.find((option) => option.value === value);

  // Mirror radix's `--radix-select-content-available-height` and its
  // `--radix-select-trigger-width`; both are measured before paint so the menu
  // opens at its final size instead of resizing after the first frame.
  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMaxHeight(Math.max(120, Math.floor(window.innerHeight - rect.bottom - 12)));
    setMinWidth(rect.width);
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const active = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  return (
    <div ref={ref} className={cn('relative inline-block min-w-0 text-left', className)}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        data-slot="select-trigger"
        data-size={size}
        data-state={open ? 'open' : 'closed'}
        data-placeholder={selected ? undefined : ''}
        onClick={() => setOpen(!open)}
        className={cn(TRIGGER_CLASS, 'w-full', triggerClassName)}
      >
        <span data-slot="select-value" className="line-clamp-1 flex items-center gap-2">
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown className="size-4 opacity-50" />
      </button>
      {open ? (
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          data-slot="select-content"
          data-state="open"
          className={cn(CONTENT_CLASS, 'p-1')}
          style={{ maxHeight, minWidth }}
        >
          {options.map((option) => {
            const isSelected = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                aria-disabled={option.disabled || undefined}
                data-slot="select-item"
                data-selected={isSelected ? 'true' : undefined}
                data-disabled={option.disabled ? '' : undefined}
                tabIndex={option.disabled ? -1 : 0}
                onClick={() => {
                  if (option.disabled) return;
                  onValueChange(option.value);
                  setOpen(false);
                }}
                className={ITEM_CLASS}
              >
                <span data-slot="select-item-indicator" className="absolute right-2 flex size-3.5 items-center justify-center">
                  {isSelected ? <Check className="size-4" /> : null}
                </span>
                <span className="flex items-center gap-2">{option.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Scroll affordances upstream renders for long lists; kept for parity. */
export function UpSelectScrollButton({ direction }: { direction: 'up' | 'down' }) {
  const Icon = direction === 'up' ? ChevronUp : ChevronDown;
  return (
    <div className="flex cursor-default items-center justify-center py-1">
      <Icon className="size-4" />
    </div>
  );
}

export function UpSelectValue({ children }: { children: ReactNode }) {
  return <span data-slot="select-value">{children}</span>;
}
