'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Clapperboard, CreditCard, ImageOff, LoaderCircle } from 'lucide-react';

import { cn } from '@/lib/cn';
import { localeDateTag } from '@/lib/locale-date';
import { mediaImage } from '@/lib/media/format';
import { useMediaRequestsCopy } from '@/context/useMediaRequestsCopy';
import type { Locale } from '@/locales/dictionary';
import type { MediaRequestsDictionary } from '@/locales/media-requests';

/**
 * Shared pieces of upstream's media-request feature (assets/switch-*.js,
 * assets/media-request-detail-*.js). Class strings are copied verbatim so the
 * ported markup renders identically; colours always come from the semantic
 * tokens (or an explicit `dark:` variant) so both themes stay correct.
 */


/* Button class constants from switch-*.js (`ve`/`Xe`/`Je`/`Ve`/`Ye`). */
export const BTN_PRIMARY_SOFT =
  'rounded-xl border border-primary/35 bg-primary/[0.12] font-semibold text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] hover:border-primary/55 hover:bg-primary/[0.18] hover:text-primary active:translate-y-px dark:text-foreground dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09)] dark:hover:text-foreground';
export const BTN_OUTLINE_SOFT =
  'rounded-xl border-border/70 bg-background/60 text-foreground shadow-sm hover:border-primary/25 hover:bg-accent/55 hover:text-foreground active:translate-y-px dark:bg-input/25';
export const BTN_GHOST_SOFT =
  'rounded-lg text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground active:translate-y-px dark:hover:bg-foreground/[0.08]';
export const BTN_DESTRUCTIVE_SOFT =
  'rounded-xl border border-destructive/30 bg-destructive/10 text-destructive shadow-none hover:border-destructive/45 hover:bg-destructive/15 hover:text-destructive active:translate-y-px';
export const BTN_ICON_GHOST =
  'grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:translate-y-px dark:hover:bg-foreground/[0.08]';

/* Request-type metadata (`Le`). */
export const REQUEST_TYPE_META = {
  missing: {
    labelKey: 'mr_type_missing',
    shortDescriptionKey: 'mr_type_missing_desc',
    contentHintKey: 'mr_type_missing_hint',
  },
  refresh: {
    labelKey: 'mr_type_refresh',
    shortDescriptionKey: 'mr_type_refresh_desc',
    contentHintKey: 'mr_type_refresh_hint',
  },
  feedback: {
    labelKey: 'mr_type_feedback',
    shortDescriptionKey: 'mr_type_feedback_desc',
    contentHintKey: 'mr_type_feedback_hint',
  },
} as const satisfies Record<
  string,
  {
    labelKey: keyof MediaRequestsDictionary;
    shortDescriptionKey: keyof MediaRequestsDictionary;
    contentHintKey: keyof MediaRequestsDictionary;
  }
>;

export type UpRequestType = keyof typeof REQUEST_TYPE_META;

/* Status metadata (`U`) plus the dot (`ce`) and detail text (`Qe`) palettes. */
export const STATUS_META = {
  pending: { labelKey: 'mr_status_pending', terminal: false },
  processing: { labelKey: 'mr_status_processing', terminal: false },
  succeeded: { labelKey: 'mr_status_succeeded', terminal: true },
  rejected: { labelKey: 'mr_status_rejected', terminal: true },
} as const satisfies Record<string, { labelKey: keyof MediaRequestsDictionary; terminal: boolean }>;

export type UpRequestStatus = keyof typeof STATUS_META;

/** Resolve a request-type label without putting a hook in a module table. */
export function requestTypeLabel(copy: MediaRequestsDictionary, type: UpRequestType) {
  return copy[REQUEST_TYPE_META[type].labelKey];
}

/** Resolve a request-type content hint at render time. */
export function requestTypeContentHint(copy: MediaRequestsDictionary, type: UpRequestType) {
  return copy[REQUEST_TYPE_META[type].contentHintKey];
}

/** Resolve a request-status label at render time. */
export function requestStatusLabel(copy: MediaRequestsDictionary, status: UpRequestStatus) {
  return copy[STATUS_META[status].labelKey];
}

export const STATUS_DOT: Record<UpRequestStatus, string> = {
  pending: 'bg-sky-500',
  processing: 'bg-amber-500',
  succeeded: 'bg-emerald-500',
  rejected: 'bg-red-500',
};

export const STATUS_TEXT: Record<UpRequestStatus, string> = {
  pending: 'text-sky-700 dark:text-sky-300',
  processing: 'text-amber-700 dark:text-amber-300',
  succeeded: 'text-emerald-700 dark:text-emerald-300',
  rejected: 'text-red-600 dark:text-red-300',
};

/** Outline status badge (`Je` in media-request-detail). */
export function statusBadgeClass(status: UpRequestStatus) {
  switch (status) {
    case 'succeeded':
      return 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
    case 'rejected':
      return 'border-red-500/20 bg-red-500/10 text-red-600 dark:text-red-400';
    case 'processing':
      return 'border-amber-500/20 bg-amber-500/10 text-amber-700 dark:text-amber-400';
    default:
      return 'border-sky-500/20 bg-sky-500/10 text-sky-700 dark:text-sky-400';
  }
}

/** Filled chip used by the "个人请求" rows (`re` in browse-*.js). */
export function statusChipClass(status: UpRequestStatus) {
  switch (status) {
    case 'succeeded':
      return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
    case 'rejected':
      return 'bg-red-500/10 text-red-600 dark:text-red-400';
    case 'processing':
      return 'bg-amber-500/10 text-amber-700 dark:text-amber-400';
    default:
      return 'bg-sky-500/10 text-sky-700 dark:text-sky-400';
  }
}

export const MAX_CONTENT = 2000;

/** Upstream's `Y`: month/day + hour/minute in the viewer's locale. */
export function formatRequestTime(value: string, locale: Locale) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(localeDateTag(locale), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const BADGE_BASE =
  'inline-flex items-center justify-center rounded-full border border-transparent px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] transition-[color,box-shadow] overflow-hidden';

const BADGE_VARIANTS = {
  default: 'bg-primary text-primary-foreground',
  secondary: 'bg-secondary text-secondary-foreground',
  destructive: 'bg-destructive text-destructive-foreground',
  outline: 'border-border text-foreground',
  ghost: '',
  link: 'text-primary underline-offset-4',
} as const;

export type UpBadgeVariant = keyof typeof BADGE_VARIANTS;

export function UpBadge({
  variant = 'default',
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { variant?: UpBadgeVariant }) {
  return (
    <span
      data-slot="badge"
      data-variant={variant}
      className={cn(BADGE_BASE, BADGE_VARIANTS[variant], className)}
      {...props}
    />
  );
}

/** Upstream's `Be` poster tile. */
export function UpPoster({
  path,
  title,
  className,
}: {
  path?: string | null;
  title: string;
  className?: string;
}) {
  const src = mediaImage(path ?? '');
  return (
    <div
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/60 bg-muted',
        className,
      )}
    >
      {src ? (
        <img src={src} alt={title} className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <ImageOff className="h-5 w-5 text-muted-foreground/70" />
      )}
    </div>
  );
}

/** Upstream's `tt` page header. */
export function UpPageHeader({ title, description }: { title: string; description: string }) {
  return (
    <header className="max-w-2xl">
      <h1 className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{title}</h1>
      <p className="mt-1.5 text-sm leading-6 text-muted-foreground">{description}</p>
    </header>
  );
}

/** Upstream's `st`: shown when the viewer has no active plan. */
export function UpNoSubscriptionGate() {
  const copy = useMediaRequestsCopy();

  return (
    <section className="flex min-h-72 flex-col items-center justify-center rounded-2xl border border-border/70 bg-card/45 px-4 text-center shadow-sm">
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <Clapperboard className="h-5 w-5" />
      </span>
      <h2 className="mt-5 text-base font-semibold text-foreground">{copy.mr_no_subscription_title}</h2>
      <p className="mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
        {copy.mr_no_subscription_desc}
      </p>
      <Link href="/user/subscription/plans" className={cn('up-btn', BTN_PRIMARY_SOFT, 'mt-5')}>
        <CreditCard className="h-4 w-4" />
        {copy.mr_view_plans}
      </Link>
    </section>
  );
}

/** Upstream's `et` full-width spinner. */
export function UpSpinner({ className }: { className?: string }) {
  return (
    <div className={cn('flex min-h-64 items-center justify-center', className)}>
      <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" />
    </div>
  );
}

type MePayload = {
  user?: {
    status?: string;
    role?: string;
    expireTime?: string | null;
  };
};

/**
 * Upstream's `Ze` (`useSubscription`). Our `/api/auth/me` answers with
 * `{ user }`, where `status` is `active` while the plan has not expired.
 */
export function useSubscription() {
  const [state, setState] = useState<{ pending: boolean; has: boolean }>({ pending: true, has: false });

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then((response) => (response.ok ? (response.json() as Promise<MePayload>) : null))
      .then((payload) => {
        if (cancelled) return;
        const user = payload?.user;
        const active = user?.status === 'active' || user?.role === 'admin';
        setState({ pending: false, has: Boolean(active) });
      })
      .catch(() => {
        if (!cancelled) setState({ pending: false, has: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { isPending: state.pending, hasSubscription: state.has };
}

/**
 * Upstream's admin flag (`A(e)=e==="super"||e==="media"`, read off
 * `/users/me`). Our `/api/auth/me` answers `{ user: { role } }`, so `admin`
 * is the equivalent privileged role and unlocks the handler controls.
 * The state variant exposes `pending` so restriction pages can hold their
 * gate until the role is known instead of flashing the "no access" panel.
 */
export function useAdminRoleState() {
  const [state, setState] = useState({ pending: true, role: null as string | null });

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then((response) => (response.ok ? (response.json() as Promise<MePayload>) : null))
      .then((payload) => {
        if (cancelled) return;
        setState({ pending: false, role: payload?.user?.role ?? null });
      })
      .catch(() => {
        if (!cancelled) setState({ pending: false, role: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { pending: state.pending, isAdmin: state.role === 'admin' };
}

export function useAdminRole() {
  return useAdminRoleState().isAdmin;
}
