'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Ban, CalendarClock, LoaderCircle, Pencil, Search, Trash2, UserRoundX, X } from 'lucide-react';
import toast from 'react-hot-toast';

import { cn } from '@/lib/cn';
import { localeDateTag } from '@/lib/locale-date';
import { localizedApiError } from '@/lib/localized-api-error';
import { useLanguage } from '@/context/LanguageContext';
import { useMediaRequestsCopy } from '@/context/useMediaRequestsCopy';
import {
  BTN_OUTLINE_SOFT,
  BTN_PRIMARY_SOFT,
  UpBadge,
  UpPageHeader,
  UpSpinner,
  useAdminRoleState,
} from '@/components/user-center/upstream/UpMediaPrimitives';
import UpPagination from '@/components/user-center/upstream/UpPagination';
import UpSwitch from '@/components/user-center/upstream/UpSwitch';
import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import {
  UpDialogDescription,
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
  UpLabelField,
} from '@/components/user-center/upstream/UpDialogShell';
import { useUpMutation, useUpQuery } from '@/components/user-center/upstream/useUpQuery';
import type {
  PagedPayload,
  TitleBlockPayload,
  UserRestrictionPayload,
} from '@/lib/media-requests-types';

/**
 * Upstream's `MediaRequestRestrictionPage` (assets/media-request-restriction-
 * page-*.js). One component serves both admin routes: `kind="title"` manages
 * 求片限制 (keyed by TMDB id), `kind="user"` manages 用户限制 (keyed by user).
 * Class strings are copied verbatim; every colour comes from a semantic token so
 * both themes stay correct.
 */

const PAGE_SIZE = 20;

type RestrictionKind = 'title' | 'user';

/* ------------------------------------------------------------ entry / gate */

export default function MediaRequestRestrictionPage({ kind }: { kind: RestrictionKind }) {
  const copy = useMediaRequestsCopy();
  const { pending, isAdmin } = useAdminRoleState();

  if (pending) return <UpSpinner />;
  if (!isAdmin) {
    return (
      <div className="flex min-h-72 items-center justify-center rounded-2xl border border-dashed border-border text-sm text-muted-foreground">
        {copy.mr_no_access}
      </div>
    );
  }
  return kind === 'title' ? <TitleBlocks /> : <UserRestrictions />;
}

/* ------------------------------------------------------------- title blocks */

function TitleBlocks() {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const nav = useRestrictionNav();
  const [searchValue, setSearchValue] = useState(nav.get('tmdb_id'));
  const [editing, setEditing] = useState<TitleBlockPayload | null>(null);
  const [deleting, setDeleting] = useState<TitleBlockPayload | null>(null);

  const page = nav.page;
  const tmdbId = Number(nav.get('tmdb_id')) || undefined;
  const body = useMemo(() => ({ page, page_size: PAGE_SIZE, tmdb_id: tmdbId }), [page, tmdbId]);
  const list = useUpQuery<PagedPayload<TitleBlockPayload>>({
    url: '/api/admin/media-requests/title-blocks/list',
    body,
  });
  const remove = useUpMutation<TitleBlockPayload, unknown>({
    method: 'DELETE',
    url: () => '/api/admin/media-requests/title-blocks',
    body: (item) => ({ media_type: item.media_type, tmdb_id: item.tmdb_id }),
  });
  const data = list.data?.ok ? list.data.data : undefined;

  async function confirmDelete() {
    if (!deleting) return;
    const result = await remove.mutateAsync(deleting);
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_delete_failed));
      return;
    }
    setDeleting(null);
    toast.success(copy.mr_title_block_deleted);
    list.refetch();
  }

  return (
    <RestrictionLayout
      title={copy.mr_title_block_page_title}
      description={copy.mr_title_block_page_desc}
      searchLabel="TMDB ID"
      searchValue={searchValue}
      searchMode="number"
      onSearchValueChange={setSearchValue}
      onSearch={() => nav.set('tmdb_id', searchValue)}
      onClear={() => {
        setSearchValue('');
        nav.clear();
      }}
      page={page}
      total={data?.total ?? 0}
      onPageChange={nav.setPage}
      pending={list.isPending}
      failed={list.isError || Boolean(list.data && !list.data.ok)}
      empty={!data?.list.length}
    >
      {data?.list.map((item) => (
        <RestrictionRow
          key={`${item.media_type}:${item.tmdb_id}`}
          icon={<Ban className="h-4 w-4" />}
          title={item.title ?? ''}
          identity={`${item.original_title ? `${item.original_title} · ` : ''}TMDB ${item.tmdb_id} / ${
            item.media_type === 'movie' ? copy.mr_media_movie : copy.mr_media_tv
          }`}
          reason={item.reason}
          expiresAt={item.expires_at}
          onEdit={() => setEditing(item)}
          onDelete={() => setDeleting(item)}
        />
      ))}

      <EditTitleBlockDialog item={editing} onClose={() => setEditing(null)} onSaved={list.refetch} />

      <ConfirmDeleteDialog
        open={Boolean(deleting)}
        title={copy.mr_delete_title_block_confirm}
        description={
          deleting ? copy.mr_title_block_delete_desc.replace('{title}', deleting.title ?? '') : ''
        }
        pending={remove.isPending}
        onOpenChange={(open) => !open && setDeleting(null)}
        onConfirm={confirmDelete}
      />
    </RestrictionLayout>
  );
}

/* ---------------------------------------------------------- user restrictions */

function UserRestrictions() {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const nav = useRestrictionNav();
  const [searchValue, setSearchValue] = useState(nav.get('user_name'));
  const [editing, setEditing] = useState<UserRestrictionPayload | null>(null);
  const [deleting, setDeleting] = useState<UserRestrictionPayload | null>(null);

  const page = nav.page;
  const userName = nav.get('user_name') || undefined;
  const body = useMemo(() => ({ page, page_size: PAGE_SIZE, user_name: userName }), [page, userName]);
  const list = useUpQuery<PagedPayload<UserRestrictionPayload>>({
    url: '/api/admin/media-requests/user-restrictions/list',
    body,
  });
  const remove = useUpMutation<string, unknown>({
    method: 'DELETE',
    url: (userID) => `/api/admin/media-requests/user-restrictions/${encodeURIComponent(userID)}`,
  });
  const data = list.data?.ok ? list.data.data : undefined;

  async function confirmDelete() {
    if (!deleting) return;
    const result = await remove.mutateAsync(deleting.user_id);
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_delete_failed));
      return;
    }
    setDeleting(null);
    toast.success(copy.mr_user_block_deleted);
    list.refetch();
  }

  return (
    <RestrictionLayout
      title={copy.mr_user_block_page_title}
      description={copy.mr_user_block_page_desc}
      searchLabel={copy.mr_username_label}
      searchValue={searchValue}
      onSearchValueChange={setSearchValue}
      onSearch={() => nav.set('user_name', searchValue)}
      onClear={() => {
        setSearchValue('');
        nav.clear();
      }}
      page={page}
      total={data?.total ?? 0}
      onPageChange={nav.setPage}
      pending={list.isPending}
      failed={list.isError || Boolean(list.data && !list.data.ok)}
      empty={!data?.list.length}
    >
      {data?.list.map((item) => (
        <RestrictionRow
          key={item.user_id}
          icon={<UserRoundX className="h-4 w-4" />}
          title={item.user_name}
          identity={item.user_id}
          reason={item.reason}
          expiresAt={item.expires_at}
          onEdit={() => setEditing(item)}
          onDelete={() => setDeleting(item)}
        />
      ))}

      <EditUserRestrictionDialog item={editing} onClose={() => setEditing(null)} onSaved={list.refetch} />

      <ConfirmDeleteDialog
        open={Boolean(deleting)}
        title={copy.mr_delete_user_block_confirm}
        description={
          deleting ? copy.mr_user_block_delete_desc.replace('{user}', deleting.user_name) : ''
        }
        pending={remove.isPending}
        onOpenChange={(open) => !open && setDeleting(null)}
        onConfirm={confirmDelete}
      />
    </RestrictionLayout>
  );
}

/* ------------------------------------------------------------------- layout */

interface RestrictionLayoutProps {
  title: string;
  description: string;
  searchLabel: string;
  searchValue: string;
  searchMode?: 'text' | 'number';
  onSearchValueChange: (value: string) => void;
  onSearch: () => void;
  onClear: () => void;
  page: number;
  total: number;
  onPageChange: (page: number) => void;
  pending: boolean;
  failed: boolean;
  empty: boolean;
  children: React.ReactNode;
}

/** Upstream's `T`: header, search bar, list body and pagination. */
function RestrictionLayout({
  title,
  description,
  searchLabel,
  searchValue,
  searchMode = 'text',
  onSearchValueChange,
  onSearch,
  onClear,
  page,
  total,
  onPageChange,
  pending,
  failed,
  empty,
  children,
}: RestrictionLayoutProps) {
  const copy = useMediaRequestsCopy();

  return (
    <div className="flex flex-col gap-5 pb-12">
      <UpPageHeader title={title} description={description} />

      <form
        className="relative max-w-xl"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <UpInput
          aria-label={copy.mr_search_label_aria.replace('{label}', searchLabel)}
          type="text"
          inputMode={searchMode === 'number' ? 'numeric' : undefined}
          pattern={searchMode === 'number' ? '[0-9]*' : undefined}
          value={searchValue}
          onChange={(event) =>
            onSearchValueChange(
              searchMode === 'number' ? event.target.value.replace(/\D/g, '') : event.target.value,
            )
          }
          placeholder={copy.mr_input_label_placeholder.replace('{label}', searchLabel)}
          className="h-10 pl-9 pr-28"
        />
        {searchValue ? (
          <button
            type="button"
            onClick={onClear}
            className="absolute right-[74px] top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={copy.mr_clear_search}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : null}
        <UpButton
          type="submit"
          size="sm"
          className={cn(BTN_PRIMARY_SOFT, 'absolute right-1.5 top-1/2 -translate-y-1/2 active:-translate-y-1/2')}
        >
          {copy.mr_query}
        </UpButton>
      </form>

      <div className="space-y-2.5">
        {pending ? (
          <div className="grid min-h-48 place-items-center">
            <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : failed ? (
          <StatePanel>{copy.mr_load_failed_retry}</StatePanel>
        ) : empty ? (
          <StatePanel>{copy.mr_no_restrictions}</StatePanel>
        ) : (
          children
        )}
      </div>

      {total > 0 ? (
        <UpPagination page={page} pageSize={PAGE_SIZE} total={total} tone="soft" onPageChange={onPageChange} />
      ) : null}
    </div>
  );
}

/** Upstream's `w`: dashed placeholder for the failed/empty states. */
function StatePanel({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-48 place-items-center rounded-xl border border-dashed border-border text-sm text-muted-foreground">
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------------- row */

interface RestrictionRowProps {
  icon: React.ReactNode;
  title: string;
  identity: string;
  reason: string;
  expiresAt: string | null;
  onEdit: () => void;
  onDelete: () => void;
}

/** Upstream's `$`: one restriction card with its edit/delete controls. */
function RestrictionRow({ icon, title, identity, reason, expiresAt, onEdit, onDelete }: RestrictionRowProps) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const expired = Boolean(expiresAt && new Date(expiresAt).getTime() <= Date.now());

  return (
    <article className="rounded-xl border border-border/70 bg-background/50 p-4">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">{title}</h2>
            <UpBadge variant="outline" className="text-[10px]">
              {expired ? copy.mr_expired : expiresAt ? copy.mr_timed : copy.mr_permanent}
            </UpBadge>
          </div>
          <p className="mt-0.5 break-all text-[11px] text-muted-foreground">{identity}</p>
          <p className="mt-2 text-sm leading-6 text-foreground/85">{reason}</p>
          <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <CalendarClock className="h-3.5 w-3.5" />
            {expiresAt
              ? copy.mr_expiry_at.replace('{expiry}', formatExpiry(expiresAt, localeDateTag(locale)))
              : copy.mr_permanent_valid}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <UpButton variant="ghost" size="icon-sm" onClick={onEdit} aria-label={copy.mr_edit_restriction_aria}>
            <Pencil className="h-3.5 w-3.5" />
          </UpButton>
          <UpButton
            variant="ghost"
            size="icon-sm"
            onClick={onDelete}
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            aria-label={copy.mr_delete_restriction_aria}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </UpButton>
        </div>
      </div>
    </article>
  );
}

/* ------------------------------------------------------------------ dialogs */

/**
 * Upstream's `xe`: edit a title block. Toggling 永久限制 drops the expiry
 * entirely; otherwise the day count is converted to an absolute timestamp only
 * once the field was touched (`dirty`), so untouched rows keep their expiry.
 */
function EditTitleBlockDialog({
  item,
  onClose,
  onSaved,
}: {
  item: TitleBlockPayload | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('30');
  const [permanent, setPermanent] = useState(false);
  const [dirty, setDirty] = useState(false);
  const put = useUpMutation<Record<string, unknown>, unknown>({
    method: 'PUT',
    url: () => '/api/admin/media-requests/title-blocks',
    body: (input) => input,
  });
  const open = Boolean(item);

  useEffect(() => {
    if (!item) return;
    setReason(item.reason);
    setPermanent(!item.expires_at);
    setDays(remainingDays(item.expires_at));
    setDirty(false);
  }, [item]);

  async function submit() {
    if (!item) return;
    const payload: Record<string, unknown> = {
      media_type: item.media_type,
      tmdb_id: item.tmdb_id,
      title: item.title,
      original_title: item.original_title,
      reason: reason.trim(),
    };
    if (!permanent) payload.expires_at = dirty ? plusDays(Number(days)).toISOString() : item.expires_at;
    const result = await put.mutateAsync(payload);
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_save_failed));
      return;
    }
    onClose();
    toast.success(copy.mr_title_block_updated);
    onSaved();
  }

  return (
    <UpDialogShell
      open={open}
      onOpenChange={(next) => !next && onClose()}
      className="gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-md"
    >
      <UpDialogHeader className="border-b border-border/60 p-5 pr-12">
        <UpDialogTitle className="text-base">{copy.mr_edit_title_block}</UpDialogTitle>
        <UpDialogDescription>{item?.title}</UpDialogDescription>
      </UpDialogHeader>

      <div className="space-y-4 p-5">
        <UpLabelField label={copy.mr_restriction_reason}>
          <UpInput value={reason} onChange={(event) => setReason(event.target.value)} className="h-9 text-xs" />
        </UpLabelField>
        <UpLabelField label={copy.mr_restriction_duration}>
          <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
            <UpInput
              type="number"
              min="1"
              value={permanent ? '' : days}
              disabled={permanent}
              onChange={(event) => {
                setDays(event.target.value);
                setDirty(true);
              }}
              placeholder={permanent ? copy.mr_no_expiry : copy.mr_days_label}
              className="h-9 text-xs"
            />
            <label className="flex h-9 cursor-pointer select-none items-center justify-between gap-3 rounded-md border border-input px-3 text-xs font-medium">
              {copy.mr_permanent_block}
              <UpSwitch
                checked={permanent}
                onCheckedChange={(next) => {
                  setPermanent(next);
                  setDirty(true);
                }}
                ariaLabel={copy.mr_permanent_block}
              />
            </label>
          </div>
        </UpLabelField>
      </div>

      <DialogFooter pending={put.isPending} disabled={!reason.trim() || (!permanent && !isPositiveInt(days))} onCancel={onClose} onSubmit={submit} />
    </UpDialogShell>
  );
}

/** Upstream's `pe`: edit a user restriction (day count only, always dated). */
function EditUserRestrictionDialog({
  item,
  onClose,
  onSaved,
}: {
  item: UserRestrictionPayload | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('30');
  const [dirty, setDirty] = useState(false);
  const put = useUpMutation<{ userID: string; payload: Record<string, unknown> }, unknown>({
    method: 'PUT',
    url: (input) => `/api/admin/media-requests/user-restrictions/${encodeURIComponent(input.userID)}`,
    body: (input) => input.payload,
  });
  const open = Boolean(item);

  useEffect(() => {
    if (!item) return;
    setReason(item.reason);
    setDays(remainingDays(item.expires_at));
    setDirty(false);
  }, [item]);

  async function submit() {
    if (!item) return;
    const result = await put.mutateAsync({
      userID: item.user_id,
      payload: {
        reason: reason.trim(),
        expires_at: dirty ? plusDays(Number(days)).toISOString() : item.expires_at,
      },
    });
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_save_failed));
      return;
    }
    onClose();
    toast.success(copy.mr_user_block_updated);
    onSaved();
  }

  return (
    <UpDialogShell
      open={open}
      onOpenChange={(next) => !next && onClose()}
      className="gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-md"
    >
      <UpDialogHeader className="border-b border-border/60 p-5 pr-12">
        <UpDialogTitle className="text-base">{copy.mr_edit_user_block}</UpDialogTitle>
        <UpDialogDescription>{item?.user_name}</UpDialogDescription>
      </UpDialogHeader>

      <div className="grid gap-4 p-5 sm:grid-cols-[minmax(0,1fr)_100px]">
        <UpLabelField label={copy.mr_restriction_reason}>
          <UpInput value={reason} onChange={(event) => setReason(event.target.value)} className="h-9 text-xs" />
        </UpLabelField>
        <UpLabelField label={copy.mr_restriction_days}>
          <UpInput
            type="number"
            min="1"
            value={days}
            onChange={(event) => {
              setDays(event.target.value);
              setDirty(true);
            }}
            className="h-9 text-xs"
          />
        </UpLabelField>
      </div>

      <DialogFooter pending={put.isPending} disabled={!reason.trim() || !isPositiveInt(days)} onCancel={onClose} onSubmit={submit} />
    </UpDialogShell>
  );
}

/** Upstream's `q`: the shared 取消 / 保存修改 footer. */
function DialogFooter({
  pending,
  disabled,
  onCancel,
  onSubmit,
}: {
  pending: boolean;
  disabled: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const copy = useMediaRequestsCopy();

  return (
    <UpDialogFooter className="border-t border-border/60 p-4 sm:p-5">
      <UpButton variant="outline" className={BTN_OUTLINE_SOFT} onClick={onCancel}>
        {copy.mr_cancel}
      </UpButton>
      <UpButton className={BTN_PRIMARY_SOFT} disabled={pending || disabled} onClick={onSubmit}>
        {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
        {copy.mr_save_changes}
      </UpButton>
    </UpDialogFooter>
  );
}

/** Upstream's `I`: the destructive confirm dialog. */
function ConfirmDeleteDialog({
  open,
  title,
  description,
  pending,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const copy = useMediaRequestsCopy();

  return (
    <UpDialogShell open={open} onOpenChange={onOpenChange}>
      <UpDialogHeader>
        <UpDialogTitle>{title}</UpDialogTitle>
        <UpDialogDescription>{description}</UpDialogDescription>
      </UpDialogHeader>
      <UpDialogFooter>
        <UpButton variant="outline" className={BTN_OUTLINE_SOFT} disabled={pending} onClick={() => onOpenChange(false)}>
          {copy.mr_cancel}
        </UpButton>
        <UpButton
          variant="destructive"
          className="rounded-xl bg-destructive font-semibold text-destructive-foreground shadow-sm hover:bg-destructive/90"
          disabled={pending}
          onClick={onConfirm}
        >
          {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
          {copy.mr_confirm_delete}
        </UpButton>
      </UpDialogFooter>
    </UpDialogShell>
  );
}

/* ------------------------------------------------------------------ helpers */

/**
 * `page` plus the kind-specific filter live in the query string upstream, so a
 * search or a page turn is shareable and survives a reload.
 */
function useRestrictionNav() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  function push(mutate: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params.toString());
    mutate(next);
    const suffix = next.toString();
    router.replace(suffix ? `${pathname}?${suffix}` : pathname, { scroll: false });
  }

  return {
    get: (key: string) => params.get(key) ?? '',
    page: Math.max(1, Number(params.get('page')) || 1),
    /** Upstream's `z`: a search replaces the whole query, dropping `page`. */
    set: (key: string, value: string) => {
      const trimmed = value.trim();
      push((next) => {
        next.delete('page');
        if (trimmed) next.set(key, trimmed);
        else next.delete(key);
      });
    },
    /** Upstream's `onClear`: `setSearchParams({}, { replace: true })` drops everything. */
    clear: () => push((next) => {
      for (const key of [...next.keys()]) next.delete(key);
    }),
    /** Upstream's `A`: page 1 removes the param entirely. */
    setPage: (page: number) =>
      push((next) => {
        if (page > 1) next.set('page', String(page));
        else next.delete('page');
      }),
  };
}

/** Upstream's `L`: whole days left, floored at 1, or 30 when permanent. */
function remainingDays(expiresAt: string | null) {
  if (!expiresAt) return '30';
  const delta = new Date(expiresAt).getTime() - Date.now();
  return String(Math.max(1, Math.ceil(delta / 864e5)));
}

/** Upstream's `U`. */
function plusDays(days: number) {
  return new Date(Date.now() + days * 864e5);
}

/** Upstream's `O`. */
function isPositiveInt(value: string) {
  return Number.isInteger(Number(value)) && Number(value) > 0;
}

/** Upstream's `ge`: absolute expiry in the viewer's locale. */
function formatExpiry(value: string, locale: string) {
  return new Date(value).toLocaleString(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
