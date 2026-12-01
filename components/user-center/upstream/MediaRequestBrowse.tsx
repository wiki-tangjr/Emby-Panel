'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ChevronRight, LoaderCircle, Search, X } from 'lucide-react';

import { cn } from '@/lib/cn';
import { useMediaRequestsCopy } from '@/context/useMediaRequestsCopy';
import {
  BTN_GHOST_SOFT,
  UpNoSubscriptionGate,
  UpPageHeader,
  UpPoster,
  UpSpinner,
  useSubscription,
  REQUEST_TYPE_META,
  STATUS_META,
  requestStatusLabel,
  requestTypeLabel,
  statusChipClass,
  useAdminRole,
  type UpRequestStatus,
  type UpRequestType,
} from '@/components/user-center/upstream/UpMediaPrimitives';
import type { MediaRequestsDictionary } from '@/locales/media-requests';
import UpSegmentedTabs from '@/components/user-center/upstream/UpSegmentedTabs';
import UpSelect from '@/components/user-center/upstream/UpSelect';
import UpPagination from '@/components/user-center/upstream/UpPagination';
import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import { useUpQuery } from '@/components/user-center/upstream/useUpQuery';
import { MediaRequestTopicDrawer } from '@/components/user-center/upstream/MediaRequestTopicDrawer';
import { useTopicDrawer } from '@/components/user-center/upstream/useTopicDrawer';
import type { MineItemPayload, PagedPayload, TopicPayload } from '@/lib/media-requests-types';

/** Sentinel UpSelect option that means "no filter" (upstream's `__all__`). */
const ALL = '__all__';

const STATUS_OPTIONS: Array<{ value: string; labelKey: keyof MediaRequestsDictionary; dot?: string }> = [
  { value: '', labelKey: 'mr_status_all' },
  { value: 'pending', labelKey: 'mr_status_pending', dot: 'bg-sky-500' },
  { value: 'processing', labelKey: 'mr_status_processing', dot: 'bg-amber-500' },
  { value: 'succeeded', labelKey: 'mr_status_succeeded', dot: 'bg-emerald-500' },
  { value: 'rejected', labelKey: 'mr_status_rejected', dot: 'bg-red-500' },
];

const TYPE_OPTIONS = [
  { value: ALL, labelKey: 'mr_type_all' },
  { value: 'missing', labelKey: 'mr_type_missing' },
  { value: 'refresh', labelKey: 'mr_type_refresh' },
  { value: 'feedback', labelKey: 'mr_type_feedback' },
] as const satisfies ReadonlyArray<{ value: string; labelKey: keyof MediaRequestsDictionary }>;

function translateOptions(
  copy: MediaRequestsDictionary,
  options: ReadonlyArray<{ value: string; labelKey: keyof MediaRequestsDictionary; dot?: string }>,
) {
  return options.map(({ labelKey, ...option }) => ({ ...option, label: copy[labelKey] }));
}

/** Upstream's `R`: the horizontally scrollable status tab strip. */
function StatusTabs({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const copy = useMediaRequestsCopy();

  return (
    <div className="no-scrollbar -mx-1 overflow-x-auto px-1">
      <UpSegmentedTabs
        ariaLabel={copy.mr_filter_status_aria}
        size="sm"
        value={value}
        onChange={onChange}
        options={translateOptions(copy, STATUS_OPTIONS)}
      />
    </div>
  );
}

/** Upstream's `z`: the request-type select. */
function TypeSelect({
  label,
  value,
  options,
  onChange,
  triggerClassName,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (next: string) => void;
  triggerClassName?: string;
}) {
  return (
    <UpSelect
      value={value || ALL}
      onValueChange={(next) => onChange(next === ALL ? '' : next)}
      options={options}
      placeholder={label}
      ariaLabel={label}
      triggerClassName={cn('h-10 min-w-0 bg-background/60 text-xs', triggerClassName)}
    />
  );
}

/** Upstream's `C`: list shell with the pending/failed/empty states. */
function ListShell({
  pending,
  fetching,
  failed,
  empty,
  dataKey,
  children,
}: {
  pending: boolean;
  fetching: boolean;
  failed: boolean;
  empty: boolean;
  dataKey: number;
  children: React.ReactNode;
}) {
  const copy = useMediaRequestsCopy();

  if (pending) {
    return (
      <div className="flex min-h-52 items-center justify-center rounded-xl border border-border/60">
        <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (failed) {
    return (
      <div className="flex min-h-52 items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted-foreground">
        {copy.mr_load_failed_retry}
      </div>
    );
  }
  if (empty) {
    return (
      <div className="flex min-h-52 items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted-foreground">
        {copy.mr_empty_requests}
      </div>
    );
  }
  return (
    <div
      key={dataKey}
      className={cn(
        'divide-y divide-border/50 overflow-hidden rounded-xl border border-border/70 transition-opacity duration-200',
        'animate-in fade-in-0 slide-in-from-bottom-1 duration-300',
        fetching && 'pointer-events-none opacity-60',
      )}
    >
      {children}
    </div>
  );
}

/** Upstream's `te`: one plaza row (a media topic and its request counts). */
function TopicRow({ topic, onOpen }: { topic: TopicPayload; onOpen: () => void }) {
  const copy = useMediaRequestsCopy();

  return (
    <article
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && onOpen()}
      className="group grid cursor-pointer grid-cols-[48px_minmax(0,1fr)_auto] items-center gap-3 px-3 py-3 outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 sm:grid-cols-[52px_minmax(0,1fr)_auto] sm:px-4"
    >
      <UpPoster path={topic.media.poster_path} title={topic.media.title} className="h-[68px] w-12 sm:h-[72px] sm:w-[48px]" />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="truncate text-sm font-semibold">{topic.media.title}</h3>
          {topic.media.exists_in_library ? (
            <span className="rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-400">{copy.mr_in_library}</span>
          ) : null}
          {topic.open_item_count ? (
            <span className="rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-700 dark:text-sky-400">
              {copy.mr_open_items.replace('{count}', String(topic.open_item_count))}
            </span>
          ) : null}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{copy.mr_count_missing.replace('{count}', String(topic.missing_count))}</span>
          <span>{copy.mr_count_refresh.replace('{count}', String(topic.refresh_count))}</span>
          <span>{copy.mr_count_feedback.replace('{count}', String(topic.feedback_count))}</span>
          <span>{copy.mr_record_count.replace('{count}', String(topic.total_item_count))}</span>
        </div>
      </div>
      <UpButton
        size="sm"
        variant="ghost"
        className={BTN_GHOST_SOFT}
        onClick={(event) => {
          event.stopPropagation();
          onOpen();
        }}
      >
        {copy.mr_view}
        <ChevronRight className="h-4 w-4" />
      </UpButton>
    </article>
  );
}

/** Upstream's `ae`: one "个人请求" row (a single request item). */
function MineRow({ item, onOpen }: { item: MineItemPayload; onOpen: () => void }) {
  const copy = useMediaRequestsCopy();
  const requestType = item.request_type as UpRequestType;
  const status = item.status as UpRequestStatus;

  return (
    <article
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => (event.key === 'Enter' || event.key === ' ') && onOpen()}
      className="group grid cursor-pointer grid-cols-[48px_minmax(0,1fr)_auto] items-center gap-3 px-3 py-3 outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 sm:grid-cols-[52px_minmax(0,1fr)_auto] sm:px-4"
    >
      <UpPoster
        path={item.media?.poster_path}
        title={item.media?.title ?? copy.mr_media}
        className="h-[68px] w-12 sm:h-[72px] sm:w-[48px]"
      />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="truncate text-sm font-semibold">{item.media?.title}</h3>
          <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
            {REQUEST_TYPE_META[requestType] ? requestTypeLabel(copy, requestType) : item.request_type}
          </span>
          <span className={cn('rounded-md px-1.5 py-0.5 text-[10px]', statusChipClass(item.status as UpRequestStatus))}>
            {STATUS_META[status] ? requestStatusLabel(copy, status) : item.status}
          </span>
        </div>
        <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">{item.content}</p>
      </div>
      <ChevronRight className="h-4 w-4 text-muted-foreground" />
    </article>
  );
}

/** Upstream's `ee`: the public plaza with keyword + type + status filters. */
function PlazaList({ onOpenTopic }: { onOpenTopic: (id: string) => void }) {
  const copy = useMediaRequestsCopy();
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const [keyword, setKeyword] = useState(() => params.get('q') ?? '');

  const page = Math.max(1, Number(params.get('page')) || 1);
  const query = params.get('q') ?? '';
  const type = params.get('type') ?? '';
  const status = params.get('status') ?? '';

  // Keep the visible input in sync when the URL changes elsewhere (clear, back).
  useEffect(() => {
    setKeyword(params.get('q') ?? '');
  }, [params]);

  const body = useMemo(
    () => ({
      page,
      page_size: 20,
      keyword: query || undefined,
      request_type: type || undefined,
      status: status || undefined,
      sort_direction: 'desc',
    }),
    [page, query, type, status],
  );

  const list = useUpQuery<PagedPayload<TopicPayload>>({ url: '/api/media-requests/topics/list', body });
  const data = list.data?.ok ? list.data.data : undefined;
  const filtered = Boolean(query || type || status);

  /** Write a single filter into the URL and reset paging, like upstream does. */
  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete('page');
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }

  function clearAll() {
    setKeyword('');
    router.replace(pathname, { scroll: false });
  }

  return (
    <section>
      <div className="mb-4 space-y-3">
        <form
          className="relative min-w-0"
          onSubmit={(event) => {
            event.preventDefault();
            setParam('q', keyword.trim());
          }}
        >
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <UpInput
            aria-label={copy.mr_search_topics_aria}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={copy.mr_search_topics_placeholder}
            className="h-10 rounded-lg pl-9 pr-20"
          />
          <UpButton
            type="submit"
            size="sm"
            variant="ghost"
            className={cn(BTN_GHOST_SOFT, 'absolute right-1.5 top-1/2 -translate-y-1/2 active:-translate-y-1/2')}
          >
            {copy.mr_search}
          </UpButton>
        </form>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <StatusTabs value={status} onChange={(next) => setParam('status', next)} />
          <div className="flex items-center gap-2 sm:ml-auto">
            <TypeSelect
              label={copy.mr_type_all}
              value={type}
              onChange={(next) => setParam('type', next)}
              triggerClassName="w-full sm:w-32"
              options={translateOptions(copy, TYPE_OPTIONS)}
            />
            {filtered ? (
              <UpButton type="button" size="sm" variant="ghost" onClick={clearAll} className={cn(BTN_GHOST_SOFT, 'shrink-0')}>
                <X className="h-3.5 w-3.5" />
                {copy.mr_clear}
              </UpButton>
            ) : null}
          </div>
        </div>
      </div>

      <ListShell
        pending={list.isPending}
        fetching={list.isFetching && !list.isPending}
        failed={list.isError || Boolean(list.data && !list.data.ok)}
        empty={!data?.list.length}
        dataKey={list.dataUpdatedAt}
      >
        {data?.list.map((topic) => <TopicRow key={topic.id} topic={topic} onOpen={() => onOpenTopic(topic.id)} />)}
      </ListShell>

      {data && data.total > 0 ? (
        <UpPagination
          className="mt-4"
          page={data.page}
          pageSize={data.page_size}
          total={data.total}
          tone="soft"
          onPageChange={(next) => {
            const params2 = new URLSearchParams(params.toString());
            if (next > 1) params2.set('page', String(next));
            else params2.delete('page');
            const suffix = params2.toString();
            router.replace(suffix ? `${pathname}?${suffix}` : pathname, { scroll: false });
          }}
        />
      ) : null}
    </section>
  );
}

/** Upstream's `se`: the viewer's own requests, no keyword search. */
function MineList({ onOpenTopic }: { onOpenTopic: (id: string) => void }) {
  const copy = useMediaRequestsCopy();
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();

  const page = Math.max(1, Number(params.get('page')) || 1);
  const type = params.get('type') ?? '';
  const status = params.get('status') ?? '';

  const body = useMemo(
    () => ({
      page,
      page_size: 20,
      request_type: type || undefined,
      status: status || undefined,
      sort_direction: 'desc',
    }),
    [page, type, status],
  );

  const list = useUpQuery<PagedPayload<MineItemPayload>>({ url: '/api/media-requests/mine/list', body });
  const data = list.data?.ok ? list.data.data : undefined;
  const filtered = Boolean(type || status);

  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete('page');
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }

  return (
    <section>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <StatusTabs value={status} onChange={(next) => setParam('status', next)} />
        <div className="flex items-center gap-2 sm:ml-auto">
          <TypeSelect
            label={copy.mr_type_all}
            value={type}
            onChange={(next) => setParam('type', next)}
            triggerClassName="w-full sm:w-32"
            options={translateOptions(copy, TYPE_OPTIONS)}
          />
          {filtered ? (
            <UpButton
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => router.replace(pathname, { scroll: false })}
              className={cn(BTN_GHOST_SOFT, 'shrink-0')}
            >
              <X className="h-3.5 w-3.5" />
              {copy.mr_clear}
            </UpButton>
          ) : null}
        </div>
      </div>

      <ListShell
        pending={list.isPending}
        fetching={list.isFetching && !list.isPending}
        failed={list.isError || Boolean(list.data && !list.data.ok)}
        empty={!data?.list.length}
        dataKey={list.dataUpdatedAt}
      >
        {data?.list.map((item) => <MineRow key={item.id} item={item} onOpen={() => onOpenTopic(item.topic_id)} />)}
      </ListShell>

      {data && data.total > 0 ? (
        <UpPagination
          className="mt-4"
          page={data.page}
          pageSize={data.page_size}
          total={data.total}
          tone="soft"
          onPageChange={(next) => {
            const params2 = new URLSearchParams(params.toString());
            if (next > 1) params2.set('page', String(next));
            else params2.delete('page');
            const suffix = params2.toString();
            router.replace(suffix ? `${pathname}?${suffix}` : pathname, { scroll: false });
          }}
        />
      ) : null}
    </section>
  );
}

/**
 * Upstream's `ye` browse page: header + gated list + the shared topic drawer.
 * `scope="mine"` renders the personal list, `scope="all"` the public plaza.
 */
export default function MediaRequestBrowse({ scope }: { scope: 'all' | 'mine' }) {
  const copy = useMediaRequestsCopy();
  const subscription = useSubscription();
  const adminRole = useAdminRole();
  const { topicID, openTopic, closeTopic } = useTopicDrawer();
  const mine = scope === 'mine';

  if (subscription.isPending) return <UpSpinner />;

  return (
    <div className="flex flex-col gap-5 pb-12">
      <UpPageHeader
        title={mine ? copy.mr_page_mine_title : copy.mr_page_plaza_title}
        description={
          mine
            ? copy.mr_page_mine_desc
            : copy.mr_page_plaza_desc
        }
      />
      {subscription.hasSubscription ? (
        mine ? <MineList onOpenTopic={openTopic} /> : <PlazaList onOpenTopic={openTopic} />
      ) : (
        <UpNoSubscriptionGate />
      )}
      <MediaRequestTopicDrawer topicID={topicID} adminRole={adminRole} onClose={closeTopic} />
    </div>
  );
}
