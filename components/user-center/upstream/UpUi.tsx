'use client';

import { forwardRef, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { CircleAlert, Check, ChevronRight, Info, Send, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';
import { useUiCopy } from '@/context/useUiCopy';
import UserDialogPortal from '@/components/user-center/UserDialogPortal';

/**
 * Upstream's shadcn primitives, transcribed from its `button` / `input` /
 * `dialog` chunks so copied markup renders identically. The project's own
 * `components/ui/Button` is the orange marketing variant and is deliberately
 * not used inside the user center.
 */

type Variant = 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'link';
/** Sizes match globals.css `.up-btn[data-size=...]`. */
type Size = 'default' | 'sm' | 'xs' | 'lg' | 'icon' | 'icon-sm' | 'icon-xs' | 'icon-lg';

interface UpButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export const UpButton = forwardRef<HTMLButtonElement, UpButtonProps>(function UpButton(
  { variant = 'default', size = 'default', className, type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={clsx('up-btn', className)}
      {...props}
    />
  );
});

export const UpInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function UpInput({ className, ...props }, ref) {
    return <input ref={ref} data-slot="input" className={clsx(className)} {...props} />;
  },
);

interface UpFieldProps {
  label: string;
  value: string;
  onChange: (next: string) => void;
  type?: string;
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  autoComplete?: string;
  inputMode?: 'text' | 'numeric' | 'email';
  helper?: string;
  inputRef?: React.Ref<HTMLInputElement>;
}

/** Upstream's `C` field: label, input, optional helper line. */
export function UpField({
  label,
  value,
  onChange,
  type = 'text',
  maxLength,
  placeholder,
  disabled,
  autoComplete,
  inputMode,
  helper,
  inputRef,
}: UpFieldProps) {
  const id = useId();
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-[13px] font-medium text-foreground/90">
        {label}
      </label>
      <UpInput
        ref={inputRef}
        id={id}
        type={type}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete={autoComplete}
        inputMode={inputMode}
        onChange={(event) => onChange(event.target.value)}
      />
      {helper ? <p className="text-xs leading-4 text-muted-foreground">{helper}</p> : null}
    </div>
  );
}

const noticeTones = {
  info: 'border-border/70 bg-muted/35 text-foreground',
  success: 'border-emerald-500/20 bg-emerald-500/8 text-emerald-800 dark:text-emerald-300',
  warning: 'border-amber-500/25 bg-amber-500/8 text-amber-900 dark:text-amber-200',
  danger: 'border-destructive/25 bg-destructive/7 text-destructive',
} as const;

const noticeIcons: Record<keyof typeof noticeTones, LucideIcon> = {
  info: Info,
  success: Check,
  warning: TriangleAlert,
  danger: CircleAlert,
};

export type NoticeTone = keyof typeof noticeTones;

export function UpNotice({
  children,
  tone = 'info',
  className,
}: {
  children: ReactNode;
  tone?: NoticeTone;
  className?: string;
}) {
  const Icon = noticeIcons[tone];
  return (
    <div className={clsx('flex items-start gap-3 rounded-xl border px-3.5 py-3 text-sm leading-5', noticeTones[tone], className)}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Upstream's `B`: the green "this step is done" confirmation strip. */
export function UpDone({ children }: { children: ReactNode }) {
  return (
    <UpNotice tone="success">
      <span className="font-medium">{children}</span>
    </UpNotice>
  );
}

/** Upstream's `me` slab card. */
export function UpSlab({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={clsx('pg-slab overflow-hidden rounded-xl sm:rounded-2xl', className)}>{children}</section>;
}

/** Upstream's `he` slab header. */
export function UpSlabHeader({
  icon,
  title,
  description,
  action,
  titleId,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  titleId?: string;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-border/60 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-5">
      <div className="flex min-w-0 items-start gap-3.5">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/8 text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          {icon}
        </div>
        <div className="min-w-0">
          <h2 id={titleId} className="font-display text-[17px] font-semibold tracking-[-0.02em]">
            {title}
          </h2>
          <p className="mt-1 max-w-2xl text-sm leading-5 text-muted-foreground">{description}</p>
        </div>
      </div>
      {action ? <div className="shrink-0 self-start sm:self-auto">{action}</div> : null}
    </div>
  );
}

interface UpSlabRowProps {
  icon: ReactNode;
  title: string;
  description: string;
  value: string;
  action: string;
  configured?: boolean;
  disabled?: boolean;
  onAction: () => void;
}

/** Upstream's `X` row: icon well, copy, hover chevron, full-width action strip. */
export function UpSlabRow({
  icon,
  title,
  description,
  value,
  action,
  configured = true,
  disabled = false,
  onAction,
}: UpSlabRowProps) {
  return (
    <div
      className={clsx(
        'group flex min-h-0 flex-col justify-between gap-3 p-4 transition-colors duration-200 sm:min-h-32 sm:gap-5 sm:p-6',
        !disabled && 'hover:bg-foreground/[0.035]',
        disabled && 'opacity-65',
      )}
    >
      <div className="flex items-start justify-between gap-3 sm:gap-4">
        <div className="flex min-w-0 items-start gap-3 sm:gap-3.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-muted/35 text-muted-foreground transition-colors duration-200 group-hover:border-primary/25 group-hover:bg-primary/[0.08] group-hover:text-primary group-hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:group-hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] sm:size-10">
            {icon}
          </div>
          <div className="min-w-0">
            <h3 className="font-semibold tracking-tight text-foreground">{title}</h3>
            <p className="mt-1 text-[13px] leading-[1.45] text-muted-foreground/90">{description}</p>
          </div>
        </div>
        <UpButton
          size="icon-sm"
          variant="ghost"
          className="hidden shrink-0 rounded-xl text-muted-foreground opacity-0 transition-opacity duration-200 group-hover:opacity-100 hover:text-foreground sm:inline-flex"
          onClick={onAction}
          disabled={disabled}
          aria-label={`${action}${title}`}
        >
          <ChevronRight className="size-4" />
        </UpButton>
      </div>
      {/* Upstream renders this strip as a bare <button> (no button variant), so the
          action label's `text-primary` stays readable on the card surface. */}
      <button
        type="button"
        onClick={onAction}
        disabled={disabled}
        className="flex min-h-10 w-full items-center justify-between gap-3 rounded-lg text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <span className={clsx('min-w-0 truncate text-sm font-medium tabular-nums', !configured && 'font-normal text-muted-foreground/80')}>
          {value}
        </span>
        <span className="shrink-0 text-xs font-medium text-primary underline-offset-2 group-hover:underline">{action}</span>
      </button>
    </div>
  );
}

interface UpDialogProps {
  open: boolean;
  onClose: () => void;
  icon: ReactNode;
  title: string;
  description: string;
  tone?: 'default' | 'danger';
  children: ReactNode;
  footer?: ReactNode;
  /**
   * Rendered between the header and the scrolling body. Upstream's wizard
   * `action` step puts the progress rail in its own `border-b` strip there.
   */
  topStrip?: ReactNode;
  closeLabel?: string;
  /**
   * Upstream's removal dialog sets `onInteractOutside` / `onEscapeKeyDown` to
   * `preventDefault`, so clicking the scrim or pressing Escape does nothing and
   * only the explicit close button ends the flow.
   */
  dismissible?: boolean;
}

/** Upstream's dialog shell (`z` + `L` + `P` + `S`) with our a11y/motion stack. */
export function UpDialog({
  open,
  onClose,
  icon,
  title,
  description,
  tone = 'default',
  children,
  footer,
  topStrip,
  closeLabel,
  dismissible = true,
}: UpDialogProps) {
  const reduceMotion = useReducedMotion();
  const uiCopy = useUiCopy();
  const titleId = useId();
  const dialogRef = useDialogAccessibility<HTMLDivElement>(open, onClose, dismissible);

  return (
    <UserDialogPortal>
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 px-0 backdrop-blur-sm sm:items-center sm:px-4">
          <motion.div
            aria-hidden="true"
            className="absolute inset-0 h-full w-full cursor-default"
            initial={false}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={dismissible ? onClose : undefined}
          />
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            initial={reduceMotion ? false : { opacity: 0, y: 12, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.99 }}
            transition={reduceMotion ? { duration: 0 } : { duration: 0.22, ease: 'easeOut' }}
            className="relative flex max-h-[calc(100dvh-1rem)] w-full flex-col gap-0 overflow-hidden rounded-t-xl border border-border/70 bg-background/96 p-0 shadow-[0_32px_100px_-36px_rgba(0,0,0,0.55)] backdrop-blur-xl sm:max-h-[calc(100dvh-2rem)] sm:max-w-[34rem] sm:rounded-2xl [&_[data-slot=button]]:rounded-xl [&_[data-slot=button]]:transition-transform [&_[data-slot=button]:active]:scale-[0.98] [&_[data-slot=input]]:h-11 [&_[data-slot=input]]:rounded-xl [&_[data-slot=input]]:border-border/70 [&_[data-slot=input]]:bg-muted/25 [&_[data-slot=input]]:px-3.5 [&_[data-slot=input]]:shadow-none"
          >
            <div className="border-b border-border/60 px-4 py-4 pr-12 text-left sm:px-6 sm:py-5 sm:pr-14">
              <div className="flex items-start gap-3 sm:gap-3.5">
                <div
                  className={clsx(
                    'flex size-9 shrink-0 items-center justify-center rounded-xl border sm:size-10',
                    tone === 'danger'
                      ? 'border-destructive/20 bg-destructive/8 text-destructive'
                      : 'border-primary/15 bg-primary/8 text-primary',
                  )}
                >
                  {icon}
                </div>
                <div className="min-w-0">
                  <h2 id={titleId} className="font-display text-lg leading-6 tracking-[-0.02em] text-foreground sm:text-xl sm:tracking-[-0.025em]">
                    {title}
                  </h2>
                  <p className="mt-1.5 max-w-md text-sm leading-5 text-muted-foreground">{description}</p>
                </div>
              </div>
            </div>

            <UpButton
              size="icon-sm"
              variant="ghost"
              className="absolute right-3 top-3 rounded-xl text-muted-foreground opacity-70 transition-opacity hover:opacity-100 sm:right-4 sm:top-4"
              onClick={onClose}
              aria-label={closeLabel ?? uiCopy.ui_dialog_close}
            >
              <X className="size-4" />
            </UpButton>

            {topStrip}

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:space-y-5 sm:px-6 sm:py-5">{children}</div>

            {footer ? (
              <div className="flex flex-col-reverse gap-2 border-t border-border/60 bg-muted/20 px-4 py-4 [&_[data-slot=button]]:w-full sm:flex-row sm:items-center sm:justify-end sm:px-6 sm:[&_[data-slot=button]]:w-auto">
                {footer}
              </div>
            ) : null}
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
    </UserDialogPortal>
  );
}
/** Upstream's `ye` progress rail: three segments, done ones ticked. */
export function UpSteps({
  labels,
  current,
  ariaLabel,
}: {
  labels: string[];
  current: number;
  ariaLabel?: string;
}) {
  const uiCopy = useUiCopy();
  return (
    <div className="grid grid-cols-3 gap-1.5 sm:gap-2" aria-label={ariaLabel ?? uiCopy.ui_steps_progress_aria}>
      {labels.map((label, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <div key={label} className="min-w-0">
            <div
              className={clsx(
                'mb-2 h-1 rounded-full bg-border/70 transition-colors',
                (active || done) && 'bg-primary',
              )}
            />
            <div
              className={clsx(
                'flex items-center gap-1.5 text-xs text-muted-foreground',
                active && 'font-medium text-foreground',
                done && 'text-primary',
              )}
            >
              {done ? (
                <span className="flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="size-2.5" />
                </span>
              ) : null}
              <span className="truncate">{label}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Upstream's `se`: the segmented recovery-channel picker. */
export function UpChannelPicker({
  channels,
  value,
  onChange,
  disabled,
  labels,
}: {
  channels: string[];
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** Overrides for the built-in Email / Telegram channel names. */
  labels?: Partial<Record<'email' | 'telegram', string>>;
}) {
  const uiCopy = useUiCopy();
  return (
    <div className={clsx('grid gap-2 rounded-xl bg-muted/45 p-1.5', channels.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
      {channels.map((channel) => (
        <UpButton
          key={channel}
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          aria-pressed={value === channel}
          className={clsx(
            'h-9 border border-transparent text-muted-foreground shadow-none',
            value === channel && 'border-border/70 bg-background text-foreground shadow-sm hover:bg-background',
          )}
          onClick={() => onChange(channel)}
        >
          {channel === 'email' ? (labels?.email ?? uiCopy.ui_channel_email) : (labels?.telegram ?? 'Telegram')}
        </UpButton>
      ))}
    </div>
  );
}

/**
 * Upstream's inline icon hint block. The bordered variant opens the wizard's
 * identity step (KeyRound) and 「添加 Telegram」 (ShieldCheck); the plain one
 * heads the recovery-step send panel (MailCheck) with no border of its own,
 * because the panel already carries it.
 */
export function UpHint({
  children,
  icon: Icon = Send,
  bordered = true,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  bordered?: boolean;
}) {
  return (
    <div
      className={clsx(
        'flex items-start gap-3',
        bordered && 'rounded-xl border border-border/70 bg-muted/25 p-3.5',
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0 text-primary" />
      <p className="text-sm leading-5 text-muted-foreground">{children}</p>
    </div>
  );
}

/** Upstream's send-code panel wrapper. */
export function UpSendPanel({ children }: { children: ReactNode }) {
  return <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-4">{children}</div>;
}
