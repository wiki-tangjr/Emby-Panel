
'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import axios from 'axios';
import { 
    Search, 
    ShieldCheck, 
    MoreVertical, 
    UserX, 
    Edit, 
    Loader2, 
    Users as UsersIcon, 
    Wallet,
    Percent,
    Download,
    TrendingUp,
    Coins,
    Trophy,
    Medal
} from 'lucide-react';
import { motion, MotionConfig, useReducedMotion } from 'framer-motion';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { useAdminBase } from '@/lib/use-admin-base';
import toast from 'react-hot-toast';
import Pagination from '@/components/ui/Pagination';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';

interface Agent {
    id: number;
    username: string;
    email: string | null;
    balance: number;
    commissionBalance: number;
    discount: number | null;
    referralsCount: number;
    createdAt: string;
    status: string;
}

interface AgentStats {
    totalAgents: number;
    commissionBalance: number;
    referredUsers: number;
    referredConsumption: number;
    settledCommission: number;
}

interface AgentRanking {
    rank: number;
    id: number;
    username: string;
    referralsCount: number;
    referredConsumption: number;
    settledCommission: number;
    commissionBalance: number;
}

export default function AgentsPage() {
    const adminBase = useAdminBase();
    // 代理的余额与佣金都在钱包单位里结算，跟随后台货币设置。
    const walletSymbol = useWalletSymbol();
    const reduceMotion = useReducedMotion();
    const [agents, setAgents] = useState<Agent[]>([]);
    const [loading, setLoading] = useState(true);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [total, setTotal] = useState(0);
    const [totalPages, setTotalPages] = useState(1);
    const [searchQuery, setSearchQuery] = useState('');
    const [stats, setStats] = useState<AgentStats | null>(null);
    const [leaderboard, setLeaderboard] = useState<AgentRanking[]>([]);
    const [exporting, setExporting] = useState<string | null>(null);
    
    // Edit Modal State
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [selectedAgent, setSelectedAgent] = useState<Agent | null>(null);
    const [editForm, setEditForm] = useState({ discount: '' });
    
    // Revoke Modal State
    const [isRevokeModalOpen, setIsRevokeModalOpen] = useState(false);
    const editDialogRef = useDialogAccessibility(isEditModalOpen, () => setIsEditModalOpen(false));
    const revokeDialogRef = useDialogAccessibility(isRevokeModalOpen, () => setIsRevokeModalOpen(false));

    const fetchAgents = useCallback(async () => {
        setLoading(true);
        try {
            const res = await axios.get(`/api/admin/agents?page=${page}&pageSize=${pageSize}&query=${searchQuery}`);
            setAgents(res.data.list);
            setTotal(res.data.total);
            setStats(res.data.stats || null);
            setLeaderboard(res.data.leaderboard || []);
            setTotalPages(Math.ceil(res.data.total / res.data.pageSize));
        } catch (error) {
            toast.error('获取代理列表失败');
        } finally {
            setLoading(false);
        }
    }, [page, pageSize, searchQuery]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void fetchAgents();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [fetchAgents]);

    const handleExport = async (type: 'conversion' | 'consumption') => {
        setExporting(type);
        try {
            const res = await axios.get(`/api/admin/agents/export?type=${type}`, { responseType: 'blob' });
            const disposition = res.headers['content-disposition'] || '';
            const match = disposition.match(/filename="?([^";]+)"?/);
            const url = URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = match ? match[1] : `agents-${type}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            toast.success('导出成功');
        } catch {
            toast.error('导出失败');
        } finally {
            setExporting(null);
        }
    };

    const handleEditSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedAgent) return;

        try {
            await axios.put('/api/admin/agents', {
                id: selectedAgent.id,
                discount: editForm.discount
            });
            toast.success('更新成功');
            setIsEditModalOpen(false);
            fetchAgents();
        } catch (error) {
            toast.error('更新失败');
        }
    };

    const handleRevokeAgent = async () => {
        if (!selectedAgent) return;
        try {
            await axios.put('/api/admin/agents', {
                id: selectedAgent.id,
                role: 'user'
            });
            toast.success('已取消代理资格');
            setIsRevokeModalOpen(false);
            fetchAgents();
        } catch (error) {
            toast.error('操作失败');
        }
    };

    return (
        <MotionConfig reducedMotion={reduceMotion ? "always" : "never"}>
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">代理管理</h1>
                    <p className="text-gray-500 dark:text-gray-400 mt-1">管理代理商权限与折扣设置</p>
                </div>
                <Link href={`${adminBase}/agent-permissions`} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-blue-700">
                    <ShieldCheck className="h-4 w-4" />权限模板与代理库存
                </Link>
            </div>

            {/* Stats Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-6">
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-blue-100 dark:bg-blue-900/30 rounded-xl text-blue-600 dark:text-blue-400">
                            <ShieldCheck className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">代理总数</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{stats?.totalAgents ?? total}</h3>
                        </div>
                    </div>
                </div>
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-purple-100 dark:bg-purple-900/30 rounded-xl text-purple-600 dark:text-purple-400">
                            <Wallet className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">佣金余额总额</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">
                                {walletSymbol} {(stats?.commissionBalance ?? 0).toFixed(2)}
                            </h3>
                        </div>
                    </div>
                </div>
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-green-100 dark:bg-green-900/30 rounded-xl text-green-600 dark:text-green-400">
                            <UsersIcon className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">累计邀请</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">
                                {stats?.referredUsers ?? 0} 人
                            </h3>
                        </div>
                    </div>
                </div>
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-amber-100 dark:bg-amber-900/30 rounded-xl text-amber-600 dark:text-amber-400">
                            <TrendingUp className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">被邀请用户消费</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">
                                {walletSymbol} {(stats?.referredConsumption ?? 0).toFixed(2)}
                            </h3>
                        </div>
                    </div>
                </div>
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-emerald-100 dark:bg-emerald-900/30 rounded-xl text-emerald-600 dark:text-emerald-400">
                            <Coins className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">已结算佣金</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">
                                {walletSymbol} {(stats?.settledCommission ?? 0).toFixed(2)}
                            </h3>
                        </div>
                    </div>
                </div>
            </div>

            {/* Global leaderboard: independent of table search/page. */}
            <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm overflow-hidden">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-6 py-5 border-b border-gray-100 dark:border-gray-700">
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 bg-amber-100 dark:bg-amber-900/30 rounded-xl text-amber-600 dark:text-amber-400">
                            <Trophy className="w-5 h-5" />
                        </div>
                        <div>
                            <h2 className="font-semibold text-gray-900 dark:text-white">代理业绩排行榜</h2>
                            <p className="text-sm text-gray-500 dark:text-gray-400">按受邀用户累计消费排序，不受搜索和分页影响</p>
                        </div>
                    </div>
                    <span className="text-xs text-gray-400 dark:text-gray-500">展示前 10 名</span>
                </div>

                {loading && leaderboard.length === 0 ? (
                    <div className="px-6 py-10 text-center text-gray-500">
                        <Loader2 className="w-5 h-5 animate-spin inline mr-2" />
                        加载排行榜...
                    </div>
                ) : leaderboard.length === 0 ? (
                    <div className="px-6 py-10 text-center text-sm text-gray-500 dark:text-gray-400">暂无代理业绩数据</div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[760px] text-left">
                            <thead>
                                <tr className="border-b border-gray-100 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-900/50">
                                    <th className="px-6 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase w-20">排名</th>
                                    <th className="px-6 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">代理</th>
                                    <th className="px-6 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase text-right">邀请人数</th>
                                    <th className="px-6 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase text-right">累计消费</th>
                                    <th className="px-6 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase text-right">已结算佣金</th>
                                    <th className="px-6 py-3 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase text-right">佣金余额</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                {leaderboard.map((agent) => (
                                    <tr key={agent.id} className="hover:bg-gray-50/70 dark:hover:bg-gray-900/30 transition-colors">
                                        <td className="px-6 py-4">
                                            <div className={`inline-flex items-center justify-center w-8 h-8 rounded-full text-sm font-bold ${
                                                agent.rank === 1
                                                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                                                    : agent.rank === 2
                                                        ? 'bg-slate-100 text-slate-600 dark:bg-slate-700/70 dark:text-slate-200'
                                                        : agent.rank === 3
                                                            ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300'
                                                            : 'bg-gray-100 text-gray-500 dark:bg-gray-900 dark:text-gray-400'
                                            }`}>
                                                {agent.rank <= 3 ? <Medal className="w-4 h-4" /> : agent.rank}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="font-medium text-gray-900 dark:text-white">{agent.username}</div>
                                        </td>
                                        <td className="px-6 py-4 text-right text-gray-600 dark:text-gray-300">{agent.referralsCount} 人</td>
                                        <td className="px-6 py-4 text-right font-mono font-semibold text-gray-900 dark:text-white">
                                            {walletSymbol} {agent.referredConsumption.toFixed(2)}
                                        </td>
                                        <td className="px-6 py-4 text-right font-mono text-emerald-600 dark:text-emerald-400">
                                            {walletSymbol} {agent.settledCommission.toFixed(2)}
                                        </td>
                                        <td className="px-6 py-4 text-right font-mono text-gray-600 dark:text-gray-300">
                                            {walletSymbol} {agent.commissionBalance.toFixed(2)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Filters */}
            <div className="bg-white dark:bg-gray-800 p-4 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm flex flex-col sm:flex-row gap-4">
                <div className="relative flex-1 max-w-md">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
                    <input 
                        type="text"
                        placeholder="搜索代理用户名或邮箱..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full pl-10 pr-4 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                    />
                </div>
                <div className="flex items-center gap-2 sm:ml-auto">
                    <button
                        onClick={() => handleExport('conversion')}
                        disabled={exporting !== null}
                        className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-xl border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-900 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
                    >
                        {exporting === 'conversion' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                        导出转化明细
                    </button>
                    <button
                        onClick={() => handleExport('consumption')}
                        disabled={exporting !== null}
                        className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-xl border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-900 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
                    >
                        {exporting === 'consumption' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                        导出消费明细
                    </button>
                </div>
            </div>

            {/* Table */}
            <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                <div className="overflow-x-auto rounded-t-2xl">
                    <table className="w-full text-left">
                        <thead>
                            <tr className="border-b border-gray-100 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-900/50">
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">代理用户</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">当前折扣</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">账户余额</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">佣金余额</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">邀请人数</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">注册时间</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase text-right">操作</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                            {loading ? (
                                <tr>
                                    <td colSpan={7} className="px-6 py-12 text-center text-gray-500">
                                        <div className="flex justify-center items-center gap-2">
                                            <Loader2 className="w-5 h-5 animate-spin" />
                                            加载中...
                                        </div>
                                    </td>
                                </tr>
                            ) : agents.length === 0 ? (
                                <tr>
                                    <td colSpan={7} className="px-6 py-12 text-center text-gray-500">
                                        暂无代理数据
                                    </td>
                                </tr>
                            ) : (
                                agents.map((agent) => (
                                    <tr key={agent.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors">
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-3">
                                                <div className="w-10 h-10 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-blue-600 dark:text-blue-400 font-bold">
                                                    {agent.username.charAt(0).toUpperCase()}
                                                </div>
                                                <div>
                                                    <div className="font-medium text-gray-900 dark:text-white">{agent.username}</div>
                                                    <div className="text-xs text-gray-500">{agent.email || '未绑定邮箱'}</div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="inline-flex items-center gap-1 px-2.5 py-1 bg-purple-50 dark:bg-purple-900/20 text-purple-600 dark:text-purple-400 rounded-lg text-sm font-medium">
                                                <Percent className="w-3.5 h-3.5" />
                                                {agent.discount ? (agent.discount * 10).toFixed(1) : '无折扣'}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 font-mono text-gray-600 dark:text-gray-300">
                                            {walletSymbol} {agent.balance.toFixed(2)}
                                        </td>
                                        <td className="px-6 py-4 font-mono text-green-600 dark:text-green-400 font-medium">
                                            {walletSymbol} {agent.commissionBalance.toFixed(2)}
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-1 text-gray-600 dark:text-gray-300">
                                                <UsersIcon className="w-4 h-4 text-gray-400" />
                                                {agent.referralsCount}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-sm text-gray-500">
                                            {new Date(agent.createdAt).toLocaleDateString('zh-CN')}
                                        </td>
                                        <td className="px-6 py-4 text-right">
                                            <div className="flex items-center justify-end gap-2">
                                                <button 
                                                    onClick={() => {
                                                        setSelectedAgent(agent);
                                                        setEditForm({ discount: agent.discount?.toString() || '' });
                                                        setIsEditModalOpen(true);
                                                    }}
                                                    className="p-2 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors"
                                                    title="修改折扣"
                                                >
                                                    <Edit className="w-4 h-4" />
                                                </button>
                                                <button 
                                                    onClick={() => {
                                                        setSelectedAgent(agent);
                                                        setIsRevokeModalOpen(true);
                                                    }}
                                                    className="p-2 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors"
                                                    title="取消代理资格"
                                                >
                                                    <UserX className="w-4 h-4" />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
                
                {/* Pagination */}
                <Pagination
                    page={page}
                    pageSize={pageSize}
                    total={total}
                    onChangePage={setPage}
                    onChangePageSize={setPageSize}
                    loading={loading}
                />
            </div>

            {/* Edit Modal */}
            {isEditModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
                    <motion.div
                        ref={editDialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="agent-discount-dialog-title"
                        tabIndex={-1}
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
                    >
                        <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                            <h3 id="agent-discount-dialog-title" className="text-xl font-bold text-gray-900 dark:text-white mb-4">修改代理折扣</h3>
                            <form onSubmit={handleEditSubmit} className="space-y-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                                        折扣率 (0.1 - 1.0)
                                    </label>
                                    <input
                                        type="number"
                                        step="0.01"
                                        min="0.1"
                                        max="1.0"
                                        value={editForm.discount}
                                        onChange={(e) => setEditForm({ discount: e.target.value })}
                                        className="w-full px-4 py-2 border border-gray-200 dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        placeholder="例如: 0.8 表示8折"
                                        required
                                    />
                                    <p className="text-xs text-gray-500 mt-1">输入 0.8 代表该代理拿货享受 8 折优惠</p>
                                </div>
                                <div className="flex gap-3 mt-6">
                                    <button
                                        type="button"
                                        onClick={() => setIsEditModalOpen(false)}
                                        className="flex-1 px-4 py-2 border border-gray-200 dark:border-gray-700 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800"
                                    >
                                        取消
                                    </button>
                                    <button
                                        type="submit"
                                        className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700"
                                    >
                                        保存
                                    </button>
                                </div>
                            </form>
                        </div>
                    </motion.div>
                </div>
            )}

            {/* Revoke Modal */}
            {isRevokeModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
                    <motion.div
                        ref={revokeDialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="agent-revoke-dialog-title"
                        tabIndex={-1}
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
                    >
                        <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                            <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mb-4 mx-auto">
                                <UserX className="w-6 h-6 text-red-600 dark:text-red-400" />
                            </div>
                            <h3 id="agent-revoke-dialog-title" className="text-xl font-bold text-center text-gray-900 dark:text-white mb-2">确认取消代理资格?</h3>
                            <p className="text-center text-gray-500 dark:text-gray-400 mb-6">
                                该用户将降级为普通用户，不再享受代理折扣。<br/>
                                其现有余额和佣金将保留。
                            </p>
                            <div className="flex gap-3">
                                <button
                                    onClick={() => setIsRevokeModalOpen(false)}
                                    className="flex-1 px-4 py-2 border border-gray-200 dark:border-gray-700 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800"
                                >
                                    取消
                                </button>
                                <button
                                    onClick={handleRevokeAgent}
                                    className="flex-1 px-4 py-2 bg-red-600 text-white rounded-xl hover:bg-red-700"
                                >
                                    确认取消
                                </button>
                            </div>
                        </div>
                    </motion.div>
                </div>
            )}
        </div>
        </MotionConfig>
    );
}
