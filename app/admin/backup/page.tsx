
'use client';

import { useState, useEffect } from 'react';
import axios from 'axios';
import Pagination from '@/components/ui/Pagination';
import { 
    Save, 
    FileText, 
    Trash2, 
    Loader2, 
    Database,
    RefreshCw,
    AlertCircle,
    Settings,
    Clock,
    History,
    X,
    HardDrive,
    ShieldCheck,
    Activity
} from 'lucide-react';
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from 'framer-motion';
import toast from 'react-hot-toast';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';

interface BackupFile {
    name: string;
    size: number;
    createdAt: string;
}

interface BackupConfig {
    enabled: boolean;
    intervalHours: number;
    maxBackups: number;
}

type HealthStatus = 'ok' | 'warn' | 'fail';

interface HealthCheck {
    status: HealthStatus;
    detail: string;
}

interface HealthReport {
    ok: boolean;
    generatedAt: string;
    failures: string[];
    warnings: string[];
    checks: Record<string, HealthCheck>;
}

const HEALTH_TITLES: Record<string, string> = {
    database: '本地数据库',
    upstream: '上游连通性',
    teamTraffic: '代理流量聚合',
    backups: '备份留存',
    customerMirror: '客户数据镜像',
};

const HEALTH_STATUS_STYLE: Record<HealthStatus, string> = {
    ok: 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border-green-200 dark:border-green-800',
    warn: 'bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800',
    fail: 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border-red-200 dark:border-red-800',
};

const HEALTH_STATUS_LABEL: Record<HealthStatus, string> = {
    ok: '正常',
    warn: '需关注',
    fail: '异常',
};

export default function BackupPage() {
    const reduceMotion = useReducedMotion();
    const [backups, setBackups] = useState<BackupFile[]>([]);
    const [config, setConfig] = useState<BackupConfig>({ enabled: false, intervalHours: 24, maxBackups: 30 });
    const [loading, setLoading] = useState(false);
    const [savingConfig, setSavingConfig] = useState(false);
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [showConfig, setShowConfig] = useState(false);
    const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [restoreConfirm, setRestoreConfirm] = useState<string | null>(null);
    const [restoring, setRestoring] = useState(false);
    const [health, setHealth] = useState<HealthReport | null>(null);
    const [healthLoading, setHealthLoading] = useState(false);
    const configDialogRef = useDialogAccessibility(showConfig, () => setShowConfig(false));
    const deleteDialogRef = useDialogAccessibility(Boolean(deleteConfirm), () => {
        if (!deleting) setDeleteConfirm(null);
    });
    const restoreDialogRef = useDialogAccessibility(Boolean(restoreConfirm), () => {
        if (!restoring) setRestoreConfirm(null);
    });
    
    // Pagination
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);

    const fetchBackups = async (silent = false) => {
        if (!silent) setLoading(true);
        setError(null);
        try {
            const res = await axios.get('/api/admin/backup');
            setBackups(res.data.backups);
        } catch (error: any) {
            console.error('Failed to list backups:', error);
            setError('获取备份列表失败，请稍后重试');
            if (!silent) toast.error('获取备份列表失败');
        } finally {
            if (!silent) setLoading(false);
        }
    };

    const fetchConfig = async () => {
        try {
            const res = await axios.get('/api/admin/backup/config');
            setConfig(res.data);
        } catch (error) {
            console.error('Failed to load backup config:', error);
        }
    };

    // Deep retention self-check: database, upstream, traffic aggregate, backups
    // and the local customer mirror, so a broken retention pipeline is visible
    // here instead of only surfacing after data is already lost.
    const fetchHealth = async () => {
        setHealthLoading(true);
        try {
            const res = await axios.get('/api/admin/health');
            setHealth(res.data);
        } catch (error) {
            console.error('Failed to load retention health:', error);
            setHealth(null);
        } finally {
            setHealthLoading(false);
        }
    };

    useEffect(() => {
        fetchBackups();
        fetchConfig();
        fetchHealth();
    }, []);

    const saveConfig = async () => {
        setSavingConfig(true);
        try {
            const res = await axios.post('/api/admin/backup/config', config);
            setConfig(res.data);
            toast.success('备份设置已保存');
            setShowConfig(false);
        } catch (error: any) {
            toast.error(error.response?.data?.error || '保存设置失败');
        } finally {
            setSavingConfig(false);
        }
    };

    const createBackup = async () => {
        setCreating(true);
        try {
            await axios.post('/api/admin/backup');
            toast.success('备份创建成功');
            fetchBackups(true);
        } catch (error: any) {
            console.error('Backup failed:', error);
            toast.error(error.response?.data?.error || '备份创建失败');
        } finally {
            setCreating(false);
        }
    };

    const handleDeleteClick = (filename: string) => {
        setDeleteConfirm(filename);
    };

    const handleRestoreClick = (filename: string) => {
        setRestoreConfirm(filename);
    };

    const confirmRestore = async () => {
        if (!restoreConfirm) return;
        setRestoring(true);
        try {
            await axios.post('/api/admin/backup/restore', { filename: restoreConfirm });
            toast.success('数据库恢复成功');
            setRestoreConfirm(null);
            // Optionally refresh backups to see the safety backup
            fetchBackups(true);
        } catch (error: any) {
            console.error('Restore failed:', error);
            toast.error(error.response?.data?.error || '数据库恢复失败');
        } finally {
            setRestoring(false);
        }
    };

    const confirmDelete = async () => {
        if (!deleteConfirm) return;
        setDeleting(true);
        try {
            await axios.delete(`/api/admin/backup?filename=${deleteConfirm}`);
            toast.success('备份删除成功');
            setBackups(prev => prev.filter(b => b.name !== deleteConfirm));
            setDeleteConfirm(null);
        } catch (error: any) {
            console.error('Delete backup failed:', error);
            toast.error('备份删除失败');
        } finally {
            setDeleting(false);
        }
    };

    // Pagination logic
    const total = backups.length;
    const totalPages = Math.ceil(total / pageSize);
    const paginatedBackups = backups.slice((page - 1) * pageSize, page * pageSize);

    // Adjust page if out of bounds after deletion
    useEffect(() => {
        if (page > totalPages && totalPages > 0) {
            setPage(totalPages);
        }
    }, [total, totalPages, page]);

    return (
        <MotionConfig reducedMotion={reduceMotion ? "always" : "never"}>
        <div className="space-y-6 w-full max-w-5xl mx-auto">
            {/* Header Section */}
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white flex items-center gap-2">
                        <Database className="w-6 h-6 text-blue-600 dark:text-blue-400" />
                        数据备份
                    </h1>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                        管理系统数据库备份，确保数据安全。建议定期手动备份。
                    </p>
                </div>
                <div className="flex items-center gap-2 w-full md:w-auto">
                    <button 
                        onClick={() => setShowConfig(true)}
                        className="px-4 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors shadow-sm flex items-center gap-2"
                    >
                        <Settings className="w-4 h-4" />
                        设置
                    </button>
                    <button 
                        onClick={() => fetchBackups()} 
                        disabled={loading}
                        className="px-4 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors shadow-sm flex items-center gap-2"
                    >
                        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                        刷新
                    </button>
                    <button 
                        onClick={createBackup}
                        disabled={creating || loading}
                        className="px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-medium hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500/50 transition-all shadow-sm flex items-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed"
                    >
                        {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                        {creating ? '备份中...' : '立即备份'}
                    </button>
                </div>
            </div>

            {/* Retention health */}
            <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 border-b border-gray-100 dark:border-gray-700 flex flex-wrap justify-between items-center gap-3 bg-gray-50/50 dark:bg-gray-800/50">
                    <div>
                        <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                            <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                            数据留存健康
                        </h3>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                            上游不留存客户历史数据，本地数据库是权威副本。此处汇总同步、备份与上游连通状态。
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        {health && (
                            <span className={`text-xs font-medium px-2.5 py-1 rounded-full border ${HEALTH_STATUS_STYLE[health.ok ? (health.warnings.length ? 'warn' : 'ok') : 'fail']}`}>
                                {health.ok ? (health.warnings.length ? '需关注' : '全部正常') : '存在异常'}
                            </span>
                        )}
                        <button
                            onClick={fetchHealth}
                            disabled={healthLoading}
                            className="px-3 py-1.5 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors shadow-sm flex items-center gap-1.5 disabled:opacity-60"
                        >
                            {healthLoading
                                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                : <Activity className="w-3.5 h-3.5" />}
                            重新检测
                        </button>
                    </div>
                </div>

                {healthLoading && !health ? (
                    <div className="p-10 flex flex-col items-center justify-center text-gray-400">
                        <Loader2 className="w-7 h-7 animate-spin mb-3 text-blue-500" />
                        <p className="text-sm">正在检测留存状态...</p>
                    </div>
                ) : !health ? (
                    <div className="p-6 flex items-start gap-3 text-sm text-gray-600 dark:text-gray-300">
                        <AlertCircle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                        <span>未能获取留存健康数据，请稍后重试。</span>
                    </div>
                ) : (
                    <ul className="divide-y divide-gray-100 dark:divide-gray-700">
                        {Object.entries(health.checks).map(([key, check]) => (
                            <li key={key} className="px-6 py-3.5 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-4">
                                <span className={`shrink-0 inline-flex items-center justify-center text-[11px] font-semibold px-2 py-0.5 rounded-full border w-fit ${HEALTH_STATUS_STYLE[check.status]}`}>
                                    {HEALTH_STATUS_LABEL[check.status]}
                                </span>
                                <span className="text-sm font-medium text-gray-900 dark:text-white sm:w-32 shrink-0">
                                    {HEALTH_TITLES[key] || key}
                                </span>
                                <span className="text-sm text-gray-500 dark:text-gray-400 min-w-0 break-words">
                                    {check.detail}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}

                {health && (
                    <div className="px-6 py-3 border-t border-gray-100 dark:border-gray-700 text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" />
                        检测时间 {new Date(health.generatedAt).toLocaleString('zh-CN')}
                    </div>
                )}
            </div>

            {/* Backup List */}
            <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center bg-gray-50/50 dark:bg-gray-800/50">
                    <h3 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                        <FileText className="w-4 h-4 text-gray-500" />
                        备份文件列表
                        <span className="ml-2 text-xs font-normal text-gray-500 bg-gray-200 dark:bg-gray-700 px-2 py-0.5 rounded-full">
                            {backups.length}
                        </span>
                    </h3>
                </div>

                {loading && backups.length === 0 ? (
                    <div className="p-12 flex flex-col items-center justify-center text-gray-400">
                        <Loader2 className="w-8 h-8 animate-spin mb-3 text-blue-500" />
                        <p>正在加载备份列表...</p>
                    </div>
                ) : backups.length === 0 ? (
                    <div className="p-12 flex flex-col items-center justify-center text-gray-400">
                        <div className="w-16 h-16 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center mb-4">
                            <Database className="w-8 h-8 text-gray-300 dark:text-gray-600" />
                        </div>
                        <p className="text-lg font-medium text-gray-900 dark:text-white mb-1">暂无备份</p>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">当前没有可用的数据库备份文件。</p>
                        <button 
                            onClick={createBackup}
                            className="px-4 py-2 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 rounded-lg text-sm font-medium hover:bg-blue-100 dark:hover:bg-blue-900/30 transition-colors"
                        >
                            创建第一个备份
                        </button>
                    </div>
                ) : (
                    <>
                        <div className="hidden md:block w-full overflow-x-auto relative custom-scrollbar">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="border-b border-gray-100 dark:border-gray-700 text-sm uppercase text-gray-500 dark:text-gray-400 font-semibold bg-gray-50/30 dark:bg-gray-800/80">
                                        <th className="px-6 py-4 whitespace-nowrap">文件名</th>
                                        <th className="px-6 py-4 whitespace-nowrap">大小</th>
                                        <th className="px-6 py-4 whitespace-nowrap">创建时间</th>
                                        <th className="px-6 py-4 text-right whitespace-nowrap sticky right-0 bg-gray-50 dark:bg-gray-800 z-20 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] w-[100px]">操作</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                    <AnimatePresence initial={false}>
                                        {paginatedBackups.map((backup, i) => (
                                            <motion.tr 
                                                key={backup.name}
                                                initial={{ opacity: 0, x: -20 }}
                                                animate={{ opacity: 1, x: 0 }}
                                                transition={{ delay: i * 0.05 }}
                                                className="group hover:bg-gray-50/50 dark:hover:bg-gray-700/30 transition-colors"
                                            >
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="flex items-center gap-3">
                                                        <div className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-white shadow-sm shrink-0 bg-gradient-to-br from-blue-600 to-cyan-700">
                                                            <Database className="w-5 h-5 text-white" />
                                                        </div>
                                                        <div className="flex flex-col">
                                                            <span className="font-medium text-gray-900 dark:text-white font-mono break-all">
                                                                {backup.name}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="flex items-center gap-1.5">
                                                        <HardDrive className="w-4 h-4 text-gray-400" />
                                                        <span className="text-sm text-gray-600 dark:text-gray-300">
                                                            {(backup.size / 1024 / 1024).toFixed(2)} MB
                                                        </span>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap">
                                                    <div className="flex items-center gap-1.5">
                                                        <Clock className="w-4 h-4 text-gray-400" />
                                                        <span className="text-sm text-gray-600 dark:text-gray-300">
                                                            {new Date(backup.createdAt).toLocaleString()}
                                                        </span>
                                                    </div>
                                                </td>
                                                <td className="px-6 py-4 whitespace-nowrap text-right sticky right-0 bg-white dark:bg-gray-800 z-10 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] w-[100px]">
                                                    <div className="flex items-center justify-end gap-1">
                                                        <button 
                                                            onClick={() => handleRestoreClick(backup.name)}
                                                            className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors"
                                                            title="恢复此备份"
                                                        >
                                                            <RefreshCw className="w-4 h-4" />
                                                        </button>
                                                        <button 
                                                            onClick={() => handleDeleteClick(backup.name)}
                                                            className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors"
                                                            title="删除备份"
                                                        >
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                </td>
                                            </motion.tr>
                                        ))}
                                    </AnimatePresence>
                                </tbody>
                            </table>
                        </div>

                        {/* Mobile View */}
                        <div className="md:hidden grid grid-cols-1 gap-4 p-4">
                            {paginatedBackups.map((backup) => (
                                <div key={backup.name} className="bg-white dark:bg-gray-800 p-4 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 space-y-3">
                                    <div className="flex justify-between items-start">
                                        <div className="flex items-center gap-3">
                                            <div className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-white shadow-sm shrink-0 bg-gradient-to-br from-blue-600 to-cyan-700">
                                                <Database className="w-5 h-5 text-white" />
                                            </div>
                                            <div>
                                                <div className="font-bold text-gray-900 dark:text-white font-mono break-all text-sm">{backup.name}</div>
                                                <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                                                    {(backup.size / 1024 / 1024).toFixed(2)} MB
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="text-xs text-gray-500 flex items-center gap-1">
                                        <Clock className="w-3 h-3" />
                                        {new Date(backup.createdAt).toLocaleString()}
                                    </div>
                                    <div className="flex justify-end gap-2 pt-2 border-t border-gray-100 dark:border-gray-700">
                                        <button 
                                            onClick={() => handleRestoreClick(backup.name)}
                                            className="flex items-center gap-1.5 px-3 py-1.5 text-gray-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors text-sm"
                                        >
                                            <RefreshCw className="w-4 h-4" />
                                            恢复
                                        </button>
                                        <button 
                                            onClick={() => handleDeleteClick(backup.name)}
                                            className="flex items-center gap-1.5 px-3 py-1.5 text-gray-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors text-sm"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                            删除
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>

                        <Pagination
                            page={page}
                            pageSize={pageSize}
                            total={total}
                            onChangePage={setPage}
                            onChangePageSize={setPageSize}
                            selectedCount={0}
                            loading={loading}
                        />
                    </>
                )}
            </div>

            {/* Config Modal */}
            {showConfig && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setShowConfig(false)} />
                    <motion.div
                        ref={configDialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="backup-config-dialog-title"
                        tabIndex={-1}
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]"
                    >
                        <div className="p-6 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center shrink-0">
                            <h3 id="backup-config-dialog-title" className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                                <Settings className="w-5 h-5 text-blue-600" />
                                自动备份设置
                            </h3>
                            <button onClick={() => setShowConfig(false)} aria-label="关闭自动备份设置弹窗" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        
                        <div className="p-6 space-y-6 overflow-y-auto custom-scrollbar flex-1">
                            <div className="flex items-center justify-between p-4 bg-gray-50 dark:bg-gray-700/30 rounded-xl">
                                <div>
                                    <h4 className="font-medium text-gray-900 dark:text-white">启用自动备份</h4>
                                    <p className="text-sm text-gray-500 dark:text-gray-400">系统将按照设定的时间间隔自动备份数据库</p>
                                </div>
                                <label className="relative inline-flex items-center cursor-pointer">
                                    <input 
                                        type="checkbox" 
                                        className="sr-only peer"
                                        checked={config.enabled}
                                        onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                                    />
                                    <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-blue-600"></div>
                                </label>
                            </div>

                            <div className="space-y-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                                        备份间隔（小时）
                                    </label>
                                    <div className="relative">
                                        <Clock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                        <input
                                            type="number"
                                            min="1"
                                            value={config.intervalHours}
                                            onChange={(e) => setConfig({ ...config, intervalHours: parseInt(e.target.value) || 1 })}
                                            className="w-full pl-10 pr-4 py-2 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all"
                                        />
                                    </div>
                                    <p className="text-xs text-gray-500 mt-1">建议设置为 24 小时或更长</p>
                                </div>

                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                                        保留最新备份数量
                                    </label>
                                    <div className="relative">
                                        <History className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                        <input
                                            type="number"
                                            min="1"
                                            value={config.maxBackups}
                                            onChange={(e) => setConfig({ ...config, maxBackups: parseInt(e.target.value) || 1 })}
                                            className="w-full pl-10 pr-4 py-2 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all"
                                        />
                                    </div>
                                    <p className="text-xs text-gray-500 mt-1">超过此数量的旧备份将被自动删除</p>
                                </div>
                            </div>
                        </div>

                        <div className="p-6 border-t border-gray-100 dark:border-gray-700 flex justify-end gap-3">
                            <button 
                                onClick={() => setShowConfig(false)}
                                className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
                            >
                                取消
                            </button>
                            <button 
                                onClick={saveConfig}
                                disabled={savingConfig}
                                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2 disabled:opacity-70"
                            >
                                {savingConfig && <Loader2 className="w-4 h-4 animate-spin" />}
                                保存设置
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}

            {/* Delete Confirmation Modal */}
            {deleteConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => !deleting && setDeleteConfirm(null)} />
                    <motion.div
                        ref={deleteDialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="backup-delete-dialog-title"
                        tabIndex={-1}
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
                    >
                        <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                            <div className="flex items-center gap-4 mb-4">
                                <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center text-red-600 dark:text-red-400">
                                    <AlertCircle className="w-6 h-6" />
                                </div>
                                <div>
                                    <h3 id="backup-delete-dialog-title" className="text-lg font-bold text-gray-900 dark:text-white">确认删除备份</h3>
                                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                                        您确定要删除此备份文件吗？
                                    </p>
                                </div>
                            </div>
                            
                            <div className="bg-gray-50 dark:bg-gray-700/30 p-3 rounded-lg border border-gray-100 dark:border-gray-700 mb-6">
                                <p className="text-sm font-mono text-gray-600 dark:text-gray-300 break-all text-center">
                                    {deleteConfirm}
                                </p>
                            </div>

                            <div className="flex justify-end gap-3">
                                <button 
                                    onClick={() => setDeleteConfirm(null)}
                                    disabled={deleting}
                                    className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors disabled:opacity-50"
                                >
                                    取消
                                </button>
                                <button 
                                    onClick={confirmDelete}
                                    disabled={deleting}
                                    className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors flex items-center gap-2 disabled:opacity-70"
                                >
                                    {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                                    {deleting ? '删除中...' : '确认删除'}
                                </button>
                            </div>
                        </div>
                    </motion.div>
                </div>
            )}

            {/* Restore Confirmation Modal */}
            {restoreConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => !restoring && setRestoreConfirm(null)} />
                    <motion.div
                        ref={restoreDialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="backup-restore-dialog-title"
                        tabIndex={-1}
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
                    >
                        <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                            <div className="flex items-center gap-4 mb-4">
                                <div className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-blue-600 dark:text-blue-400">
                                    <RefreshCw className="w-6 h-6" />
                                </div>
                                <div>
                                    <h3 id="backup-restore-dialog-title" className="text-lg font-bold text-gray-900 dark:text-white">确认恢复数据库</h3>
                                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                                        您确定要将数据库恢复到此备份状态吗？当前数据将被覆盖。
                                    </p>
                                </div>
                            </div>
                            
                            <div className="bg-gray-50 dark:bg-gray-700/30 p-3 rounded-lg border border-gray-100 dark:border-gray-700 mb-6">
                                <p className="text-sm font-mono text-gray-600 dark:text-gray-300 break-all text-center">
                                    {restoreConfirm}
                                </p>
                            </div>

                            <div className="flex justify-end gap-3">
                                <button 
                                    onClick={() => setRestoreConfirm(null)}
                                    disabled={restoring}
                                    className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors disabled:opacity-50"
                                >
                                    取消
                                </button>
                                <button 
                                    onClick={confirmRestore}
                                    disabled={restoring}
                                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2 disabled:opacity-70"
                                >
                                    {restoring ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                                    {restoring ? '恢复中...' : '确认恢复'}
                                </button>
                            </div>
                        </div>
                    </motion.div>
                </div>
            )}

            {/* Error Message */}
            {error && (
                <div className="p-4 bg-red-50 dark:bg-red-900/10 border border-red-100 dark:border-red-900/20 rounded-xl flex items-center gap-3 text-red-600 dark:text-red-400 text-sm animate-in fade-in slide-in-from-top-2">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <p>{error}</p>
                    <button onClick={() => fetchBackups()} className="underline hover:text-red-800 dark:hover:text-red-300 ml-auto font-medium">重试</button>
                </div>
            )}
        </div>
        </MotionConfig>
    );
}
