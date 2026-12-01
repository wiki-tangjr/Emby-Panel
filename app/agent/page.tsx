'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Check,
  Download,
  Edit3,
  KeyRound,
  LayoutDashboard,
  Lock,
  MoreHorizontal,
  RefreshCw,
  Send,
  ShoppingCart,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { GATEWAY_CNY_SYMBOL } from '@/lib/currency';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

type AgentUser = {
  id: number;
  username: string;
  email: string | null;
  role: string;
  status: 'active' | 'pending' | 'expired' | 'disabled';
  isDisabled: boolean;
  balance: number;
  planName: string;
  expireDate: string | null;
  trafficLimit: number | null;
  trafficUsed: number | null;
  note: string | null;
  createdAt: string;
};

type ChildAgent = {
  id: number;
  username: string;
  inviterId: number | null;
  grant: { permissions: string[]; maxDepth: number; status: string };
};

type AgentOrder = {
  id: number;
  username: string;
  role: string;
  amount: number;
  type: string;
  status: string;
  createdAt: string;
};

type AgentWalletEntry = {
  id: string;
  kind: string;
  amount: number;
  trafficDelta: number;
  balanceAfter: number;
  trafficAfter: number;
  note: string | null;
  createdAt: string;
  agent?: { username: string; role: string };
};

type AgentStats = {
  totalUsers: number;
  todayUsers: number;
  totalConsumption: number;
};

type AgentPurchaseConfig = {
  currency: 'CNY';
  currencyLabel: string;
  unitPriceCny: number;
  minTrafficGB: number;
  maxTrafficGB: number;
  stepTrafficGB: number;
  balance: number;
  trafficPool: number;
  trafficUsed: number;
};

const permissionLabels: Record<string, string> = {
  'dashboard.read': '代理首页',
  'users.read': '查看下级用户',
  'users.create': '创建下级用户',
  'users.update': '修改下级资料',
  'users.disable': '封禁/解封用户',
  'users.delete': '删除下级用户',
  'finance.read': '查看财务流水',
  'finance.recharge': '代理充值/进货',
  'traffic.read': '查看流量池',
  'traffic.allocate': '分配流量池',
  'orders.read': '查看订单',
  'reports.export': '导出业务数据',
  'agents.read': '查看下级代理',
  'agents.create': '发展下级代理',
  'agents.manage': '管理下级代理权限',
  'support.manage': '处理下级工单',
};

const statusLabels: Record<AgentUser['status'], string> = {
  active: '正常',
  pending: '待开通',
  expired: '已到期',
  disabled: '已停用',
};

const statusClasses: Record<AgentUser['status'], string> = {
  active: 'text-emerald-600 dark:text-emerald-400',
  pending: 'text-amber-600 dark:text-amber-400',
  expired: 'text-muted-foreground',
  disabled: 'text-rose-600 dark:text-rose-400',
};

type Tab = 'overview' | 'users' | 'agents' | 'finance';

function readError(data: unknown, fallback: string) {
  if (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') return data.error;
  return fallback;
}

function formatDate(value: string | null | undefined) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString('zh-CN');
}

function orderTypeLabel(type: string) {
  return ({
    agent_restock: '代理商进货',
    plan_purchase: '订阅购买',
    plan_switch: '套餐变更',
    traffic: '流量购买',
    recharge: '余额充值',
  } as Record<string, string>)[type] || type;
}

function walletEntryLabel(kind: string) {
  return ({
    agent_restock: '自主进货',
    admin_fund: '管理员补充',
    allocate_traffic: '分配流量',
    create_child: '创建下级',
    parent_allocate_traffic: '上级分配库存',
  } as Record<string, string>)[kind] || kind;
}

function Metric({ icon: Icon, label, value, tone = 'orange' }: { icon: typeof Wallet; label: string; value: string; tone?: 'orange' | 'blue' | 'green' | 'slate' }) {
  const tones = {
    orange: 'bg-orange-400/12 text-orange-300',
    blue: 'bg-blue-400/12 text-blue-300',
    green: 'bg-emerald-400/12 text-emerald-300',
    slate: 'bg-foreground/8 text-foreground/70',
  };
  return (
    <div className="pg-slab rounded-2xl p-5">
      <div className="flex items-center gap-3">
        <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${tones[tone]}`}><Icon className="h-5 w-5" /></div>
        <div className="min-w-0">
          <p className="truncate text-xs text-muted-foreground">{label}</p>
          <p className="mt-1 truncate text-xl font-semibold tabular-nums text-foreground">{value}</p>
        </div>
      </div>
    </div>
  );
}

function Panel({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="pg-slab overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-foreground/8 px-5 py-4">
        <h2 className="font-semibold text-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export default function AgentConsolePage() {
  const walletSymbol = useWalletSymbol();
  const [agent, setAgent] = useState<{ username: string; balance: number; agentTrafficPool: number; agentTrafficUsed: number } | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [children, setChildren] = useState<ChildAgent[]>([]);
  const [users, setUsers] = useState<AgentUser[]>([]);
  const [orders, setOrders] = useState<AgentOrder[]>([]);
  const [entries, setEntries] = useState<AgentWalletEntry[]>([]);
  const [stats, setStats] = useState<AgentStats | null>(null);
  const [purchaseConfig, setPurchaseConfig] = useState<AgentPurchaseConfig | null>(null);
  const [purchaseTrafficInput, setPurchaseTrafficInput] = useState('');
  const [purchasing, setPurchasing] = useState(false);
  const [totalOrders, setTotalOrders] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('overview');
  const [search, setSearch] = useState('');
  const [editingChild, setEditingChild] = useState<number | null>(null);
  const [childDraft, setChildDraft] = useState<string[]>([]);
  const [childDepth, setChildDepth] = useState('0');
  const [editingUser, setEditingUser] = useState<AgentUser | null>(null);
  const [editForm, setEditForm] = useState({ email: '', note: '', password: '', days: '', disabled: false });
  const [form, setForm] = useState({ username: '', password: '', email: '', trafficGB: '', days: '30' });
  const [allocation, setAllocation] = useState<Record<number, string>>({});

  const can = useCallback((key: string) => (
    permissions.includes(key) || (key === 'agents.read' && permissions.includes('agents.manage'))
  ), [permissions]);

  const load = useCallback(async (silent = false) => {
    if (silent) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const permissionsResponse = await fetch('/api/agent/permissions', { cache: 'no-store' });
      const permissionData = await permissionsResponse.json().catch(() => ({}));
      if (!permissionsResponse.ok) throw new Error(readError(permissionData, '代理权限未开通或已被回收'));

      const nextPermissions = permissionData.grant?.permissions || [];
      setAgent(permissionData.agent || null);
      setPermissions(nextPermissions);
      setChildren(permissionData.children || []);

      const requests: Promise<void>[] = [];
      if (nextPermissions.includes('dashboard.read')) {
        requests.push(fetch('/api/agent/stats', { cache: 'no-store' }).then(async (response) => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(readError(data, '代理统计加载失败'));
          setStats({
            totalUsers: Number(data.totalUsers || 0),
            todayUsers: Number(data.todayUsers || 0),
            totalConsumption: Number(data.totalConsumption || 0),
          });
        }));
      }
      if (nextPermissions.includes('users.read')) {
        requests.push(fetch('/api/agent/users?limit=100', { cache: 'no-store' }).then(async (response) => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(readError(data, '下级用户加载失败'));
          setUsers(data.users || []);
        }));
      }
      if (nextPermissions.includes('orders.read')) {
        requests.push(fetch('/api/agent/orders?pageSize=20', { cache: 'no-store' }).then(async (response) => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(readError(data, '订单加载失败'));
          setOrders(data.orders || []);
          setTotalOrders(data.total || 0);
        }));
      }
      if (nextPermissions.includes('finance.read') || nextPermissions.includes('traffic.read')) {
        requests.push(fetch('/api/agent/wallet', { cache: 'no-store' }).then(async (response) => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(readError(data, '代理库存加载失败'));
          setAgent((current) => current ? {
            ...current,
            balance: data.balance ?? current.balance,
            agentTrafficPool: data.trafficPool ?? current.agentTrafficPool,
            agentTrafficUsed: data.trafficUsed ?? current.agentTrafficUsed,
          } : current);
          setEntries(data.entries || []);
        }));
      }
      if (nextPermissions.includes('finance.recharge')) {
        requests.push(fetch('/api/agent/purchase', { cache: 'no-store' }).then(async (response) => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(readError(data, '代理进货配置加载失败'));
          setPurchaseConfig(data as AgentPurchaseConfig);
          setAgent((current) => current ? {
            ...current,
            balance: data.balance ?? current.balance,
            agentTrafficPool: data.trafficPool ?? current.agentTrafficPool,
            agentTrafficUsed: data.trafficUsed ?? current.agentTrafficUsed,
          } : current);
        }));
      }
      if (requests.length) await Promise.all(requests);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '代理后台加载失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const filteredUsers = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return users;
    return users.filter((user) => `${user.username} ${user.email || ''} ${user.id}`.toLowerCase().includes(needle));
  }, [search, users]);

  async function create(role: 'user' | 'agent') {
    if (!form.username || !form.password) return toast.error('请填写账号和密码');
    const response = await fetch('/api/agent/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...form, role, trafficGB: Number(form.trafficGB || 0), days: Number(form.days || 0) || undefined }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return toast.error(readError(data, '创建失败'));
    toast.success(role === 'agent' ? '下级代理商已创建' : '下级用户已创建');
    setForm({ username: '', password: '', email: '', trafficGB: '', days: '30' });
    void load(true);
  }

  async function updateUser() {
    if (!editingUser) return;
    const payload: Record<string, unknown> = {
      id: editingUser.id,
      email: editForm.email,
      note: editForm.note,
      disabled: editForm.disabled,
    };
    if (editForm.password) payload.password = editForm.password;
    if (editForm.days) payload.days = Number(editForm.days);
    const response = await fetch('/api/agent/users', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return toast.error(readError(data, '保存失败'));
    toast.success('账号资料已更新');
    setEditingUser(null);
    void load(true);
  }

  async function toggleUser(user: AgentUser) {
    const response = await fetch('/api/agent/users', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: user.id, disabled: !user.isDisabled }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return toast.error(readError(data, '状态更新失败'));
    toast.success(user.isDisabled ? '账号已解封' : '账号已停用');
    void load(true);
  }

  async function removeUser(user: AgentUser) {
    if (!window.confirm(`确定删除${user.role === 'agent' ? '代理商' : '用户'}“${user.username}”吗？`)) return;
    const response = await fetch(`/api/agent/users?id=${user.id}`, { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return toast.error(readError(data, '删除失败'));
    toast.success('账号已删除');
    void load(true);
  }

  async function allocate(targetId: number) {
    const trafficGB = Number(allocation[targetId] || 0);
    if (!trafficGB || trafficGB <= 0) return toast.error('请输入流量数量');
    const response = await fetch('/api/agent/wallet', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetId, trafficGB }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return toast.error(readError(data, '分配失败'));
    toast.success('流量库存已分配');
    setAllocation((old) => ({ ...old, [targetId]: '' }));
    void load(true);
  }

  async function purchaseTraffic() {
    const trafficGB = Number(purchaseTrafficInput);
    const min = purchaseConfig?.minTrafficGB || 1;
    const max = purchaseConfig?.maxTrafficGB || 1_000_000;
    if (!Number.isSafeInteger(trafficGB) || trafficGB < min || trafficGB > max) {
      return toast.error(`请输入 ${min} 至 ${max} GB 的整数`);
    }
    setPurchasing(true);
    try {
      const response = await fetch('/api/agent/purchase', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trafficGB }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return toast.error(readError(data, '进货失败'));
      setPurchaseTrafficInput('');
      toast.success(`已进货 ${trafficGB} GB，订单 #${data.order?.id || '-'} 已完成`);
      await load(true);
    } finally {
      setPurchasing(false);
    }
  }

  function editChild(child: ChildAgent) {
    setEditingChild(child.id);
    setChildDraft(child.grant.permissions || []);
    setChildDepth(String(child.grant.maxDepth || 0));
  }

  async function saveChildPermissions(agentId: number) {
    const response = await fetch('/api/agent/permissions', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId, permissions: childDraft, maxDepth: Number(childDepth) || 0, status: 'active' }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return toast.error(readError(data, '权限保存失败'));
    toast.success('下级代理权限已更新');
    setEditingChild(null);
    void load(true);
  }

  async function exportOrders() {
    const response = await fetch('/api/agent/orders?format=csv', { cache: 'no-store' });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      return toast.error(readError(data, '导出失败'));
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `代理业务数据-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    toast.success('业务数据已导出');
  }

  if (loading) {
    return <div className="flex min-h-[50vh] items-center justify-center text-muted-foreground"><RefreshCw className="mr-2 h-5 w-5 animate-spin" />加载代理中心</div>;
  }

  if (error) {
    return (
      <div data-testid="agent-console-unavailable" className="mx-auto flex min-h-[50vh] max-w-lg flex-col items-center justify-center text-center">
        <ShieldCheck className="h-10 w-10 text-orange-300" />
        <h1 className="mt-4 text-xl font-semibold text-foreground">代理中心暂不可用</h1>
        <p className="mt-2 text-sm text-muted-foreground">{error}</p>
        <button type="button" onClick={() => void load()} className="mt-5 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"><RefreshCw className="h-4 w-4" />重新加载</button>
      </div>
    );
  }

  const poolRemaining = Math.max(0, agent?.agentTrafficPool || 0);
  const canViewAgents = can('agents.read') || can('agents.create');
  const tabs: Array<{ key: Tab; label: string; icon: typeof LayoutDashboard; visible: boolean }> = [
    { key: 'overview', label: '概览', icon: LayoutDashboard, visible: can('dashboard.read') },
    { key: 'users', label: '下级用户', icon: Users, visible: can('users.read') },
    { key: 'agents', label: '下级代理', icon: ShieldCheck, visible: canViewAgents },
    { key: 'finance', label: '财务与订单', icon: Wallet, visible: can('finance.read') || can('orders.read') || can('traffic.read') },
  ];
  const activeTab = tabs.find((item) => item.key === tab && item.visible)?.key
    || tabs.find((item) => item.visible)?.key;

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-6 pb-20">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-orange-300">代理商中心</p>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-foreground">{agent?.username || '业务中心'}</h1>
          <p className="mt-2 text-sm text-muted-foreground">仅显示管理员授权的模块与本人代理树数据。</p>
        </div>
        <button type="button" onClick={() => void load(true)} disabled={refreshing} className="inline-flex items-center gap-2 rounded-xl border border-foreground/12 px-4 py-2 text-sm text-foreground transition hover:bg-foreground/6 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />刷新</button>
      </header>

      <nav className="flex max-w-full gap-1 overflow-x-auto rounded-2xl border border-foreground/8 bg-foreground/4 p-1" aria-label="代理中心模块">
        {tabs.filter((item) => item.visible).map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" onClick={() => setTab(key)} className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm transition ${activeTab === key ? 'bg-foreground/10 font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:bg-foreground/6 hover:text-foreground'}`}><Icon className="h-4 w-4" />{label}</button>
        ))}
      </nav>

      {activeTab === 'overview' && can('dashboard.read') && (
        <>
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {can('finance.read') && <Metric icon={Wallet} label="可用余额" value={`${walletSymbol}${(agent?.balance || 0).toFixed(2)}`} />}
            {can('traffic.read') && <Metric icon={BarChart3} label="可用流量池" value={`${poolRemaining.toFixed(2)} GB`} tone="blue" />}
            {can('users.read') && <Metric icon={Users} label="代理树账号" value={String(stats?.totalUsers ?? users.length)} tone="green" />}
            {can('traffic.read') && <Metric icon={Send} label="已分配库存" value={`${(agent?.agentTrafficUsed || 0).toFixed(2)} GB`} tone="slate" />}
          </section>
          <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-2xl border border-foreground/8 bg-foreground/4 px-5 py-3 text-sm text-muted-foreground">
            {can('users.read') && <span>今日新增 <strong className="font-semibold text-foreground">{stats?.todayUsers ?? 0}</strong> 个账号</span>}
            {can('finance.read') && <span>下级累计消费 <strong className="font-semibold text-foreground">{walletSymbol}{(stats?.totalConsumption ?? 0).toFixed(2)}</strong></span>}
          </div>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
            <Panel title="授权范围">
              <div className="grid gap-2 p-5 sm:grid-cols-2 lg:grid-cols-3">
                {permissions.map((permission) => <div key={permission} className="flex items-center gap-2 rounded-xl bg-foreground/5 px-3 py-2 text-sm text-foreground/80"><Check className="h-4 w-4 text-emerald-400" />{permissionLabels[permission] || permission}</div>)}
              </div>
            </Panel>
            <Panel title="快捷入口">
              <div className="grid gap-2 p-5">
                {can('finance.recharge') && <button type="button" onClick={() => setTab('finance')} className="inline-flex items-center justify-between rounded-xl border border-foreground/10 px-3 py-2.5 text-left text-sm text-foreground transition hover:bg-foreground/6">代理自主进货 <ShoppingCart className="h-4 w-4" /></button>}
                {can('orders.read') && <button type="button" onClick={() => setTab('finance')} className="inline-flex items-center justify-between rounded-xl border border-foreground/10 px-3 py-2.5 text-left text-sm text-foreground transition hover:bg-foreground/6">业务订单 <MoreHorizontal className="h-4 w-4" /></button>}
                {can('users.create') && <button type="button" onClick={() => setTab('users')} className="inline-flex items-center justify-between rounded-xl border border-foreground/10 px-3 py-2.5 text-left text-sm text-foreground transition hover:bg-foreground/6">创建下级用户 <UserPlus className="h-4 w-4" /></button>}
              </div>
            </Panel>
          </div>
        </>
      )}

      {activeTab === 'users' && can('users.read') && (
        <>
          <Panel title="下级用户" action={<div className="flex items-center gap-2"><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索账号、邮箱或 ID" className="h-9 w-52 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-xs text-foreground outline-none placeholder:text-muted-foreground" />{can('users.create') && <button type="button" onClick={() => document.getElementById('agent-create-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' })} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground"><UserPlus className="h-3.5 w-3.5" />新建</button>}</div>}>
            {filteredUsers.length === 0 ? <div className="p-10 text-center text-sm text-muted-foreground">暂无下级账号</div> : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead className="bg-foreground/4 text-xs text-muted-foreground"><tr><th className="px-5 py-3">账号</th><th className="px-5 py-3">角色</th><th className="px-5 py-3">套餐</th><th className="px-5 py-3">流量</th><th className="px-5 py-3">状态</th><th className="px-5 py-3">到期时间</th><th className="px-5 py-3 text-right">操作</th></tr></thead><tbody className="divide-y divide-foreground/6">{filteredUsers.map((user) => <tr key={user.id} className="align-middle transition hover:bg-foreground/4"><td className="px-5 py-4"><div className="font-medium text-foreground">{user.username}</div><div className="mt-1 text-xs text-muted-foreground">{user.email || '未绑定邮箱'} · #{user.id}</div></td><td className="px-5 py-4 text-foreground/75">{user.role === 'agent' ? '代理商' : '用户'}</td><td className="px-5 py-4 text-foreground/75">{user.planName}</td><td className="px-5 py-4 tabular-nums text-foreground/75">{user.trafficUsed || 0} / {user.trafficLimit || 0} GB</td><td className={`px-5 py-4 font-medium ${statusClasses[user.status]}`}>{statusLabels[user.status]}</td><td className="px-5 py-4 text-xs text-muted-foreground">{formatDate(user.expireDate)}</td><td className="px-5 py-4"><div className="flex justify-end gap-1">{((user.role !== 'agent' && can('users.update')) || (user.role === 'agent' && can('agents.manage'))) && <button type="button" title="编辑资料" aria-label="编辑资料" onClick={() => { setEditingUser(user); setEditForm({ email: user.email || '', note: user.note || '', password: '', days: '', disabled: user.isDisabled }); }} className="rounded-lg p-2 text-muted-foreground transition hover:bg-foreground/8 hover:text-foreground"><Edit3 className="h-4 w-4" /></button>}{((user.role !== 'agent' && can('users.disable')) || (user.role === 'agent' && can('agents.manage'))) && <button type="button" title={user.isDisabled ? '解封账号' : '停用账号'} aria-label={user.isDisabled ? '解封账号' : '停用账号'} onClick={() => void toggleUser(user)} className="rounded-lg p-2 text-muted-foreground transition hover:bg-foreground/8 hover:text-foreground"><Lock className="h-4 w-4" /></button>}{((user.role !== 'agent' && can('users.delete')) || (user.role === 'agent' && can('agents.manage'))) && <button type="button" title="删除账号" aria-label="删除账号" onClick={() => void removeUser(user)} className="rounded-lg p-2 text-rose-500/70 transition hover:bg-rose-500/10 hover:text-rose-500"><Trash2 className="h-4 w-4" /></button>}</div></td></tr>)}</tbody></table></div>}
          </Panel>
          {can('users.create') && <Panel title="新建下级账号"><div id="agent-create-form" className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-5"><input value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} placeholder="用户名" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><input type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="初始密码" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><input value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="邮箱（可选）" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><input type="number" min="0" value={form.trafficGB} onChange={(event) => setForm({ ...form, trafficGB: event.target.value })} placeholder="初始流量 GB" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><input type="number" min="0" value={form.days} onChange={(event) => setForm({ ...form, days: event.target.value })} placeholder="有效期天数" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-5"><button type="button" onClick={() => void create('user')} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"><UserPlus className="h-4 w-4" />创建用户</button></div></div></Panel>}
        </>
      )}

      {activeTab === 'agents' && canViewAgents && (
        <>
          {can('agents.read') && <Panel title="下级代理权限"><div className="divide-y divide-foreground/6">{children.length === 0 ? <div className="p-10 text-center text-sm text-muted-foreground">暂无下级代理</div> : children.map((child) => <div key={child.id} className="p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><div className="font-medium text-foreground">{child.username}</div><div className="mt-1 text-xs text-muted-foreground">{child.grant.status === 'active' ? '权限启用' : '权限已回收'} · 可发展 {child.grant.maxDepth} 级</div></div>{can('agents.manage') && <button type="button" onClick={() => editChild(child)} className="inline-flex items-center gap-2 rounded-lg border border-foreground/12 px-3 py-2 text-xs text-foreground"><Edit3 className="h-3.5 w-3.5" />编辑权限</button>}</div>{editingChild === child.id && <div className="mt-4 rounded-xl border border-primary/20 bg-primary/5 p-4"><div className="flex flex-wrap items-center justify-between gap-3"><span className="text-sm font-medium text-foreground">裁剪 {child.username} 的权限</span><label className="text-xs text-muted-foreground">可发展层级 <input type="number" min="0" max="20" value={childDepth} onChange={(event) => setChildDepth(event.target.value)} className="ml-2 h-8 w-16 rounded-lg border border-foreground/10 bg-background px-2 text-sm text-foreground" /></label></div><div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{Object.entries(permissionLabels).map(([key, label]) => <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg bg-foreground/5 px-2 py-2 text-xs text-foreground/80"><input type="checkbox" checked={childDraft.includes(key)} onChange={() => setChildDraft((old) => old.includes(key) ? old.filter((item) => item !== key) : [...old, key])} /><Check className="h-3 w-3 text-primary" />{label}</label>)}</div><div className="mt-3 flex gap-2"><button type="button" onClick={() => void saveChildPermissions(child.id)} className="rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground">保存权限</button><button type="button" onClick={() => setEditingChild(null)} className="rounded-lg border border-foreground/12 px-3 py-2 text-xs text-foreground">取消</button></div></div>}</div>)}</div></Panel>}
          {can('agents.create') && <Panel title="发展下级代理商"><div id="child-agent-create-form" className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-5"><input value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} placeholder="代理商账号" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><input type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="初始密码" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><input value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="邮箱（可选）" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><input type="number" min="0" value={form.trafficGB} onChange={(event) => setForm({ ...form, trafficGB: event.target.value })} placeholder="初始流量 GB" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><input type="number" min="0" value={form.days} onChange={(event) => setForm({ ...form, days: event.target.value })} placeholder="有效期天数" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /><div className="flex gap-2 sm:col-span-2 lg:col-span-5"><button type="button" onClick={() => void create('agent')} className="inline-flex items-center gap-2 rounded-lg border border-primary/30 px-4 py-2 text-sm font-medium text-primary"><ShieldCheck className="h-4 w-4" />创建下级代理</button></div></div></Panel>}
        </>
      )}

      {activeTab === 'finance' && (can('finance.read') || can('orders.read') || can('traffic.read')) && <div className="space-y-6">
        {can('finance.recharge') && <Panel title="代理商自主进货" action={<span className="text-xs text-muted-foreground">人民币（CNY）结算</span>}>
          <div id="agent-purchase-panel" className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div>
              <p className="text-sm leading-6 text-muted-foreground">直接从平台余额购买流量库存，进货成功后立即进入你的代理流量池，不会创建或扣减任何真实上游订单。</p>
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl bg-foreground/5 p-3"><p className="text-xs text-muted-foreground">进货单价</p><p className="mt-1 font-semibold tabular-nums text-foreground">{GATEWAY_CNY_SYMBOL}{(purchaseConfig?.unitPriceCny || 0).toFixed(2)} / GB</p></div>
                <div className="rounded-xl bg-foreground/5 p-3"><p className="text-xs text-muted-foreground">当前余额</p><p className="mt-1 font-semibold tabular-nums text-foreground">{GATEWAY_CNY_SYMBOL}{(agent?.balance || 0).toFixed(2)}</p></div>
                <div className="rounded-xl bg-foreground/5 p-3"><p className="text-xs text-muted-foreground">当前流量池</p><p className="mt-1 font-semibold tabular-nums text-foreground">{poolRemaining.toFixed(2)} GB</p></div>
              </div>
            </div>
            <form onSubmit={(event) => { event.preventDefault(); void purchaseTraffic(); }} className="rounded-2xl border border-foreground/10 bg-foreground/4 p-4">
              <label className="grid gap-1.5 text-xs text-muted-foreground" htmlFor="agent-purchase-traffic">进货流量（GB，整数）
                <input id="agent-purchase-traffic" data-testid="agent-purchase-traffic" type="number" inputMode="numeric" min={purchaseConfig?.minTrafficGB || 1} max={purchaseConfig?.maxTrafficGB || 1_000_000} step={purchaseConfig?.stepTrafficGB || 1} value={purchaseTrafficInput} onChange={(event) => setPurchaseTrafficInput(event.target.value)} placeholder="例如 100" className="h-11 rounded-xl border border-foreground/10 bg-background px-3 text-sm text-foreground outline-none focus:border-primary" />
              </label>
              <div className="mt-3 flex items-center justify-between text-sm"><span className="text-muted-foreground">预计应付</span><strong className="tabular-nums text-foreground">{GATEWAY_CNY_SYMBOL}{((Number(purchaseTrafficInput) || 0) * (purchaseConfig?.unitPriceCny || 0)).toFixed(2)}</strong></div>
              <button type="submit" data-testid="agent-purchase-submit" disabled={purchasing || !purchaseConfig} className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"><ShoppingCart className="h-4 w-4" />{purchasing ? '处理中…' : '确认进货'}</button>
            </form>
          </div>
        </Panel>}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{can('finance.read') && <Metric icon={Wallet} label="可用余额" value={`${walletSymbol}${(agent?.balance || 0).toFixed(2)}`} />}{can('traffic.read') && <Metric icon={BarChart3} label="流量池余额" value={`${poolRemaining.toFixed(2)} GB`} tone="blue" />}{can('orders.read') && <Metric icon={LayoutDashboard} label="代理树订单" value={String(totalOrders)} tone="green" />}{can('traffic.read') && <Metric icon={Send} label="库存累计分配" value={`${(agent?.agentTrafficUsed || 0).toFixed(2)} GB`} tone="slate" />}</div>{can('orders.read') && <Panel title="业务订单" action={<div className="flex gap-2">{can('reports.export') && <button type="button" onClick={() => void exportOrders()} className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 px-3 py-2 text-xs text-foreground"><Download className="h-3.5 w-3.5" />导出</button>}{can('finance.recharge') && <button type="button" onClick={() => document.getElementById('agent-purchase-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' })} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground"><ShoppingCart className="h-3.5 w-3.5" />自主进货</button>}</div>}>{orders.length === 0 ? <div className="p-10 text-center text-sm text-muted-foreground">暂无订单</div> : <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead className="bg-foreground/4 text-xs text-muted-foreground"><tr><th className="px-5 py-3">订单</th><th className="px-5 py-3">账号</th><th className="px-5 py-3">类型</th><th className="px-5 py-3">金额</th><th className="px-5 py-3">状态</th><th className="px-5 py-3">时间</th></tr></thead><tbody className="divide-y divide-foreground/6">{orders.map((order) => <tr key={order.id}><td className="px-5 py-3 text-muted-foreground">#{order.id}</td><td className="px-5 py-3 text-foreground">{order.username}</td><td className="px-5 py-3 text-foreground/75">{orderTypeLabel(order.type)}</td><td className="px-5 py-3 tabular-nums text-foreground">{walletSymbol}{order.amount.toFixed(2)}</td><td className="px-5 py-3 text-foreground/75">{order.status}</td><td className="px-5 py-3 text-xs text-muted-foreground">{formatDate(order.createdAt)}</td></tr>)}</tbody></table></div>}</Panel>}{can('finance.read') && <Panel title="财务流水"><div className="overflow-x-auto">{entries.length === 0 ? <div className="p-10 text-center text-sm text-muted-foreground">暂无流水</div> : <table className="w-full min-w-[700px] text-left text-sm"><thead className="bg-foreground/4 text-xs text-muted-foreground"><tr><th className="px-5 py-3">时间</th><th className="px-5 py-3">事项</th><th className="px-5 py-3">余额变化</th><th className="px-5 py-3">流量变化</th><th className="px-5 py-3">备注</th></tr></thead><tbody className="divide-y divide-foreground/6">{entries.map((entry) => <tr key={entry.id}><td className="px-5 py-3 text-xs text-muted-foreground">{formatDate(entry.createdAt)}</td><td className="px-5 py-3 text-foreground">{walletEntryLabel(entry.kind)}</td><td className="px-5 py-3 tabular-nums text-foreground">{walletSymbol}{entry.amount.toFixed(2)} · {walletSymbol}{entry.balanceAfter.toFixed(2)}</td><td className="px-5 py-3 tabular-nums text-foreground">{entry.trafficDelta.toFixed(2)} GB</td><td className="px-5 py-3 text-xs text-muted-foreground">{entry.note || '-'}</td></tr>)}</tbody></table>}</div></Panel>}{can('traffic.allocate') && <Panel title="流量池分配"><div className="overflow-x-auto"><table className="w-full min-w-[700px] text-left text-sm"><thead className="bg-foreground/4 text-xs text-muted-foreground"><tr><th className="px-5 py-3">账号</th><th className="px-5 py-3">角色</th><th className="px-5 py-3">当前配额/库存</th><th className="px-5 py-3">分配</th></tr></thead><tbody className="divide-y divide-foreground/6">{users.map((user) => <tr key={user.id}><td className="px-5 py-3 text-foreground">{user.username}</td><td className="px-5 py-3 text-foreground/75">{user.role === 'agent' ? '代理商' : '用户'}</td><td className="px-5 py-3 text-foreground/75">{user.role === 'agent' ? '代理库存' : `${user.trafficLimit || 0} GB`}</td><td className="px-5 py-3"><div className="flex items-center gap-2"><input type="number" min="0" value={allocation[user.id] || ''} onChange={(event) => setAllocation((old) => ({ ...old, [user.id]: event.target.value }))} placeholder="GB" className="h-8 w-20 rounded-lg border border-foreground/10 bg-foreground/5 px-2 text-xs text-foreground" /><button type="button" onClick={() => void allocate(user.id)} className="rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground">分配</button></div></td></tr>)}</tbody></table></div></Panel>}</div>}

      {editingUser && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" role="dialog" aria-modal="true" aria-labelledby="agent-edit-title"><div className="w-full max-w-lg rounded-2xl border border-foreground/10 bg-background p-5 shadow-2xl"><div className="flex items-center justify-between"><h2 id="agent-edit-title" className="font-semibold text-foreground">编辑 {editingUser.username}</h2><button type="button" onClick={() => setEditingUser(null)} aria-label="关闭" title="关闭" className="rounded-lg p-2 text-muted-foreground hover:bg-foreground/8 hover:text-foreground"><X className="h-4 w-4" /></button></div><div className="mt-5 grid gap-4"><label className="grid gap-1.5 text-xs text-muted-foreground">邮箱<input value={editForm.email} onChange={(event) => setEditForm({ ...editForm, email: event.target.value })} className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /></label><label className="grid gap-1.5 text-xs text-muted-foreground">备注<textarea value={editForm.note} onChange={(event) => setEditForm({ ...editForm, note: event.target.value })} rows={3} maxLength={500} className="rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2 text-sm text-foreground outline-none" /></label><label className="grid gap-1.5 text-xs text-muted-foreground">重置密码<input type="password" value={editForm.password} onChange={(event) => setEditForm({ ...editForm, password: event.target.value })} placeholder="留空表示不修改" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /></label><label className="grid gap-1.5 text-xs text-muted-foreground">调整有效期天数<input type="number" value={editForm.days} onChange={(event) => setEditForm({ ...editForm, days: event.target.value })} placeholder="正数增加，负数减少" className="h-10 rounded-lg border border-foreground/10 bg-foreground/5 px-3 text-sm text-foreground outline-none" /></label><label className="flex items-center gap-2 text-sm text-foreground"><input type="checkbox" checked={editForm.disabled} onChange={(event) => setEditForm({ ...editForm, disabled: event.target.checked })} />停用此账号</label></div><div className="mt-6 flex justify-end gap-2"><button type="button" onClick={() => setEditingUser(null)} className="rounded-lg border border-foreground/12 px-4 py-2 text-sm text-foreground">取消</button><button type="button" onClick={() => void updateUser()} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"><KeyRound className="h-4 w-4" />保存</button></div></div></div>}
    </div>
  );
}
