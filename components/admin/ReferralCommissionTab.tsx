'use client';

import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Loader2, RotateCcw, Search, TrendingUp, Wallet } from 'lucide-react';
import Pagination from '@/components/ui/Pagination';
import Select from '@/components/ui/Select';
import { formatWalletAmount } from '@/lib/currency';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

type CommissionRow = {
  id: number;
  orderId: number;
  inviterId: number;
  inviter: string;
  inviteeId: number;
  invitee: string;
  amount: number;
  rate: number;
  orderAmount: number;
  target: string;
  status: string;
  createdAt: string;
};

type CommissionStats = {
  settledAmount: number;
  reversedAmount: number;
  records: number;
  activeInviters: number;
};

const STATUS_OPTIONS = [
  { label: '全部状态', value: '' },
  { label: '已结算', value: 'settled' },
  { label: '已撤销', value: 'reversed' },
];

// 佣金行是纯钱包单位：充值本金、套餐和代理商结算现在都按人民币入账，
// `baseAmount()` 只负责从订单详情提取应结算的本金。
function formatCurrency(value: number, symbol: string) {
  return formatWalletAmount(value, symbol);
}

function formatDateTime(value?: string | null) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('zh-CN', { hour12: false });
}

export default function ReferralCommissionTab() {
  const walletSymbol = useWalletSymbol();
  const [rows, setRows] = useState<CommissionRow[]>([]);
  const [stats, setStats] = useState<CommissionStats>({
    settledAmount: 0,
    reversedAmount: 0,
    records: 0,
    activeInviters: 0,
  });
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const totalPages = useMemo(() => Math.ceil(total / pageSize) || 1, [pageSize, total]);

  async function loadData() {
    setLoading(true);
    setError('');
    try {
      const response = await axios.get('/api/admin/commissions', {
        params: { page, pageSize, query, status },
      });
      setRows(response.data.list || []);
      setStats(response.data.stats || { settledAmount: 0, reversedAmount: 0, records: 0, activeInviters: 0 });
      setTotal(response.data.total || 0);
    } catch (requestError: any) {
      setError(requestError.response?.data?.error || '佣金流水加载失败');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, [page, pageSize, status]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          订单支付成功后自动结算的返利记录，撤销订单会同步回滚对应佣金。
        </p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400 dark:text-gray-500" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  setPage(1);
                  loadData();
                }
              }}
              placeholder="搜索邀请人或被邀请人"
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
          <button
            onClick={() => {
              setPage(1);
              loadData();
            }}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-gray-200 px-4 py-2.5 text-sm font-medium text-gray-600 transition hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            <RotateCcw className="h-4 w-4" />
            查询
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-green-50 p-2.5 text-green-600 dark:bg-green-900/20 dark:text-green-400">
              <Wallet size={20} />
            </div>
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">已结算佣金</p>
              <p className="mt-0.5 text-lg font-bold text-gray-900 dark:text-white">{formatCurrency(stats.settledAmount, walletSymbol)}</p>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-red-50 p-2.5 text-red-600 dark:bg-red-900/20 dark:text-red-400">
              <RotateCcw size={20} />
            </div>
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">已撤销佣金</p>
              <p className="mt-0.5 text-lg font-bold text-gray-900 dark:text-white">{formatCurrency(stats.reversedAmount, walletSymbol)}</p>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-blue-50 p-2.5 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400">
              <TrendingUp size={20} />
            </div>
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">流水条数</p>
              <p className="mt-0.5 text-lg font-bold text-gray-900 dark:text-white">{stats.records}</p>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-orange-50 p-2.5 text-orange-600 dark:bg-orange-900/20 dark:text-orange-400">
              <Wallet size={20} />
            </div>
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">产生佣金的用户</p>
              <p className="mt-0.5 text-lg font-bold text-gray-900 dark:text-white">{stats.activeInviters}</p>
            </div>
          </div>
        </div>
      </div>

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
                <th className="px-6 py-4">流水</th>
                <th className="px-6 py-4">邀请人</th>
                <th className="px-6 py-4">被邀请人</th>
                <th className="px-6 py-4">订单金额</th>
                <th className="px-6 py-4">比例</th>
                <th className="px-6 py-4">佣金</th>
                <th className="px-6 py-4">入账</th>
                <th className="px-6 py-4">状态</th>
                <th className="px-6 py-4">时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-6 py-14 text-center text-gray-500 dark:text-gray-400">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      正在加载佣金流水...
                    </span>
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-6 py-14 text-center text-gray-500 dark:text-gray-400">
                    暂无佣金流水记录
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.id} className="transition-colors hover:bg-gray-50 dark:hover:bg-gray-800/50">
                    <td className="px-6 py-4 font-mono text-xs text-gray-500 dark:text-gray-400">
                      #{row.id}
                      <span className="mt-0.5 block text-gray-400 dark:text-gray-500">订单 #{row.orderId}</span>
                    </td>
                    <td className="px-6 py-4 font-medium text-gray-900 dark:text-white">{row.inviter}</td>
                    <td className="px-6 py-4 text-gray-600 dark:text-gray-300">{row.invitee}</td>
                    <td className="px-6 py-4 text-gray-600 dark:text-gray-300">{formatCurrency(row.orderAmount, walletSymbol)}</td>
                    <td className="px-6 py-4 text-gray-600 dark:text-gray-300">{row.rate}%</td>
                    <td className={`px-6 py-4 font-bold ${row.status === 'reversed' ? 'text-gray-500 line-through dark:text-gray-400' : 'text-green-600 dark:text-green-400'}`}>
                      {formatCurrency(row.amount, walletSymbol)}
                    </td>
                    <td className="px-6 py-4">
                      <span className="rounded-full border border-gray-200 px-2.5 py-1 text-xs text-gray-600 dark:border-gray-700 dark:text-gray-300">
                        {row.target === 'balance' ? '账户余额' : '返利佣金'}
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      {row.status === 'reversed' ? (
                        <span className="rounded-full bg-red-50 px-2.5 py-1 text-xs font-medium text-red-600 dark:bg-red-900/25 dark:text-red-300">已撤销</span>
                      ) : (
                        <span className="rounded-full bg-green-50 px-2.5 py-1 text-xs font-medium text-green-600 dark:bg-green-900/25 dark:text-green-300">已结算</span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-xs text-gray-500 dark:text-gray-400">{formatDateTime(row.createdAt)}</td>
                  </tr>
                ))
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
    </div>
  );
}
