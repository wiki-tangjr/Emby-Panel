'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  ArrowLeft,
  Ban,
  Check,
  ChevronDown,
  Clapperboard,
  Ellipsis,
  ExternalLink,
  ListChecks,
  LoaderCircle,
  MessageSquareReply,
  PenLine,
  ShieldCheck,
  Trash2,
} from 'lucide-react';

import { cn } from '@/lib/cn';
import { localeDateTag } from '@/lib/locale-date';
import { localizedApiError } from '@/lib/localized-api-error';
import { useLanguage } from '@/context/LanguageContext';
import { useMediaRequestsCopy } from '@/context/useMediaRequestsCopy';
import {
  BTN_DESTRUCTIVE_SOFT,
  BTN_GHOST_SOFT,
  BTN_OUTLINE_SOFT,
  BTN_PRIMARY_SOFT,
  MAX_CONTENT,
  REQUEST_TYPE_META,
  STATUS_DOT,
  STATUS_META,
  STATUS_TEXT,
  UpBadge,
  UpPoster,
  formatRequestTime,
  requestStatusLabel,
  requestTypeLabel,
  statusBadgeClass,
  type UpRequestStatus,
  type UpRequestType,
} from '@/components/user-center/upstream/UpMediaPrimitives';
import UpSegmentedTabs from '@/components/user-center/upstream/UpSegmentedTabs';
import UpPopover from '@/components/user-center/upstream/UpPopover';
import UpSwitch from '@/components/user-center/upstream/UpSwitch';
import {
  UpDialogDescription,
  UpDialogField,
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
  UpMenuItem,
} from '@/components/user-center/upstream/UpDialogShell';
import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import { useUpMutation, useUpQuery } from '@/components/user-center/upstream/useUpQuery';
import type { ItemPayload, TopicPayload } from '@/lib/media-requests-types';
import type { MediaRequestsDictionary } from '@/locales/media-requests';

const STATUS_ORDER = ['pending', 'processing', 'succeeded', 'rejected'] as const;

type QuickReplyDefinition = { key: keyof MediaRequestsDictionary; types?: UpRequestType[] };

/** Upstream's `He`: stock handler replies, filtered by request type. */
const QUICK_REPLIES: Array<{ status: UpRequestStatus; items: QuickReplyDefinition[] }> = [
  {
    status: 'processing',
    items: [
      { key: 'mr_reply_seen' },
      { key: 'mr_reply_remux' },
      { key: 'mr_reply_downloaded' },
      { key: 'mr_reply_subtitle_added' },
      { key: 'mr_reply_quality_wait' },
      { key: 'mr_reply_subtitle_wait' },
      { key: 'mr_reply_too_soon', types: ['refresh'] },
      { key: 'mr_reply_queue' },
    ],
  },
  {
    status: 'succeeded',
    items: [
      { key: 'mr_reply_in_library' },
      { key: 'mr_reply_latest_episode', types: ['refresh'] },
      { key: 'mr_reply_missing_episodes', types: ['refresh'] },
      { key: 'mr_reply_better_version' },
      { key: 'mr_reply_fixed', types: ['feedback'] },
      { key: 'mr_reply_done' },
    ],
  },
  {
    status: 'rejected',
    items: [
      { key: 'mr_reply_no_release' },
      { key: 'mr_reply_in_cinema' },
      { key: 'mr_reply_no_platform' },
      { key: 'mr_reply_no_source' },
      { key: 'mr_reply_out_of_scope' },
      { key: 'mr_reply_already_in_library' },
      { key: 'mr_reply_not_reproduced', types: ['feedback'] },
      { key: 'mr_reply_deferred' },
    ],
  },
  { status: 'pending', items: [{ key: 'mr_reply_reopen' }] },
];

type ReplyGroup = { status: UpRequestStatus; items: string[] };

/** Upstream's `Fe`: drop "reopen" while already pending, and off-type replies. */
function replyGroups(
  copy: MediaRequestsDictionary,
  requestType: UpRequestType,
  currentStatus: UpRequestStatus,
): ReplyGroup[] {
  return QUICK_REPLIES.filter((group) => !(group.status === 'pending' && currentStatus === 'pending'))
    .map((group) => ({
      status: group.status,
      items: group.items
        .filter((item) => !item.types || item.types.includes(requestType))
        .map((item) => copy[item.key]),
    }))
    .filter((group) => group.items.length > 0);
}

/** Upstream's `me`: the target status group floats to the top. */
function sortGroups(groups: ReplyGroup[], targetStatus: UpRequestStatus) {
  const target = groups.find((group) => group.status === targetStatus);
  return target ? [target, ...groups.filter((group) => group !== target)] : groups;
}

/** Upstream's `X`: shared destructive confirm dialog. */
function ConfirmDeleteDialog({
  open,
  onOpenChange,
  title,
  description,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  pending: boolean;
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
        <UpButton variant="outline" disabled={pending} className={BTN_OUTLINE_SOFT} onClick={() => onOpenChange(false)}>
          {copy.mr_cancel}
        </UpButton>
        <UpButton variant="destructive" className="rounded-xl" onClick={onConfirm} disabled={pending}>
          {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
          {copy.mr_confirm_delete}
        </UpButton>
      </UpDialogFooter>
    </UpDialogShell>
  );
}

/** Upstream's `Ye`: skeleton shown while the topic loads. */
function TopicSkeleton() {
  return (
    <div className="grid animate-pulse gap-5 md:grid-cols-[220px_minmax(0,1fr)] lg:grid-cols-[240px_minmax(0,1fr)]">
      <div className="rounded-2xl border border-border/60 p-4">
        <div className="flex gap-4 md:block">
          <div className="h-32 w-[88px] shrink-0 rounded-xl bg-muted md:aspect-[2/3] md:h-auto md:w-full" />
          <div className="flex-1 space-y-3 py-1 md:pt-4">
            <div className="h-5 w-28 rounded-md bg-muted" />
            <div className="h-6 w-2/3 rounded-md bg-muted" />
            <div className="h-4 w-24 rounded-md bg-muted" />
          </div>
        </div>
      </div>
      <div className="space-y-3">
        <div className="h-4 w-20 rounded-md bg-muted" />
        <div className="h-40 rounded-2xl bg-muted" />
        <div className="h-32 rounded-2xl bg-muted" />
      </div>
    </div>
  );
}

/** Upstream's `Je`: the outline status badge on a request card. */
function StatusBadge({ status }: { status: UpRequestStatus }) {
  const copy = useMediaRequestsCopy();

  return (
    <UpBadge variant="outline" className={statusBadgeClass(status)}>
      {requestStatusLabel(copy, status)}
    </UpBadge>
  );
}

/* ------------------------------------------------------------------ aside */

/** Upstream's `Xe`: admin menu on the topic card (限制求片 / 删除议题). */
function TopicAdminMenu({ media, onDelete }: { media: TopicPayload['media']; onDelete: () => void }) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const [menuOpen, setMenuOpen] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [reason, setReason] = useState(copy.mr_title_block_default_reason);
  const [days, setDays] = useState('30');
  const [permanent, setPermanent] = useState(false);
  const put = useUpMutation<Record<string, unknown>, unknown>({
    method: 'PUT',
    url: () => '/api/admin/media-requests/title-blocks',
    body: (input) => input,
  });

  async function saveBlock() {
    const payload: Record<string, unknown> = {
      media_type: media.media_type,
      tmdb_id: media.tmdb_id,
      title: media.title,
      original_title: media.original_title,
      reason: reason.trim(),
    };
    if (!permanent) payload.expires_at = new Date(Date.now() + Number(days) * 864e5).toISOString();
    const result = await put.mutateAsync(payload);
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_settings_failed));
      return;
    }
    setBlockOpen(false);
    toast.success(copy.mr_title_block_saved);
  }

  return (
    <>
      <UpPopover
        open={menuOpen}
        onOpenChange={setMenuOpen}
        align="end"
        className="w-44 rounded-xl p-1.5"
        trigger={({ ref, onClick }) => (
          <button ref={ref} type="button" onClick={onClick} className={BTN_GHOST_SOFT} aria-label={copy.mr_topic_admin_aria}>
            <Ellipsis className="h-4 w-4" />
          </button>
        )}
      >
        <UpMenuItem
          onClick={() => {
            setMenuOpen(false);
            setBlockOpen(true);
          }}
        >
          <Ban className="h-4 w-4" />
          {copy.mr_block_request}
        </UpMenuItem>
        <div className="my-1 border-t border-border/60" />
        <UpMenuItem
          danger
          onClick={() => {
            setMenuOpen(false);
            onDelete();
          }}
        >
          <Trash2 className="h-4 w-4" />
          {copy.mr_delete_topic}
        </UpMenuItem>
      </UpPopover>

      <UpDialogShell
        open={blockOpen}
        onOpenChange={setBlockOpen}
        className="gap-0 overflow-hidden rounded-2xl border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-xl sm:max-w-md"
      >
          <UpDialogHeader className="border-b border-border/60 p-5 pr-12">
            <UpDialogTitle className="text-base">{copy.mr_block_title}</UpDialogTitle>
            <UpDialogDescription>{copy.mr_block_desc}</UpDialogDescription>
          </UpDialogHeader>
          <div className="space-y-4 p-5">
            <UpDialogField label={copy.mr_restriction_reason}>
              <UpInput aria-label={copy.mr_restriction_reason} value={reason} onChange={(event) => setReason(event.target.value)} className="h-9 text-xs" />
            </UpDialogField>
            <UpDialogField label={copy.mr_restriction_duration}>
              <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="relative">
                  <UpInput
                    aria-label={copy.mr_title_block_days_aria}
                    type="number"
                    min="1"
                    inputMode="numeric"
                    value={permanent ? '' : days}
                    onChange={(event) => setDays(event.target.value)}
                    placeholder={permanent ? copy.mr_no_expiry : copy.mr_days_placeholder}
                    disabled={permanent}
                    className="h-9 pr-9 text-xs"
                  />
                  {permanent ? null : (
                    <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[11px] text-muted-foreground">{copy.mr_day_unit}</span>
                  )}
                </div>
                <label
                  htmlFor={`permanent-title-block-${media.media_type}-${media.tmdb_id}`}
                  className="flex h-9 cursor-pointer items-center justify-between gap-3 rounded-md border border-input bg-background px-3 text-xs font-medium sm:min-w-28 dark:bg-input/30"
                >
                  {copy.mr_permanent_block}
                  <UpSwitch
                    id={`permanent-title-block-${media.media_type}-${media.tmdb_id}`}
                    checked={permanent}
                    onCheckedChange={setPermanent}
                    ariaLabel={copy.mr_permanent_title_block_aria}
                  />
                </label>
              </div>
              <span className="text-[11px] font-normal leading-5 text-muted-foreground">
                {permanent ? copy.mr_no_expiry_hint : copy.mr_expiry_hint}
              </span>
            </UpDialogField>
          </div>
          <UpDialogFooter className="border-t border-border/60 p-4 sm:p-5">
            <UpButton variant="outline" className={BTN_OUTLINE_SOFT} onClick={() => setBlockOpen(false)}>
              {copy.mr_cancel}
            </UpButton>
            <UpButton
              variant="outline"
              className={BTN_DESTRUCTIVE_SOFT}
              onClick={saveBlock}
              disabled={put.isPending || !reason.trim() || (!permanent && (!Number.isInteger(Number(days)) || Number(days) < 1))}
            >
              {copy.mr_save_block}
            </UpButton>
          </UpDialogFooter>
      </UpDialogShell>
    </>
  );
}

/** Upstream's `Ue`: the sticky media card in the left column. */
function TopicCard({
  topic,
  isAdmin,
  onDelete,
}: {
  topic: TopicPayload;
  isAdmin: boolean;
  onDelete: () => void;
}) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();

  return (
    <section className="rounded-2xl border border-border/70 bg-background/50 p-4">
      <div className="flex gap-4 md:block">
        <UpPoster
          path={topic.media.poster_path}
          title={topic.media.title}
          className="h-32 w-[88px] rounded-xl md:aspect-[2/3] md:h-auto md:w-full"
        />
        <div className="min-w-0 flex-1 py-1 md:pt-4">
          <div className="flex items-start justify-between gap-2">
            {topic.media.exists_in_library ? (
              <UpBadge variant="outline" className="border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                {copy.mr_in_library}
              </UpBadge>
            ) : (
              <UpBadge variant="outline">{copy.mr_out_of_library}</UpBadge>
            )}
            {isAdmin ? <TopicAdminMenu media={topic.media} onDelete={onDelete} /> : null}
          </div>
          <h2 className="mt-3 text-lg font-semibold leading-snug">{topic.media.title}</h2>
          {topic.media.original_title && topic.media.original_title !== topic.media.title ? (
            <p className="mt-1 break-words text-xs leading-5 text-muted-foreground" title={topic.media.original_title}>
              {topic.media.original_title}
            </p>
          ) : null}
          <p className="mt-1 text-xs text-muted-foreground">
            {topic.media.media_type === 'movie' ? copy.mr_media_movie : copy.mr_media_tv}
            {topic.media.year ? ` / ${topic.media.year}` : ''}
          </p>
          <div className="mt-1 flex min-h-11 items-center gap-2">
            <a
              href={`https://www.themoviedb.org/${topic.media.media_type === 'movie' ? 'movie' : 'tv'}/${topic.media.tmdb_id}?language=${localeDateTag(locale)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-400"
            >
              TMDB
              <ExternalLink className="h-3 w-3" />
            </a>
            {topic.media.library_media_id ? (
              <a
                href={
                  topic.media.media_type === 'movie'
                    ? `/stream/movies/${topic.media.library_media_id}`
                    : `/stream/tv/${topic.media.library_media_id}`
                }
                target="_blank"
                rel="noopener noreferrer"
                data-slot="button"
                data-variant="outline"
                data-size="xs"
                className={cn('up-btn', BTN_OUTLINE_SOFT)}
              >
                <Clapperboard className="h-3 w-3" />
                {copy.mr_watch_in_library}
              </a>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------- quick list */

type QuickListProps = {
  groups: ReplyGroup[];
  selected: string | null;
  targetStatus: UpRequestStatus;
  currentStatus: UpRequestStatus;
  onPick: (text: string, status: UpRequestStatus) => void;
  highlight?: number;
  onHighlight?: (index: number) => void;
  forceOpen?: boolean;
  pointerMode?: 'click' | 'mousedown';
};

/** Upstream's `ue`: grouped stock replies with radio semantics. */
function QuickReplyList({
  groups,
  selected,
  targetStatus,
  currentStatus,
  onPick,
  highlight,
  onHighlight,
  forceOpen = false,
  pointerMode = 'click',
}: QuickListProps) {
  const copy = useMediaRequestsCopy();
  const targetRef = useCallback((node: HTMLElement | null) => {
    node?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);
  const [expanded, setExpanded] = useState<Set<UpRequestStatus>>(() => new Set());
  const ordered = sortGroups(groups, targetStatus);
  const targetFirst = ordered[0]?.status === targetStatus;

  useEffect(() => {
    setExpanded(new Set());
  }, [targetStatus]);

  function toggle(status: UpRequestStatus) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  }

  let counter = -1;

  return (
    <div role="radiogroup" aria-label={copy.mr_quick_replies_aria} className="space-y-1 text-foreground">
      {ordered.map((group) => {
        const isTarget = targetFirst && group.status === targetStatus;
        const isOpen = isTarget || forceOpen || expanded.has(group.status);
        return (
          <section
            key={group.status}
            ref={isTarget ? targetRef : undefined}
            className={cn(
              'rounded-xl transition-colors duration-200',
              isTarget
                ? 'bg-primary/[0.05] p-1.5 dark:bg-primary/[0.08]'
                : isOpen
                  ? 'bg-muted/30 p-1.5'
                  : 'px-1.5',
            )}
          >
            <button
              type="button"
              onClick={isTarget ? undefined : () => toggle(group.status)}
              aria-expanded={isTarget ? undefined : isOpen}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[12px] font-semibold text-muted-foreground',
                !isTarget && 'hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <span aria-hidden="true" className={cn('size-1.5 rounded-full', STATUS_DOT[group.status])} />
              {requestStatusLabel(copy, group.status)}
              {isTarget ? (
                <span className="font-medium text-primary">{copy.mr_target_status_suffix}</span>
              ) : group.status === currentStatus ? (
                <span className="font-normal text-muted-foreground/70">{copy.mr_current_suffix}</span>
              ) : null}
              {isTarget ? null : (
                <>
                  <span className="ml-auto font-normal tabular-nums text-muted-foreground/70">
                    {copy.mr_item_count.replace('{count}', String(group.items.length))}
                  </span>
                  <ChevronDown className={cn('h-3.5 w-3.5 transition-transform duration-200', isOpen && 'rotate-180')} />
                </>
              )}
            </button>
            {isOpen ? (
              <div className="space-y-0.5">
                {group.items.map((text) => {
                  counter += 1;
                  const index = counter;
                  const isSelected = selected === text;
                  const isHighlighted = highlight === index;
                  const pick = () => onPick(text, group.status);
                  return (
                    <button
                      key={text}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      ref={isHighlighted ? (node) => node?.scrollIntoView({ block: 'nearest' }) : undefined}
                      onMouseEnter={onHighlight ? () => onHighlight(index) : undefined}
                      onClick={pointerMode === 'click' ? pick : undefined}
                      onMouseDown={
                        pointerMode === 'mousedown'
                          ? (event) => {
                              event.preventDefault();
                              pick();
                            }
                          : undefined
                      }
                      className={cn(
                        'group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] leading-5 transition-[background-color,color,box-shadow] duration-200',
                        isSelected || isHighlighted
                          ? 'bg-primary/10 text-foreground ring-1 ring-primary/40'
                          : 'text-foreground/80 hover:bg-muted/60 hover:text-foreground',
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          'flex size-4 shrink-0 items-center justify-center rounded-full border transition-[background-color,border-color] duration-200',
                          isSelected
                            ? 'border-primary bg-primary text-primary-foreground'
                            : isHighlighted
                              ? 'border-primary bg-background'
                              : 'border-border bg-background group-hover:border-foreground/40',
                        )}
                      >
                        <Check strokeWidth={3} className={cn('h-2.5 w-2.5 transition-transform duration-200', isSelected ? 'animate-pg-pop scale-100' : 'scale-0')} />
                      </span>
                      <span className="flex-1">{text}</span>
                      {isHighlighted && !isSelected ? (
                        <span className="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          {copy.mr_enter_to_fill}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/** Upstream's `We`: manual reply textarea with the `/` slash-command picker. */
function ManualReplyPanel({
  value,
  onChange,
  groups,
  targetStatus,
  currentStatus,
  onPick,
}: {
  value: string;
  onChange: (next: string) => void;
  groups: ReplyGroup[];
  targetStatus: UpRequestStatus;
  currentStatus: UpRequestStatus;
  onPick: (text: string, status: UpRequestStatus) => void;
}) {
  const copy = useMediaRequestsCopy();
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [active, setActive] = useState(0);
  const flat = useMemo(
    () => sortGroups(groups, targetStatus).flatMap((group) => group.items.map((text) => ({ text, status: group.status }))),
    [groups, targetStatus],
  );

  function handleChange(event: React.ChangeEvent<HTMLTextAreaElement>) {
    const next = event.target.value;
    onChange(next);
    const before = next.slice(0, event.target.selectionStart);
    const slash = /(^|\s)\/$/.test(before);
    setCommandOpen(slash);
    if (slash) setActive(0);
  }

  function insert(text: string, status: UpRequestStatus) {
    const area = areaRef.current;
    const caret = area ? area.selectionStart : value.length;
    let head = value.slice(0, caret).replace(/\/$/, '');
    const tail = value.slice(caret);
    if (head && !/\s$/.test(head)) head += '\n';
    onChange(`${head}${text}${tail}`);
    onPick(text, status);
    setCommandOpen(false);
    requestAnimationFrame(() => {
      const position = head.length + text.length;
      area?.focus();
      area?.setSelectionRange(position, position);
    });
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!commandOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setCommandOpen(false);
      return;
    }
    if (!flat.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : flat.length - 1;
      setActive((index) => (index + step) % flat.length);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const choice = flat[Math.min(active, flat.length - 1)];
      insert(choice.text, choice.status);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="rounded-xl border border-primary/30 bg-primary/[0.04] p-3 shadow-sm ring-4 ring-primary/[0.06] dark:bg-primary/[0.07]">
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <PenLine className="h-4 w-4 text-primary" />
            {copy.mr_manual_reply}
          </span>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {value.length}/{MAX_CONTENT}
          </span>
        </div>
        <textarea
          ref={areaRef}
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={() => setCommandOpen(false)}
          maxLength={MAX_CONTENT}
          rows={4}
          autoFocus
          aria-label={copy.mr_handle_reply}
          placeholder={copy.mr_reply_placeholder}
          className="min-h-[104px] w-full resize-y rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-6 text-foreground shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
        />
        <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>{copy.mr_quick_reply_hint}</span>
          {commandOpen ? <span className="tabular-nums text-primary">{copy.mr_keyboard_hint}</span> : null}
        </div>
      </div>
      <QuickReplyList
        groups={groups}
        selected={null}
        targetStatus={targetStatus}
        currentStatus={currentStatus}
        onPick={insert}
        highlight={commandOpen ? active : undefined}
        onHighlight={commandOpen ? setActive : undefined}
        forceOpen={commandOpen}
        pointerMode="mousedown"
      />
    </div>
  );
}

/* ------------------------------------------------------- admin item menu */

/** Upstream's `Ve`: per-item admin controls (menu, 处理请求, 限制用户提交). */
function ItemAdminControls({
  item,
  onDelete,
  processOpen,
  onProcessOpenChange,
  onChanged,
}: {
  item: ItemPayload;
  onDelete: () => void;
  processOpen: boolean;
  onProcessOpenChange: (open: boolean) => void;
  /** Called after a successful write so the detail can re-read the topic. */
  onChanged: () => void;
}) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const [menuOpen, setMenuOpen] = useState(false);
  const [restrictOpen, setRestrictOpen] = useState(false);
  const [targetStatus, setTargetStatus] = useState<UpRequestStatus>(item.status as UpRequestStatus);
  const [quickReply, setQuickReply] = useState<string | null>(null);
  const [manualMode, setManualMode] = useState(false);
  const [manualText, setManualText] = useState('');
  const [preserveStatus, setPreserveStatus] = useState(false);
  const [reason, setReason] = useState(copy.mr_restriction_default_reason);
  const [days, setDays] = useState('30');
  const requestType = item.request_type as UpRequestType;
  const groups = useMemo(
    () => replyGroups(copy, requestType, item.status as UpRequestStatus),
    [copy, requestType, item.status],
  );
  const statusMutation = useUpMutation<{ id: string; payload: Record<string, unknown> }, unknown>({
    method: 'POST',
    url: (input) => `/api/admin/media-requests/items/${encodeURIComponent(input.id)}/status`,
    body: (input) => input.payload,
  });
  const restrictMutation = useUpMutation<{ userID: string; payload: Record<string, unknown> }, unknown>({
    method: 'PUT',
    url: (input) => `/api/admin/media-requests/user-restrictions/${encodeURIComponent(input.userID)}`,
    body: (input) => input.payload,
  });
  const finalText = manualMode ? manualText.trim() : quickReply ?? '';

  // Reopening the dialog resets every field to this item's current state.
  useEffect(() => {
    if (!processOpen) return;
    setTargetStatus(item.status as UpRequestStatus);
    setQuickReply(null);
    setManualMode(false);
    setManualText('');
    setPreserveStatus(false);
  }, [item.status, processOpen]);

  function applyPick(text: string, status: UpRequestStatus) {
    setQuickReply(text);
    if (status !== targetStatus) setTargetStatus(status);
  }

  function toggleQuickReply(text: string, status: UpRequestStatus) {
    if (quickReply === text) {
      setQuickReply(null);
      return;
    }
    applyPick(text, status);
  }

  /** Upstream's `pe`: picking a status pre-selects its first stock reply. */
  function handleStatusChange(status: UpRequestStatus) {
    setTargetStatus(status);
    if (manualMode) return;
    const group = groups.find((entry) => entry.status === status);
    if (!group) {
      setQuickReply(null);
      return;
    }
    if (!quickReply || !group.items.includes(quickReply)) setQuickReply(group.items[0]);
  }

  function enterManualMode() {
    setManualText((previous) => previous || quickReply || '');
    setManualMode(true);
  }

  async function submitStatus() {
    if (!finalText) return;
    const result = await statusMutation.mutateAsync({
      id: item.id,
      payload: {
        status: targetStatus,
        reason: finalText,
        ...(requestType === 'missing' ? { auto_complete: !preserveStatus } : {}),
      },
    });
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_status_update_failed));
      return;
    }
    onProcessOpenChange(false);
    onChanged();
    toast.success(copy.mr_status_updated);
  }

  async function submitRestriction() {
    const parsed = Number(days);
    const result = await restrictMutation.mutateAsync({
      userID: item.created_by,
      payload: {
        reason: reason.trim(),
        expires_at: new Date(Date.now() + parsed * 864e5).toISOString(),
      },
    });
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_restriction_failed));
      return;
    }
    setRestrictOpen(false);
    onChanged();
    toast.success(copy.mr_user_restricted.replace('{days}', days));
  }

  return (
    <div
      className="flex shrink-0 items-center gap-1.5"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <UpPopover
        open={menuOpen}
        onOpenChange={setMenuOpen}
        align="end"
        className="w-44 rounded-xl p-1.5"
        trigger={({ ref, onClick }) => (
          <button ref={ref} type="button" onClick={onClick} className={BTN_GHOST_SOFT} aria-label={copy.mr_more_actions_aria}>
            <Ellipsis className="h-4 w-4" />
          </button>
        )}
      >
        <UpMenuItem
          onClick={() => {
            setMenuOpen(false);
            setRestrictOpen(true);
          }}
        >
          <Ban className="h-4 w-4" />
          {copy.mr_restrict_user}
        </UpMenuItem>
        <div className="my-1 border-t border-border/60" />
        <UpMenuItem
          danger
          onClick={() => {
            setMenuOpen(false);
            onDelete();
          }}
        >
          <Trash2 className="h-4 w-4" />
          {copy.mr_delete_item}
        </UpMenuItem>
      </UpPopover>

      <UpDialogShell
        open={processOpen}
        onOpenChange={onProcessOpenChange}
        className="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto rounded-2xl border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-xl sm:max-w-lg"
      >
        <UpDialogHeader className="border-b border-border/60 p-5 pr-12">
          <UpDialogTitle className="text-base">{copy.mr_process_request}</UpDialogTitle>
          <UpDialogDescription>{copy.mr_process_request_desc}</UpDialogDescription>
        </UpDialogHeader>
        <div className="space-y-4 p-5">
          <UpDialogField label={copy.mr_target_status}>
            <div className="no-scrollbar -mx-1 overflow-x-auto px-1">
              <UpSegmentedTabs
                ariaLabel={copy.mr_target_status}
                size="sm"
                value={targetStatus}
                onChange={(next) => handleStatusChange(next as UpRequestStatus)}
                options={STATUS_ORDER.map((status) => ({
                  value: status,
                  label: requestStatusLabel(copy, status),
                  dot: STATUS_DOT[status],
                  activeClassName: STATUS_TEXT[status],
                }))}
              />
            </div>
          </UpDialogField>
          <UpDialogField label={copy.mr_handle_reply}>
            <UpSegmentedTabs
              ariaLabel={copy.mr_reply_mode_aria}
              size="md"
              stretch
              value={manualMode ? 'manual' : 'quick'}
              onChange={(next) => {
                if (next === 'manual') enterManualMode();
                else setManualMode(false);
              }}
              options={[
                { value: 'quick', label: copy.mr_quick_replies_aria, icon: <ListChecks className="h-4 w-4" /> },
                { value: 'manual', label: copy.mr_manual_mode, icon: <PenLine className="h-4 w-4" /> },
              ]}
            />
            {manualMode ? (
              <ManualReplyPanel
                value={manualText}
                onChange={setManualText}
                groups={groups}
                targetStatus={targetStatus}
                currentStatus={item.status as UpRequestStatus}
                onPick={applyPick}
              />
            ) : (
              <QuickReplyList
                groups={groups}
                selected={quickReply}
                targetStatus={targetStatus}
                currentStatus={item.status as UpRequestStatus}
                onPick={toggleQuickReply}
              />
            )}
          </UpDialogField>
          {requestType === 'missing' ? (
            <div
              className={cn(
                'flex select-none items-center justify-between gap-4 rounded-xl border border-border/60 bg-muted/25 px-3.5 py-3',
                statusMutation.isPending ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-primary/20 hover:bg-muted/45',
              )}
              onClick={() => {
                if (!statusMutation.isPending) setPreserveStatus((previous) => !previous);
              }}
            >
              <div className="min-w-0">
                <span className="block text-xs font-medium">{copy.mr_preserve_status}</span>
                <span className="mt-0.5 block text-[11px] leading-5 text-muted-foreground">{copy.mr_preserve_status_desc}</span>
              </div>
              <UpSwitch
                id={`preserve-status-${item.id}`}
                checked={preserveStatus}
                disabled={statusMutation.isPending}
                onCheckedChange={setPreserveStatus}
                ariaLabel={copy.mr_preserve_status}
              />
            </div>
          ) : null}
        </div>
        <UpDialogFooter className="sticky bottom-0 z-10 border-t border-border/60 bg-popover/95 p-4 backdrop-blur-xl sm:p-5">
          <UpButton variant="outline" className={BTN_OUTLINE_SOFT} onClick={() => onProcessOpenChange(false)}>
            {copy.mr_cancel}
          </UpButton>
          <UpButton onClick={submitStatus} disabled={statusMutation.isPending || !finalText} className={BTN_PRIMARY_SOFT}>
            {statusMutation.isPending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            {copy.mr_update_status}
          </UpButton>
        </UpDialogFooter>
      </UpDialogShell>

      <UpDialogShell
        open={restrictOpen}
        onOpenChange={setRestrictOpen}
        className="gap-0 overflow-hidden rounded-2xl border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-xl sm:max-w-md"
      >
        <UpDialogHeader className="border-b border-border/60 p-5 pr-12">
          <UpDialogTitle className="text-base">{copy.mr_restrict_user_submit}</UpDialogTitle>
          <UpDialogDescription>{copy.mr_restrict_user_desc}</UpDialogDescription>
        </UpDialogHeader>
        <div className="grid gap-4 p-5 sm:grid-cols-[minmax(0,1fr)_110px]">
          <UpDialogField label={copy.mr_restriction_reason}>
            <UpInput aria-label={copy.mr_user_restriction_reason_aria} value={reason} onChange={(event) => setReason(event.target.value)} className="h-9 text-xs" />
          </UpDialogField>
          <UpDialogField label={copy.mr_restriction_days}>
            <UpInput
              aria-label={copy.mr_user_restriction_days_aria}
              type="number"
              min="1"
              inputMode="numeric"
              value={days}
              onChange={(event) => setDays(event.target.value)}
              className="h-9 text-xs"
            />
          </UpDialogField>
        </div>
        <UpDialogFooter className="border-t border-border/60 p-4 sm:p-5">
          <UpButton variant="outline" className={BTN_OUTLINE_SOFT} onClick={() => setRestrictOpen(false)}>
            {copy.mr_cancel}
          </UpButton>
          <UpButton
            variant="outline"
            className={BTN_DESTRUCTIVE_SOFT}
            onClick={submitRestriction}
            disabled={restrictMutation.isPending || !reason.trim() || !Number.isInteger(Number(days)) || Number(days) < 1}
          >
            {copy.mr_save_block}
          </UpButton>
        </UpDialogFooter>
      </UpDialogShell>
    </div>
  );
}

/** Upstream's `Ke`: one request card with its collapsible handling records. */
function ItemCard({
  item,
  isAdmin,
  onDelete,
  onChanged,
}: {
  item: ItemPayload;
  isAdmin: boolean;
  onDelete: () => void;
  onChanged: () => void;
}) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const [processOpen, setProcessOpen] = useState(false);
  const terminal = item.status === 'succeeded' || item.status === 'rejected';
  const [recordsOpen, setRecordsOpen] = useState(!terminal);

  useEffect(() => {
    setRecordsOpen(!terminal);
  }, [terminal]);

  /** Upstream only opens the dialog when the card itself is the key target. */
  function handleKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (!isAdmin || event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    setProcessOpen(true);
  }

  return (
    <article
      className={cn(
        'overflow-hidden rounded-2xl border border-border/70 bg-background/50',
        isAdmin && 'cursor-pointer transition-colors hover:border-primary/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
      )}
      role={isAdmin ? 'button' : undefined}
      tabIndex={isAdmin ? 0 : undefined}
      aria-label={isAdmin ? copy.mr_process_this_request_aria : undefined}
      onClick={isAdmin ? () => setProcessOpen(true) : undefined}
      onKeyDown={handleKeyDown}
    >
      <div className="p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <UpBadge variant="outline">
              {requestTypeLabel(copy, item.request_type as UpRequestType)}
            </UpBadge>
            <StatusBadge status={item.status as UpRequestStatus} />
            <span className="text-[11px] text-muted-foreground">{formatRequestTime(item.created_at, locale)}</span>
          </div>
          {isAdmin ? (
            <ItemAdminControls
              key={`${item.id}:${item.status}`}
              item={item}
              onDelete={onDelete}
              processOpen={processOpen}
              onProcessOpenChange={setProcessOpen}
              onChanged={onChanged}
            />
          ) : null}
        </div>
        <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-foreground/90">{item.content}</p>
        {item.handling_records?.length ? (
          <div className="mt-4 overflow-hidden rounded-xl bg-muted/40">
            <button
              type="button"
              aria-expanded={recordsOpen}
              aria-controls={`handling-records-${item.id}`}
              className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
              onClick={(event) => {
                event.stopPropagation();
                setRecordsOpen((previous) => !previous);
              }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <span className="inline-flex items-center gap-2">
                <MessageSquareReply className="h-4 w-4 text-primary" />
                {copy.mr_handle_reply}
                <span className="font-normal text-muted-foreground">
                  {copy.mr_item_count.replace('{count}', String(item.handling_records.length))}
                </span>
              </span>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                {recordsOpen ? copy.mr_collapse : copy.mr_view}
                <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', recordsOpen && 'rotate-180')} />
              </span>
            </button>
            {recordsOpen ? (
              <div id={`handling-records-${item.id}`} className="space-y-3 border-t border-border/50 px-3.5 pb-3.5 pt-3">
                {item.handling_records.map((record, index) => (
                  <div key={record.id} className={cn(index > 0 && 'border-t border-border/60 pt-3')}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className="inline-flex items-center gap-1 font-medium">
                        <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                        {record.actor_name || copy.mr_system}
                      </span>
                      <span className="text-muted-foreground">
                        {copy.mr_updated_to} {requestStatusLabel(copy, record.to_status as UpRequestStatus)}
                      </span>
                      <span className="text-muted-foreground">{formatRequestTime(record.created_at, locale)}</span>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-foreground/80">{record.reason}</p>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

/* ----------------------------------------------------------------- detail */

interface MediaRequestTopicDetailProps {
  topicID: string;
  adminRole?: boolean | null;
  onBack: () => void;
  embedded?: boolean;
}

/**
 * Upstream's `vs`: the topic detail used both as a full page and inside the
 * drawer. Admins additionally get the handler controls and topic management.
 */
export function MediaRequestTopicDetail({ topicID, adminRole, onBack, embedded = false }: MediaRequestTopicDetailProps) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const isAdmin = Boolean(adminRole);
  const query = useUpQuery<TopicPayload>({ url: `/api/media-requests/topics/${encodeURIComponent(topicID)}` });
  const topic = query.data?.ok ? query.data.data : undefined;
  const [pendingItem, setPendingItem] = useState<ItemPayload | undefined>(undefined);
  const [deleteTopicOpen, setDeleteTopicOpen] = useState(false);
  const deleteItem = useUpMutation<string, unknown>({
    method: 'DELETE',
    url: (id) => `/api/admin/media-requests/items/${encodeURIComponent(id)}`,
  });
  const deleteTopic = useUpMutation<string, unknown>({
    method: 'DELETE',
    url: (id) => `/api/admin/media-requests/topics/${encodeURIComponent(id)}`,
  });
  const failedMessage = query.data && !query.data.ok
    ? localizedApiError(query.data.msg, locale, copy.mr_load_failed)
    : null;

  async function confirmDeleteItem() {
    if (!pendingItem) return;
    const wasLast = topic?.total_item_count === 1;
    const result = await deleteItem.mutateAsync(pendingItem.id);
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_delete_failed));
      return;
    }
    setPendingItem(undefined);
    if (wasLast) onBack();
    else query.refetch();
    toast.success(copy.mr_item_deleted);
  }

  async function confirmDeleteTopic() {
    if (!topic) return;
    const result = await deleteTopic.mutateAsync(topic.id);
    if (!result.ok) {
      toast.error(localizedApiError(result.msg, locale, copy.mr_delete_failed));
      return;
    }
    setDeleteTopicOpen(false);
    onBack();
    toast.success(copy.mr_topic_deleted);
  }

  return (
    <div className={cn('w-full', embedded ? 'pb-6' : 'pb-12')}>
      {embedded ? null : (
        <header className="mb-4">
          <button
            type="button"
            onClick={onBack}
            className={cn(BTN_GHOST_SOFT, 'inline-flex h-9 items-center gap-2 px-3 text-xs')}
            aria-label={copy.mr_back_to_list_aria}
          >
            <ArrowLeft className="h-4 w-4" />
            {copy.mr_back}
          </button>
        </header>
      )}
      {query.isPending ? (
        <TopicSkeleton />
      ) : query.isError || failedMessage ? (
        <div className="flex min-h-72 flex-col items-center justify-center gap-4 rounded-2xl border border-dashed border-border p-6 text-center">
          <p className="text-sm text-muted-foreground">{failedMessage || copy.mr_load_failed}</p>
          <UpButton variant="outline" className={BTN_OUTLINE_SOFT} onClick={() => query.refetch()}>
            {copy.mr_reload}
          </UpButton>
        </div>
      ) : topic ? (
        <div className="grid gap-5 md:grid-cols-[220px_minmax(0,1fr)] md:items-start lg:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="lg:sticky lg:top-5">
            <TopicCard topic={topic} isAdmin={isAdmin} onDelete={() => setDeleteTopicOpen(true)} />
          </aside>
          <main className="min-w-0 space-y-5">
            <section className="space-y-3">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-sm font-semibold">{copy.mr_requests_heading}</h2>
                <span className="text-xs text-muted-foreground">
                  {copy.mr_item_count.replace('{count}', String(topic.total_item_count))}
                </span>
              </div>
              {topic.items?.map((item) => (
                <ItemCard
                  key={item.id}
                  item={item}
                  isAdmin={isAdmin}
                  onDelete={() => setPendingItem(item)}
                  onChanged={() => query.refetch()}
                />
              ))}
            </section>
          </main>
        </div>
      ) : null}
      <ConfirmDeleteDialog
        open={Boolean(pendingItem)}
        onOpenChange={(open) => !open && setPendingItem(undefined)}
        title={copy.mr_delete_item_confirm}
        description={copy.mr_delete_item_confirm_desc}
        pending={deleteItem.isPending}
        onConfirm={confirmDeleteItem}
      />
      <ConfirmDeleteDialog
        open={deleteTopicOpen}
        onOpenChange={setDeleteTopicOpen}
        title={copy.mr_delete_topic_confirm}
        description={copy.mr_delete_topic_confirm_desc}
        pending={deleteTopic.isPending}
        onConfirm={confirmDeleteTopic}
      />
    </div>
  );
}

export default MediaRequestTopicDetail;
