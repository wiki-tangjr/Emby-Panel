'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Gauge,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import axios from 'axios';
import toast from 'react-hot-toast';
import Modal from '@/components/ui/Modal';
import ActionButtons from '@/components/ui/ActionButtons';
import Button from '@/components/ui/Button';
import Pagination from '@/components/ui/Pagination';
import DateTimePicker from '@/components/ui/DateTimePicker';

type MemberRow = {
  actionId: string;
  id: string | null;
  localId: number | null;
  uhdMemberId: string | null;
  name: string;
  email: string | null;
  role: string | null;
  planName: string | null;
  inviterName: string | null;
  note: string | null;
  balance: number | null;
  expireAt: string | null;
  trafficLimitGb: number;
  trafficUsedMb: number;
  renewDay: number | null;
  sessionCount: number | null;
  expired: boolean;
  mirrored: boolean;
  createdAt: string | null;
};

type MemberStats = {
  members: number;
  usedMb: number | null;
  totalMb: number | null;
  expired: number | null;
};

const emptyStats: MemberStats = { members: 0, usedMb: null, totalMb: null, expired: null };

const expiredOptions = [
  { value: 'all', label: '全部状态' },
  { value: 'false', label: '未到期' },
  { value: 'true', label: '已到期' },
];

const inputClass =
  'w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm text-gray-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-600 dark:bg-gray-700 dark:text-white';

function formatGb(mb: number | null) {
  if (mb == null) return '—';
  const gb = mb / 1024;
  if (gb >= 1024) return `${(gb / 1024).toFixed(2)} TB`;
  return `${gb.toFixed(gb >= 100 ? 0 : 1)} GB`;
}

function formatDateTime(value: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function remainingDays(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return Math.ceil((date.getTime() - Date.now()) / 86400000);
}

function toPickerValue(value: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function AdminMembersPage() {
  const [rows, setRows] = useState<MemberRow[]>([]);
  const [stats, setStats] = useState<MemberStats>(emptyStats);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [expiredFilter, setExpiredFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [degraded, setDegraded] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    password: '',
    trafficLimit: '300',
    expireMode: 'days',
    days: '30',
    expireAt: '',
  });

  const [editTarget, setEditTarget] = useState<MemberRow | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editForm, setEditForm] = useState({
    password: '',
    expireMode: 'none',
    days: '30',
    expireAt: '',
    trafficLimit: '',
    trafficUsed: '',
  });

  const [deleteTarget, setDeleteTarget] = useState<MemberRow | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);

  const fetchMembers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axios.get('/api/admin/members', {
        params: {
          page,
          pageSize,
          query: search,
          expired: expiredFilter === 'all' ? undefined : expiredFilter,
        },
      });
      setRows(res.data.list || []);
      setTotal(res.data.total || 0);
      setStats(res.data.stats || emptyStats);
      setDegraded(Boolean(res.data.degraded));
    } catch (error: any) {
      toast.error(error?.response?.data?.error || '加载代理商下级用户失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, search, expiredFilter]);

  useEffect(() => {
    fetchMembers();
  }, [fetchMembers]);

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    setPage(1);
    setSearch(query.trim());
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await axios.post('/api/admin/sync-users');
      const s = res.data?.stats || {};
      toast.success(`同步完成：新增 ${s.created ?? 0}，更新 ${s.updated ?? 0}`);
      await fetchMembers();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || '同步下级用户失败');
    } finally {
      setSyncing(false);
    }
  };

  const openCreate = () => {
    setCreateForm({ name: '', password: '', trafficLimit: '300', expireMode: 'days', days: '30', expireAt: '' });
    setCreateOpen(true);
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const payload: any = {
      name: createForm.name.trim(),
      password: createForm.password,
      trafficLimit: Number(createForm.trafficLimit),
    };
    if (createForm.expireMode === 'expireAt') {
      if (!createForm.expireAt) {
        toast.error('请选择到期时间');
        return;
      }
      payload.expireAt = createForm.expireAt;
    } else {
      payload.days = Number(createForm.days);
    }

    setCreateSubmitting(true);
    try {
      const res = await axios.post('/api/admin/members', payload);
      toast.success(res.data?.message || '下级用户已创建');
      setCreateOpen(false);
      setPage(1);
      await fetchMembers();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || '创建下级用户失败');
    } finally {
      setCreateSubmitting(false);
    }
  };

  const openEdit = (row: MemberRow) => {
    setEditTarget(row);
    setEditForm({
      password: '',
      expireMode: 'none',
      days: '30',
      expireAt: toPickerValue(row.expireAt),
      trafficLimit: row.trafficLimitGb ? String(row.trafficLimitGb) : '',
      trafficUsed: '',
    });
  };

  const handleEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editTarget) return;

    const payload: Record<string, any> = {};
    if (editForm.password.trim()) payload.password = editForm.password.trim();
    if (editForm.expireMode === 'days') payload.days = Number(editForm.days);
    if (editForm.expireMode === 'expireAt') payload.expireAt = editForm.expireAt;
    if (editForm.trafficLimit !== '') payload.trafficLimit = Number(editForm.trafficLimit);
    if (editForm.trafficUsed !== '') payload.trafficUsed = Number(editForm.trafficUsed);

    if (Object.keys(payload).length === 0) {
      toast.error('请至少修改一项内容');
      return;
    }
    if (payload.days === 0 && !payload.expireAt) {
      toast.error('续期天数不能为 0');
      return;
    }

    setEditSubmitting(true);
    try {
      await axios.put(`/api/members/${editTarget.actionId}`, payload);
      toast.success('下级用户已更新');
      setEditTarget(null);
      await fetchMembers();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || '更新下级用户失败');
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleteSubmitting(true);
    try {
      await axios.delete(`/api/members/${deleteTarget.actionId}`);
      toast.success('下级用户已删除');
      setDeleteTarget(null);
      await fetchMembers();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || '删除下级用户失败');
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const usedPercent =
    stats.totalMb && stats.usedMb != null ? Math.min(100, (stats.usedMb / stats.totalMb) * 100) : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">代理商下级用户</h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            管理代理商下级用户的账号、续期、流量与本地留存数据
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleSync}
            disabled={syncing}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600 transition hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            {syncing ? <Loader2 size={18} className="animate-spin" /> : <Database size={18} />}
            同步下级用户
          </button>
          <button
            onClick={openCreate}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-white transition-colors hover:bg-blue-700"
          >
            <Plus size={18} />
            创建下级用户
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={Users} label="下级用户总数" value={String(stats.members ?? 0)} tone="blue" />
        <StatCard icon={Gauge} label="已用流量" value={formatGb(stats.usedMb)} tone="purple" />
        <StatCard icon={Database} label="流量配额" value={formatGb(stats.totalMb)} tone="sky" />
        <StatCard icon={AlertTriangle} label="已到期下级用户" value={String(stats.expired ?? 0)} tone="gray" />
      </div>

      {usedPercent != null && (
        <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="text-gray-500 dark:text-gray-400">代理流量使用</span>
            <span className="font-semibold text-gray-900 dark:text-white">{usedPercent.toFixed(1)}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-indigo-500 transition-all duration-500"
              style={{ width: `${usedPercent}%` }}
            />
          </div>
        </div>
      )}

      {degraded && (
        <div className="flex items-start gap-3 rounded-2xl border border-orange-200 bg-orange-50 p-4 text-sm text-orange-800 dark:border-orange-900/40 dark:bg-orange-900/20 dark:text-orange-200">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-semibold">服务暂时不可用，当前展示本地留存备份数据</p>
            <p className="mt-1 text-orange-700 dark:text-orange-300">
              创建、续期与删除需要服务在线才能生效，请稍后重试或检查「系统配置 → 服务连接」。
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#161b22] lg:flex-row lg:items-center lg:justify-between">
        <form onSubmit={submitSearch} className="relative w-full lg:max-w-md">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索下级用户用户名"
            className="w-full rounded-xl border border-gray-200 bg-gray-50 py-2.5 pl-9 pr-4 text-sm text-gray-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
          />
        </form>
        <div className="flex flex-col gap-3 sm:flex-row">
          <select
            value={expiredFilter}
            onChange={(event) => {
              setExpiredFilter(event.target.value);
              setPage(1);
            }}
            className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
          >
            {expiredOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            onClick={() => fetchMembers()}
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-gray-200 px-4 py-2.5 text-sm font-medium text-gray-600 transition hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            刷新
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 font-medium text-gray-500 dark:bg-gray-800/50 dark:text-gray-400">
              <tr>
                <th className="px-6 py-4 whitespace-nowrap">下级用户</th>
                <th className="px-6 py-4 whitespace-nowrap">到期时间</th>
                <th className="px-6 py-4 whitespace-nowrap min-w-[180px]">流量使用</th>
                <th className="px-6 py-4 whitespace-nowrap">重置日</th>
                <th className="px-6 py-4 whitespace-nowrap">会话数</th>
                <th className="px-6 py-4 whitespace-nowrap">状态</th>
                <th className="px-6 py-4 whitespace-nowrap text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      正在加载代理商下级用户...
                    </span>
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-gray-500 dark:text-gray-400">
                    暂无代理商下级用户
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const percent =
                    row.trafficLimitGb > 0 ? Math.min(100, (row.trafficUsedMb / 1024 / row.trafficLimitGb) * 100) : 0;
                  const days = remainingDays(row.expireAt);
                  return (
                    <tr key={row.actionId} className="group transition-colors hover:bg-gray-50/60 dark:hover:bg-gray-700/30">
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-indigo-700 text-sm font-bold text-white">
                            {row.name.charAt(0).toUpperCase()}
                          </div>
                          <div className="flex flex-col">
                            <span className="font-semibold text-gray-900 dark:text-white">{row.name}</span>
                            <span className="font-mono text-xs text-gray-400 dark:text-gray-500">
                              {row.uhdMemberId || `本地 #${row.localId ?? '—'}`}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex flex-col">
                          <span className="text-gray-900 dark:text-white">{formatDateTime(row.expireAt)}</span>
                          {days != null && (
                            <span
                              className={`text-xs ${
                                days <= 0
                                  ? 'text-red-500 dark:text-red-400'
                                  : days < 7
                                    ? 'text-orange-500 dark:text-orange-400'
                                    : 'text-gray-400 dark:text-gray-500'
                              }`}
                            >
                              {days <= 0 ? '已到期' : `剩余 ${days} 天`}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex flex-col gap-1.5">
                          <span className="text-gray-700 dark:text-gray-300">
                            {formatGb(row.trafficUsedMb)} / {row.trafficLimitGb} GB
                          </span>
                          <div className="h-1.5 w-32 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                            <div
                              className={`h-full rounded-full ${percent > 80 ? 'bg-red-500' : percent > 50 ? 'bg-orange-400' : 'bg-blue-500'}`}
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-gray-700 dark:text-gray-300">
                        {row.renewDay ? `每月 ${row.renewDay} 日` : '—'}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-gray-700 dark:text-gray-300">
                        {row.sessionCount ?? '—'}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                            row.expired
                              ? 'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-300'
                              : 'bg-green-50 text-green-600 dark:bg-green-900/20 dark:text-green-300'
                          }`}
                        >
                          {row.expired ? <Clock size={12} /> : <CheckCircle2 size={12} />}
                          {row.expired ? '已到期' : '正常'}
                        </span>
                        {!row.mirrored && (
                          <span className="ml-2 rounded-full bg-orange-50 px-2 py-1 text-xs text-orange-600 dark:bg-orange-900/20 dark:text-orange-300">
                            未留存
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-right">
                        <ActionButtons onEdit={() => openEdit(row)} onDelete={() => setDeleteTarget(row)} />
                      </td>
                    </tr>
                  );
                })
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

      <Modal isOpen={createOpen} onClose={() => setCreateOpen(false)} title="创建代理商下级用户" size="lg">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">下级用户用户名</label>
            <input
              required
              minLength={3}
              maxLength={16}
              value={createForm.name}
              onChange={(event) => setCreateForm({ ...createForm, name: event.target.value })}
              placeholder="3-16 个字符，全站唯一"
              className={inputClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">初始密码</label>
            <input
              required
              minLength={8}
              maxLength={32}
              value={createForm.password}
              onChange={(event) => setCreateForm({ ...createForm, password: event.target.value })}
              placeholder="8-32 个字符"
              className={inputClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">流量上限 (GB)</label>
            <input
              required
              type="number"
              min={1}
              max={4096}
              value={createForm.trafficLimit}
              onChange={(event) => setCreateForm({ ...createForm, trafficLimit: event.target.value })}
              className={inputClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">有效期方式</label>
            <select
              value={createForm.expireMode}
              onChange={(event) => setCreateForm({ ...createForm, expireMode: event.target.value })}
              className={inputClass}
            >
              <option value="days">按天数（创建时刻起算）</option>
              <option value="expireAt">按绝对到期时间</option>
            </select>
          </div>
          {createForm.expireMode === 'days' ? (
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">有效天数</label>
              <input
                required
                type="number"
                min={1}
                max={1096}
                value={createForm.days}
                onChange={(event) => setCreateForm({ ...createForm, days: event.target.value })}
                className={inputClass}
              />
            </div>
          ) : (
            <DateTimePicker
              label="到期时间"
              value={createForm.expireAt}
              onChange={(value) => setCreateForm({ ...createForm, expireAt: value })}
            />
          )}
          <p className="rounded-xl bg-gray-50 p-3 text-xs text-gray-500 dark:bg-gray-800 dark:text-gray-400">
            创建后会自动同步下级用户并在本地留存账号、密码与到期时间，用于后续备份恢复。
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button type="submit" isLoading={createSubmitting}>
              创建
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`编辑下级用户${editTarget ? `：${editTarget.name}` : ''}`}
        size="lg"
      >
        <form onSubmit={handleEdit} className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">新密码</label>
            <input
              minLength={8}
              maxLength={32}
              value={editForm.password}
              onChange={(event) => setEditForm({ ...editForm, password: event.target.value })}
              placeholder="留空表示不修改"
              className={inputClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">有效期调整</label>
            <select
              value={editForm.expireMode}
              onChange={(event) => setEditForm({ ...editForm, expireMode: event.target.value })}
              className={inputClass}
            >
              <option value="none">不调整</option>
              <option value="days">按天数增减（负数为缩短）</option>
              <option value="expireAt">设置绝对到期时间</option>
            </select>
          </div>
          {editForm.expireMode === 'days' && (
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">天数</label>
              <input
                required
                type="number"
                min={-1096}
                max={1096}
                value={editForm.days}
                onChange={(event) => setEditForm({ ...editForm, days: event.target.value })}
                className={inputClass}
              />
            </div>
          )}
          {editForm.expireMode === 'expireAt' && (
            <DateTimePicker
              label="到期时间"
              value={editForm.expireAt}
              onChange={(value) => setEditForm({ ...editForm, expireAt: value })}
            />
          )}
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">流量上限 (GB)</label>
            <input
              type="number"
              min={1}
              max={4096}
              value={editForm.trafficLimit}
              onChange={(event) => setEditForm({ ...editForm, trafficLimit: event.target.value })}
              placeholder="留空表示不修改"
              className={inputClass}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">已用流量 (MB)</label>
            <input
              type="number"
              min={0}
              max={4096000}
              value={editForm.trafficUsed}
              onChange={(event) => setEditForm({ ...editForm, trafficUsed: event.target.value })}
              placeholder="留空表示不修改，填 0 可重置"
              className={inputClass}
            />
            <button
              type="button"
              onClick={() => setEditForm({ ...editForm, trafficUsed: '0' })}
              className="mt-2 text-xs text-blue-600 hover:underline dark:text-blue-400"
            >
              重置已用流量为 0
            </button>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="ghost" onClick={() => setEditTarget(null)}>
              取消
            </Button>
            <Button type="submit" isLoading={editSubmitting}>
              保存
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="确认删除下级用户"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={handleDelete} isLoading={deleteSubmitting}>
              删除
            </Button>
          </>
        }
      >
        <p className="text-gray-600 dark:text-gray-400">
          即将删除下级用户 <span className="font-semibold text-gray-900 dark:text-white">{deleteTarget?.name}</span>
          。删除操作不可恢复，下级用户账号、订阅以及全部登录会话都会被清除。
        </p>
      </Modal>
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: any;
  label: string;
  value: string;
  tone: 'blue' | 'green' | 'gray' | 'purple' | 'emerald' | 'sky';
}) {
  const tones: Record<string, string> = {
    blue: 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-300',
    green: 'bg-green-50 text-green-600 dark:bg-green-900/20 dark:text-green-300',
    gray: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
    purple: 'bg-purple-50 text-purple-600 dark:bg-purple-900/20 dark:text-purple-300',
    emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-300',
    sky: 'bg-sky-50 text-sky-600 dark:bg-sky-900/20 dark:text-sky-300',
  };

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
      <div className="flex items-center gap-3">
        <div className={`rounded-xl p-2.5 ${tones[tone]}`}>
          <Icon size={18} />
        </div>
        <div className="min-w-0">
          <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
          <p className="truncate text-xl font-bold text-gray-900 dark:text-white">{value}</p>
        </div>
      </div>
    </div>
  );
}
