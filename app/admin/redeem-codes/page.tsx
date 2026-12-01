'use client';

import { useState, useEffect } from 'react';
import { Ban, BarChart3, CheckCircle, CheckCircle2, Copy, Download, Loader2, Plus, RefreshCw, Search, Ticket } from 'lucide-react';
import axios from 'axios';
import toast from 'react-hot-toast';
import Modal from '@/components/ui/Modal';
import ActionButtons from '@/components/ui/ActionButtons';
import Button from '@/components/ui/Button';
import Pagination from '@/components/ui/Pagination';
import { copyText } from '@/lib/client-copy';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

type RedeemStats = {
  total: number;
  unused: number;
  used: number;
  disabled: number;
  traffic: number;
  balance: number;
  days: number;
};

const emptyStats: RedeemStats = {
  total: 0,
  unused: 0,
  used: 0,
  disabled: 0,
  traffic: 0,
  balance: 0,
  days: 0,
};

type BatchAction = 'disable' | 'enable' | 'delete';

const BATCH_LABEL: Record<BatchAction, string> = {
  disable: '批量禁用',
  enable: '批量启用',
  delete: '批量删除',
};

const typeOptions = [
  { value: 'all', label: '全部类型' },
  { value: 'traffic', label: '流量包' },
  { value: 'balance', label: '余额卡' },
  { value: 'days', label: '时长卡' },
];

const statusOptions = [
  { value: 'all', label: '全部状态' },
  { value: 'unused', label: '未使用' },
  { value: 'used', label: '已使用' },
  { value: 'disabled', label: '已禁用' },
  { value: 'enabled', label: '未禁用' },
];

/** 余额卡面值是钱包单位（兑换时直接加到 `user.balance`），跟随后台货币设置。 */
function formatCodeValue(code: any, walletSymbol: string) {
  if (code.type === 'traffic') return `${code.value} GB`;
  if (code.type === 'balance') return `${walletSymbol}${code.value}`;
  if (code.type === 'days') return `${code.value} 天`;
  return code.value;
}

export default function RedeemCodesPage() {
  const walletSymbol = useWalletSymbol();
  const [codes, setCodes] = useState<any[]>([]);
  const [stats, setStats] = useState<RedeemStats>(emptyStats);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [formData, setFormData] = useState({
    type: 'traffic',
    value: '10',
    count: '1'
  });

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [batchPending, setBatchPending] = useState<BatchAction | null>(null);
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setPage(1);
    // Selection is page-scoped; drop it when the visible result set changes.
    setSelectedIds([]);
  }, [query, typeFilter, statusFilter, page, pageSize]);

  useEffect(() => {
    fetchCodes();
  }, [page, pageSize, query, typeFilter, statusFilter]);

  const fetchCodes = async (targetPage = page) => {
    setLoading(true);
    try {
      const res = await axios.get('/api/admin/redeem-codes', {
        params: {
          page: targetPage,
          pageSize,
          query,
          type: typeFilter,
          status: statusFilter,
        }
      });

      if (Array.isArray(res.data)) {
        setCodes(res.data);
        setTotal(res.data.length);
        setStats(emptyStats);
        return;
      }

      setCodes(res.data.list || []);
      setTotal(res.data.total || 0);
      setStats(res.data.stats || emptyStats);
    } catch (error) {
      toast.error('加载兑换码失败');
    } finally {
      setLoading(false);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await axios.post('/api/admin/redeem-codes', {
        ...formData,
        value: parseFloat(formData.value),
        count: parseInt(formData.count)
      });
      toast.success(`成功生成 ${formData.count} 个兑换码`);
      setIsModalOpen(false);
      setPage(1);
      fetchCodes(1);
    } catch (error) {
      toast.error('生成失败');
    }
  };

  const confirmDelete = (id: number) => {
    setDeleteTargetId(id);
    setDeleteModalOpen(true);
  };

  const handleDelete = async () => {
    if (deleteTargetId) {
      try {
        await axios.delete(`/api/admin/redeem-codes?id=${deleteTargetId}`);
        toast.success('已删除');
        fetchCodes();
      } catch (error) {
        toast.error('删除失败');
      } finally {
        setDeleteModalOpen(false);
        setDeleteTargetId(null);
      }
    }
  };

  const runBatch = async (action: BatchAction, ids: number[]) => {
    if (!ids.length) return;
    setBatchPending(action);
    try {
      const res = await axios.post('/api/admin/redeem-codes/batch', { action, ids });
      const affected = res.data?.affected ?? ids.length;
      const missing = Array.isArray(res.data?.missing) ? res.data.missing.length : 0;
      toast.success(`${BATCH_LABEL[action]}成功，影响 ${affected} 个兑换码${missing ? `（${missing} 个已不存在）` : ''}`);
      setSelectedIds([]);
      fetchCodes();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || `${BATCH_LABEL[action]}失败`);
    } finally {
      setBatchPending(null);
      setBatchConfirmOpen(false);
    }
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    const selectable = codes.filter((c) => !c.isUsed).map((c) => c.id);
    setSelectedIds((prev) => (selectable.every((id) => prev.includes(id)) && selectable.length
      ? prev.filter((id) => !selectable.includes(id))
      : [...new Set([...prev, ...selectable])]));
  };

  /** Export uses the active filters so the CSV matches what is on screen. */
  const handleExport = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams({ query, type: typeFilter, status: statusFilter });
      const res = await axios.get(`/api/admin/redeem-codes/export?${params.toString()}`, { responseType: 'blob' });
      const url = URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `redeem-codes-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('已导出当前筛选结果');
    } catch {
      toast.error('导出失败');
    } finally {
      setExporting(false);
    }
  };

  const copyCode = async (code: string) => {
    const copied = await copyText(code);
    copied ? toast.success('已复制') : toast.error('复制失败，请手动复制');
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">兑换码配置</h1>
          <p className="text-gray-500 dark:text-gray-400 text-sm mt-1">生成流量包、余额或时长兑换码</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleExport}
            disabled={exporting}
            className="inline-flex items-center gap-2 rounded-xl border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600 transition hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
            导出 CSV
          </button>
          <button
            onClick={() => setIsModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
          >
            <Plus size={18} />
            生成兑换码
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3 xl:grid-cols-7">
        <StatCard icon={Ticket} label="总兑换码" value={stats.total} tone="blue" />
        <StatCard icon={CheckCircle2} label="未使用" value={stats.unused} tone="green" />
        <StatCard icon={BarChart3} label="已使用" value={stats.used} tone="gray" />
        <StatCard icon={Ban} label="已禁用" value={stats.disabled} tone="rose" />
        <StatCard icon={Ticket} label="流量包" value={stats.traffic} tone="purple" />
        <StatCard icon={Ticket} label="余额卡" value={stats.balance} tone="emerald" />
        <StatCard icon={Ticket} label="时长卡" value={stats.days} tone="sky" />
      </div>

      <div className="flex flex-col gap-3 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#161b22] lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:max-w-md">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索兑换码或使用用户"
            className="w-full rounded-xl border border-gray-200 bg-gray-50 py-2.5 pl-9 pr-4 text-sm text-gray-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
          />
        </div>
        <div className="flex flex-col gap-3 sm:flex-row">
          <select
            value={typeFilter}
            onChange={(event) => setTypeFilter(event.target.value)}
            className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
          >
            {typeOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
          >
            {statusOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          <button
            onClick={() => fetchCodes()}
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-gray-200 px-4 py-2.5 text-sm font-medium text-gray-600 transition hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            刷新
          </button>
        </div>
      </div>

      {selectedIds.length > 0 && (
        <div className="flex flex-col gap-3 rounded-2xl border border-blue-100 bg-blue-50/70 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-blue-900/40 dark:bg-blue-900/15">
          <p className="text-sm font-medium text-blue-900 dark:text-blue-200">
            已选择 {selectedIds.length} 个兑换码
            <span className="ml-2 font-normal text-blue-700/70 dark:text-blue-300/70">已使用的兑换码不参与批量操作，以保留兑换记录</span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => runBatch('disable', selectedIds)}
              disabled={batchPending !== null}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-700 transition hover:bg-amber-100 disabled:opacity-50 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-300 dark:hover:bg-amber-900/35"
            >
              {batchPending === 'disable' ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />}
              批量禁用
            </button>
            <button
              type="button"
              onClick={() => runBatch('enable', selectedIds)}
              disabled={batchPending !== null}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-300 dark:hover:bg-emerald-900/35"
            >
              {batchPending === 'enable' ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />}
              批量启用
            </button>
            <button
              type="button"
              onClick={() => setBatchConfirmOpen(true)}
              disabled={batchPending !== null}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300 dark:hover:bg-red-900/35"
            >
              {batchPending === 'delete' ? <Loader2 size={14} className="animate-spin" /> : null}
              批量删除
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="rounded-xl px-3 py-1.5 text-xs font-medium text-gray-500 transition hover:bg-white/60 dark:text-gray-400 dark:hover:bg-gray-800/60"
            >
              取消选择
            </button>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-[#161b22] rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 dark:bg-gray-800/50 text-gray-500 dark:text-gray-400 font-medium">
              <tr>
                <th className="w-12 px-4 py-4">
                  <input
                    type="checkbox"
                    aria-label="全选本页未使用兑换码"
                    onChange={toggleSelectAll}
                    checked={codes.filter((c) => !c.isUsed).length > 0 && codes.filter((c) => !c.isUsed).every((c) => selectedIds.includes(c.id))}
                    className="h-4 w-4 cursor-pointer rounded border-gray-300 text-blue-600 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-900"
                  />
                </th>
                <th className="px-6 py-4">兑换码</th>
                <th className="px-6 py-4">类型</th>
                <th className="px-6 py-4">面值</th>
                <th className="px-6 py-4">状态</th>
                <th className="px-6 py-4">创建时间</th>
                <th className="px-6 py-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-gray-500">
                    <div className="flex items-center justify-center gap-2">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      正在加载兑换码...
                    </div>
                  </td>
                </tr>
              ) : codes.length === 0 ? (
                <tr><td colSpan={7} className="px-6 py-10 text-center text-gray-500">暂无兑换码</td></tr>
              ) : codes.map((code) => (
                <tr key={code.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                  <td className="px-4 py-4">
                    <input
                      type="checkbox"
                      aria-label={`选择兑换码 ${code.code}`}
                      disabled={code.isUsed}
                      checked={selectedIds.includes(code.id)}
                      onChange={() => toggleSelect(code.id)}
                      className="h-4 w-4 cursor-pointer rounded border-gray-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-40 dark:border-gray-600 dark:bg-gray-900"
                    />
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-2 font-mono font-medium text-gray-900 dark:text-white">
                      {code.code}
                      <button onClick={() => copyCode(code.code)} className="text-gray-400 hover:text-blue-600 transition-colors" title="复制兑换码">
                        <Copy size={14} />
                      </button>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    {code.type === 'traffic' && <span className="text-purple-600 bg-purple-50 px-2 py-0.5 rounded text-xs dark:bg-purple-900/20 dark:text-purple-300">流量包</span>}
                    {code.type === 'balance' && <span className="text-green-600 bg-green-50 px-2 py-0.5 rounded text-xs dark:bg-green-900/20 dark:text-green-300">余额卡</span>}
                    {code.type === 'days' && <span className="text-blue-600 bg-blue-50 px-2 py-0.5 rounded text-xs dark:bg-blue-900/20 dark:text-blue-300">时长卡</span>}
                  </td>
                  <td className="px-6 py-4 font-bold text-gray-900 dark:text-white">
                    {formatCodeValue(code, walletSymbol)}
                  </td>
                  <td className="px-6 py-4">
                    {code.isUsed ? (
                      <span className="text-gray-500 text-xs bg-gray-100 px-2 py-0.5 rounded dark:bg-gray-800 dark:text-gray-400">
                        已使用 ({code.user?.username || '未知'})
                      </span>
                    ) : code.isDisabled ? (
                      <span className="text-rose-600 text-xs bg-rose-50 px-2 py-0.5 rounded dark:bg-rose-900/20 dark:text-rose-300">已禁用</span>
                    ) : (
                      <span className="text-green-600 text-xs bg-green-50 px-2 py-0.5 rounded dark:bg-green-900/20 dark:text-green-300">未使用</span>
                    )}
                  </td>
                  <td className="px-6 py-4 text-gray-500 text-xs">
                    {new Date(code.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <div className="flex items-center justify-end gap-2">
                      {!code.isUsed && (
                        <button
                          type="button"
                          onClick={() => runBatch(code.isDisabled ? 'enable' : 'disable', [code.id])}
                          disabled={batchPending !== null}
                          title={code.isDisabled ? '启用兑换码' : '禁用兑换码'}
                          className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-medium transition disabled:opacity-50 ${
                            code.isDisabled
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-300 dark:hover:bg-emerald-900/35'
                              : 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-300 dark:hover:bg-amber-900/35'
                          }`}
                        >
                          {batchPending !== null ? <Loader2 size={13} className="animate-spin" /> : code.isDisabled ? <CheckCircle size={13} /> : <Ban size={13} />}
                          {code.isDisabled ? '启用' : '禁用'}
                        </button>
                      )}
                      <ActionButtons
                        onDelete={() => confirmDelete(code.id)}
                      />
                    </div>
                  </td>
                </tr>
              ))}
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

      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title="生成兑换码">
        <form onSubmit={handleGenerate} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">类型</label>
            <select
              value={formData.type}
              onChange={e => setFormData({...formData, type: e.target.value})}
              className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg"
            >
              <option value="traffic">流量包 (GB)</option>
              <option value="balance">余额卡 (元)</option>
              <option value="days">时长卡 (天)</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">面值</label>
            <input
              type="number"
              required
              min="0.1"
              value={formData.value}
              onChange={e => setFormData({...formData, value: e.target.value})}
              className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg"
              placeholder={formData.type === 'traffic' ? 'GB' : formData.type === 'balance' ? '元' : '天'}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">生成数量</label>
            <input
              type="number"
              required
              min="1"
              max="100"
              value={formData.count}
              onChange={e => setFormData({...formData, count: e.target.value})}
              className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-3 pt-4">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
            >
              生成
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={batchConfirmOpen}
        onClose={() => setBatchConfirmOpen(false)}
        title="批量删除兑换码"
        footer={
          <>
            <Button variant="ghost" onClick={() => setBatchConfirmOpen(false)}>
              取消
            </Button>
            <Button variant="danger" onClick={() => runBatch('delete', selectedIds)} disabled={batchPending !== null}>
              {batchPending === 'delete' ? '删除中...' : `删除 ${selectedIds.length} 个`}
            </Button>
          </>
        }
      >
        <p className="text-gray-600 dark:text-gray-400">
          将删除选中的 {selectedIds.length} 个兑换码，此操作无法撤销。已使用的兑换码会被拒绝删除以保留兑换记录，如只想停用请改用「批量禁用」。
        </p>
      </Modal>

      <Modal
        isOpen={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title="确认删除"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteModalOpen(false)}>
              取消
            </Button>
            <Button variant="danger" onClick={handleDelete}>
              删除
            </Button>
          </>
        }
      >
        <p className="text-gray-600 dark:text-gray-400">
          您确定要删除此兑换码吗？此操作无法撤销。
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
  value: number;
  tone: 'blue' | 'green' | 'gray' | 'purple' | 'emerald' | 'sky' | 'rose';
}) {
  const tones: Record<string, string> = {
    blue: 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-300',
    green: 'bg-green-50 text-green-600 dark:bg-green-900/20 dark:text-green-300',
    gray: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
    purple: 'bg-purple-50 text-purple-600 dark:bg-purple-900/20 dark:text-purple-300',
    emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-300',
    sky: 'bg-sky-50 text-sky-600 dark:bg-sky-900/20 dark:text-sky-300',
    rose: 'bg-rose-50 text-rose-600 dark:bg-rose-900/20 dark:text-rose-300',
  };

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
      <div className="flex items-center gap-3">
        <div className={`rounded-xl p-2.5 ${tones[tone]}`}>
          <Icon size={18} />
        </div>
        <div>
          <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
          <p className="text-xl font-bold text-gray-900 dark:text-white">{value}</p>
        </div>
      </div>
    </div>
  );
}
