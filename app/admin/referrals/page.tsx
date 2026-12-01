'use client';

import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { DollarSign, Eye, Gift, Loader2, ReceiptText, Search, Users, Wallet, X } from 'lucide-react';
import clsx from 'clsx';
import Pagination from '@/components/ui/Pagination';
import ReferralCommissionTab from '@/components/admin/ReferralCommissionTab';
import ReferralWithdrawTab from '@/components/admin/ReferralWithdrawTab';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';
import { formatWalletAmount, orderAmountSymbol } from '@/lib/currency';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

type ReferralUser = {
  id: number;
  username: string;
  email?: string | null;
  createdAt: string;
  expireDate?: string | null;
  consumption: number;
  orders: Array<{ id: number; amount: number; type: string; details?: string | null; createdAt: string }>;
};

type ReferralRow = {
  id: number;
  user: string;
  email?: string | null;
  role: string;
  code: string;
  uses: number;
  invites: number;
  rebate: number;
  referredConsumption: number;
  invitedUsers: ReferralUser[];
};

type ReferralStats = {
  totalCommission: number;
  totalInvites: number;
  activeInviters: number;
};

// 佣金与返利都在钱包单位里（`commissionBalance`），跟随后台货币设置。
function formatCurrency(value: number, symbol: string) {
  return formatWalletAmount(value, symbol);
}

function formatDate(value?: string | null) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function ReferralOverviewTab() {
  const walletSymbol = useWalletSymbol();
  const [referrals, setReferrals] = useState<ReferralRow[]>([]);
  const [stats, setStats] = useState<ReferralStats>({
    totalCommission: 0,
    totalInvites: 0,
    activeInviters: 0,
  });
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ReferralRow | null>(null);
  const [error, setError] = useState('');
  const referralDialogRef = useDialogAccessibility(Boolean(selected), () => setSelected(null));

  const totalPages = useMemo(() => Math.ceil(total / pageSize) || 1, [pageSize, total]);

  async function loadData() {
    setLoading(true);
    setError('');
    try {
      const response = await axios.get('/api/admin/referrals', {
        params: { page, pageSize, query },
      });
      setReferrals(response.data.list || []);
      setStats(response.data.stats || { totalCommission: 0, totalInvites: 0, activeInviters: 0 });
      setTotal(response.data.total || 0);
    } catch (requestError: any) {
      setError(requestError.response?.data?.error || '邀请返利数据加载失败');
      setReferrals([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, [page, pageSize, query]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          查看真实邀请关系、被邀请人消费与返利余额。
        </p>
        <div className="relative w-full max-w-sm">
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
            placeholder="搜索用户、邮箱或邀请码"
            className="w-full rounded-xl border border-gray-200 bg-white py-2.5 pl-9 pr-4 text-sm text-gray-900 outline-none transition focus:border-orange-400 focus:ring-2 focus:ring-orange-400/15 dark:border-gray-700 dark:bg-[#161b22] dark:text-white"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        <div className="rounded-2xl border border-gray-100 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-4">
            <div className="rounded-xl bg-orange-50 p-3 text-orange-600 dark:bg-orange-900/20">
              <Gift size={24} />
            </div>
            <div>
              <p className="text-sm text-gray-500 dark:text-gray-400">总返利金额</p>
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{formatCurrency(stats.totalCommission, walletSymbol)}</h3>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-4">
            <div className="rounded-xl bg-green-50 p-3 text-green-600 dark:bg-green-900/20">
              <Users size={24} />
            </div>
            <div>
              <p className="text-sm text-gray-500 dark:text-gray-400">累计邀请人数</p>
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{stats.totalInvites} 人</h3>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-gray-100 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center gap-4">
            <div className="rounded-xl bg-blue-50 p-3 text-blue-600 dark:bg-blue-900/20">
              <DollarSign size={24} />
            </div>
            <div>
              <p className="text-sm text-gray-500 dark:text-gray-400">有邀请记录账号</p>
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{stats.activeInviters} 个</h3>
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
                <th className="px-6 py-4">用户</th>
                <th className="px-6 py-4">邀请码</th>
                <th className="px-6 py-4">使用次数</th>
                <th className="px-6 py-4">邀请人数</th>
                <th className="px-6 py-4">被邀消费</th>
                <th className="px-6 py-4">返利余额</th>
                <th className="px-6 py-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-6 py-14 text-center text-gray-500">
                    <div className="flex items-center justify-center gap-2">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      正在加载邀请数据...
                    </div>
                  </td>
                </tr>
              ) : referrals.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-14 text-center text-gray-500">
                    暂无邀请返利记录
                  </td>
                </tr>
              ) : (
                referrals.map((referral) => (
                  <tr key={referral.id} className="transition-colors hover:bg-gray-50 dark:hover:bg-gray-800/50">
                    <td className="px-6 py-4">
                      <div>
                        <div className="font-medium text-gray-900 dark:text-white">{referral.user}</div>
                        <div className="text-xs text-gray-400">{referral.email || referral.role}</div>
                      </div>
                    </td>
                    <td className="px-6 py-4 font-mono text-gray-600 dark:text-gray-400">{referral.code}</td>
                    <td className="px-6 py-4 text-gray-600 dark:text-gray-400">{referral.uses}</td>
                    <td className="px-6 py-4 text-gray-600 dark:text-gray-400">{referral.invites} 人</td>
                    <td className="px-6 py-4 font-medium text-gray-900 dark:text-white">
                      {formatCurrency(referral.referredConsumption, walletSymbol)}
                    </td>
                    <td className="px-6 py-4 font-bold text-green-600">{formatCurrency(referral.rebate, walletSymbol)}</td>
                    <td className="px-6 py-4 text-right">
                      <button
                        onClick={() => setSelected(referral)}
                        className="inline-flex items-center gap-1 rounded-lg border border-blue-100 px-3 py-1.5 text-xs font-medium text-blue-600 transition hover:bg-blue-50 dark:border-blue-900/40 dark:hover:bg-blue-900/20"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        查看明细
                      </button>
                    </td>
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

      {selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4 backdrop-blur-sm">
          <div ref={referralDialogRef} role="dialog" aria-modal="true" aria-labelledby="referral-detail-dialog-title" tabIndex={-1} className="max-h-[86vh] w-full max-w-3xl overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-gray-800 dark:bg-[#161b22]">
            <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4 dark:border-gray-800">
              <div>
                <p className="text-xs uppercase tracking-[0.24em] text-orange-500">Referral Details</p>
                <h2 id="referral-detail-dialog-title" className="mt-1 text-xl font-bold text-gray-900 dark:text-white">{selected.user} 的邀请明细</h2>
              </div>
              <button
                onClick={() => setSelected(null)}
                aria-label="关闭邀请明细弹窗"
                className="rounded-full p-2 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="max-h-[65vh] overflow-y-auto p-6">
              {selected.invitedUsers.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-gray-200 p-10 text-center text-gray-500 dark:border-gray-700">
                  暂无被邀请用户。
                </div>
              ) : (
                <div className="space-y-3">
                  {selected.invitedUsers.map((user) => (
                    <div
                      key={user.id}
                      className="rounded-2xl border border-gray-100 bg-gray-50 p-4 dark:border-gray-800 dark:bg-gray-900/40"
                    >
                      <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
                        <div>
                          <p className="font-semibold text-gray-900 dark:text-white">{user.username}</p>
                          <p className="mt-1 text-xs text-gray-500">
                            注册：{formatDate(user.createdAt)} · 到期：{formatDate(user.expireDate)}
                          </p>
                        </div>
                        <div className="text-sm font-bold text-green-600">
                          消费 {formatCurrency(user.consumption, walletSymbol)}
                        </div>
                      </div>
                      {user.orders.length > 0 && (
                        <div className="mt-3 grid gap-2">
                          {user.orders.map((order) => (
                            <div
                              key={order.id}
                              className="flex items-center justify-between rounded-xl bg-white px-3 py-2 text-xs dark:bg-black/20"
                            >
                              <span className="text-gray-500">#{order.id} · {order.type}</span>
                              <span className="font-medium text-gray-900 dark:text-white">
                                {orderAmountSymbol(order, walletSymbol)}{Number(order.amount || 0).toFixed(2)} · {formatDate(order.createdAt)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


const TABS = [
  { id: 'overview', label: '邀请概览', icon: Gift },
  { id: 'commissions', label: '佣金流水', icon: ReceiptText },
  { id: 'withdrawals', label: '提现核销', icon: Wallet },
] as const;

type ReferralTabId = (typeof TABS)[number]['id'];

export default function ReferralsPage() {
  const [tab, setTab] = useState<ReferralTabId>('overview');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">邀请返利</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          邀请关系、自动结算的佣金流水与用户提现核销。
        </p>
      </div>

      <div
        role="tablist"
        aria-label="邀请返利视图"
        className="inline-flex w-full flex-wrap gap-1 rounded-2xl border border-gray-100 bg-white p-1.5 shadow-sm dark:border-gray-800 dark:bg-[#161b22] sm:w-auto"
      >
        {TABS.map((item) => {
          const Icon = item.icon;
          const isActive = tab === item.id;
          return (
            <button
              key={item.id}
              role="tab"
              type="button"
              aria-selected={isActive}
              onClick={() => setTab(item.id)}
              className={clsx(
                'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition-colors duration-200',
                isActive
                  ? 'bg-orange-50 text-orange-600 dark:bg-orange-900/20 dark:text-orange-300'
                  : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200',
              )}
            >
              <Icon size={16} />
              {item.label}
            </button>
          );
        })}
      </div>

      {tab === 'overview' && <ReferralOverviewTab />}
      {tab === 'commissions' && <ReferralCommissionTab />}
      {tab === 'withdrawals' && <ReferralWithdrawTab />}
    </div>
  );
}
