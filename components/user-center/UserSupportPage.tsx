'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  CheckCheck,
  ExternalLink,
  Headphones,
  Inbox,
  Loader2,
  MessageSquarePlus,
  RefreshCcw,
  RotateCcw,
  Send,
  XCircle,
} from 'lucide-react';

import { cn } from '@/lib/cn';
import { extractApiMessage } from '@/lib/localized-api-error';
import { externalLinkProps, safeHref } from '@/lib/safe-link';
import {
  asTicketEnvelope,
  formatTicketDateTime,
  formatTicketTime,
  ticketStatusBadge,
  ticketStatusDot,
  TICKET_CONTENT_MAX,
  TICKET_CONTENT_MIN,
  TICKET_TITLE_MAX,
  TICKET_TITLE_MIN,
  type TicketDetailPayload,
  type TicketListEnvelope,
  type TicketMessagePayload,
  type TicketSummaryPayload,
} from '@/lib/ticket-types';
import { useLanguage } from '@/context/LanguageContext';
import { useSupportCopy } from '@/context/useSupportCopy';
import { localeDateTag } from '@/lib/locale-date';
import { supportDictionary, type SupportDictionary } from '@/locales/support';
import { LoadFailureNotice, PanelLoadFailure, settleLoads } from './LoadFailure';
import UpPagination from './upstream/UpPagination';
import UpSegmentedTabs from './upstream/UpSegmentedTabs';
import {
  UpDialogDescription,
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from './upstream/UpDialogShell';
import { UpButton, UpNotice } from './upstream/UpUi';
import { BTN_OUTLINE_SOFT, BTN_PRIMARY_SOFT } from './upstream/UpMediaPrimitives';

/** 状态筛选。`all` 不下发 status 参数，未知值后端也按全量处理。 */
const STATUS_FILTERS = [
  { value: 'all' },
  { value: 'open', dot: 'bg-amber-500' },
  { value: 'replied', dot: 'bg-sky-500' },
  { value: 'closed', dot: 'bg-foreground/30' },
];

const PAGE_SIZE = 8;

function interpolate(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  ));
}

function statusLabel(status: string, t: SupportDictionary): string {
  if (status === 'open') return t.sp_filter_open;
  if (status === 'replied') return t.sp_filter_replied;
  if (status === 'closed') return t.sp_filter_closed;
  return status;
}

/**
 * Map the ticket API's stable Chinese errors to the active locale. Unknown
 * Chinese is only safe to surface in the simplified-Chinese UI; everywhere else
 * it would leak an untranslated implementation detail.
 */
function supportErrorMessage(error: unknown, t: SupportDictionary, fallback: string): string {
  const message = extractApiMessage(error);
  if (!message) return fallback;

  if (message.toLowerCase() === 'unauthorized') return t.sp_error_unauthorized;
  if (message.includes('Failed to fetch tickets')) return t.sp_error_load_failed;
  if (message.includes('Failed to create ticket')) return t.sp_error_submit_failed;
  if (message.includes('请求体格式错误')) return t.sp_error_bad_request;
  if (message.includes('标题长度需要在')) return t.sp_error_title_length;
  if (message.includes('内容长度需要在')) return t.sp_error_content_length;
  if (message.includes('工单不存在')) return t.sp_error_not_found;
  if (message.includes('工单加载失败')) return t.sp_error_detail_load_failed;
  if (message.includes('工单已关闭')) return t.sp_error_closed;
  if (message.includes('发言太快')) return t.sp_error_throttled;
  if (message.includes('对话已达') && message.includes('上限')) return t.sp_error_thread_full;
  if (message.includes('发言失败')) return t.sp_error_send_failed;
  if (message.includes('不支持的目标状态')) return t.sp_error_bad_status;
  if (message.includes('工单已处于该状态')) return t.sp_error_same_status;
  if (message.includes('状态更新失败')) return t.sp_error_status_failed;
  if (message.includes('无效参数')) return t.sp_error_invalid_request;

  return t === supportDictionary.zh ? message : fallback;
}

function StatusBadge({
  status,
  label,
  className,
}: {
  status: string;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium',
        ticketStatusBadge(status),
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', ticketStatusDot(status))} />
      {label}
    </span>
  );
}

/**
 * 时间线气泡。用户自己的发言靠右并用主色描边，客服的靠左落在卡片面上——
 * 颜色全部走语义 token，明暗两主题都由 `--primary` / `--muted` 跟着切。
 */
function MessageBubble({
  message,
  authorLabel,
  localeTag,
}: {
  message: TicketMessagePayload;
  authorLabel: string;
  localeTag: string;
}) {
  const mine = message.authorRole === 'user';
  return (
    <li className={cn('flex flex-col gap-1.5', mine ? 'items-end' : 'items-start')}>
      <div className={cn('flex items-center gap-2 text-xs text-muted-foreground', mine && 'flex-row-reverse')}>
        <span className='font-medium text-foreground/80'>{authorLabel}</span>
        <time dateTime={message.createdAt} title={formatTicketDateTime(message.createdAt, localeTag)}>
          {formatTicketTime(message.createdAt, localeTag)}
        </time>
      </div>
      <div
        className={cn(
          'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl border px-3.5 py-2.5 text-sm leading-6',
          mine
            ? 'rounded-br-md border-primary/25 bg-primary/10 text-foreground'
            : 'rounded-bl-md border-border/70 bg-muted/40 text-foreground/90',
        )}
      >
        {message.content}
      </div>
    </li>
  );
}

export default function UserSupportPage() {
  const t = useSupportCopy();
  const { locale } = useLanguage();
  const dateTag = localeDateTag(locale);
  const [envelope, setEnvelope] = useState<TicketListEnvelope<TicketSummaryPayload>>(() =>
    asTicketEnvelope<TicketSummaryPayload>(null),
  );
  const [config, setConfig] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<TicketDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  const [followUp, setFollowUp] = useState('');
  const [sending, setSending] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  const statusFilters = STATUS_FILTERS.map((filter) => ({
    ...filter,
    label: filter.value === 'all'
      ? t.sp_filter_all
      : statusLabel(filter.value, t),
  }));

  /**
   * 列表加载失败绝不能渲染成「暂无工单」：成员会把 500 读成「客服没有找我」，
   * 然后干等一条其实已经到达的回复。`settleLoads` 逐源报告失败，面板再据此
   * 在「失败占位」与「真空态」之间二选一。
   */
  const loadData = useCallback(async () => {
    const failedSources = await settleLoads({
      tickets: async () => {
        const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
        if (statusFilter !== 'all') params.set('status', statusFilter);
        const res = await axios.get(`/api/support/tickets?${params.toString()}`);
        setEnvelope(asTicketEnvelope<TicketSummaryPayload>(res.data));
      },
      config: async () => {
        const res = await axios.get('/api/public/config');
        setConfig(res.data || {});
      },
    });
    setFailed(failedSources);
    return failedSources;
  }, [page, statusFilter]);

  useEffect(() => {
    loadData().finally(() => setLoading(false));
  }, [loadData]);

  async function retryFailed() {
    setRetrying(true);
    try {
      await loadData();
    } finally {
      setRetrying(false);
    }
  }

  /** 读详情会在服务端清掉自己那侧的未读，本地同步，红点才不会留着不走。 */
  function applyReadLocally(id: number) {
    setEnvelope((prev) => ({
      ...prev,
      list: prev.list.map((row) => (row.id === id ? { ...row, unread: false } : row)),
      stats: {
        ...prev.stats,
        unread: Math.max(0, prev.stats.unread - (prev.list.find((row) => row.id === id)?.unread ? 1 : 0)),
      },
    }));
  }

  const loadDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    setDetailFailed(false);
    try {
      const res = await axios.get(`/api/support/tickets/${id}`);
      setDetail(res.data as TicketDetailPayload);
      applyReadLocally(id);
    } catch {
      // 详情打不开就说打不开，不能画一条空时间线让成员以为对话被删了。
      setDetail(null);
      setDetailFailed(true);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  function openTicket(id: number) {
    setOpenId(id);
    setFollowUp('');
    void loadDetail(id);
  }

  function closeTicketDialog() {
    setOpenId(null);
    setDetail(null);
    setDetailFailed(false);
    setFollowUp('');
  }

  async function submitTicket(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    try {
      await axios.post('/api/support/tickets', { title, content });
      setTitle('');
      setContent('');
      setPage(1);
      setStatusFilter('all');
      toast.success(t.sp_toast_submitted);
      await loadData();
    } catch (error) {
      toast.error(supportErrorMessage(error, t, t.sp_toast_submit_failed));
    } finally {
      setSubmitting(false);
    }
  }

  async function sendFollowUp() {
    if (openId === null) return;
    setSending(true);
    try {
      const res = await axios.post(`/api/support/tickets/${openId}`, { content: followUp });
      setDetail(res.data as TicketDetailPayload);
      setFollowUp('');
      toast.success(t.sp_toast_follow_up_sent);
      await loadData();
    } catch (error) {
      // 429（发言太快）与 409（已关单）要映射成当前语言的明确原因，
      // 否则「发送失败」会让人一直重试一个永远不会成功的请求。
      toast.error(supportErrorMessage(error, t, t.sp_toast_follow_up_failed));
    } finally {
      setSending(false);
    }
  }

  async function changeStatus(next: 'closed' | 'open') {
    if (openId === null) return;
    setStatusBusy(true);
    try {
      await axios.put(`/api/support/tickets/${openId}`, { status: next });
      toast.success(next === 'closed' ? t.sp_toast_closed : t.sp_toast_reopened);
      await Promise.all([loadDetail(openId), loadData()]);
    } catch (error) {
      toast.error(supportErrorMessage(error, t, t.sp_toast_status_failed));
    } finally {
      setStatusBusy(false);
    }
  }

  if (loading) {
    return (
      <div className='flex min-h-[50vh] items-center justify-center'>
        <Loader2 className='h-8 w-8 animate-spin text-primary/60' />
      </div>
    );
  }

  // 同 UserTutorialPage 的 docsUrl：管理员可配的 URL 一律过 safeHref 再进 href。
  const supportUrl = config.social_telegram_enabled === 'true'
    ? safeHref(config.tg_support_url || config.social_telegram || config.tg_group_url)
    : null;
  const tickets = envelope.list;
  const listFailed = failed.includes('tickets');
  const closedTicket = detail?.status === 'closed';
  const followUpTooShort = followUp.trim().length < TICKET_CONTENT_MIN;

  return (
    <div className='flex min-h-[50vh] flex-col gap-6 pb-10'>
      <div className='flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between'>
        <header className='max-w-2xl'>
          <h1 className='font-display text-2xl font-bold tracking-tight text-foreground sm:text-3xl'>{t.sp_title}</h1>
          <p className='mt-1.5 text-sm leading-6 text-muted-foreground'>
            {t.sp_desc}
          </p>
        </header>
        <UpButton
          variant='outline'
          className={BTN_OUTLINE_SOFT}
          onClick={() => void retryFailed()}
          disabled={retrying}
        >
          <RefreshCcw className={cn('h-4 w-4', retrying && 'animate-spin')} />
          {t.sp_refresh}
        </UpButton>
      </div>

      {failed.length > 0 && (
        <LoadFailureNotice
          labels={failed.map((source) => (source === 'tickets' ? t.sp_load_tickets : t.sp_load_config))}
          onRetry={retryFailed}
          busy={retrying}
        />
      )}

      <div className='grid min-w-0 gap-5 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]'>
        <form
          onSubmit={submitTicket}
          className='pg-slab flex min-w-0 flex-col overflow-hidden rounded-xl sm:rounded-2xl'
        >
          <div className='flex items-start gap-3.5 border-b border-border/60 px-4 py-4 sm:px-6 sm:py-5'>
            <div className='flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/8 text-primary'>
              <MessageSquarePlus className='h-5 w-5' />
            </div>
            <div className='min-w-0'>
              <h2 className='font-display text-[17px] font-semibold tracking-[-0.02em] text-foreground'>{t.sp_create_title}</h2>
              <p className='mt-1 text-sm leading-5 text-muted-foreground'>
                {t.sp_create_desc}
              </p>
            </div>
          </div>

          <div className='flex min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6'>
            <label className='grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground'>
              <span>{t.sp_ticket_title}</span>
              <input
                data-slot="input"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={TICKET_TITLE_MAX}
                placeholder={t.sp_ticket_title_placeholder}
                required
              />
            </label>
            <label className='grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground'>
              <span className='flex items-center justify-between gap-2'>
                {t.sp_ticket_content}
                <span className='text-[11px] tabular-nums text-muted-foreground/80'>
                  {content.trim().length}/{TICKET_CONTENT_MAX}
                </span>
              </span>
              <textarea
                rows={7}
                value={content}
                onChange={(event) => setContent(event.target.value)}
                maxLength={TICKET_CONTENT_MAX}
                required
                placeholder={t.sp_ticket_content_placeholder}
                className='w-full resize-none rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-6 text-foreground outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/20'
              />
            </label>
            <p className='text-xs leading-5 text-muted-foreground'>
              {interpolate(t.sp_limits, {
                titleMin: TICKET_TITLE_MIN,
                titleMax: TICKET_TITLE_MAX,
                contentMin: TICKET_CONTENT_MIN,
              })}
            </p>
            <div className='mt-auto flex flex-col gap-2'>
              <UpButton type='submit' disabled={submitting} className={BTN_PRIMARY_SOFT}>
                {submitting ? <Loader2 className='h-4 w-4 animate-spin' /> : <Send className='h-4 w-4' />}
                {t.sp_submit}
              </UpButton>
              {supportUrl && (
                <a
                  href={supportUrl}
                  {...externalLinkProps(supportUrl)}
                  className={cn('up-btn w-full', BTN_OUTLINE_SOFT)}
                >
                  <ExternalLink className='h-4 w-4' />
                  {t.sp_contact}
                </a>
              )}
            </div>
          </div>
        </form>

        <section className='pg-slab flex min-w-0 flex-col overflow-hidden rounded-xl sm:rounded-2xl'>
          <div className='flex flex-col gap-4 border-b border-border/60 px-4 py-4 sm:px-6 sm:py-5'>
            <div className='flex items-start gap-3.5'>
              <div className='flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/8 text-primary'>
                <Headphones className='h-5 w-5' />
              </div>
              <div className='min-w-0'>
                <h2 className='font-display text-[17px] font-semibold tracking-[-0.02em] text-foreground'>
                  {t.sp_my_tickets}
                </h2>
                <p className='mt-1 text-sm leading-5 text-muted-foreground'>
                  {interpolate(t.sp_ticket_summary, {
                    total: envelope.stats.total,
                    unread: envelope.stats.unread,
                  })}
                </p>
              </div>
            </div>
            <div className='no-scrollbar -mx-1 overflow-x-auto px-1'>
              <UpSegmentedTabs
                ariaLabel={t.sp_filter_aria}
                size="sm"
                value={statusFilter}
                onChange={(next) => {
                  setStatusFilter(next);
                  setPage(1);
                }}
                options={statusFilters}
              />
            </div>
          </div>

          <div className='min-w-0 flex-1 p-4 sm:p-6'>
            {listFailed ? (
              <PanelLoadFailure onRetry={retryFailed} busy={retrying} />
            ) : tickets.length === 0 ? (
              <div className='flex min-h-52 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 px-4 text-center'>
                <span className='flex size-11 items-center justify-center rounded-xl bg-muted/50 text-muted-foreground'>
                  <Inbox className='h-5 w-5' />
                </span>
                <p className='text-sm text-muted-foreground'>
                  {statusFilter === 'all' ? t.sp_empty_all : t.sp_empty_filtered}
                </p>
              </div>
            ) : (
              <ul className='flex min-w-0 flex-col gap-3'>
                {tickets.map((ticket) => (
                  <li key={ticket.id} className='min-w-0'>
                    <button
                      type='button'
                      onClick={() => openTicket(ticket.id)}
                      className='group flex w-full min-w-0 flex-col gap-2.5 rounded-2xl border border-border/60 bg-card/45 p-4 text-left transition-colors duration-200 hover:border-primary/30 hover:bg-foreground/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                    >
                      <span className='flex min-w-0 items-start justify-between gap-3'>
                        <span className='flex min-w-0 items-center gap-2'>
                          {ticket.unread && (
                            <span
                              aria-hidden="true"
                              className='size-2 shrink-0 rounded-full bg-primary'
                              title={t.sp_unread_aria}
                            />
                          )}
                          <span className='truncate font-semibold tracking-tight text-foreground'>
                            {ticket.title}
                          </span>
                          {ticket.unread && <span className='sr-only'>{t.sp_unread_aria}</span>}
                        </span>
                        <StatusBadge status={ticket.status} label={statusLabel(ticket.status, t)} />
                      </span>

                      {ticket.lastMessage && (
                        <span className='flex min-w-0 items-start gap-2 text-sm leading-6 text-muted-foreground'>
                          <span className='shrink-0 text-xs font-medium text-foreground/70'>
                            {ticket.lastMessage.authorRole === 'admin' ? t.sp_author_admin : t.sp_author_me}
                          </span>
                          <span className='min-w-0 break-words'>{ticket.lastMessage.content}</span>
                        </span>
                      )}

                      <span className='flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground/85'>
                        <span className='tabular-nums'>#{ticket.id}</span>
                        <span className='tabular-nums'>
                          {interpolate(t.sp_message_count, { count: ticket.messageCount })}
                        </span>
                        <time dateTime={ticket.lastMessageAt} title={formatTicketDateTime(ticket.lastMessageAt, dateTag)}>
                          {interpolate(t.sp_recent, { time: formatTicketTime(ticket.lastMessageAt, dateTag) })}
                        </time>
                        <span className='ml-auto shrink-0 font-medium text-primary opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100'>
                          {t.sp_view_thread}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {!listFailed && envelope.total > 0 && (
            <div className='border-t border-border/60 px-4 py-3 sm:px-6'>
              <UpPagination
                page={envelope.page}
                pageSize={envelope.pageSize}
                total={envelope.total}
                onPageChange={setPage}
              />
            </div>
          )}
        </section>
      </div>

      <UpDialogShell
        open={openId !== null}
        onOpenChange={(next) => {
          if (!next) closeTicketDialog();
        }}
        closeLabel={t.sp_close_dialog}
        className='max-h-[calc(100dvh-2rem)] gap-0 overflow-hidden rounded-2xl border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-xl sm:max-w-2xl'
      >
        <UpDialogHeader className='border-b border-border/60 p-5 pr-12'>
          <UpDialogTitle className='truncate text-base'>{detail?.title ?? t.sp_detail_title}</UpDialogTitle>
          <UpDialogDescription className='flex flex-wrap items-center gap-x-3 gap-y-1.5'>
            {detail && (
              <>
                <StatusBadge status={detail.status} label={statusLabel(detail.status, t)} />
                <span className='tabular-nums'>#{detail.id}</span>
                <span className='tabular-nums'>
                  {interpolate(t.sp_message_count, { count: detail.messages.length })}
                </span>
                <time dateTime={detail.createdAt} title={formatTicketDateTime(detail.createdAt, dateTag)}>
                  {interpolate(t.sp_created_at, { time: formatTicketDateTime(detail.createdAt, dateTag) })}
                </time>
              </>
            )}
          </UpDialogDescription>
        </UpDialogHeader>

        <div className='max-h-[46vh] min-h-40 overflow-y-auto p-5'>
          {detailLoading ? (
            <div className='flex min-h-40 items-center justify-center'>
              <Loader2 className='h-5 w-5 animate-spin text-muted-foreground' />
            </div>
          ) : detailFailed ? (
            <PanelLoadFailure
              compact
              busy={false}
              onRetry={() => {
                if (openId !== null) void loadDetail(openId);
              }}
            />
          ) : detail ? (
            <ol className='flex flex-col gap-4'>
              {detail.messages.map((message, index) => (
                <MessageBubble
                  key={message.synthetic ? `synthetic-${index}` : message.id}
                  message={message}
                  authorLabel={message.authorRole === 'admin' ? t.sp_author_admin : t.sp_author_me}
                  localeTag={dateTag}
                />
              ))}
            </ol>
          ) : null}
        </div>

        {detail && !closedTicket && (
          <div className='border-t border-border/60 p-5'>
            <label className='grid gap-1.5 text-xs font-medium text-muted-foreground'>
              <span className='flex items-center justify-between gap-2'>
                {t.sp_follow_up}
                <span className='text-[11px] tabular-nums text-muted-foreground/80'>
                  {followUp.trim().length}/{TICKET_CONTENT_MAX}
                </span>
              </span>
              <textarea
                rows={3}
                value={followUp}
                onChange={(event) => setFollowUp(event.target.value)}
                maxLength={TICKET_CONTENT_MAX}
                disabled={sending}
                placeholder={t.sp_follow_up_placeholder}
                className='w-full resize-none rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-6 text-foreground outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/20 disabled:opacity-60'
              />
            </label>
          </div>
        )}

        {detail && closedTicket && (
          <div className='border-t border-border/60 p-5'>
            <UpNotice tone="info">
              {t.sp_closed_notice}
            </UpNotice>
          </div>
        )}

        <UpDialogFooter className='border-t border-border/60 bg-muted/20 p-4 sm:p-5'>
          {detail && (
            <UpButton
              variant='outline'
              className={cn(BTN_OUTLINE_SOFT, closedTicket ? 'text-foreground' : 'text-destructive hover:text-destructive')}
              disabled={statusBusy || detailLoading}
              onClick={() => void changeStatus(closedTicket ? 'open' : 'closed')}
            >
              {statusBusy ? (
                <Loader2 className='h-4 w-4 animate-spin' />
              ) : closedTicket ? (
                <RotateCcw className='h-4 w-4' />
              ) : (
                <XCircle className='h-4 w-4' />
              )}
              {closedTicket ? t.sp_reopen : t.sp_close}
            </UpButton>
          )}
          <UpButton variant='outline' className={BTN_OUTLINE_SOFT} onClick={closeTicketDialog}>
            {t.sp_back_to_list}
          </UpButton>
          {detail && !closedTicket && (
            <UpButton
              className={BTN_PRIMARY_SOFT}
              disabled={sending || followUpTooShort}
              onClick={() => void sendFollowUp()}
            >
              {sending ? <Loader2 className='h-4 w-4 animate-spin' /> : <CheckCheck className='h-4 w-4' />}
              {t.sp_send_follow_up}
            </UpButton>
          )}
        </UpDialogFooter>
      </UpDialogShell>
    </div>
  );
}
