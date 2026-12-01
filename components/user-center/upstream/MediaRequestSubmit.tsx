'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import {
  Captions,
  ChevronRight,
  CircleCheck,
  ClipboardList,
  Clock,
  Database,
  ExternalLink,
  Flame,
  Info,
  Library,
  LoaderCircle,
  Monitor,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Tv,
  type LucideIcon,
} from 'lucide-react';

import { cn } from '@/lib/cn';
import { localeDateTag } from '@/lib/locale-date';
import { localizedApiError } from '@/lib/localized-api-error';
import { safeHref } from '@/lib/safe-link';
import { useLanguage } from '@/context/LanguageContext';
import { useMediaRequestsCopy } from '@/context/useMediaRequestsCopy';
import {
  BTN_OUTLINE_SOFT,
  BTN_PRIMARY_SOFT,
  REQUEST_TYPE_META,
  requestStatusLabel,
  requestTypeContentHint,
  requestTypeLabel,
  UpNoSubscriptionGate,
  UpPageHeader,
  UpPoster,
  UpSpinner,
  useAdminRole,
  useSubscription,
  type UpRequestStatus,
  type UpRequestType,
} from '@/components/user-center/upstream/UpMediaPrimitives';
import UpSegmentedTabs from '@/components/user-center/upstream/UpSegmentedTabs';
import {
  UpDialogDescription,
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from '@/components/user-center/upstream/UpDialogShell';
import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import { useUpMutation } from '@/components/user-center/upstream/useUpQuery';
import { MediaRequestTopicDrawer } from '@/components/user-center/upstream/MediaRequestTopicDrawer';
import { useTopicDrawer } from '@/components/user-center/upstream/useTopicDrawer';
import type { SearchResult } from '@/lib/media-requests-types';

const REQUEST_TYPES: UpRequestType[] = ['missing', 'refresh', 'feedback'];

const TYPE_OPTION_KEYS = REQUEST_TYPES.map((type) => ({ value: type, labelKey: REQUEST_TYPE_META[type].labelKey }));

/** Upstream's `ye`: anything but the three known types falls back to 求片. */
function normalizeType(value: string | null): UpRequestType {
  return REQUEST_TYPES.includes(value as UpRequestType) ? (value as UpRequestType) : 'missing';
}

/**
 * Upstream's `Be` payload plus the media metadata our resolver needs: the
 * upstream server re-reads TMDB from the id, while ours only knows library
 * titles, so 库外 candidates must carry their own title/poster.
 */
function buildCreatePayload(result: SearchResult, requestType: UpRequestType, content: string) {
  return {
    request_type: requestType,
    media_type: result.media_type,
    tmdb_id: result.tmdb_id,
    content: content.trim(),
    title: result.title,
    original_title: result.original_title,
    year: result.year,
    poster_path: result.poster_path,
  };
}

/** Upstream's `be`: the "提交求片/追新/资源反馈" dialog. */
function SubmitDialog({
  open,
  onOpenChange,
  result,
  requestType,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  result?: SearchResult;
  requestType: UpRequestType;
  onCreated: (topicID: string) => void;
}) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const [content, setContent] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const create = useUpMutation<Record<string, unknown>, { topic_id: string }>({
    url: () => '/api/media-requests',
    body: (input) => input,
  });

  // Upstream prefills 求片 with the title so the handler sees the intent.
  useEffect(() => {
    if (!open) return;
    setContent(
      requestType === 'missing' && result
        ? copy.mr_missing_prefill.replace('{title}', result.title)
        : '',
    );
    setConfirmed(false);
  }, [copy.mr_missing_prefill, open, result, requestType]);

  async function submit() {
    if (!result || !content.trim()) {
      toast.error(copy.mr_content_required);
      return;
    }
    if (requestType === 'feedback' && !confirmed) {
      toast.error(copy.mr_feedback_confirm_required);
      return;
    }
    try {
      const payload = await create.mutateAsync(buildCreatePayload(result, requestType, content));
      if (!payload.ok || !payload.data) {
        toast.error(payload.ok ? copy.mr_submit_failed : localizedApiError(payload.msg, locale, copy.mr_submit_failed));
        return;
      }
      toast.success(copy.mr_submitted_toast.replace('{type}', requestTypeLabel(copy, requestType)));
      onOpenChange(false);
      onCreated(payload.data.topic_id);
    } catch (error) {
      toast.error(localizedApiError(error, locale, copy.mr_submit_failed));
    }
  }

  return (
    <UpDialogShell
      open={open}
      onOpenChange={onOpenChange}
      className="gap-0 overflow-hidden border-border/70 bg-popover/92 p-0 shadow-2xl backdrop-blur-xl sm:max-w-xl"
    >
      <UpDialogHeader className="border-b border-border px-5 py-4 pr-12">
        <UpDialogTitle>{copy.mr_submit_dialog_title.replace('{type}', requestTypeLabel(copy, requestType))}</UpDialogTitle>
        <UpDialogDescription>{copy.mr_submit_immutable_hint}</UpDialogDescription>
      </UpDialogHeader>
      {result ? (
        <div className="space-y-5 p-5">
          <div className="flex gap-3">
            <UpPoster path={result.poster_path} title={result.title} className="h-24 w-16" />
            <div className="min-w-0 py-1">
              <p className="truncate font-semibold">{result.title}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {result.media_type === 'movie' ? copy.mr_media_movie : copy.mr_media_tv}
                {result.year ? ` / ${result.year}` : ''}
              </p>
            </div>
          </div>
          <label className="block">
            <span className="mb-2 block text-sm font-medium">{copy.mr_content_label}</span>
            <textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              maxLength={2000}
              rows={5}
              placeholder={requestTypeContentHint(copy, requestType)}
              className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-6 outline-none focus:border-ring focus:ring-2 focus:ring-ring/20"
            />
            <span className="mt-1 block text-right text-[11px] text-muted-foreground">{content.length}/2000</span>
          </label>
          {requestType === 'feedback' ? (
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-amber-500/20 bg-amber-500/[0.06] p-3 text-sm leading-6">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                className="mt-1"
              />
              <span>{copy.mr_feedback_confirm}</span>
            </label>
          ) : null}
        </div>
      ) : null}
      <UpDialogFooter className="border-t border-border bg-muted/20 px-5 py-4">
        <UpButton variant="outline" className={BTN_OUTLINE_SOFT} onClick={() => onOpenChange(false)} disabled={create.isPending}>
          {copy.mr_cancel}
        </UpButton>
        <UpButton onClick={submit} disabled={create.isPending} className={BTN_PRIMARY_SOFT}>
          {create.isPending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {copy.mr_confirm_submit}
        </UpButton>
      </UpDialogFooter>
    </UpDialogShell>
  );
}

/** Upstream's `ge`: one search result row. */
function ResultRow({
  result,
  requestType,
  onCreate,
  onOpen,
}: {
  result: SearchResult;
  requestType: UpRequestType;
  onCreate: () => void;
  onOpen: () => void;
}) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const status = result.existing_item?.status as UpRequestStatus | undefined;
  const blocked =
    result.blocked_reason === 'already_exists'
      ? copy.mr_block_already_exists
      : result.blocked_reason === 'not_in_library'
        ? copy.mr_block_not_in_library
        : result.blocked_reason === 'request_exists'
          ? copy.mr_block_request_exists
          : localizedApiError(result.block_message, locale, copy.mr_block_unavailable);

  return (
    <article className="grid grid-cols-[48px_minmax(0,1fr)_auto] items-center gap-3 px-3 py-3 transition-colors hover:bg-muted/40 sm:grid-cols-[52px_minmax(0,1fr)_auto] sm:px-4">
      <UpPoster path={result.poster_path} title={result.title} className="h-[68px] w-12 sm:h-[72px] sm:w-[48px]" />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="truncate text-sm font-semibold">{result.title}</h3>
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {result.media_type === 'movie' ? copy.mr_media_movie : copy.mr_media_tv}
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px]',
              result.exists_in_library
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {result.exists_in_library ? <CircleCheck className="h-3 w-3" /> : <Library className="h-3 w-3" />}
            {result.exists_in_library ? copy.mr_in_library : copy.mr_not_in_library_short}
          </span>
          {result.existing_item ? (
            <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
              {status ? requestStatusLabel(copy, status) : result.existing_item.status}
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {result.original_title}
          {result.year ? `${result.original_title ? ' / ' : ''}${result.year}` : ''}
        </p>
        {result.blocked_reason === 'title_blocked' ? (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
            {blocked}
            {result.block_expires_at
              ? copy.mr_block_until.replace(
                  '{date}',
                  new Date(result.block_expires_at).toLocaleDateString(localeDateTag(locale)),
                )
              : ''}
          </p>
        ) : null}
      </div>
      <div>
        {result.allowed_to_create ? (
          <UpButton size="sm" onClick={onCreate} className={BTN_PRIMARY_SOFT}>
            {copy.mr_submit_dialog_title.replace('{type}', requestTypeLabel(copy, requestType))}
          </UpButton>
        ) : result.topic_id ? (
          <UpButton size="sm" variant="outline" onClick={onOpen} className={BTN_OUTLINE_SOFT}>
            {copy.mr_view_topic}
            <ChevronRight className="h-3.5 w-3.5" />
          </UpButton>
        ) : (
          <span className="text-xs text-muted-foreground">{blocked}</span>
        )}
      </div>
    </article>
  );
}

/** Upstream's `c`: one inline rule card. */
function RuleCard({
  icon: Icon,
  title,
  body,
  className,
  iconClassName,
}: {
  icon: LucideIcon;
  title: string;
  body: string;
  className?: string;
  iconClassName?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-3 rounded-xl border border-foreground/[0.06] bg-foreground/[0.025] px-3.5 py-3',
        className,
      )}
    >
      <Icon className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground', iconClassName)} />
      <p className="min-w-0 text-[13px] leading-relaxed">
        <span className="font-medium text-foreground">{title}</span>
        <span className="text-muted-foreground">：{body}</span>
      </p>
    </div>
  );
}

/** Upstream's `N`: a titled rule block with several labelled paragraphs. */
function RuleSection({
  icon: Icon,
  title,
  items,
  footer,
}: {
  icon: LucideIcon;
  title: string;
  items: Array<{ label: string; body: string }>;
  footer?: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-foreground/[0.07] bg-foreground/[0.025] p-4">
      <div className="flex items-center gap-2.5">
        <Icon className="size-4 shrink-0 text-primary" />
        <h4 className="text-[13px] font-semibold text-foreground">{title}</h4>
      </div>
      <div className="mt-3 space-y-2.5">
        {items.map((item) => (
          <p key={item.label} className="text-[13px] leading-relaxed">
            <span className="font-medium text-foreground">{item.label}：</span>
            <span className="text-muted-foreground">{item.body}</span>
          </p>
        ))}
      </div>
      {footer ? <div className="mt-3">{footer}</div> : null}
    </section>
  );
}

/** Shared callout used at the top of every rules variant. */
function RuleCallout({
  icon: Icon,
  iconClassName,
  title,
  body,
  className,
}: {
  icon: LucideIcon;
  iconClassName: string;
  title: string;
  body: string;
  className: string;
}) {
  return (
    <div className={cn('rounded-xl px-4 py-3.5', className)}>
      <div className="flex items-start gap-3">
        <Icon className={cn('mt-0.5 size-4 shrink-0', iconClassName)} />
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-foreground">{title}</p>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{body}</p>
        </div>
      </div>
    </div>
  );
}

const PRIMARY_CALLOUT =
  'mt-4 border border-primary/25 bg-primary/[0.08] dark:border-primary/20 dark:bg-primary/[0.12]';
const DANGER_CALLOUT = 'mt-3 border border-destructive/25 bg-destructive/[0.06] dark:bg-destructive/[0.1]';

/** Upstream's `fe`: the rules panel, one variant per request type. */
function RulesPanel({ requestType, docsHref }: { requestType: UpRequestType; docsHref: string }) {
  const copy = useMediaRequestsCopy();
  const heading = {
    missing: copy.mr_rules_missing_heading,
    refresh: copy.mr_rules_refresh_heading,
    feedback: copy.mr_rules_feedback_heading,
  }[requestType];

  return (
    <div className="pg-slab mt-4 rounded-2xl p-5 sm:p-6">
      <div className="flex items-center gap-2.5">
        <span className="flex size-8 items-center justify-center rounded-lg border border-primary/25 bg-primary/[0.08] text-primary">
          <Info className="size-4" />
        </span>
        <h3 className="text-sm font-semibold text-foreground">{heading}</h3>
      </div>

      {requestType === 'missing' ? (
        <>
          <RuleCallout
            className={PRIMARY_CALLOUT}
            icon={ShieldAlert}
            iconClassName="text-primary"
            title={copy.mr_missing_callout_title}
            body={copy.mr_missing_callout_body}
          />
          <RuleCallout
            className={DANGER_CALLOUT}
            icon={ShieldAlert}
            iconClassName="text-destructive"
            title={copy.mr_missing_ban_title}
            body={copy.mr_missing_ban_body}
          />
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <RuleCard icon={Library} title={copy.mr_missing_library_title} body={copy.mr_missing_library_body} />
            <RuleCard icon={Flame} title={copy.mr_missing_time_title} body={copy.mr_missing_time_body} />
            <RuleCard icon={Captions} title={copy.mr_missing_subtitle_title} body={copy.mr_missing_subtitle_body} />
            <RuleCard icon={Database} title={copy.mr_missing_tmdb_title} body={copy.mr_missing_tmdb_body} />
          </div>
        </>
      ) : null}

      {requestType === 'refresh' ? (
        <>
          <RuleCallout
            className={PRIMARY_CALLOUT}
            icon={Tv}
            iconClassName="text-primary"
            title={copy.mr_refresh_check_title}
            body={copy.mr_refresh_check_body}
          />
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <RuleCard icon={ClipboardList} title={copy.mr_refresh_season_title} body={copy.mr_refresh_season_body} />
            <RuleCard icon={Clock} title={copy.mr_refresh_24h_title} body={copy.mr_refresh_24h_body} />
            <RuleCard icon={Library} title={copy.mr_refresh_duplicate_title} body={copy.mr_refresh_duplicate_body} />
            <RuleCard icon={Database} title={copy.mr_missing_tmdb_title} body={copy.mr_refresh_tmdb_body} />
          </div>
        </>
      ) : null}

      {requestType === 'feedback' ? (
        <>
          <RuleCallout
            className={PRIMARY_CALLOUT}
            icon={ClipboardList}
            iconClassName="text-primary"
            title={copy.mr_feedback_source_title}
            body={copy.mr_feedback_source_body}
          />
          <div className="mt-3 grid gap-2.5 lg:grid-cols-2">
            <RuleSection
              icon={Monitor}
              title={copy.mr_feedback_compat_title}
              items={[
                {
                  label: copy.mr_feedback_device_label,
                  body: copy.mr_feedback_device_body,
                },
                { label: copy.mr_feedback_buffering_label, body: copy.mr_feedback_buffering_body },
              ]}
            />
            <RuleSection
              icon={Captions}
              title={copy.mr_feedback_subtitle_title}
              items={[
                { label: copy.mr_feedback_new_subtitle_label, body: copy.mr_feedback_new_subtitle_body },
                { label: copy.mr_feedback_traditional_label, body: copy.mr_feedback_traditional_body },
                {
                  label: copy.mr_feedback_audio_label,
                  body: copy.mr_feedback_audio_body,
                },
              ]}
            />
            <RuleSection
              icon={Database}
              title={copy.mr_feedback_damage_title}
              items={[
                { label: copy.mr_feedback_symptom_label, body: copy.mr_feedback_symptom_body },
                {
                  label: copy.mr_feedback_required_label,
                  body: copy.mr_feedback_required_body,
                },
              ]}
            />
            <RuleSection
              icon={Sparkles}
              title={copy.mr_feedback_quality_title}
              items={[
                {
                  label: copy.mr_feedback_quality_source_label,
                  body: copy.mr_feedback_quality_source_body,
                },
                { label: copy.mr_feedback_quality_final_label, body: copy.mr_feedback_quality_final_body },
              ]}
              footer={
                <a
                  href={docsHref}
                  target={docsHref.startsWith('http') ? '_blank' : undefined}
                  rel={docsHref.startsWith('http') ? 'noopener noreferrer' : undefined}
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary underline-offset-4 hover:underline"
                >
                  {copy.mr_feedback_docs_link}
                  <ExternalLink className="size-3.5" />
                </a>
              }
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Upstream's `je`: three pulsing rows while a search is in flight. */
function ResultSkeleton() {
  return (
    <div className="mt-4 space-y-px overflow-hidden rounded-xl border border-border/60">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex h-24 items-center gap-3 px-4">
          <div className="h-16 w-11 animate-pulse rounded-md bg-muted" />
          <div className="flex-1 space-y-2">
            <div className="h-3.5 w-32 animate-pulse rounded bg-muted" />
            <div className="h-3 w-48 animate-pulse rounded bg-muted/60" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Upstream's `P`: dashed placeholder for failures and empty result sets. */
function ResultPlaceholder({ text }: { text: string }) {
  return (
    <div className="mt-4 flex min-h-36 items-center justify-center rounded-xl border border-dashed border-border px-4 text-center text-sm text-muted-foreground">
      {text}
    </div>
  );
}

/** Upstream's `ue`: search form + rules panel + results + submit dialog. */
function SearchPanel({
  requestType,
  docsHref,
  onOpenTopic,
}: {
  requestType: UpRequestType;
  docsHref: string;
  onOpenTopic: (id: string) => void;
}) {
  const copy = useMediaRequestsCopy();
  const { locale } = useLanguage();
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState<SearchResult | undefined>(undefined);
  const [searched, setSearched] = useState(false);
  const search = useUpMutation<{ keyword: string; request_type: UpRequestType; page: number; page_size: number }, SearchResult[]>({
    url: () => '/api/media-requests/search',
    body: (input) => input,
  });

  // Switching type clears the previous result set, exactly like upstream.
  useEffect(() => {
    search.reset();
    setSelected(undefined);
    setSearched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestType]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    const value = keyword.trim();
    if (!value) {
      toast.error(copy.mr_search_title_required);
      return;
    }
    setSearched(true);
    try {
      const payload = await search.mutateAsync({ keyword: value, request_type: requestType, page: 1, page_size: 12 });
      if (!payload.ok) toast.error(localizedApiError(payload.msg, locale, copy.mr_search_failed));
    } catch (error) {
      toast.error(localizedApiError(error, locale, copy.mr_search_failed));
    }
  }

  const results = search.data?.ok ? (search.data.data ?? []) : [];

  return (
    <section>
      <form onSubmit={onSubmit} className="flex items-stretch gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <UpInput
            aria-label={copy.mr_media_name_label}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            maxLength={100}
            placeholder={copy.mr_media_name_placeholder}
            className="h-11 rounded-xl border-border/70 bg-background pl-10 text-sm shadow-sm"
          />
        </div>
        <UpButton type="submit" disabled={search.isPending} className={cn(BTN_PRIMARY_SOFT, 'h-11 shrink-0 px-5')}>
          {search.isPending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          <span className="hidden sm:inline">{search.isPending ? copy.mr_searching : copy.mr_search}</span>
        </UpButton>
      </form>

      {searched ? null : <RulesPanel requestType={requestType} docsHref={docsHref} />}

      {search.isPending ? (
        <ResultSkeleton />
      ) : search.data && !search.data.ok ? (
        <ResultPlaceholder text={localizedApiError(search.data.msg, locale, copy.mr_search_failed)} />
      ) : results.length ? (
        <div className="mt-4 divide-y divide-border/50 overflow-hidden rounded-xl border border-border/70">
          {results.map((result) => (
            <ResultRow
              key={`${result.media_type}-${result.tmdb_id}`}
              result={result}
              requestType={requestType}
              onCreate={() => setSelected(result)}
              onOpen={() => result.topic_id && onOpenTopic(result.topic_id)}
            />
          ))}
        </div>
      ) : search.data?.ok ? (
        <ResultPlaceholder text={copy.mr_no_match} />
      ) : null}

      <SubmitDialog
        open={Boolean(selected)}
        onOpenChange={(open) => !open && setSelected(undefined)}
        result={selected}
        requestType={requestType}
        onCreated={onOpenTopic}
      />
    </section>
  );
}

/**
 * Upstream's `ye` submit page: type tabs drive the `?type=` param (missing is
 * the default and therefore omitted), the list below gates on subscription.
 */
export default function MediaRequestSubmit() {
  const copy = useMediaRequestsCopy();
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const subscription = useSubscription();
  const adminRole = useAdminRole();
  const { topicID, openTopic, closeTopic } = useTopicDrawer();
  const requestType = normalizeType(params.get('type'));
  const [docsHref, setDocsHref] = useState('/docs');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((response) => response.json())
      .then((config) => {
        if (controller.signal.aborted) return;
        setDocsHref(safeHref(config.site_docs_url || config.site_help_url) || '/docs');
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  function changeType(next: string) {
    const search = new URLSearchParams(params.toString());
    if (next === 'missing') search.delete('type');
    else search.set('type', next);
    const suffix = search.toString();
    router.replace(suffix ? `${pathname}?${suffix}` : pathname, { scroll: false });
  }

  if (subscription.isPending) return <UpSpinner />;

  return subscription.hasSubscription ? (
    <div className="flex flex-col gap-5 pb-12">
      <UpPageHeader title={copy.mr_page_submit_title} description={copy.mr_page_submit_desc} />
      <section className="min-w-0">
        <div className="no-scrollbar -mx-1 -my-2 mb-2 overflow-x-auto px-1 py-2">
          <UpSegmentedTabs
            ariaLabel={copy.mr_request_type_aria}
            size="sm"
            value={requestType}
            onChange={changeType}
            options={TYPE_OPTION_KEYS.map(({ value, labelKey }) => ({ value, label: copy[labelKey] }))}
          />
        </div>
        <SearchPanel requestType={requestType} docsHref={docsHref} onOpenTopic={openTopic} />
      </section>
      <MediaRequestTopicDrawer topicID={topicID} adminRole={adminRole} onClose={closeTopic} />
    </div>
  ) : (
    <div className="flex flex-col gap-5 pb-12">
      <UpPageHeader title={copy.mr_page_submit_title} description={copy.mr_page_submit_gate_desc} />
      <UpNoSubscriptionGate />
    </div>
  );
}
