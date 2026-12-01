'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import {
  BadgePercent,
  CheckCircle2,
  Copy,
  Ellipsis,
  Funnel,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  TriangleAlert,
  X,
  XCircle,
} from 'lucide-react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import Pagination from '@/components/ui/Pagination';
import { copyText } from '@/lib/client-copy';

type CouponRow = {
  id: number;
  code: string;
  discount_percent: number;
  total_count: number;
  used_count: number;
  remaining_count: number;
  is_active: boolean;
  applicable_plan_ids: number[];
  createdAt: string;
  updatedAt: string;
};

type PlanOption = { id: number; name: string };

/** Upstream caps issued coupons at 50,000 (`O = 5e4`). */
const MAX_TOTAL_COUNT = 50_000;

/** Upstream offers a single searchable field (`I = [{ label: "优惠码", value: "code" }]`). */
const FIELD_OPTIONS = [{ label: '优惠码', value: 'code' }];

const STATUS_OPTIONS = [
  { value: 'true', label: '启用' },
  { value: 'false', label: '禁用' },
];

const inputClass =
  'w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm text-gray-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-700 dark:bg-gray-900 dark:text-white';

function StatusBadge({ active }: { active: boolean }) {
  return active ? (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-300">
      <CheckCircle2 size={13} />
      启用
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300">
      <XCircle size={13} />
      禁用
    </span>
  );
}

/**
 * Plan scope picker mirrors upstream's 全部套餐 / 指定套餐 segmented switch plus
 * the per-plan checkbox grid (finance-coupons `se()`).
 */
function PlanScopeField({
  plans,
  appliesToAll,
  selectedPlanIds,
  onModeChange,
  onSelectedPlanIdsChange,
}: {
  plans: PlanOption[];
  appliesToAll: boolean;
  selectedPlanIds: number[];
  onModeChange: (appliesToAll: boolean) => void;
  onSelectedPlanIdsChange: (ids: number[]) => void;
}) {
  function toggle(id: number) {
    onSelectedPlanIdsChange(
      selectedPlanIds.includes(id)
        ? selectedPlanIds.filter((x) => x !== id)
        : [...selectedPlanIds, id],
    );
  }

  return (
    <div className="space-y-2">
      <label className="text-xs font-medium text-gray-500 dark:text-gray-400">可用套餐</label>
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1 dark:border-gray-700 dark:bg-gray-900">
        {[
          { label: '全部套餐', value: true },
          { label: '指定套餐', value: false },
        ].map((option) => (
          <button
            key={option.label}
            type="button"
            onClick={() => onModeChange(option.value)}
            className={clsx(
              'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
              appliesToAll === option.value
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-gray-500 hover:bg-white hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200',
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      {appliesToAll ? (
        <p className="text-[11px] leading-relaxed text-gray-400 dark:text-gray-500">
          适用于当前及未来新增的全部个人、代理商套餐。
        </p>
      ) : plans.length === 0 ? (
        <p className="text-[11px] text-gray-400 dark:text-gray-500">暂无可配置套餐</p>
      ) : (
        <div className="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-gray-200 bg-white p-2 dark:border-gray-700 dark:bg-[#161b22]">
          {plans.map((plan) => (
            <label
              key={plan.id}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-gray-700 transition-colors hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-800"
            >
              <input
                type="checkbox"
                checked={selectedPlanIds.includes(plan.id)}
                onChange={() => toggle(plan.id)}
                className="h-3.5 w-3.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-900"
              />
              <span className="truncate">{plan.name}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export default function CouponListTab() {
  const [rows, setRows] = useState<CouponRow[]>([]);
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [total, setTotal] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [keywordInput, setKeywordInput] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    code: '',
    discount_percent: '10',
    total_count: '100',
    is_active: true,
    appliesToAll: true,
    planIds: [] as number[],
  });
  const [createPending, setCreatePending] = useState(false);

  const [editTarget, setEditTarget] = useState<CouponRow | null>(null);
  const [editForm, setEditForm] = useState({
    total_count: '0',
    is_active: true,
    appliesToAll: true,
    planIds: [] as number[],
  });
  const [editPending, setEditPending] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CouponRow | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [menuId, setMenuId] = useState<number | null>(null);
  const [fieldMenuOpen, setFieldMenuOpen] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);

  const hasFilters = !!keyword || statusFilter !== '';
  const planNames = useMemo(() => new Map(plans.map((p) => [p.id, p.name])), [plans]);
  const activeFieldLabel = FIELD_OPTIONS[0].label;
  const activeStatusLabel = STATUS_OPTIONS.find((option) => option.value === statusFilter)?.label;

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axios.get('/api/admin/coupons', {
        params: {
          page,
          pageSize,
          ...(keyword ? { code: keyword } : {}),
          ...(statusFilter ? { is_active: statusFilter } : {}),
        },
      });
      setRows(res.data?.data?.list ?? []);
      setTotal(res.data?.data?.total ?? 0);
    } catch {
      toast.error('加载优惠码失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, keyword, statusFilter]);

  useEffect(() => {
    void fetchRows();
  }, [fetchRows]);

  useEffect(() => {
    setPage(1);
  }, [keyword, statusFilter, pageSize]);

  // Upstream filters as you type (`onChange` -> state -> refetch); debounce so we
  // keep the same feel without a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setKeyword(keywordInput.trim()), 250);
    return () => clearTimeout(timer);
  }, [keywordInput]);

  useEffect(() => {
    let cancelled = false;
    axios
      .get('/api/admin/plans')
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res.data) ? res.data : res.data?.data ?? [];
        // Upstream only offers personal/family subscription plans as scopes.
        setPlans(
          list
            .filter((plan: any) => plan.isActive !== false)
            .map((plan: any) => ({ id: Number(plan.id), name: String(plan.name) })),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!menuId && !fieldMenuOpen && !statusMenuOpen) return;
    const close = () => {
      setMenuId(null);
      setFieldMenuOpen(false);
      setStatusMenuOpen(false);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuId, fieldMenuOpen, statusMenuOpen]);

  async function copyCode(code: string) {
    const copied = await copyText(code);
    copied ? toast.success('优惠码已复制') : toast.error('复制失败，请手动复制');
  }

  function openCreate() {
    setCreateForm({
      code: '',
      discount_percent: '10',
      total_count: '100',
      is_active: true,
      appliesToAll: true,
      planIds: [],
    });
    setCreateOpen(true);
  }

  function openEdit(row: CouponRow) {
    setEditForm({
      total_count: String(row.total_count),
      is_active: row.is_active,
      appliesToAll: row.applicable_plan_ids.length === 0,
      planIds: [...row.applicable_plan_ids],
    });
    setEditTarget(row);
  }

  async function submitCreate() {
    const code = createForm.code.trim().toUpperCase();
    const percent = Number(createForm.discount_percent);
    const total_count = Number(createForm.total_count);

    if (!code) return toast.error('请填写优惠码');
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
      return toast.error('折扣比例须在 0–100 之间');
    }
    if (!Number.isInteger(total_count) || total_count < 1 || total_count > MAX_TOTAL_COUNT) {
      return toast.error(`发行数量须在 1–${MAX_TOTAL_COUNT.toLocaleString()} 之间`);
    }
    if (!createForm.appliesToAll && createForm.planIds.length === 0) {
      return toast.error('请至少选择一个可用套餐');
    }

    setCreatePending(true);
    try {
      const res = await axios.post('/api/admin/coupons', {
        code,
        discount_percent: percent,
        total_count,
        is_active: createForm.is_active,
        applicable_plan_ids: createForm.appliesToAll ? [] : createForm.planIds,
      });
      if (res.data?.ok === false) {
        toast.error(res.data?.msg ?? '操作失败');
        return;
      }
      toast.success('优惠码创建成功');
      setCreateOpen(false);
      setPage(1);
      void fetchRows();
    } catch (error: any) {
      toast.error(error?.response?.data?.msg ?? error?.response?.data?.error ?? '网络请求失败');
    } finally {
      setCreatePending(false);
    }
  }

  async function submitEdit() {
    if (!editTarget) return;
    const total_count = Number(editForm.total_count);
    if (!Number.isInteger(total_count) || total_count < 1 || total_count > MAX_TOTAL_COUNT) {
      return toast.error(`发行数量须在 1–${MAX_TOTAL_COUNT.toLocaleString()} 之间`);
    }
    if (total_count < editTarget.used_count) {
      return toast.error(`发行数量不能少于已使用的 ${editTarget.used_count} 次`);
    }
    if (!editForm.appliesToAll && editForm.planIds.length === 0) {
      return toast.error('请至少选择一个可用套餐');
    }

    setEditPending(true);
    try {
      const res = await axios.put(`/api/admin/coupons/${editTarget.id}`, {
        total_count,
        is_active: editForm.is_active,
        applicable_plan_ids: editForm.appliesToAll ? [] : editForm.planIds,
      });
      if (res.data?.ok === false) {
        toast.error(res.data?.msg ?? '操作失败');
        return;
      }
      toast.success('优惠码已更新');
      setEditTarget(null);
      void fetchRows();
    } catch (error: any) {
      toast.error(error?.response?.data?.msg ?? error?.response?.data?.error ?? '网络请求失败');
    } finally {
      setEditPending(false);
    }
  }

  async function submitDelete() {
    if (!deleteTarget) return;
    if (deleteTarget.used_count > 0) {
      return toast.error('已使用的优惠码不能删除，请改为停用');
    }
    setDeletePending(true);
    try {
      await axios.delete(`/api/admin/coupons/${deleteTarget.id}`);
      toast.success('优惠码已删除');
      setDeleteTarget(null);
      void fetchRows();
    } catch (error: any) {
      toast.error(error?.response?.data?.msg ?? '删除失败');
    } finally {
      setDeletePending(false);
    }
  }

  async function disableInstead() {
    if (!deleteTarget) return;
    setDeletePending(true);
    try {
      const res = await axios.put(`/api/admin/coupons/${deleteTarget.id}`, { is_active: false });
      if (res.data?.ok === false) {
        toast.error(res.data?.msg ?? '操作失败');
        return;
      }
      toast.success('优惠码已停用，兑换记录已保留');
      setDeleteTarget(null);
      void fetchRows();
    } catch (error: any) {
      toast.error(error?.response?.data?.msg ?? '停用失败');
    } finally {
      setDeletePending(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">优惠码</h2>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">创建、查看与管理所有优惠码</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchRows()}
            disabled={loading}
            aria-label="刷新优惠码列表"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-gray-200 text-gray-500 transition-all hover:border-gray-300 hover:bg-gray-50 hover:text-gray-800 disabled:opacity-40 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-xs font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Plus size={15} />
            创建优惠码
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setStatusMenuOpen(false);
              setFieldMenuOpen((open) => !open);
            }}
            aria-label="选择筛选字段"
            aria-expanded={fieldMenuOpen}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-gray-200 bg-gray-50 px-3 text-xs font-medium text-gray-600 transition-colors hover:border-gray-300 hover:text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300 dark:hover:text-white"
          >
            <Funnel size={13} />
            {activeFieldLabel}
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
                  onClick={() => setFieldMenuOpen(false)}
                  className="flex w-full items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-left text-xs font-medium text-blue-600 transition-colors dark:bg-blue-900/25 dark:text-blue-300"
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
            aria-label="搜索优惠码"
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
        <div className="relative">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setFieldMenuOpen(false);
              setStatusMenuOpen((open) => !open);
            }}
            aria-label="筛选启用状态"
            aria-expanded={statusMenuOpen}
            className={clsx(
              'inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors',
              statusFilter
                ? 'border-blue-300 bg-blue-50 text-blue-600 dark:border-blue-800 dark:bg-blue-900/25 dark:text-blue-300'
                : 'border-gray-200 bg-gray-50 text-gray-600 hover:border-gray-300 hover:text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300 dark:hover:text-white',
            )}
          >
            {statusFilter ? `启用状态: ${activeStatusLabel}` : '启用状态'}
          </button>
          {statusMenuOpen && (
            <div
              onClick={(event) => event.stopPropagation()}
              className="absolute left-0 top-full z-30 mt-1 w-32 rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg dark:border-gray-700 dark:bg-gray-800"
            >
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('');
                  setStatusMenuOpen(false);
                  setPage(1);
                }}
                className={clsx(
                  'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors',
                  statusFilter === ''
                    ? 'bg-blue-50 font-medium text-blue-600 dark:bg-blue-900/25 dark:text-blue-300'
                    : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100',
                )}
              >
                全部
              </button>
              {STATUS_OPTIONS.map((option) => (
            <button
              key={option.value || 'all'}
              type="button"
                  onClick={() => {
                    setStatusFilter(option.value);
                    setStatusMenuOpen(false);
                    setPage(1);
                  }}
              className={clsx(
                    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors',
                    statusFilter === option.value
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
        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              setKeywordInput('');
              setKeyword('');
              setStatusFilter('');
              setPage(1);
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-gray-200 bg-gray-50 px-3 text-xs text-gray-500 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-600 dark:border-gray-700 dark:text-gray-400 dark:hover:border-red-900/40 dark:hover:bg-red-900/20 dark:hover:text-red-300"
          >
            <X size={13} />
            清空
          </button>
        )}
      </div>

      <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
        <div className="min-h-[400px] overflow-x-auto">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-gray-50 text-xs font-medium text-gray-500 dark:bg-gray-800/50 dark:text-gray-400">
              <tr>
                <th className="px-5 py-3.5 font-semibold">优惠码</th>
                <th className="px-5 py-3.5 text-right font-semibold">折扣 (%)</th>
                <th className="px-5 py-3.5 text-right font-semibold">已用 / 总量</th>
                <th className="px-5 py-3.5 text-right font-semibold">剩余</th>
                <th className="px-5 py-3.5 font-semibold">可用套餐</th>
                <th className="px-5 py-3.5 font-semibold">状态</th>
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
                      <Tag size={30} className="mb-2 text-gray-300 dark:text-gray-600" />
                      <span className="text-sm">暂无优惠码数据</span>
                    </div>
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr
                    key={row.id}
                    data-coupon-row={row.id}
                    className="group transition-colors hover:bg-gray-50 dark:hover:bg-gray-800/50"
                  >
                    <td className="px-5 py-3.5 align-middle">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/12 text-amber-500 dark:text-amber-400">
                          <BadgePercent size={14} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-mono text-xs font-semibold tracking-wider text-gray-900 dark:text-white">
                              {row.code}
                            </span>
                            <button
                              type="button"
                              onClick={() => void copyCode(row.code)}
                              aria-label={`复制优惠码 ${row.code}`}
                              className="text-gray-400 opacity-0 transition-opacity hover:text-gray-700 group-hover:opacity-100 focus:opacity-100 dark:hover:text-gray-200"
                            >
                              <Copy size={12} />
                            </button>
                          </div>
                          <p className="mt-0.5 font-mono text-[10px] text-gray-400 dark:text-gray-500">
                            ID {row.id}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <span className="text-xs font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                        {row.discount_percent}%
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <span className="text-xs tabular-nums">
                        <span className="font-semibold text-blue-600 dark:text-blue-400">{row.used_count}</span>
                        <span className="mx-1 text-gray-300 dark:text-gray-600">/</span>
                        <span className="text-gray-900 dark:text-white">{row.total_count}</span>
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <span
                        className={clsx(
                          'text-xs font-semibold tabular-nums',
                          row.remaining_count === 0
                            ? 'text-red-500 dark:text-red-400'
                            : 'text-emerald-600 dark:text-emerald-400',
                        )}
                      >
                        {row.remaining_count}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 align-middle">
                      {row.applicable_plan_ids.length === 0 ? (
                        <span className="text-xs text-gray-900 dark:text-white">全部套餐</span>
                      ) : (
                        <span
                          className="text-xs text-gray-500 dark:text-gray-400"
                          title={row.applicable_plan_ids.map((id) => planNames.get(id) ?? id).join('、')}
                        >
                          {row.applicable_plan_ids.length} 个套餐
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 align-middle">
                      <StatusBadge active={row.is_active} />
                    </td>
                    <td className="px-5 py-3.5 text-right align-middle">
                      <div className="relative inline-block">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setMenuId(menuId === row.id ? null : row.id);
                          }}
                          aria-label={`优惠码 ${row.code} 的操作`}
                          aria-expanded={menuId === row.id}
                          className="flex h-7 w-7 items-center justify-center rounded-lg text-gray-400 transition-all hover:bg-gray-100 hover:text-gray-800 dark:text-gray-500 dark:hover:bg-gray-800 dark:hover:text-gray-100"
                        >
                          <Ellipsis size={15} />
                        </button>
                        {menuId === row.id && (
                          <div
                            onClick={(event) => event.stopPropagation()}
                            className="absolute right-0 top-full z-30 mt-1 flex w-36 flex-col gap-0.5 rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg dark:border-gray-700 dark:bg-gray-800"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setMenuId(null);
                                openEdit(row);
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
                            >
                              <Pencil size={13} />
                              编辑
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMenuId(null);
                                setDeleteTarget(row);
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-red-500 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
                            >
                              <Trash2 size={13} />
                              删除
                            </button>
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

      <Modal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title="创建优惠码"
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={createPending}>
              取消
            </Button>
            <Button onClick={submitCreate} disabled={createPending}>
              {createPending ? '创建中…' : '确认创建'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-xs text-gray-500 dark:text-gray-400">填写优惠码基本信息</p>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-gray-600 dark:text-gray-300" htmlFor="coupon-create-code">
              优惠码 <span className="text-red-500">*</span>
            </label>
            <input
              id="coupon-create-code"
              value={createForm.code}
              onChange={(event) => setCreateForm({ ...createForm, code: event.target.value.toUpperCase() })}
              placeholder="例如：SPRING25"
              className={clsx(inputClass, 'h-9 font-mono tracking-wider')}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-gray-600 dark:text-gray-300" htmlFor="coupon-create-percent">
              折扣比例 (%) <span className="text-red-500">*</span>
            </label>
            <input
              id="coupon-create-percent"
              type="number"
              min={0.01}
              max={100}
              step={0.01}
              value={createForm.discount_percent}
              onChange={(event) => setCreateForm({ ...createForm, discount_percent: event.target.value })}
              placeholder="例如：25.5"
              className={clsx(inputClass, 'h-9')}
            />
            <p className="text-[10px] leading-relaxed text-gray-400 dark:text-gray-500">
              例如填写 25.5 代表打 74.5 折。
            </p>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-gray-600 dark:text-gray-300" htmlFor="coupon-create-total">
              发行数量 <span className="text-red-500">*</span>
            </label>
            <input
              id="coupon-create-total"
              type="number"
              min={1}
              max={MAX_TOTAL_COUNT}
              step={1}
              value={createForm.total_count}
              onChange={(event) => setCreateForm({ ...createForm, total_count: event.target.value })}
              placeholder="例如：100"
              className={clsx(inputClass, 'h-9')}
            />
          </div>
          <div className="flex items-center justify-between rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 dark:border-gray-700 dark:bg-gray-900">
            <div>
              <p className="text-xs font-medium text-gray-800 dark:text-gray-200">启用状态</p>
              <p className="mt-0.5 text-[10px] text-gray-400 dark:text-gray-500">禁用后优惠码不可被使用</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={createForm.is_active}
              aria-label="启用状态"
              onClick={() => setCreateForm({ ...createForm, is_active: !createForm.is_active })}
              className={clsx(
                'relative h-6 w-11 rounded-full transition-colors',
                createForm.is_active ? 'bg-blue-600' : 'bg-gray-300 dark:bg-gray-700',
              )}
            >
              <span
                className={clsx(
                  'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform',
                  createForm.is_active ? 'translate-x-5' : 'translate-x-0.5',
                )}
              />
            </button>
          </div>
          <PlanScopeField
            plans={plans}
            appliesToAll={createForm.appliesToAll}
            selectedPlanIds={createForm.planIds}
            onModeChange={(value) => setCreateForm({ ...createForm, appliesToAll: value })}
            onSelectedPlanIdsChange={(ids) => setCreateForm({ ...createForm, planIds: ids })}
          />
        </div>
      </Modal>

      <Modal
        isOpen={!!editTarget}
        onClose={() => setEditTarget(null)}
        title="编辑优惠码"
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditTarget(null)} disabled={editPending}>
              取消
            </Button>
            <Button onClick={submitEdit} disabled={editPending}>
              {editPending ? '保存中…' : '保存修改'}
            </Button>
          </>
        }
      >
        {editTarget && (
          <div className="space-y-4">
            <div className="space-y-2 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-xs dark:border-gray-700 dark:bg-gray-900">
              <div className="flex items-center justify-between">
                <span className="text-gray-500 dark:text-gray-400">优惠码</span>
                <span className="font-mono font-medium tracking-wider text-gray-900 dark:text-white">
                  {editTarget.code}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-gray-500 dark:text-gray-400">折扣比例</span>
                <span className="font-medium text-amber-600 dark:text-amber-400">{editTarget.discount_percent}% off</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-gray-500 dark:text-gray-400">已使用 / 剩余</span>
                <span className="font-medium tabular-nums text-gray-900 dark:text-white">
                  {editTarget.used_count} / {editTarget.remaining_count}
                </span>
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-gray-600 dark:text-gray-300" htmlFor="coupon-edit-total">
                发行总数
              </label>
              <input
                id="coupon-edit-total"
                type="number"
                min={editTarget.used_count || 1}
                max={MAX_TOTAL_COUNT}
                step={1}
                value={editForm.total_count}
                onChange={(event) => setEditForm({ ...editForm, total_count: event.target.value })}
                className={clsx(inputClass, 'h-9')}
              />
              <p className="text-[10px] text-gray-400 dark:text-gray-500">
                不能少于已使用的 {editTarget.used_count} 次。
              </p>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 dark:border-gray-700 dark:bg-gray-900">
              <div>
                <p className="text-xs font-medium text-gray-800 dark:text-gray-200">启用状态</p>
                <p className="mt-0.5 text-[10px] text-gray-400 dark:text-gray-500">禁用后优惠码不可被使用</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={editForm.is_active}
                aria-label="启用状态"
                onClick={() => setEditForm({ ...editForm, is_active: !editForm.is_active })}
                className={clsx(
                  'relative h-6 w-11 rounded-full transition-colors',
                  editForm.is_active ? 'bg-blue-600' : 'bg-gray-300 dark:bg-gray-700',
                )}
              >
                <span
                  className={clsx(
                    'absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform',
                    editForm.is_active ? 'translate-x-5' : 'translate-x-0.5',
                  )}
                />
              </button>
            </div>
            <PlanScopeField
              plans={plans}
              appliesToAll={editForm.appliesToAll}
              selectedPlanIds={editForm.planIds}
              onModeChange={(value) => setEditForm({ ...editForm, appliesToAll: value })}
              onSelectedPlanIdsChange={(ids) => setEditForm({ ...editForm, planIds: ids })}
            />
          </div>
        )}
      </Modal>

      <Modal
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="删除优惠码"
        footer={
          deleteTarget?.used_count ? (
            <>
              <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deletePending}>
                取消
              </Button>
              <Button variant="danger" onClick={disableInstead} disabled={deletePending}>
                {deletePending ? '停用中…' : '改为停用'}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deletePending}>
                取消
              </Button>
              <Button variant="danger" onClick={submitDelete} disabled={deletePending}>
                {deletePending ? '删除中…' : '确认删除'}
              </Button>
            </>
          )
        }
      >
        {deleteTarget && (
          <div className="space-y-3">
            <div className={clsx(
              'flex items-start gap-3 rounded-xl border px-4 py-3',
              deleteTarget.used_count
                ? 'border-amber-200 bg-amber-50 dark:border-amber-900/40 dark:bg-amber-900/15'
                : 'border-red-200 bg-red-50 dark:border-red-900/40 dark:bg-red-900/15',
            )}>
              <TriangleAlert
                size={16}
                className={clsx(
                  'mt-0.5 shrink-0',
                  deleteTarget.used_count
                    ? 'text-amber-500 dark:text-amber-400'
                    : 'text-red-500 dark:text-red-400',
                )}
              />
              <div className="text-xs">
                <p className={clsx(
                  'font-medium',
                  deleteTarget.used_count
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-red-700 dark:text-red-300',
                )}>
                  {deleteTarget.used_count ? '已有兑换记录，不能删除' : '此操作不可撤销'}
                </p>
                <p className={clsx(
                  'mt-0.5 leading-relaxed',
                  deleteTarget.used_count
                    ? 'text-amber-600/80 dark:text-amber-300/70'
                    : 'text-red-600/80 dark:text-red-300/70',
                )}>
                  {deleteTarget.used_count
                    ? `该优惠码已被使用 ${deleteTarget.used_count} 次。为保证财务与兑换记录完整，请改为停用。`
                    : '删除后该优惠码将无法再被使用，且无法恢复。'}
                </p>
              </div>
            </div>
            <div className="space-y-2 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-xs dark:border-gray-700 dark:bg-gray-900">
              <div className="flex items-center justify-between">
                <span className="text-gray-500 dark:text-gray-400">优惠码</span>
                <span className="font-mono font-medium tracking-wider text-gray-900 dark:text-white">
                  {deleteTarget.code}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-gray-500 dark:text-gray-400">折扣比例</span>
                <span className="font-medium text-amber-600 dark:text-amber-400">
                  {deleteTarget.discount_percent}% off
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-gray-500 dark:text-gray-400">已使用次数</span>
                <span className="font-medium text-gray-900 dark:text-white">{deleteTarget.used_count}</span>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
