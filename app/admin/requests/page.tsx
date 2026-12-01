'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import clsx from 'clsx';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BarChart3,
  CheckCircle2,
  Clock,
  Headphones,
  Inbox,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  X,
  XCircle,
} from 'lucide-react';

import Button from '@/components/ui/Button';
import Pagination from '@/components/ui/Pagination';
import Select from '@/components/ui/Select';
import {
  asTicketEnvelope,
  formatTicketDateTime,
  formatTicketTime,
  TICKET_CONTENT_MAX,
  TICKET_CONTENT_MIN,
  type TicketDetailPayload,
  type TicketListEnvelope,
  type TicketMessagePayload,
  type TicketStats,
  type TicketSummaryPayload,
} from '@/lib/ticket-types';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';

/**
 * 后台客服工单：线程化的工单列表 + 对话弹窗。
 *
 * 与用户端 `/user/help/support` 共用 `lib/ticket-types.ts` 的状态口径，两边对同
 * 一个 `status` 说同一种话；但配色走后台惯例（成对 `dark:` 类），因为后台亮色
 * 主题是由 `.light .admin-shell` 覆盖表驱动的，语义 token 在这里不适用。
 */

const EMPTY_STATS: TicketStats = { total: 0, open: 0, replied: 0, closed: 0, unread: 0 };

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'open', label: '处理中' },
  { value: 'replied', label: '已回复' },
  { value: 'closed', label: '已关闭' },
];

const STATUS_STYLES: Record<string, string> = {
  open: 'border-yellow-200 bg-yellow-50 text-yellow-700 dark:border-yellow-400/20 dark:bg-yellow-400/10 dark:text-yellow-300',
  replied: 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-400/20 dark:bg-sky-400/10 dark:text-sky-300',
  closed: 'border-gray-200 bg-gray-100 text-gray-500 dark:border-gray-600 dark:bg-gray-700/40 dark:text-gray-400',
};

const FALLBACK_STATUS_STYLE = 'border-gray-200 bg-gray-100 text-gray-500 dark:border-gray-600 dark:bg-gray-700/40 dark:text-gray-400';

const inputClass =
  'w-full rounded-xl border border-gray-200 bg-gray-50 py-2.5 pl-9 pr-8 text-sm text-gray-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-700 dark:bg-gray-900 dark:text-white';

/** 后端 `{ error }` 里的人话，拿不到就退回通用文案。 */
function errorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError<{ error?: string }>(error)) {
    return error.response?.data?.error || fallback;
  }
  return fallback;
}

function StatusBadge({ status, label }: { status: string; label?: string }) {
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium',
        STATUS_STYLES[status] ?? FALLBACK_STATUS_STYLE,
      )}
    >
      {status === 'open' ? (
        <Clock size={12} />
      ) : status === 'replied' ? (
        <CheckCircle2 size={12} />
      ) : (
        <XCircle size={12} />
      )}
      {label ?? status}
    </span>
  );
}

/**
 * 时间线气泡。客服（也就是当前登录的后台用户）靠右，成员靠左——与用户端
 * `/user/help/support` 的左右规则互为镜像，两边读起来是同一段对话。
 */
function MessageBubble({ message }: { message: TicketMessagePayload }) {
  const mine = message.authorRole === 'admin';
  return (
    <li className={clsx('flex flex-col gap-1.5', mine ? 'items-end' : 'items-start')}>
      <div
        className={clsx(
          'flex items-center gap-2 text-[11px] text-gray-500 dark:text-gray-400',
          mine && 'flex-row-reverse',
        )}
      >
        <span className="font-medium text-gray-700 dark:text-gray-200">
          {message.authorRole === 'admin' ? message.authorName || '客服' : message.authorName || '下级用户'}
        </span>
        <time dateTime={message.createdAt} title={formatTicketDateTime(message.createdAt)}>
          {formatTicketTime(message.createdAt)}
        </time>
      </div>
      <div
        className={clsx(
          'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl border px-3.5 py-2.5 text-sm leading-6',
          mine
            ? 'rounded-br-md border-blue-200 bg-blue-50 text-gray-800 dark:border-blue-400/20 dark:bg-blue-500/10 dark:text-gray-100'
            : 'rounded-bl-md border-gray-200 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-200',
        )}
      >
        {message.content}
      </div>
    </li>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: typeof Headphones;
  label: string;
  value: number;
  tone: 'blue' | 'amber' | 'sky' | 'gray' | 'rose';
}) {
  const tones: Record<string, string> = {
    blue: 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-300',
    amber: 'bg-yellow-50 text-yellow-600 dark:bg-yellow-900/20 dark:text-yellow-300',
    sky: 'bg-sky-50 text-sky-600 dark:bg-sky-900/20 dark:text-sky-300',
    gray: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
    rose: 'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-300',
  };

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
      <div className="flex items-center gap-3">
        <div className={clsx('rounded-xl p-2.5', tones[tone])}>
          <Icon size={18} />
        </div>
        <div className="min-w-0">
          <p className="truncate text-xs text-gray-500 dark:text-gray-400">{label}</p>
          <p className="text-xl font-bold tabular-nums text-gray-900 dark:text-white">{value}</p>
        </div>
      </div>
    </div>
  );
}

export default function RequestsPage() {
  const [envelope, setEnvelope] = useState<TicketListEnvelope<TicketSummaryPayload>>(() =>
    asTicketEnvelope<TicketSummaryPayload>(null),
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [statusFilter, setStatusFilter] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);

  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<TicketDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const ticketDialogRef = useDialogAccessibility(openId !== null, () => closeDialog());

  const stats = envelope.stats ?? EMPTY_STATS;

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (statusFilter) params.set('status', statusFilter);
      if (unreadOnly) params.set('unread', 'true');
      if (keyword) params.set('query', keyword);
      const res = await axios.get(`/api/admin/tickets?${params.toString()}`);
      setEnvelope(asTicketEnvelope<TicketSummaryPayload>(res.data));
    } catch (error) {
      // 失败必须与「暂无工单」区分开：客服把 500 读成「没有待处理」就会漏单。
      toast.error(errorMessage(error, '加载工单失败'));
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, unreadOnly, keyword]);

  useEffect(() => {
    void fetchRows();
  }, [fetchRows]);

  useEffect(() => {
    setPage(1);
  }, [keyword, statusFilter, unreadOnly, pageSize]);

  // 后台其它列表（如优惠码）也是边打字边筛，这里同样做 250ms 防抖。
  useEffect(() => {
    const timer = setTimeout(() => setKeyword(keywordInput.trim()), 250);
    return () => clearTimeout(timer);
  }, [keywordInput]);

  /** 读详情会在服务端清掉客服侧未读，本地同步，红点才不会留着不走。 */
  const applyReadLocally = useCallback((id: number) => {
    setEnvelope((prev) => {
      const target = prev.list.find((row) => row.id === id);
      return {
        ...prev,
        list: prev.list.map((row) => (row.id === id ? { ...row, unread: false } : row)),
        stats: {
          ...prev.stats,
          unread: Math.max(0, prev.stats.unread - (target?.unread ? 1 : 0)),
        },
      };
    });
  }, []);

  const loadDetail = useCallback(
    async (id: number) => {
      setDetailLoading(true);
      setDetailFailed(false);
      try {
        const res = await axios.get(`/api/admin/tickets/${id}`);
        setDetail(res.data as TicketDetailPayload);
        applyReadLocally(id);
      } catch (error) {
        setDetail(null);
        setDetailFailed(true);
        toast.error(errorMessage(error, '工单加载失败'));
      } finally {
        setDetailLoading(false);
      }
    },
    [applyReadLocally],
  );

  function openTicket(id: number) {
    setOpenId(id);
    setDetail(null);
    setReply('');
    void loadDetail(id);
  }

  function closeDialog() {
    setOpenId(null);
    setDetail(null);
    setDetailFailed(false);
    setReply('');
  }

  async function sendReply() {
    if (openId === null) return;
    setSending(true);
    try {
      const res = await axios.post(`/api/admin/tickets/${openId}`, { content: reply });
      setDetail(res.data as TicketDetailPayload);
      setReply('');
      toast.success('回复已发送');
      await fetchRows();
    } catch (error) {
      // 409（已关单）/ 429（发言太快）要把后端原话递给客服，
      // 否则「回复失败」会让人一直重试一个永远不会成功的请求。
      toast.error(errorMessage(error, '回复失败，请稍后重试'));
    } finally {
      setSending(false);
    }
  }

  async function changeStatus(next: 'closed' | 'open') {
    if (openId === null) return;
    setStatusBusy(true);
    try {
      await axios.put(`/api/admin/tickets/${openId}`, { status: next });
      toast.success(next === 'closed' ? '工单已关闭' : '工单已重新开启');
      await Promise.all([loadDetail(openId), fetchRows()]);
    } catch (error) {
      toast.error(errorMessage(error, '状态更新失败'));
    } finally {
      setStatusBusy(false);
    }
  }

  const rows = envelope.list;
  const closedTicket = detail?.status === 'closed';
  const replyTooShort = reply.trim().length < TICKET_CONTENT_MIN;
  const hasFilters = Boolean(keyword) || Boolean(statusFilter) || unreadOnly;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">客服工单</h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            在同一张工单下查看完整对话、回复下级用户并管理处理状态
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchRows()}
          disabled={loading}
          aria-label="刷新工单列表"
          className="inline-flex h-9 items-center gap-2 self-start rounded-xl border border-gray-200 bg-gray-50 px-3.5 text-xs font-medium text-gray-600 transition-colors hover:border-gray-300 hover:text-gray-900 disabled:opacity-40 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300 dark:hover:text-white sm:self-auto"
        >
          <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          刷新
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3 xl:grid-cols-5">
        <StatCard icon={BarChart3} label="工单总数" value={stats.total} tone="blue" />
        <StatCard icon={Clock} label="处理中" value={stats.open} tone="amber" />
        <StatCard icon={CheckCircle2} label="已回复" value={stats.replied} tone="sky" />
        <StatCard icon={XCircle} label="已关闭" value={stats.closed} tone="gray" />
        <StatCard icon={Inbox} label="待我处理" value={stats.unread} tone="rose" />
      </div>

      <div className="flex flex-col gap-3 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#161b22] lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:max-w-md">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={keywordInput}
            onChange={(event) => setKeywordInput(event.target.value)}
            placeholder="搜索标题、内容或下级用户用户名"
            aria-label="搜索工单"
            className={inputClass}
          />
          {keywordInput && (
            <button
              type="button"
              onClick={() => setKeywordInput('')}
              aria-label="清空搜索"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 transition-colors hover:text-gray-700 dark:hover:text-gray-200"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="w-full sm:w-40">
            <Select
              value={statusFilter}
              onChange={(value) => setStatusFilter(value)}
              options={STATUS_OPTIONS}
              size="sm"
            />
          </div>
          <button
            type="button"
            onClick={() => setUnreadOnly((prev) => !prev)}
            aria-pressed={unreadOnly}
            className={clsx(
              'inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-xs font-medium transition-colors',
              unreadOnly
                ? 'border-red-200 bg-red-50 text-red-600 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300'
                : 'border-gray-200 bg-gray-50 text-gray-600 hover:border-gray-300 hover:text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300 dark:hover:text-white',
            )}
          >
            <span
              aria-hidden="true"
              className={clsx('size-1.5 rounded-full', unreadOnly ? 'bg-red-500' : 'bg-gray-400 dark:bg-gray-500')}
            />
            仅看待处理{stats.unread > 0 ? ` (${stats.unread})` : ''}
          </button>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setKeywordInput('');
                setStatusFilter('');
                setUnreadOnly(false);
              }}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border border-gray-200 bg-gray-50 px-3 text-xs text-gray-500 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-600 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400 dark:hover:border-red-900/40 dark:hover:bg-red-900/20 dark:hover:text-red-300"
            >
              <X size={13} />
              清空筛选
            </button>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
        <div className="min-h-[400px] overflow-x-auto">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-gray-50 text-xs font-medium text-gray-500 dark:bg-gray-800/50 dark:text-gray-400">
              <tr>
                <th className="px-5 py-3.5 font-semibold">工单</th>
                <th className="px-5 py-3.5 font-semibold">下级用户</th>
                <th className="px-5 py-3.5 font-semibold">状态</th>
                <th className="px-5 py-3.5 text-right font-semibold">对话</th>
                <th className="px-5 py-3.5 font-semibold">最近活跃</th>
                <th className="px-5 py-3.5 text-right font-semibold">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-20 text-center text-gray-500 dark:text-gray-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Loader2 size={22} className="animate-spin text-gray-300 dark:text-gray-600" />
                      <span className="text-xs">加载数据中...</span>
                    </div>
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-24 text-center text-gray-500 dark:text-gray-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Headphones size={30} className="mb-2 text-gray-300 opacity-70 dark:text-gray-600" />
                      <span className="text-sm text-gray-600 dark:text-gray-300">
                        {hasFilters ? '没有符合条件的工单' : '暂无工单'}
                      </span>
                    </div>
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr
                    key={row.id}
                    data-ticket-row={row.id}
                    className="group transition-colors hover:bg-gray-50 dark:hover:bg-gray-800/50"
                  >
                    <td className="max-w-[320px] px-5 py-3.5 align-middle">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-500/12 text-blue-500 dark:bg-blue-400/10 dark:text-blue-300">
                          <MessageSquare size={14} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {row.unread && (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="size-2 shrink-0 rounded-full bg-red-500"
                                  title="有下级用户新发言"
                                />
                                <span className="sr-only">有下级用户新发言</span>
                              </>
                            )}
                            <span className="truncate text-xs font-semibold text-gray-900 dark:text-white">
                              {row.title}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-gray-500 dark:text-gray-400">
                            {row.lastMessage
                              ? `${row.lastMessage.authorRole === 'admin' ? '客服' : '下级用户'}: ${row.lastMessage.content}`
                              : row.content}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 align-middle">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-gray-800 dark:text-gray-100">
                          {row.user?.username || '-'}
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-gray-400 dark:text-gray-500">
                          {row.user?.email || `#${row.id}`}
                        </p>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 align-middle">
                      <StatusBadge status={row.status} label={row.statusLabel} />
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <span className="text-xs tabular-nums text-gray-700 dark:text-gray-200">
                        {row.messageCount} 条
                      </span>
                    </td>
                    <td className="px-5 py-3.5 align-middle">
                      <time
                        dateTime={row.lastMessageAt}
                        title={formatTicketDateTime(row.lastMessageAt)}
                        className="text-xs text-gray-500 dark:text-gray-400"
                      >
                        {formatTicketDateTime(row.lastMessageAt)}
                      </time>
                      <p className="mt-0.5 text-[11px] text-gray-400 dark:text-gray-500">
                        创建于 {formatTicketTime(row.createdAt)}
                      </p>
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <button
                        type="button"
                        onClick={() => openTicket(row.id)}
                        className="text-xs font-medium text-orange-500 transition-colors hover:text-orange-400 dark:text-orange-300 dark:hover:text-orange-200"
                      >
                        查看 / 回复
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          page={envelope.page}
          pageSize={envelope.pageSize}
          total={envelope.total}
          onChangePage={setPage}
          onChangePageSize={setPageSize}
          loading={loading}
        />
      </div>

      <AnimatePresence>
        {openId !== null && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
            <motion.div
              ref={ticketDialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="admin-ticket-dialog-title"
              tabIndex={-1}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.18 }}
              className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-[#121722]"
            >
              <div className="flex shrink-0 items-start justify-between gap-3 border-b border-gray-100 p-5 dark:border-gray-700">
                <div className="min-w-0">
                  <h3
                    id="admin-ticket-dialog-title"
                    className="truncate text-lg font-bold text-gray-900 dark:text-white"
                  >
                    {detail?.title ?? '工单详情'}
                  </h3>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-gray-500 dark:text-gray-400">
                    {detail && <StatusBadge status={detail.status} label={detail.statusLabel} />}
                    <span className="tabular-nums">#{detail?.id ?? openId}</span>
                    <span>下级用户 {detail?.user?.username || '-'}</span>
                    <span className="tabular-nums">{detail?.messages.length ?? 0} 条对话</span>
                    {detail && (
                      <time dateTime={detail.createdAt} title={formatTicketDateTime(detail.createdAt)}>
                        创建于 {formatTicketDateTime(detail.createdAt)}
                      </time>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeDialog}
                  aria-label="关闭工单弹窗"
                  className="rounded-lg p-2 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-700 dark:hover:text-gray-200"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="custom-scrollbar min-h-40 flex-1 overflow-y-auto p-5">
                {detailLoading ? (
                  <div className="flex min-h-40 items-center justify-center">
                    <Loader2 size={20} className="animate-spin text-gray-400 dark:text-gray-500" />
                  </div>
                ) : detailFailed ? (
                  <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-center">
                    <p className="text-sm text-gray-600 dark:text-gray-300">加载失败，无法显示这张工单的对话</p>
                    <Button variant="secondary" size="sm" onClick={() => void loadDetail(openId)}>
                      重试
                    </Button>
                  </div>
                ) : detail ? (
                  <ol className="flex flex-col gap-4">
                    {detail.messages.map((message, index) => (
                      <MessageBubble
                        key={message.synthetic ? `synthetic-${index}` : message.id}
                        message={message}
                      />
                    ))}
                  </ol>
                ) : null}
              </div>

              <div className="shrink-0 border-t border-gray-100 p-5 dark:border-gray-700">
                {detail && closedTicket ? (
                  <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-xs leading-5 text-gray-600 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-300">
                    工单已关闭，不能再继续发言。若问题仍未解决，可以重新开启这张工单。
                  </div>
                ) : (
                  <label className="grid gap-1.5 text-xs font-medium text-gray-600 dark:text-gray-300">
                    <span className="flex items-center justify-between gap-2">
                      回复下级用户
                      <span className="text-[11px] tabular-nums text-gray-400 dark:text-gray-500">
                        {reply.trim().length}/{TICKET_CONTENT_MAX}
                      </span>
                    </span>
                    <textarea
                      rows={3}
                      value={reply}
                      onChange={(event) => setReply(event.target.value)}
                      maxLength={TICKET_CONTENT_MAX}
                      disabled={sending}
                      placeholder={`输入回复内容，至少 ${TICKET_CONTENT_MIN} 个字。`}
                      className="w-full resize-none rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm leading-6 text-gray-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 disabled:opacity-60 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                    />
                  </label>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-gray-100 bg-gray-50/70 px-5 py-4 dark:border-gray-700 dark:bg-white/[0.03]">
                {detail && (
                  <Button
                    variant="outline"
                    disabled={statusBusy || detailLoading}
                    onClick={() => void changeStatus(closedTicket ? 'open' : 'closed')}
                    leftIcon={
                      statusBusy ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : closedTicket ? (
                        <RotateCcw size={14} />
                      ) : (
                        <XCircle size={14} />
                      )
                    }
                  >
                    {closedTicket ? '重新开启' : '关闭工单'}
                  </Button>
                )}
                <Button variant="ghost" onClick={closeDialog}>
                  返回列表
                </Button>
                {detail && !closedTicket && (
                  <Button
                    disabled={sending || replyTooShort}
                    isLoading={sending}
                    leftIcon={<Send size={14} />}
                    onClick={() => void sendReply()}
                  >
                    发送回复
                  </Button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
