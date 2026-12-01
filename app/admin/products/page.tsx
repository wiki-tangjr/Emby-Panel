'use client';

import { useState, useEffect } from 'react';
import { CheckCircle, Globe, Package, Plus, Shield, Star, Users, XCircle, Zap } from 'lucide-react';
import clsx from 'clsx';
import { formatTrafficGB, getDurationLabel } from '@/lib/plan-utils';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import axios from 'axios';
import toast from 'react-hot-toast';
import Modal from '@/components/ui/Modal';
import ActionButtons from '@/components/ui/ActionButtons';

/** A row from `GET /api/admin/plans` — every column the console can edit. */
type PlanRow = {
  id: number;
  name: string;
  summary?: string | null;
  price: number;
  yearlyPrice?: number | null;
  duration: number;
  traffic: number;
  features?: string | null;
  isPopular?: boolean;
  isActive?: boolean;
  cnOptimized?: boolean;
  isFamily?: boolean;
  memberQuota?: number;
  activeVideoDeliveryLimit?: number;
  loginDeviceLimit?: number;
  sortOrder: number;
};

/** Axios error → the API's own `{ error }` message, with a safe fallback. */
function apiMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' && data.error ? data.error : fallback;
}

export default function ProductsPage() {
  // 套餐价从钱包扣减（`app/api/shop/purchase`），跟随后台货币设置。
  const walletSymbol = useWalletSymbol();
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<PlanRow | null>(null);
  const [formData, setFormData] = useState({
    name: '',
    summary: '',
    price: '',
    yearlyPrice: '',
    duration: '30',
    traffic: '0',
    features: '',
    isPopular: false,
    isActive: true,
    cnOptimized: false,
    isFamily: false,
    memberQuota: '0',
    activeVideoDeliveryLimit: '0',
    loginDeviceLimit: '10',
    sortOrder: '0'
  });

  /** Icon per tier, matching the storefront's planIcon() derivation. */
  const planIcon = (plan: PlanRow) => {
    const cn = Boolean(plan?.cnOptimized);
    const family = Boolean(plan?.isFamily);
    if (family) return cn ? Star : Shield;
    return cn ? Globe : Zap;
  };

  const toNumber = (value: string) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };

  useEffect(() => {
    fetchPlans();
  }, []);

  const fetchPlans = async () => {
    try {
      const res = await axios.get<PlanRow[]>('/api/admin/plans');
      setPlans(Array.isArray(res.data) ? res.data : []);
    } catch (error) {
      console.error('Failed to fetch plans', error);
      toast.error('加载订阅列表失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = {
        name: formData.name,
        summary: formData.summary,
        features: formData.features,
        isPopular: formData.isPopular,
        isActive: formData.isActive,
        cnOptimized: formData.cnOptimized,
        isFamily: formData.isFamily,
        price: parseFloat(formData.price),
        // An empty yearly price means "no yearly discount", stored as null.
        yearlyPrice: formData.yearlyPrice === '' ? null : parseFloat(formData.yearlyPrice),
        duration: parseInt(formData.duration, 10),
        traffic: parseInt(formData.traffic, 10),
        memberQuota: toNumber(formData.memberQuota),
        activeVideoDeliveryLimit: toNumber(formData.activeVideoDeliveryLimit),
        loginDeviceLimit: toNumber(formData.loginDeviceLimit),
        sortOrder: parseInt(formData.sortOrder, 10)
      };

      if (editingPlan) {
        await axios.put(`/api/admin/plans?id=${editingPlan.id}`, data);
        toast.success('订阅更新成功');
      } else {
        await axios.post('/api/admin/plans', data);
        toast.success('订阅创建成功');
      }

      setIsModalOpen(false);
      fetchPlans();
    } catch (error: unknown) {
      console.error(error);
      toast.error(apiMessage(error, '操作失败'));
    }
  };

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<number | null>(null);

  const confirmDelete = (id: number) => {
    setDeleteTargetId(id);
    setDeleteModalOpen(true);
  };

  const handleDelete = async () => {
    if (deleteTargetId) {
      try {
        await axios.delete(`/api/admin/plans?id=${deleteTargetId}`);
        toast.success('订阅已删除');
        fetchPlans();
      } catch (error: unknown) {
        toast.error(apiMessage(error, '删除失败'));
      } finally {
        setDeleteModalOpen(false);
        setDeleteTargetId(null);
      }
    }
  };

  const openModal = (plan?: PlanRow) => {
    if (plan) {
      setEditingPlan(plan);
      setFormData({
        name: plan.name,
        summary: plan.summary ?? '',
        price: String(plan.price ?? 0),
        yearlyPrice: plan.yearlyPrice == null ? '' : String(plan.yearlyPrice),
        duration: String(plan.duration ?? 30),
        traffic: String(plan.traffic ?? 0),
        features: plan.features ?? '',
        isPopular: Boolean(plan.isPopular),
        isActive: Boolean(plan.isActive),
        cnOptimized: Boolean(plan.cnOptimized),
        isFamily: Boolean(plan.isFamily),
        memberQuota: String(plan.memberQuota ?? 0),
        activeVideoDeliveryLimit: String(plan.activeVideoDeliveryLimit ?? 0),
        loginDeviceLimit: String(plan.loginDeviceLimit ?? 10),
        sortOrder: plan.sortOrder.toString()
      });
    } else {
      setEditingPlan(null);
      setFormData({
        name: '',
        summary: '',
        price: '',
        yearlyPrice: '',
        duration: '30',
        traffic: '0',
        features: '',
        isPopular: false,
        isActive: true,
        cnOptimized: false,
        isFamily: false,
        memberQuota: '0',
        activeVideoDeliveryLimit: '0',
        loginDeviceLimit: '10',
        sortOrder: '0'
      });
    }
    setIsModalOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">订阅配置</h1>
          <p className="text-gray-500 dark:text-gray-400 text-sm mt-1">管理用户可购买的订阅套餐</p>
        </div>
        <button
          onClick={() => openModal()}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
        >
          <Plus size={18} />
          新增订阅
        </button>
      </div>

      <div className="bg-white dark:bg-[#161b22] rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50 dark:bg-gray-800/50 text-gray-500 dark:text-gray-400 font-medium">
              <tr>
                <th className="px-6 py-4">名称</th>
                <th className="px-6 py-4">线路 / 类型</th>
                <th className="px-6 py-4">价格</th>
                <th className="px-6 py-4">有效期</th>
                <th className="px-6 py-4">流量限制</th>
                <th className="px-6 py-4">设备 / 并发</th>
                <th className="px-6 py-4">状态</th>
                <th className="px-6 py-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {plans.map((plan) => (
                <tr key={plan.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                  <td className="px-6 py-4 font-medium text-gray-900 dark:text-white">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-blue-600 dark:text-blue-400">
                        {(() => { const Icon = planIcon(plan); return <Icon size={16} />; })()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate">{plan.name}</span>
                          {plan.isPopular && (
                            <span className="rounded-full border border-orange-200 bg-orange-50 px-2 py-0.5 text-xs font-medium text-orange-700 dark:border-orange-900/40 dark:bg-orange-900/20 dark:text-orange-300">
                              热门
                            </span>
                          )}
                        </div>
                        {plan.summary && (
                          <p className="mt-0.5 truncate text-xs font-normal text-gray-500 dark:text-gray-400">
                            {plan.summary}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {plan.cnOptimized ? (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-300">
                          <Globe size={12} /> 大陆优化
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs font-medium text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
                          <Globe size={12} /> 国际线路
                        </span>
                      )}
                      {plan.isFamily && (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 dark:border-blue-900/40 dark:bg-blue-900/20 dark:text-blue-300">
                          <Users size={12} /> 代理商版 · {plan.memberQuota ?? 0} 下级账号
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-gray-600 dark:text-gray-300">
                    <div>{walletSymbol}{plan.price} / 月</div>
                    <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                      {plan.yearlyPrice == null ? '未设置年付价' : `${walletSymbol}${plan.yearlyPrice} / 年`}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-gray-600 dark:text-gray-300">
                    {getDurationLabel(plan.duration)}
                  </td>
                  <td className="px-6 py-4 text-gray-600 dark:text-gray-300">
                    {plan.traffic > 0 ? formatTrafficGB(plan.traffic) : '无限制'}
                  </td>
                  <td className="px-6 py-4 text-gray-600 dark:text-gray-300">
                    <div>{plan.loginDeviceLimit ?? 0} 台设备</div>
                    <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                      并发 {(plan.activeVideoDeliveryLimit ?? 0) > 0 ? plan.activeVideoDeliveryLimit : '不限'}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    {plan.isActive ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-700 dark:bg-green-900/20 dark:text-green-400">
                        <CheckCircle size={12} /> 上架中
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400">
                        <XCircle size={12} /> 已下架
                      </span>
                    )}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <ActionButtons
                      onEdit={() => openModal(plan)}
                      onDelete={() => confirmDelete(plan.id)}
                    />
                  </td>
                </tr>
              ))}
              {plans.length === 0 && !loading && (
                <tr>
                  <td colSpan={8} className="px-6 py-8 text-center text-gray-500 dark:text-gray-400">
                    <div className="flex flex-col items-center gap-2">
                      <Package size={22} className="text-gray-400 dark:text-gray-500" />
                      <span>暂无订阅，请点击右上角添加</span>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingPlan ? '编辑订阅' : '新增订阅'}
        size="2xl"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">订阅名称</label>
            <input
              type="text"
              required
              maxLength={40}
              value={formData.name}
              onChange={e => setFormData({...formData, name: e.target.value})}
              className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              placeholder="例如: Global 国际版"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">套餐简介</label>
            <input
              type="text"
              maxLength={200}
              value={formData.summary}
              onChange={e => setFormData({...formData, summary: e.target.value})}
              className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              placeholder="展示在定价页套餐名下方的一句话说明"
            />
          </div>
          
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">月付价格 (元)</label>
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={formData.price}
                onChange={e => setFormData({...formData, price: e.target.value})}
                className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">按订阅时长逐月计价</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">年付价格 (元)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={formData.yearlyPrice}
                onChange={e => setFormData({...formData, yearlyPrice: e.target.value})}
                className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                placeholder="留空表示不提供年付价"
              />
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                选满 12 个月时按此价结算，留空则按 12 × 月付
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">有效期 (天)</label>
              <input
                type="number"
                required
                min="1"
                value={formData.duration}
                onChange={e => setFormData({...formData, duration: e.target.value})}
                className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                前台显示为 {getDurationLabel(toNumber(formData.duration) || 30)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">流量限制 (GB)</label>
              <input
                type="number"
                required
                min="0"
                value={formData.traffic}
                onChange={e => setFormData({...formData, traffic: e.target.value})}
                className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                placeholder="0 为无限制"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">排序权重</label>
              <input
                type="number"
                required
                value={formData.sortOrder}
                onChange={e => setFormData({...formData, sortOrder: e.target.value})}
                className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                placeholder="越大越靠前"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">线路</label>
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1 dark:border-gray-600 dark:bg-gray-700">
                {[
                  { label: '国际线路', value: false },
                  { label: '大陆优化', value: true },
                ].map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    aria-pressed={formData.cnOptimized === option.value}
                    onClick={() => setFormData({ ...formData, cnOptimized: option.value })}
                    className={clsx(
                      'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                      formData.cnOptimized === option.value
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-gray-500 hover:bg-white hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200',
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                大陆优化会在前台套餐卡显示区域可用性提示
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">套餐类型</label>
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-gray-200 bg-gray-50 p-1 dark:border-gray-600 dark:bg-gray-700">
                {[
                  { label: '个人版', value: false },
                  { label: '代理商版', value: true },
                ].map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    aria-pressed={formData.isFamily === option.value}
                    onClick={() =>
                      setFormData({
                        ...formData,
                        isFamily: option.value,
                        // A family tier must promise at least one sub-account seat.
                        memberQuota: option.value && toNumber(formData.memberQuota) < 1 ? '2' : formData.memberQuota,
                      })
                    }
                    className={clsx(
                      'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                      formData.isFamily === option.value
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-gray-500 hover:bg-white hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200',
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                代理商版可创建下级账号，流量由代理商流量池共享
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">下级账号数量</label>
              <input
                type="number"
                min="0"
                max="100"
                disabled={!formData.isFamily}
                value={formData.memberQuota}
                onChange={e => setFormData({...formData, memberQuota: e.target.value})}
                className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">登录设备数</label>
              <input
                type="number"
                min="1"
                max="100"
                value={formData.loginDeviceLimit}
                onChange={e => setFormData({...formData, loginDeviceLimit: e.target.value})}
                className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">并发播放数</label>
              <input
                type="number"
                min="0"
                max="1000"
                value={formData.activeVideoDeliveryLimit}
                onChange={e => setFormData({...formData, activeVideoDeliveryLimit: e.target.value})}
                className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">0 为不限</p>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">订阅特性描述</label>
            <textarea
              rows={3}
              value={formData.features}
              onChange={e => setFormData({...formData, features: e.target.value})}
              className="w-full px-4 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              placeholder="每行一个特性，例如：&#10;✅ 4K 超高清&#10;✅ 极速连接"
            />
          </div>

          <div className="flex gap-4 pt-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.isPopular}
                onChange={e => setFormData({...formData, isPopular: e.target.checked})}
                className="rounded text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300">标记为热门</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.isActive}
                onChange={e => setFormData({...formData, isActive: e.target.checked})}
                className="rounded text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300">上架销售</span>
            </label>
          </div>

          <div className="flex justify-end gap-3 pt-4">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
            >
              保存
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title="确认删除"
      >
        <div className="space-y-4">
          <p className="text-gray-600 dark:text-gray-400">
            您确定要删除此订阅套餐吗？此操作无法撤销。
          </p>
          <div className="flex justify-end gap-3">
            <button
              onClick={() => setDeleteModalOpen(false)}
              className="px-4 py-2 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg transition-colors"
            >
              取消
            </button>
            <button
              onClick={handleDelete}
              className="px-4 py-2 text-sm text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors"
            >
              删除
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}