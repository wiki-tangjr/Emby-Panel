
'use client';

import { useState, useEffect } from 'react';
import axios from 'axios';
import { 
  Plus, 
  Search, 
  Trash2, 
  ArrowRightLeft,
  ArrowUpDown,
  HelpCircle,
  Edit3,
  Settings,
  Globe,
  DollarSign,
  Link as LinkIcon,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Loader2,
  Wallet,
  Bitcoin
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import clsx from 'clsx';
import Button from '@/components/ui/Button';
import Pagination from '@/components/ui/Pagination';
import Input from '@/components/ui/Input';
import Select from '@/components/ui/Select';
import Switch from '@/components/ui/Switch';
import Modal from '@/components/ui/Modal';
import ActionButtons from '@/components/ui/ActionButtons';

// Types
type PaymentGateway = 'epay' | 'coinbase' | 'mgate';

interface PaymentMethod {
  id: number;
  name: string;
  icon: string;
  notify_domain: string;
  fee_percent: number;
  fee_fixed: number;
  gateway: PaymentGateway;
  config: Record<string, string>;
  status: 'active' | 'inactive';
  sort: number;
}

export default function AdminPaymentsPage() {
  const [payments, setPayments] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [configLoading, setConfigLoading] = useState(true);
  const [editingPayment, setEditingPayment] = useState<PaymentMethod | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  // Page Config State
  const [pageConfig, setPageConfig] = useState({
      faqs: [] as { q: string; a: string }[],
      contact: {
          text: '',
          url: '',
          telegramId: ''
      },
      paymentTypes: {
          enableRmb: true,
          enableCrypto: true
      },
      cryptoCnyRate: 7.2,
      // Digital currency channels served by `/api/shop/crypto`; the address is
      // the operator's own deposit wallet, settlement is confirmed by hand.
      cryptoChains: [] as Array<{ chain: string; tokens: Array<{ token: string; address: string }> }>
  });

  const fetchConfig = async () => {
      try {
          const res = await axios.get('/api/admin/config/recharge');
          setPageConfig(res.data);
      } catch (error) {
          console.error('Failed to load page config');
      } finally {
          setConfigLoading(false);
      }
  };

  useEffect(() => {
      fetchConfig();
  }, []);

  const handleSaveConfig = async () => {
      try {
          await axios.post('/api/admin/config/recharge', pageConfig);
          toast.success('页面配置已保存');
          setShowConfigModal(false);
      } catch (error) {
          toast.error('保存配置失败');
      }
  };

  const addFaq = () => {
      setPageConfig(prev => ({
          ...prev,
          faqs: [...prev.faqs, { q: '', a: '' }]
      }));
  };

  const removeFaq = (index: number) => {
      setPageConfig(prev => ({
          ...prev,
          faqs: prev.faqs.filter((_, i) => i !== index)
      }));
  };

  const updateFaq = (index: number, field: 'q' | 'a', value: string) => {
      setPageConfig(prev => ({
          ...prev,
          faqs: prev.faqs.map((faq, i) => i === index ? { ...faq, [field]: value } : faq)
      }));
  };

  const addCryptoChain = () => {
      setPageConfig(prev => ({
          ...prev,
          cryptoChains: [...prev.cryptoChains, { chain: '', tokens: [{ token: '', address: '' }] }]
      }));
  };

  const removeCryptoChain = (index: number) => {
      setPageConfig(prev => ({
          ...prev,
          cryptoChains: prev.cryptoChains.filter((_, i) => i !== index)
      }));
  };

  const updateCryptoChain = (index: number, chain: string) => {
      setPageConfig(prev => ({
          ...prev,
          cryptoChains: prev.cryptoChains.map((item, i) => i === index ? { ...item, chain } : item)
      }));
  };

  const addCryptoToken = (chainIndex: number) => {
      setPageConfig(prev => ({
          ...prev,
          cryptoChains: prev.cryptoChains.map((item, i) =>
              i === chainIndex ? { ...item, tokens: [...item.tokens, { token: '', address: '' }] } : item
          )
      }));
  };

  const removeCryptoToken = (chainIndex: number, tokenIndex: number) => {
      setPageConfig(prev => ({
          ...prev,
          cryptoChains: prev.cryptoChains.map((item, i) =>
              i === chainIndex ? { ...item, tokens: item.tokens.filter((_, j) => j !== tokenIndex) } : item
          )
      }));
  };

  const updateCryptoToken = (chainIndex: number, tokenIndex: number, field: 'token' | 'address', value: string) => {
      setPageConfig(prev => ({
          ...prev,
          cryptoChains: prev.cryptoChains.map((item, i) =>
              i === chainIndex
                  ? { ...item, tokens: item.tokens.map((t, j) => j === tokenIndex ? { ...t, [field]: value } : t) }
                  : item
          )
      }));
  };
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Pagination State
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Form State
  const [formData, setFormData] = useState<Omit<PaymentMethod, 'id' | 'sort'>>({
    name: '',
    icon: '',
    notify_domain: '',
    fee_percent: 0,
    fee_fixed: 0,
    gateway: 'epay',
    config: {},
    status: 'active'
  });

  const fetchPayments = async () => {
    try {
      setLoading(true);
      const res = await axios.get('/api/admin/payments');
      setPayments(res.data);
    } catch (error) {
      toast.error('加载支付方式失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPayments();
  }, []);

  const handleOpenModal = (payment: PaymentMethod | null = null) => {
    if (payment) {
      setEditingPayment(payment);
      setFormData({
        name: payment.name,
        icon: payment.icon || '',
        notify_domain: payment.notify_domain || '',
        fee_percent: payment.fee_percent || 0,
        fee_fixed: payment.fee_fixed || 0,
        gateway: payment.gateway,
        config: { ...payment.config },
        status: payment.status
      });
    } else {
      setEditingPayment(null);
      setFormData({
        name: '',
        icon: '',
        notify_domain: typeof window !== 'undefined' ? window.location.origin : '',
        fee_percent: 0,
        fee_fixed: 0,
        gateway: 'epay',
        config: {},
        status: 'active'
      });
    }
    setShowModal(true);
  };

  const handleConfigChange = (key: string, value: string) => {
    setFormData(prev => ({
      ...prev,
      config: {
        ...prev.config,
        [key]: value
      }
    }));
  };

  const handleSave = async () => {
    if (!formData.name || !formData.gateway) {
      toast.error('请填写必要信息');
      return;
    }

    try {
      if (editingPayment) {
        await axios.put('/api/admin/payments', {
            id: editingPayment.id,
            ...formData
        });
        toast.success('更新成功');
      } else {
        await axios.post('/api/admin/payments', formData);
        toast.success('添加成功');
      }
      setShowModal(false);
      fetchPayments();
    } catch (error) {
      toast.error('保存失败');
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
        await axios.delete(`/api/admin/payments?id=${deleteTargetId}`);
        toast.success('删除成功');
        setDeleteModalOpen(false);
        setDeleteTargetId(null);
        fetchPayments();
      } catch (error) {
        toast.error('删除失败');
      }
    }
  };

  const handleToggleStatus = async (id: number) => {
      const payment = payments.find(p => p.id === id);
      if (!payment) return;

      const newStatus = payment.status === 'active' ? 'inactive' : 'active';
      
      try {
        // Optimistic update
        setPayments(prev => prev.map(p => p.id === id ? { ...p, status: newStatus } : p));
        
        const { id: _paymentId, ...restPayment } = payment;
        await axios.put('/api/admin/payments', {
            id,
            ...restPayment,
            status: newStatus
        });
        
        toast.success(newStatus === 'active' ? '已启用' : '已禁用');
      } catch (error) {
        toast.error('状态更新失败');
        fetchPayments(); // Revert on error
      }
  };

  const filteredPayments = payments.filter(p => 
    p.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Pagination Logic
  const total = filteredPayments.length;
  const totalPages = Math.ceil(total / pageSize);
  useEffect(() => {
    // Search and page-size changes can shrink the result set below the current
    // page. Clamp immediately so a valid match is never hidden behind an empty
    // page (and keep the same invariant after a payment is deleted).
    const lastPage = Math.max(1, Math.ceil(total / pageSize));
    setPage(current => Math.min(current, lastPage));
  }, [total, pageSize]);
  const paginatedPayments = filteredPayments.slice((page - 1) * pageSize, page * pageSize);

  const renderGatewayConfig = () => {
    switch (formData.gateway) {
      case 'epay':
        return (
          <>
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="支付网关地址"
              value={formData.config.url || ''}
              onChange={(e) => handleConfigChange('url', e.target.value)}
              placeholder="https://pay.example.com/"
              description="请填写完整的支付网关地址，包括协议 (http或https)"
            />
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="商户ID"
              value={formData.config.pid || ''}
              onChange={(e) => handleConfigChange('pid', e.target.value)}
              placeholder="1000"
              description="请填写商户ID"
            />
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="通信密钥"
              type="password"
              value={formData.config.key || ''}
              onChange={(e) => handleConfigChange('key', e.target.value)}
              placeholder="****************"
              description="请填写通信密钥"
            />
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="支付类型"
              value={formData.config.pay_method || ''}
              onChange={(e) => handleConfigChange('pay_method', e.target.value)}
              placeholder="alipay"
              description="支付类型，如: alipay, wxpay, qqpay 等，可自定义"
            />
          </>
        );
      case 'coinbase':
        return (
          <>
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="接口地址"
              value={formData.config.api_url || ''}
              onChange={(e) => handleConfigChange('api_url', e.target.value)}
              description="Coinbase Commerce API地址"
            />
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="API KEY"
              value={formData.config.api_key || ''}
              onChange={(e) => handleConfigChange('api_key', e.target.value)}
              description="Coinbase Commerce API密钥"
            />
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="WEBHOOK KEY"
              type="password"
              value={formData.config.webhook_secret || ''}
              onChange={(e) => handleConfigChange('webhook_secret', e.target.value)}
              description="Webhook签名验证密钥"
            />
          </>
        );
      case 'mgate':
        return (
          <>
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="API地址"
              value={formData.config.api_url || ''}
              onChange={(e) => handleConfigChange('api_url', e.target.value)}
              placeholder="https://api.mgate.io"
              description="MGate支付网关API地址"
            />
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="APP ID"
              value={formData.config.app_id || ''}
              onChange={(e) => handleConfigChange('app_id', e.target.value)}
              description="MGate应用标识符"
            />
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="App Secret"
              type="password"
              value={formData.config.app_secret || ''}
              onChange={(e) => handleConfigChange('app_secret', e.target.value)}
              description="MGate应用密钥"
            />
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="源货币"
              value={formData.config.source_currency || ''}
              onChange={(e) => handleConfigChange('source_currency', e.target.value)}
              placeholder="CNY"
              description="默认CNY，源货币类型"
            />
          </>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold text-gray-900 dark:text-white">支付配置</h1>
        <p className="text-base text-gray-500 dark:text-gray-400 mt-1">在这里可以配置支付方式，包括支付宝、微信等。</p>
      </div>

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row justify-between items-center gap-4">
        <div className="flex items-center gap-2 w-full md:w-auto">
          <Button
            onClick={() => handleOpenModal()}
            className="flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            添加支付方式
          </Button>
          <Button
            onClick={() => setShowConfigModal(true)}
            variant="secondary"
            disabled={configLoading}
            className="flex items-center gap-2"
          >
            {configLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Settings className="w-4 h-4" />}
            页面设置
          </Button>
          <div className="relative flex-1 md:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="搜索支付方式..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-4 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
            <Button 
                variant="secondary" 
                onClick={fetchPayments}
                className="flex items-center gap-2"
                disabled={loading}
            >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUpDown className="w-4 h-4" />}
                刷新
            </Button>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-[#161b22] rounded-xl border border-gray-200 dark:border-gray-800 shadow-sm">
        <div className="overflow-x-auto rounded-t-xl">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-gray-100 dark:border-gray-800">
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider w-20">
                    <div className="flex items-center gap-1 cursor-pointer hover:text-gray-700 dark:hover:text-gray-300">
                        ID <ArrowUpDown className="w-3 h-3" />
                    </div>
                </th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider w-24">启用</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">显示名称</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">支付接口</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    <div className="flex items-center gap-1">
                        通知地址 <HelpCircle className="w-3 h-3" />
                    </div>
                </th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading && payments.length === 0 ? (
                  <tr>
                      <td colSpan={6} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                          <div className="flex flex-col items-center gap-2">
                              <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
                              <p>加载中...</p>
                          </div>
                      </td>
                  </tr>
              ) : paginatedPayments.map((payment) => (
                <tr key={payment.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors group">
                  <td className="px-6 py-4 text-base text-gray-500 dark:text-gray-400 font-mono">
                    <div className="px-2 py-1 bg-gray-100 dark:bg-gray-800 rounded text-sm w-fit">
                        {payment.id}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <Switch
                        checked={payment.status === 'active'}
                        onCheckedChange={() => handleToggleStatus(payment.id)}
                    />
                  </td>
                  <td className="px-6 py-4 text-base font-medium text-gray-900 dark:text-white">
                    {payment.name}
                  </td>
                  <td className="px-6 py-4 text-base text-gray-600 dark:text-gray-300">
                    {payment.gateway === 'epay' ? 'EPay' : payment.gateway === 'coinbase' ? 'Coinbase' : 'MGate'}
                  </td>
                  <td className="px-6 py-4 text-base text-gray-500 dark:text-gray-400 max-w-xs truncate" title={payment.notify_domain}>
                    {payment.notify_domain}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <ActionButtons
                      onEdit={() => handleOpenModal(payment)}
                      onDelete={() => confirmDelete(payment.id)}
                    />
                  </td>
                </tr>
              ))}
              {!loading && filteredPayments.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                    暂无支付方式
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        
        {/* Pagination Footer */}
        <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            onChangePage={setPage}
            onChangePageSize={setPageSize}
            selectedCount={0}
            loading={loading}
        />
      </div>

      {/* Edit/Create Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title={editingPayment ? '编辑支付方式' : '添加支付方式'}
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowModal(false)}>
              取消
            </Button>
            <Button onClick={handleSave}>
              保存
            </Button>
          </>
        }
      >
        <div className="space-y-6">
          {/* Basic Info */}
          <div className="space-y-4">
            <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <Settings className="w-4 h-4 text-blue-500" />
              基本信息
            </h4>
            <div className="grid grid-cols-2 gap-4">
              <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="显示名称"
                value={formData.name}
                onChange={(e) => setFormData({...formData, name: e.target.value})}
                placeholder="例如：支付宝"
              />
              <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="图标本地路径"
                value={formData.icon}
                onChange={(e) => setFormData({...formData, icon: e.target.value})}
                placeholder="/icons/... 或 /uploads/..."
                icon={<LinkIcon className="w-4 h-4 text-gray-400" />}
              />
            </div>
            
            <Input labelClassName="text-base" helperTextClassName="text-sm"
              label="通知域名 (Notify Domain)"
              value={formData.notify_domain}
              onChange={(e) => setFormData({...formData, notify_domain: e.target.value})}
              placeholder="https://api.yourdomain.com"
              icon={<Globe className="w-4 h-4 text-gray-400" />}
              description="支付网关回调通知的域名，通常为您站点的地址。"
            />
          </div>

          {/* Fees */}
          <div className="space-y-4">
            <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <DollarSign className="w-4 h-4 text-green-500" />
              手续费设置
            </h4>
            <div className="grid grid-cols-2 gap-4">
              <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="百分比手续费 (%)"
                type="number"
                value={formData.fee_percent}
                onChange={(e) => setFormData({...formData, fee_percent: Number(e.target.value)})}
              />
              <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="固定手续费"
                type="number"
                value={formData.fee_fixed}
                onChange={(e) => setFormData({...formData, fee_fixed: Number(e.target.value)})}
              />
            </div>
          </div>

          {/* Gateway Config */}
          <div className="space-y-4">
            <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-purple-500" />
              接口配置
            </h4>
            <Select labelClassName="text-base" helperTextClassName="text-sm"
              label="支付接口类型"
              value={formData.gateway}
              onChange={(value) => {
                  setFormData({
                      ...formData, 
                      gateway: value as PaymentGateway,
                      config: {} // Reset config when changing gateway
                  });
              }}
              options={[
                { value: 'epay', label: 'EPay (易支付)' },
                { value: 'coinbase', label: 'Coinbase' },
                { value: 'mgate', label: 'MGate' }
              ]}
            />
            
            <div className="bg-gray-50 dark:bg-gray-800/30 p-4 rounded-xl space-y-4 border border-gray-100 dark:border-gray-800">
              {renderGatewayConfig()}
            </div>
            
            <Select labelClassName="text-base" helperTextClassName="text-sm"
              label="状态"
              value={formData.status}
              onChange={(value) => setFormData({...formData, status: value as 'active' | 'inactive'})}
              options={[
                { value: 'active', label: '启用' },
                { value: 'inactive', label: '禁用' }
              ]}
            />
          </div>
        </div>
      </Modal>

      {/* Page Config Modal */}
      <Modal
        isOpen={showConfigModal}
        onClose={() => setShowConfigModal(false)}
        title="充值页面配置"
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowConfigModal(false)}>
              取消
            </Button>
            <Button onClick={handleSaveConfig}>
              保存配置
            </Button>
          </>
        }
      >
        <div className="space-y-6">
            <div className="space-y-4">
                <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
                    <Wallet className="w-4 h-4 text-purple-500" />
                    支付方式开关
                </h4>
                <div className="grid grid-cols-2 gap-4">
                    <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-100 dark:border-gray-700">
                        <span className="text-base font-medium text-gray-700 dark:text-gray-300">人民币支付 (EPay)</span>
                        <Switch 
                            checked={pageConfig.paymentTypes.enableRmb}
                            onCheckedChange={(checked) => setPageConfig({
                                ...pageConfig, 
                                paymentTypes: { ...pageConfig.paymentTypes, enableRmb: checked }
                            })}
                        />
                    </div>
                    <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-100 dark:border-gray-700">
                        <span className="text-base font-medium text-gray-700 dark:text-gray-300">加密货币支付</span>
                        <Switch 
                            checked={pageConfig.paymentTypes.enableCrypto}
                            onCheckedChange={(checked) => setPageConfig({
                                ...pageConfig, 
                                paymentTypes: { ...pageConfig.paymentTypes, enableCrypto: checked }
                            })}
                        />
                    </div>
                </div>
                <div className="max-w-sm">
                    <Input
                        labelClassName="text-sm"
                        label="数字货币人民币报价"
                        helperText="按 1 个 USDT / USDC 折合人民币计算，用户支付数量由服务端生成。"
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={String(pageConfig.cryptoCnyRate)}
                        onChange={(event) => setPageConfig({ ...pageConfig, cryptoCnyRate: Number(event.target.value) })}
                    />
                </div>
            </div>

            <div className="space-y-4">
                <div className="flex justify-between items-center">
                    <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
                        <Bitcoin className="w-4 h-4 text-emerald-500" />
                        数字货币收款配置
                    </h4>
                    <Button size="sm" variant="secondary" onClick={addCryptoChain}>
                        <Plus className="w-3 h-3 mr-1" /> 添加主链
                    </Button>
                </div>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                    填写我们自己的收款钱包地址。用户下单后页面会展示该地址与二维码，到账需在「订单管理」中手动确认。
                </p>

                <div className="space-y-3 max-h-[420px] overflow-y-auto pr-2">
                    {pageConfig.cryptoChains.map((item, chainIndex) => (
                        <div key={chainIndex} className="bg-gray-50 dark:bg-gray-800 p-3 rounded-xl border border-gray-100 dark:border-gray-700 space-y-3">
                            <div className="flex items-center gap-2">
                                <Input
                                    labelClassName="text-sm"
                                    label="主链名称"
                                    placeholder="TRC20"
                                    value={item.chain}
                                    onChange={(e) => updateCryptoChain(chainIndex, e.target.value)}
                                />
                                <button
                                    type="button"
                                    onClick={() => removeCryptoChain(chainIndex)}
                                    aria-label="删除该主链"
                                    className="shrink-0 mt-6 text-gray-400 hover:text-red-500 dark:text-gray-500 dark:hover:text-red-400 transition-colors"
                                >
                                    <Trash2 className="w-4 h-4" />
                                </button>
                            </div>

                            <div className="space-y-2">
                                {item.tokens.map((tokenItem, tokenIndex) => (
                                    <div key={tokenIndex} className="flex items-end gap-2">
                                        <div className="w-28 shrink-0">
                                            <Input
                                                labelClassName="text-sm"
                                                label="代币"
                                                placeholder="USDT"
                                                value={tokenItem.token}
                                                onChange={(e) => updateCryptoToken(chainIndex, tokenIndex, 'token', e.target.value)}
                                            />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <Input
                                                labelClassName="text-sm"
                                                label="收款地址"
                                                placeholder="T..."
                                                value={tokenItem.address}
                                                onChange={(e) => updateCryptoToken(chainIndex, tokenIndex, 'address', e.target.value)}
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => removeCryptoToken(chainIndex, tokenIndex)}
                                            aria-label="删除该代币"
                                            className="shrink-0 mb-2 text-gray-400 hover:text-red-500 dark:text-gray-500 dark:hover:text-red-400 transition-colors"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </div>
                                ))}
                                <Button size="sm" variant="ghost" onClick={() => addCryptoToken(chainIndex)}>
                                    <Plus className="w-3 h-3 mr-1" /> 添加代币
                                </Button>
                            </div>
                        </div>
                    ))}

                    {pageConfig.cryptoChains.length === 0 && (
                        <div className="text-center text-base text-gray-400 dark:text-gray-500 py-4 border border-dashed border-gray-200 dark:border-gray-700 rounded-lg">
                            暂未配置数字货币通道，前台「数字货币」卡片不会展示
                        </div>
                    )}
                </div>
            </div>

            <div className="space-y-4">
                <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
                    <HelpCircle className="w-4 h-4 text-blue-500" />
                    客服设置
                </h4>
                <Input labelClassName="text-base" helperTextClassName="text-sm" 
                    label="客服链接文本"
                    value={pageConfig.contact.text}
                    onChange={(e) => setPageConfig({...pageConfig, contact: {...pageConfig.contact, text: e.target.value}})}
                    placeholder="联系客服"
                />
                <Input labelClassName="text-base" helperTextClassName="text-sm" 
                    label="客服链接 URL"
                    value={pageConfig.contact.url}
                    onChange={(e) => setPageConfig({...pageConfig, contact: {...pageConfig.contact, url: e.target.value}})}
                    placeholder="https://t.me/your_bot"
                />
            </div>

            <div className="space-y-4">
                <div className="flex justify-between items-center">
                    <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
                        <HelpCircle className="w-4 h-4 text-green-500" />
                        常见问题 (FAQ)
                    </h4>
                    <Button size="sm" variant="secondary" onClick={addFaq}>
                        <Plus className="w-3 h-3 mr-1" />
                        添加问题
                    </Button>
                </div>
                
                <div className="space-y-3 max-h-[400px] overflow-y-auto pr-2">
                    {pageConfig.faqs.map((faq, index) => (
                        <div key={index} className="bg-gray-50 dark:bg-gray-800 p-3 rounded-lg border border-gray-100 dark:border-gray-700 relative group">
                            <button 
                                onClick={() => removeFaq(index)}
                                className="absolute top-2 right-2 text-gray-400 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
                            >
                                <Trash2 className="w-4 h-4" />
                            </button>
                            <div className="space-y-2">
                                <input
                                    type="text"
                                    className="w-full bg-transparent border-b border-gray-200 dark:border-gray-600 focus:border-blue-500 outline-none text-base font-medium px-1 py-1"
                                    placeholder="问题标题"
                                    value={faq.q}
                                    onChange={(e) => updateFaq(index, 'q', e.target.value)}
                                />
                                <textarea
                                    className="w-full bg-transparent border-b border-gray-200 dark:border-gray-600 focus:border-blue-500 outline-none text-base text-gray-600 dark:text-gray-300 px-1 py-1 resize-none"
                                    placeholder="问题解答"
                                    rows={2}
                                    value={faq.a}
                                    onChange={(e) => updateFaq(index, 'a', e.target.value)}
                                />
                            </div>
                        </div>
                    ))}
                    {pageConfig.faqs.length === 0 && (
                        <div className="text-center text-base text-gray-400 py-4 border border-dashed border-gray-200 dark:border-gray-700 rounded-lg">
                            暂无常见问题
                        </div>
                    )}
                </div>
            </div>
        </div>
      </Modal>

      {/* Delete Confirmation Modal */}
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
          您确定要删除这个支付方式吗？此操作无法撤销。
        </p>
      </Modal>
    </div>
  );
}
