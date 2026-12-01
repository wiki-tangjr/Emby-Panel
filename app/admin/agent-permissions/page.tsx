'use client';

import { useEffect, useState } from 'react';
import { ShieldCheck, RefreshCw, Save, Ban, Wallet, Check } from 'lucide-react';
import toast from 'react-hot-toast';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

type Template = { id: string; name: string; description: string | null; permissions: string; maxDepth: number; active: boolean };
type Agent = { id: number; username: string; balance: number; agentTrafficPool: number; agentTrafficUsed: number; grant: { permissions: string[] | null; maxDepth: number; status: string; templateId: string | null } };

const labels: Record<string, string> = {
  'dashboard.read': '代理首页', 'users.read': '查看下级用户', 'users.create': '创建下级用户', 'users.update': '修改资料',
  'users.disable': '封禁用户', 'users.delete': '删除用户', 'finance.read': '财务流水', 'finance.recharge': '代理充值',
  'traffic.read': '流量池查看', 'traffic.allocate': '流量分配', 'orders.read': '订单查看', 'reports.export': '数据导出',
  'agents.read': '查看下级代理', 'agents.create': '发展下级代理', 'agents.manage': '下发权限', 'support.manage': '工单处理',
};

export default function AgentPermissionsPage() {
  const walletSymbol = useWalletSymbol();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [keys, setKeys] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [templateName, setTemplateName] = useState('');
  const [templatePermissions, setTemplatePermissions] = useState<string[]>([]);
  const [templateDepth, setTemplateDepth] = useState('0');
  const [selectedTemplate, setSelectedTemplate] = useState<Record<number, string>>({});
  const [editingAgent, setEditingAgent] = useState<number | null>(null);
  const [agentDraft, setAgentDraft] = useState<string[]>([]);
  const [agentDepth, setAgentDepth] = useState('0');
  const [fundDraft, setFundDraft] = useState<Record<number, { balance: string; trafficGB: string }>>({});

  async function load() {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/agent-permissions');
      if (!res.ok) throw new Error();
      const data = await res.json();
      setTemplates(data.templates || []);
      setAgents(data.agents || []);
      setKeys(data.permissionKeys || []);
      setTemplatePermissions((old) => old.length ? old.filter((key) => (data.permissionKeys || []).includes(key)) : (data.permissionKeys || []));
    } catch { toast.error('权限中心加载失败'); }
    finally { setLoading(false); }
  }
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, []);

  async function createTemplate() {
    const name = templateName.trim();
    if (!name) return toast.error('请填写模板名称');
    const res = await fetch('/api/admin/agent-permissions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'template', name, permissions: templatePermissions, maxDepth: Number(templateDepth) || 0 }) });
    if (!res.ok) return toast.error('创建模板失败');
    setTemplateName('');
    toast.success('模板已创建');
    void load();
  }

  function beginEdit(agent: Agent) {
    setEditingAgent(agent.id);
    setAgentDraft(agent.grant.permissions || []);
    setAgentDepth(String(agent.grant.maxDepth || 0));
  }

  async function saveAgentPermissions(agentId: number) {
    const res = await fetch('/api/admin/agent-permissions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'grant', agentId, permissions: agentDraft, maxDepth: Number(agentDepth) || 0, status: 'active' }) });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return toast.error(data.error || '权限保存失败');
    }
    toast.success('代理权限已更新');
    setEditingAgent(null);
    void load();
  }

  async function assign(agentId: number) {
    const templateId = selectedTemplate[agentId];
    if (!templateId) return toast.error('请选择权限模板');
    const res = await fetch('/api/admin/agent-permissions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'grant', agentId, templateId }) });
    if (!res.ok) return toast.error('权限下发失败');
    toast.success('权限已实时下发');
    void load();
  }

  async function revoke(agentId: number) {
    const res = await fetch('/api/admin/agent-permissions', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agentId, status: 'revoked' }) });
    if (!res.ok) return toast.error('权限回收失败');
    toast.success('权限已回收');
    void load();
  }

  async function fundAgent(agentId: number) {
    const draft = fundDraft[agentId] || { balance: '', trafficGB: '' };
    const balance = Number(draft.balance || 0);
    const trafficGB = Number(draft.trafficGB || 0);
    if (!Number.isFinite(balance) || !Number.isFinite(trafficGB) || balance < 0 || trafficGB < 0 || (balance === 0 && trafficGB === 0)) {
      return toast.error('请输入有效的余额或流量池数量');
    }
    const res = await fetch('/api/admin/agents/wallet', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId, balance, trafficGB, note: '权限中心补充代理库存' }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return toast.error(data.error || '库存补充失败');
    }
    setFundDraft((old) => ({ ...old, [agentId]: { balance: '', trafficGB: '' } }));
    toast.success('代理库存已补充');
    void load();
  }

  return <div className="mx-auto w-full max-w-[1440px] space-y-6 pb-20">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-bold text-gray-900 dark:text-white">代理权限中心</h1><p className="mt-1 text-sm text-gray-500 dark:text-gray-400">模板化授权、实时回收、层级裁剪和代理库存管理。</p></div>
      <button onClick={() => void load()} className="inline-flex items-center gap-2 rounded-xl border border-gray-200 px-4 py-2 text-sm dark:border-gray-700"><RefreshCw className="h-4 w-4" />刷新</button>
    </header>
    <section className="grid gap-6 lg:grid-cols-[360px_1fr]">
      <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-gray-900">
        <h2 className="font-semibold text-gray-900 dark:text-white">新建权限模板</h2>
        <input value={templateName} onChange={(e) => setTemplateName(e.target.value)} placeholder="例如：黄金代理" className="mt-4 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-800" />
        <label className="mt-3 block text-xs text-gray-500">最多可继续发展代理层级<input type="number" min="0" max="20" value={templateDepth} onChange={(e) => setTemplateDepth(e.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-900 dark:border-gray-700 dark:bg-gray-800 dark:text-white" /></label>
        <p className="mt-3 text-xs text-gray-500">勾选模板允许看到的菜单和操作。下级权限始终由服务端向下裁剪。</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">{keys.map((key) => <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg bg-gray-50 px-2 py-2 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-300"><input type="checkbox" checked={templatePermissions.includes(key)} onChange={() => setTemplatePermissions((old) => old.includes(key) ? old.filter((item) => item !== key) : [...old, key])} /><span>{labels[key] || key}</span></label>)}</div>
        <button onClick={() => void createTemplate()} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white"><Save className="h-4 w-4" />创建模板</button>
        <div className="mt-6 space-y-2">{templates.map((template) => <div key={template.id} className="rounded-xl border border-gray-200 p-3 dark:border-gray-700"><div className="font-medium text-gray-900 dark:text-white">{template.name}</div><div className="mt-1 text-xs text-gray-500">{template.maxDepth ? `可下发 ${template.maxDepth} 级` : '不可继续发展代理'} · {JSON.parse(template.permissions || '[]').length} 项权限</div></div>)}</div>
      </div>
      <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-800 dark:bg-gray-900">
        <div className="border-b border-gray-100 p-5 dark:border-gray-800"><h2 className="font-semibold text-gray-900 dark:text-white">代理实时授权</h2><p className="mt-1 text-xs text-gray-500">代理只能访问自身及下级树，平级代理、平台配置和风控规则由服务端永久隔离。</p></div>
        {loading ? <div className="p-8 text-center text-sm text-gray-500">加载中…</div> : <div className="divide-y divide-gray-100 dark:divide-gray-800">{agents.map((agent) => { const fund = fundDraft[agent.id] || { balance: '', trafficGB: '' }; return <div key={agent.id} className="grid gap-4 p-5 md:grid-cols-[1fr_auto_auto] md:items-center"><div><div className="font-medium text-gray-900 dark:text-white">{agent.username}</div><div className="mt-1 flex flex-wrap gap-3 text-xs text-gray-500"><span>余额 {walletSymbol}{agent.balance.toFixed(2)}</span><span className="inline-flex items-center gap-1"><Wallet className="h-3 w-3" />流量池 {(agent.agentTrafficPool - agent.agentTrafficUsed).toFixed(2)} GB</span><span className={agent.grant.status === 'active' ? 'text-emerald-600' : 'text-red-500'}>{agent.grant.status === 'active' ? '已启用' : '已回收'}</span></div><div className="mt-3 flex flex-wrap items-center gap-2"><input type="number" min="0" step="0.01" aria-label={`补充 ${agent.username} 余额`} placeholder="余额" value={fund.balance} onChange={(e) => setFundDraft((old) => ({ ...old, [agent.id]: { ...(old[agent.id] || { balance: '', trafficGB: '' }), balance: e.target.value } }))} className="w-24 rounded-lg border border-gray-200 bg-gray-50 px-2 py-1.5 text-xs dark:border-gray-700 dark:bg-gray-800" /><input type="number" min="0" step="0.01" aria-label={`补充 ${agent.username} 流量`} placeholder="流量 GB" value={fund.trafficGB} onChange={(e) => setFundDraft((old) => ({ ...old, [agent.id]: { ...(old[agent.id] || { balance: '', trafficGB: '' }), trafficGB: e.target.value } }))} className="w-24 rounded-lg border border-gray-200 bg-gray-50 px-2 py-1.5 text-xs dark:border-gray-700 dark:bg-gray-800" /><button type="button" onClick={() => void fundAgent(agent.id)} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 px-2.5 py-1.5 text-xs text-emerald-700 dark:border-emerald-800 dark:text-emerald-300"><Wallet className="h-3 w-3" />补充库存</button></div></div><select aria-label={`为 ${agent.username} 选择权限模板`} value={selectedTemplate[agent.id] || agent.grant.templateId || ''} onChange={(e) => setSelectedTemplate((old) => ({ ...old, [agent.id]: e.target.value }))} className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-800"><option value="">选择权限模板</option>{templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}</select><div className="flex flex-wrap gap-2"><button type="button" onClick={() => void assign(agent.id)} className="rounded-xl bg-blue-600 px-3 py-2 text-xs font-medium text-white">下发</button><button type="button" onClick={() => beginEdit(agent)} className="rounded-xl border border-blue-200 px-3 py-2 text-xs text-blue-600">编辑权限</button><button type="button" onClick={() => void revoke(agent.id)} className="inline-flex items-center gap-1 rounded-xl border border-red-200 px-3 py-2 text-xs text-red-600"><Ban className="h-3 w-3" />回收</button></div>{editingAgent === agent.id && <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-4 dark:border-blue-900/40 dark:bg-blue-950/20 md:col-span-3"><div className="flex flex-wrap items-center justify-between gap-3"><div className="text-sm font-medium text-gray-900 dark:text-white">编辑 {agent.username} 的可用权限</div><label className="text-xs text-gray-600 dark:text-gray-300">可下发层级 <input type="number" min="0" max="20" value={agentDepth} onChange={(e) => setAgentDepth(e.target.value)} className="ml-2 w-20 rounded-lg border border-gray-200 bg-white px-2 py-1 text-sm dark:border-gray-700 dark:bg-gray-800" /></label></div><div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{keys.map((key) => <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-2 py-2 text-xs dark:bg-gray-900"><input type="checkbox" checked={agentDraft.includes(key)} onChange={() => setAgentDraft((old) => old.includes(key) ? old.filter((item) => item !== key) : [...old, key])} /><Check className="h-3 w-3 text-blue-500" />{labels[key] || key}</label>)}</div><div className="mt-3 flex gap-2"><button type="button" onClick={() => void saveAgentPermissions(agent.id)} className="rounded-xl bg-blue-600 px-3 py-2 text-xs font-medium text-white">保存权限</button><button type="button" onClick={() => setEditingAgent(null)} className="rounded-xl border border-gray-200 px-3 py-2 text-xs dark:border-gray-700">取消</button></div></div>}</div>; })}</div>}
      </div>
    </section>
    <section className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-gray-900"><h2 className="font-semibold text-gray-900 dark:text-white">权限清单</h2><div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{keys.map((key) => <div key={key} className="rounded-xl bg-gray-50 px-3 py-2 text-sm text-gray-700 dark:bg-gray-800 dark:text-gray-300"><ShieldCheck className="mr-2 inline h-4 w-4 text-blue-500" />{labels[key] || key}</div>)}</div></section>
  </div>;
}
