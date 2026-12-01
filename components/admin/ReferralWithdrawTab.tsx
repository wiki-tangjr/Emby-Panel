'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Banknote, CheckCircle2, Clock, Loader2, Search, XCircle } from 'lucide-react';
import Pagination from '@/components/ui/Pagination';
import Select from '@/components/ui/Select';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';
import { formatWalletAmount } from '@/lib/currency';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

type WithdrawRow = {
  id: number;
  userId: number;
  username: string;
  email?: string | null;
  amount: number;
  method: string;
  account: string;
  note?: string | null;
  status: string;
  handledBy?: number | null;
  handledAt?: string | null;
  createdAt: string;
};

type WithdrawStats = {
  pendingCount: number;
  pendingAmount: number;
  paidAmount: number;
};

const STATUS_OPTIONS = [
  { label: '全部状态', value: '' },
  { label: '待审核', value: 'pending' },
  { label: '已核销', value: 'approved' },
  { label: '已驳回', value: 'rejected' },
];

const STATUS_META: Record<string, { label: string; className: string }> = {
  pending: { label: '待审核', className: 'bg-amber-50 text-amber-700 dark:bg-amber-900/25 dark:text-amber-300' },
  approved: { label: '已核销', className: 'bg-green-50 text-green-700 dark:bg-green-900/25 dark:text-green-300' },
  rejected: { label: '已驳回', className: 'bg-red-50 text-red-700 dark:bg-red-900/25 dark:text-red-300' },
};

// 提现额从 `commissionBalance` / `balance` 扣减，是钱包单位（`app/api/user/withdraw`）。
function formatCurrency(value: number, symbol: string) {
  return formatWalletAmount(value, symbol);
}

function formatDateTime(value?: string | null) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default function ReferralWithdrawTab() {
  const walletSymbol = useWalletSymbol();
  const [rows, setRows] = useState<WithdrawRow[]>([]);
  const [stats, setStats] = useState<WithdrawStats>({ pendingCount: 0, pendingAmount: 0, paidAmount: 0 });
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [target, setTarget] = useState<{ row: WithdrawRow; action: 'approve' | 'reject' } | null>(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState('');
  const dialogRef = useDialogAccessibility(Boolean(target), () => setTarget(null));

  const totalPages = useMemo(() => Math.ceil(total / pageSize) || 1, [pageSize, total]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await axios.get('/api/admin/withdrawals', {
        params: { page, pageSize, query, status },
      });
      setRows(response.data.list || []);
      setStats(response.data.stats || { pendingCount: 0, pendingAmount: 0, paidAmount: 0 });
      setTotal(response.data.total || 0);
    } catch (requestError: any) {
      setError(requestError.response?.data?.error || '提现申请加载失败');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, query, status]);

  useEffect(() => {
    loadData();
  }, [page, pageSize, status]);

  async function handleSubmit() {
    if (!target) return;
    setSubmitting(true);
    try {
      const response = await axios.put(`/api/admin/withdrawals/${target.row.id}`, {
        action: target.action,
        note: note || null,
      });
      setToast(response.data?.message || '处理完成');
      setTarget(null);
      setNote('');
      loadData();
    } catch (requestError: any) {
      setError(requestError.response?.data?.error || '提现单处理失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          用户提交提现时佣金已冻结扣除，核销只需标记打款完成，驳回会自动退回佣金余额。
        </p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative w-full sm:w-60">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400 dark:text-gray-500" />
            <input
              value={query}
              onChange={(event) => {
                setPage(1);
                setQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') loadData();
              }}
              placeholder="搜索用户名"
              className="w-full rounded-xl border border-gray-200 bg-white py-2.5 pl-9 pr-4 text-sm text-gray-900 outline-none transition focus:border-orange-400 focus:ring-2 focus:ring-orange-400/15 dark:border-gray-700 dark:bg-[#161b22] dark:text-white"
            />
          </div>
          <div className="w-full sm:w-40">
            <Select
              value={status}
              onChange={(value) => {
                setPage(1);
                setStatus(String(value ?? ''));
              }}
              options={STATUS_OPTIONS}
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-amber-50 p-2.5 text-amber-600 dark:bg-amber-900/20 dark:text-amber-400">
              <Clock size={20} />
            </div>
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">待审核笔数</p>
              <p className="mt-0.5 text-lg font-bold text-gray-900 dark:text-white">{stats.pendingCount}</p>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-orange-50 p-2.5 text-orange-600 dark:bg-orange-900/20 dark:text-orange-400">
              <Banknote size={20} />
            </div>
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">待审核金额</p>
              <p className="mt-0.5 text-lg font-bold text-gray-900 dark:text-white">{formatCurrency(stats.pendingAmount, walletSymbol)}</p>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-green-50 p-2.5 text-green-600 dark:bg-green-900/20 dark:text-green-400">
              <CheckCircle2 size={20} />
            </div>
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">累计已核销</p>
              <p className="mt-0.5 text-lg font-bold text-gray-900 dark:text-white">{formatCurrency(stats.paidAmount, walletSymbol)}</p>
            </div>
          </div>
        </div>
      </div>

      {toast && (
        <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700 dark:border-green-900/40 dark:bg-green-900/20 dark:text-green-300">
          {toast}
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
        {error && (
          <div className="border-b border-red-100 bg-red-50 px-6 py-3 text-sm text-red-600 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300">
            {error}
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 font-medium text-gray-500 dark:bg-gray-800/50 dark:text-gray-400">
              <tr>
                <th className="px-6 py-4">单号</th>
                <th className="px-6 py-4">用户</th>
                <th className="px-6 py-4">金额</th>
                <th className="px-6 py-4">方式</th>
                <th className="px-6 py-4">收款账号</th>
                <th className="px-6 py-4">状态</th>
                <th className="px-6 py-4">申请时间</th>
                <th className="px-6 py-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-6 py-14 text-center text-gray-500 dark:text-gray-400">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      正在加载提现申请...
                    </span>
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-14 text-center text-gray-500 dark:text-gray-400">
                    暂无提现申请
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const meta = STATUS_META[row.status] || { label: row.status, className: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300' };
                  return (
                    <tr key={row.id} className="transition-colors hover:bg-gray-50 dark:hover:bg-gray-800/50">
                      <td className="px-6 py-4 font-mono text-xs text-gray-500 dark:text-gray-400">#{row.id}</td>
                      <td className="px-6 py-4">
                        <div className="font-medium text-gray-900 dark:text-white">{row.username}</div>
                        {row.email && <div className="text-xs text-gray-400 dark:text-gray-500">{row.email}</div>}
                      </td>
                      <td className="px-6 py-4 font-bold text-gray-900 dark:text-white">{formatCurrency(row.amount, walletSymbol)}</td>
                      <td className="px-6 py-4 text-gray-600 dark:text-gray-300">{row.method || '-'}</td>
                      <td className="px-6 py-4">
                        <span className="break-all font-mono text-xs text-gray-600 dark:text-gray-300">{row.account}</span>
                        {row.note && <span className="mt-1 block text-xs text-gray-400 dark:text-gray-500">{row.note}</span>}
                      </td>
                      <td className="px-6 py-4">
                        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${meta.className}`}>{meta.label}</span>
                        {row.handledAt && (
                          <span className="mt-1 block text-xs text-gray-400 dark:text-gray-500">
                            {formatDateTime(row.handledAt)}
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-xs text-gray-500 dark:text-gray-400">{formatDateTime(row.createdAt)}</td>
                      <td className="px-6 py-4 text-right">
                        {row.status === 'pending' ? (
                          <span className="inline-flex gap-2">
                            <button
                              onClick={() => {
                                setNote('');
                                setTarget({ row, action: 'approve' });
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-green-200 px-3 py-1.5 text-xs font-medium text-green-600 transition hover:bg-green-50 dark:border-green-900/40 dark:text-green-400 dark:hover:bg-green-900/20"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              核销
                            </button>
                            <button
                              onClick={() => {
                                setNote('');
                                setTarget({ row, action: 'reject' });
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-50 dark:border-red-900/40 dark:text-red-400 dark:hover:bg-red-900/20"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              驳回
                            </button>
                          </span>
                        ) : (
                          <span className="text-xs text-gray-400 dark:text-gray-500">已处理</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          page={Math.min(page, totalPages)}
          pageSize={pageSize}
          total={total}
          loading={loading}
          onChangePage={setPage}
          onChangePageSize={setPageSize}
        />
      </div>

      {target && (
        <Modal
          isOpen={Boolean(target)}
          onClose={() => setTarget(null)}
          title={target.action === 'approve' ? `核销提现 #${target.row.id}` : `驳回提现 #${target.row.id}`}
          size="md"
          footer={
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setTarget(null)} disabled={submitting}>
                取消
              </Button>
              <Button
                variant={target.action === 'approve' ? 'primary' : 'danger'}
                onClick={handleSubmit}
                disabled={submitting}
              >
                {submitting ? '处理中...' : target.action === 'approve' ? '确认已打款' : '确认驳回并退款'}
              </Button>
            </div>
          }
        >
          <div ref={dialogRef} className="space-y-4">
            <div className="rounded-xl border border-gray-100 bg-gray-50 p-4 text-sm dark:border-gray-800 dark:bg-gray-900/40">
              <div className="flex items-center justify-between text-gray-600 dark:text-gray-300">
                <span>申请人</span>
                <span className="font-medium text-gray-900 dark:text-white">{target.row.username}</span>
              </div>
              <div className="mt-2 flex items-center justify-between text-gray-600 dark:text-gray-300">
                <span>提现金额</span>
                <span className="font-bold text-gray-900 dark:text-white">{formatCurrency(target.row.amount, walletSymbol)}</span>
              </div>
              <div className="mt-2 flex items-center justify-between text-gray-600 dark:text-gray-300">
                <span>收款方式</span>
                <span className="font-medium text-gray-900 dark:text-white">{target.row.method || '-'}</span>
              </div>
              <div className="mt-2 flex items-start justify-between gap-4 text-gray-600 dark:text-gray-300">
                <span className="shrink-0">收款账号</span>
                <span className="break-all text-right font-mono text-xs text-gray-900 dark:text-white">{target.row.account}</span>
              </div>
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {target.action === 'approve'
                ? '确认后表示你已线下完成打款，该单将标记为已核销，不可再次修改。'
                : '驳回后冻结的佣金会自动退回用户的返利余额。'}
            </p>
            <div>
              <label htmlFor="withdraw-note" className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300">
                处理备注（可选）
              </label>
              <textarea
                id="withdraw-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={3}
                placeholder="例如打款流水号或驳回原因"
                className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 outline-none transition focus:border-orange-400 focus:ring-2 focus:ring-orange-400/15 dark:border-gray-700 dark:bg-[#161b22] dark:text-white"
              />
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
