'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import { ChevronDown, Copy, Ellipsis, Loader2, Receipt, RefreshCw, Search, Tag, X } from 'lucide-react';
import Pagination from '@/components/ui/Pagination';
import { copyText } from '@/lib/client-copy';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

type UsageRow = {
  id: number;
  coupon_id: number;
  coupon_code: string;
  user: { id: number; name: string } | null;
  original_amount: number;
  discount_percent: number;
  discount_amount: number;
  final_amount: number;
  plan_id: number | null;
  plan_name: string | null;
  fund_transaction_id: number | null;
  created_at: string;
};

/** Upstream's 优惠码记录 filters one field at a time, picked from this list. */
/** Upstream's 优惠码记录 filters one field at a time, picked from this list. */
const FIELD_OPTIONS = [
  { label: '优惠码 ID', value: 'coupon_id' },
  { label: '用户 ID', value: 'user_id' },
  { label: '套餐 ID', value: 'plan_id' },
  { label: '流水 ID', value: 'fund_transaction_id' },
];

function money(value: number, symbol: string) {
  return `${symbol}${Number(value || 0).toFixed(2)}`;
}

export default function CouponUsagesTab() {
  const walletSymbol = useWalletSymbol();
  const [rows, setRows] = useState<UsageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [total, setTotal] = useState(0);
  const [field, setField] = useState('coupon_id');
  const [keyword, setKeyword] = useState('');
  const [keywordInput, setKeywordInput] = useState('');
  const [menuId, setMenuId] = useState<number | null>(null);
  const [fieldMenuOpen, setFieldMenuOpen] = useState(false);

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axios.get('/api/admin/coupons/usages', {
        params: {
          page,
          page_size: pageSize,
          ...(keyword ? { [field]: keyword } : {}),
        },
      });
      setRows(res.data?.data?.list ?? []);
      setTotal(res.data?.data?.total ?? 0);
    } catch {
      toast.error('加载优惠码记录失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, keyword, field]);

  useEffect(() => {
    void fetchRows();
  }, [fetchRows]);

  useEffect(() => {
    setPage(1);
  }, [keyword, field, pageSize]);

  // Upstream filters as you type; debounce keeps the same feel without a
  // request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setKeyword(keywordInput.trim()), 250);
    return () => clearTimeout(timer);
  }, [keywordInput]);

  useEffect(() => {
    if (menuId === null && !fieldMenuOpen) return;
    const close = () => {
      setMenuId(null);
      setFieldMenuOpen(false);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuId, fieldMenuOpen]);

  async function copy(value: string | number | null, label: string) {
    if (value === null || value === undefined || value === '') return;
    const copied = await copyText(String(value));
    copied ? toast.success(`${label}已复制`) : toast.error('复制失败，请手动复制');
  }

  const activeFieldLabel = FIELD_OPTIONS.find((option) => option.value === field)?.label ?? '字段';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">优惠码记录</h2>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">查看所有优惠码的使用记录</p>
        </div>
        <button
          type="button"
          onClick={() => void fetchRows()}
          disabled={loading}
          aria-label="刷新优惠码记录"
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-gray-200 text-gray-500 transition-all hover:border-gray-300 hover:bg-gray-50 hover:text-gray-800 disabled:opacity-40 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100"
        >
          <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setFieldMenuOpen((open) => !open);
            }}
            aria-label="选择筛选字段"
            aria-expanded={fieldMenuOpen}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-gray-200 bg-gray-50 px-3 text-xs font-medium text-gray-600 transition-colors hover:border-gray-300 hover:text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300 dark:hover:text-white"
          >
            <Search size={13} />
            {activeFieldLabel}
            <ChevronDown size={13} />
          </button>
          {fieldMenuOpen && (
            <div
              onClick={(event) => event.stopPropagation()}
              className="absolute left-0 top-full z-30 mt-1 w-36 rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg dark:border-gray-700 dark:bg-gray-800"
            >
              {FIELD_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => {
                    setField(option.value);
                    setFieldMenuOpen(false);
                    setPage(1);
                  }}
                  className={clsx(
                    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors',
                    field === option.value
                      ? 'bg-blue-50 font-medium text-blue-600 dark:bg-blue-900/25 dark:text-blue-300'
                      : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={keywordInput}
            onChange={(event) => setKeywordInput(event.target.value)}
            placeholder={`搜索 ${activeFieldLabel}…`}
            aria-label="搜索优惠码记录"
            className="h-9 w-full rounded-xl border border-gray-200 bg-gray-50 pl-8 pr-8 text-xs text-gray-900 outline-none transition-colors placeholder:text-gray-400 focus:border-blue-500 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
          />
          {keywordInput && (
            <button
              type="button"
              onClick={() => {
                setKeywordInput('');
                setKeyword('');
              }}
              aria-label="清空搜索"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 transition-colors hover:text-gray-700 dark:hover:text-gray-200"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
        <div className="min-h-[400px] overflow-x-auto">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-gray-50 text-xs font-medium text-gray-500 dark:bg-gray-800/50 dark:text-gray-400">
              <tr>
                <th className="px-5 py-3.5 font-semibold">用户</th>
                <th className="px-5 py-3.5 font-semibold">优惠码</th>
                <th className="px-5 py-3.5 text-right font-semibold">原价</th>
                <th className="px-5 py-3.5 text-right font-semibold">折扣</th>
                <th className="px-5 py-3.5 text-right font-semibold">实付</th>
                <th className="px-5 py-3.5 font-semibold">关联套餐 / 流水</th>
                <th className="px-5 py-3.5 text-right font-semibold">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-20 text-center text-gray-500 dark:text-gray-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Loader2 size={22} className="animate-spin text-gray-300 dark:text-gray-600" />
                      <span className="text-xs">加载数据中...</span>
                    </div>
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-24 text-center text-gray-500 dark:text-gray-400">
                    <div className="flex flex-col items-center justify-center gap-2 opacity-60">
                      <Receipt size={30} className="mb-2 text-gray-300 dark:text-gray-600" />
                      <span className="text-sm">暂无优惠码使用记录</span>
                    </div>
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr
                    key={row.id}
                    data-usage-row={row.id}
                    className="group transition-colors hover:bg-gray-50 dark:hover:bg-gray-800/50"
                  >
                    <td className="px-5 py-3.5 align-middle">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-500/12 text-[10px] font-bold text-blue-600 dark:text-blue-400">
                          {(row.user?.name ?? '?')[0].toUpperCase()}
                        </div>
                        {row.user ? (
                          <span className="text-xs font-medium text-gray-900 transition-colors hover:text-blue-600 dark:text-white dark:hover:text-blue-400">
                            {row.user.name}
                          </span>
                        ) : (
                          <span className="text-xs text-gray-400 dark:text-gray-500">—</span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 align-middle">
                      <div className="flex items-center gap-2">
                        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-amber-500/12">
                          <Tag size={12} className="text-amber-500 dark:text-amber-400" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center">
                            <span className="truncate font-mono text-xs font-semibold tracking-wider text-gray-900 dark:text-white">
                              {row.coupon_code}
                            </span>
                            <button
                              type="button"
                              onClick={() => void copy(row.coupon_code, '优惠码')}
                              aria-label="复制优惠码"
                              className="ml-1.5 text-gray-400 opacity-0 transition-opacity hover:text-gray-700 group-hover:opacity-100 focus:opacity-100 dark:hover:text-gray-200"
                            >
                              <Copy size={12} />
                            </button>
                          </div>
                          <p className="mt-0.5 max-w-[120px] truncate font-mono text-[10px] text-gray-400 dark:text-gray-500">
                            ID {row.coupon_id}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <span className="text-xs tabular-nums text-gray-500 line-through dark:text-gray-400">
                        {money(row.original_amount, walletSymbol)}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <div className="flex flex-col items-end">
                        <span className="text-xs font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                          -{row.discount_percent}%
                        </span>
                        <span className="text-[10px] tabular-nums text-gray-400 dark:text-gray-500">
                          -{money(row.discount_amount, walletSymbol)}
                        </span>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <span className="text-xs font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                        {money(row.final_amount, walletSymbol)}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 align-middle">
                      <div className="space-y-1">
                        {row.plan_id ? (
                          <p className="max-w-[160px] truncate font-mono text-[10px] text-gray-500 dark:text-gray-400">
                            套餐: {row.plan_name ?? row.plan_id}
                          </p>
                        ) : null}
                        {row.fund_transaction_id ? (
                          <p
                            className="block max-w-[160px] truncate font-mono text-[10px] text-gray-500 dark:text-gray-400"
                            title={`流水 ${row.fund_transaction_id}`}
                          >
                            流水: {row.fund_transaction_id}
                          </p>
                        ) : null}
                        {!row.plan_id && !row.fund_transaction_id && (
                          <span className="text-xs text-gray-400 dark:text-gray-500">—</span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <div className="relative inline-block">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setMenuId(menuId === row.id ? null : row.id);
                          }}
                          aria-label={`记录 ${row.id} 的操作`}
                          aria-expanded={menuId === row.id}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 transition-all hover:bg-gray-100 hover:text-gray-800 dark:text-gray-500 dark:hover:bg-gray-800 dark:hover:text-gray-100"
                        >
                          <Ellipsis size={15} />
                        </button>
                        {menuId === row.id && (
                          <div
                            onClick={(event) => event.stopPropagation()}
                            className="absolute right-0 top-full z-30 mt-1 flex w-48 flex-col gap-0.5 rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg dark:border-gray-700 dark:bg-gray-800"
                          >
                            <button
                              type="button"
                              onClick={() => void copy(row.id, '记录 ID')}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
                            >
                              <Copy size={13} />
                              复制记录 ID
                            </button>
                            <button
                              type="button"
                              onClick={() => void copy(row.coupon_code, '优惠码')}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
                            >
                              <Copy size={13} />
                              复制优惠码
                            </button>
                            <button
                              type="button"
                              onClick={() => void copy(row.coupon_id, '优惠码 ID')}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
                            >
                              <Copy size={13} />
                              复制优惠码 ID
                            </button>
                            {row.fund_transaction_id ? (
                              <button
                                type="button"
                                onClick={() => void copy(row.fund_transaction_id, '流水 ID')}
                                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
                              >
                                <Copy size={13} />
                                复制流水 ID
                              </button>
                            ) : null}
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          page={page}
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
