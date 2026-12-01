
'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import {
    Search,
    ShoppingBag,
    CreditCard,
    Clock,
    CheckCircle,
    XCircle,
    AlertCircle,
    Eye,
    Filter,
    Loader2,
    Ban,
    RefreshCw
} from 'lucide-react';
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from 'framer-motion';
import clsx from 'clsx';
import toast from 'react-hot-toast';
import Button from '@/components/ui/Button';
import Pagination from '@/components/ui/Pagination';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';
import { formatWalletAmount, orderAmountSymbol } from '@/lib/currency';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

interface Order {
    id: number;
    userId: number;
    username: string;
    amount: number;
    status: string;
    type: string;
    details: string | null;
    createdAt: string;
    gatewayTradeNo: string | null;
    paidAt: string | null;
    statusNote: string | null;
    handledBy: number | null;
    handledAt: string | null;
    upstreamDeliveryTasks?: Array<{
        id: string;
        kind: string;
        status: string;
        attempts: number;
        lastError: string | null;
        compensationStatus: string;
        compensationNote: string | null;
        compensatedAt: string | null;
        upstreamMemberId: string | null;
        lastAttemptAt: string | null;
        completedAt: string | null;
    }>;
}

interface PaymentLogRow {
    id: number;
    orderId: number | null;
    gateway: string;
    event: string;
    result: string;
    payload: string;
    message: string | null;
    remoteAddr: string | null;
    createdAt: string;
}

interface OrderStats {
    todayOrders: number;
    todayRevenue: number;
    pendingCount: number;
    totalRevenue: number;
    failedCount: number;
}

const emptyStats: OrderStats = {
    todayOrders: 0,
    todayRevenue: 0,
    pendingCount: 0,
    totalRevenue: 0,
    failedCount: 0,
};

/** Statuses that mean the money already arrived; used to gate manual actions. */
const PAID_STATUSES = ['completed', 'success', 'paid'];

/** Status an admin can move an order into from the console. */
const MANUAL_ACTIONS: Array<{ status: string; label: string; confirmLabel: string; hint: string; tone: string }> = [
    {
        status: 'completed',
        label: '确认到账',
        confirmLabel: '确认到账',
        hint: '按订单本金入账到用户余额，回调丢失时用于人工补单。',
        tone: 'bg-green-600 hover:bg-green-700 text-white',
    },
    {
        status: 'failed',
        label: '标记失败',
        confirmLabel: '确认标记失败',
        hint: '仅用于充值订单；若充值已结算会同时扣回入账金额。套餐、流量和兑换订单需走对应补偿流程。',
        tone: 'bg-red-600 hover:bg-red-700 text-white',
    },
    {
        status: 'cancelled',
        label: '标记取消',
        confirmLabel: '确认标记取消',
        hint: '用于用户主动放弃的未结算订单；已结算的套餐、流量和兑换订单需走对应补偿流程。',
        tone: 'bg-gray-600 hover:bg-gray-700 text-white',
    },
];

/**
 * 订单金额的符号必须逐行判：`recharge` 行的 `amount` 是网关实收（人民币），
 * 其余类型由钱包扣减而来，跟随后台货币设置。整列套一个符号会把 `$1.20` 的
 * 套餐单标成 `¥1.20`，见 `lib/currency.ts` 的 `orderAmountSymbol`。
 */
function amountSymbolOf(order: Order, walletSymbol: string): string {
    return orderAmountSymbol(order, walletSymbol);
}

/** Amount a manual settle/revert moves: baseAmount principal when present. */
function creditOf(order: Order): number {
    if (!order.details) return order.amount;
    try {
        const base = Number(JSON.parse(order.details).baseAmount);
        return Number.isFinite(base) && base > 0 ? base : order.amount;
    } catch {
        return order.amount;
    }
}

const RESULT_STYLE: Record<string, string> = {
    settled: 'bg-green-50 text-green-700 dark:bg-green-900/25 dark:text-green-300',
    manual: 'bg-blue-50 text-blue-700 dark:bg-blue-900/25 dark:text-blue-300',
    duplicate: 'bg-amber-50 text-amber-700 dark:bg-amber-900/25 dark:text-amber-300',
    ignored: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
    failed: 'bg-red-50 text-red-700 dark:bg-red-900/25 dark:text-red-300',
};

const RESULT_LABEL: Record<string, string> = {
    settled: '已结算',
    manual: '人工处理',
    duplicate: '重复回调',
    ignored: '已忽略',
    failed: '失败',
};

const statusMap: Record<string, { label: string; color: string; icon: typeof CheckCircle }> = {
    completed: { label: '已完成', color: 'text-green-600 bg-green-50 dark:bg-green-900/20 dark:text-green-400', icon: CheckCircle },
    pending: { label: '待支付', color: 'text-yellow-600 bg-yellow-50 dark:bg-yellow-900/20 dark:text-yellow-400', icon: Clock },
    success: { label: '已完成', color: 'text-green-600 bg-green-50 dark:bg-green-900/20 dark:text-green-400', icon: CheckCircle },
    paid: { label: '已支付', color: 'text-green-600 bg-green-50 dark:bg-green-900/20 dark:text-green-400', icon: CheckCircle },
    failed: { label: '失败', color: 'text-red-600 bg-red-50 dark:bg-red-900/20 dark:text-red-400', icon: XCircle },
    cancelled: { label: '已取消', color: 'text-gray-600 bg-gray-50 dark:bg-gray-800 dark:text-gray-400', icon: XCircle },
};

const deliveryStatusLabel: Record<string, string> = {
    pending: '待交付',
    running: '交付中',
    succeeded: '已交付',
    failed: '业务失败',
    needs_reconcile: '待人工核对',
};

const deliveryCompensationLabel: Record<string, string> = {
    eligible: '可补偿',
    applied: '已补偿',
    blocked: '补偿已阻断',
};

const deliveryKindLabel: Record<string, string> = {
    'subscription.purchase': '套餐购买',
    'subscription.renew': '套餐续费',
    'subscription.switch': '套餐切换',
    'team.settlement': '代理商结算',
    'traffic.recharge': '流量充值',
    'redeem.traffic': '兑换流量',
    'redeem.days': '兑换时长',
};

function apiErrorMessage(error: unknown, fallback: string) {
    if (!axios.isAxiosError(error)) return fallback;
    const data = error.response?.data;
    if (data && typeof data === 'object') {
        const record = data as Record<string, unknown>;
        if (typeof record.error === 'string' && record.error.trim()) return record.error;
        if (typeof record.msg === 'string' && record.msg.trim()) return record.msg;
    }
    return fallback;
}

export default function OrdersPage() {
    const walletSymbol = useWalletSymbol();
    const reduceMotion = useReducedMotion();
    const [orders, setOrders] = useState<Order[]>([]);
    const [loading, setLoading] = useState(true);
    /** Monotonic fetch id, so an out-of-order response cannot clobber newer filters. */
    const fetchSeqRef = useRef(0);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [total, setTotal] = useState(0);
    const [totalPages, setTotalPages] = useState(1);
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('all');
    const [stats, setStats] = useState<OrderStats>(emptyStats);

    // Detail Modal
    const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
    const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
    const detailDialogRef = useDialogAccessibility(isDetailModalOpen, () => setIsDetailModalOpen(false));

    // Payment callback logs shown inside the detail modal
    const [orderLogs, setOrderLogs] = useState<PaymentLogRow[]>([]);
    const [logsLoading, setLogsLoading] = useState(false);
    const [retryingLogId, setRetryingLogId] = useState<number | null>(null);
    const [deliveryActionKey, setDeliveryActionKey] = useState<string | null>(null);

    // Manual handling modal
    const [handleTarget, setHandleTarget] = useState<Order | null>(null);
    const [handleAction, setHandleAction] = useState<(typeof MANUAL_ACTIONS)[number] | null>(null);
    const [handleNote, setHandleNote] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const handleDialogRef = useDialogAccessibility(
        Boolean(handleTarget && handleAction),
        () => closeHandleModal()
    );

    function closeHandleModal() {
        setHandleTarget(null);
        setHandleAction(null);
        setHandleNote('');
    }

    const fetchOrders = useCallback(async () => {
        const seq = (fetchSeqRef.current += 1);
        setLoading(true);
        try {
            const res = await axios.get(`/api/admin/orders?page=${page}&pageSize=${pageSize}&query=${searchQuery}&status=${statusFilter}`);
            if (seq !== fetchSeqRef.current) return;
            setOrders(res.data.list);
            setTotal(res.data.total);
            setTotalPages(Math.ceil(res.data.total / res.data.pageSize));
            setStats(res.data.stats || emptyStats);
        } catch (error) {
            if (seq !== fetchSeqRef.current) return;
            toast.error('获取订单列表失败');
        } finally {
            if (seq === fetchSeqRef.current) setLoading(false);
        }
    }, [page, pageSize, searchQuery, statusFilter]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            void fetchOrders();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [fetchOrders]);

    const fetchOrderLogs = async (orderId: number) => {
        setLogsLoading(true);
        try {
            const res = await axios.get(`/api/admin/payment-logs?orderId=${orderId}&pageSize=20`);
            setOrderLogs(res.data.list || []);
        } catch {
            // Logs are diagnostic only; never block the detail modal.
            setOrderLogs([]);
        } finally {
            setLogsLoading(false);
        }
    };

    /** One-click replay of a stored callback; re-verifies then settles idempotently. */
    const handleRetryLog = async (logId: number, orderId: number | null) => {
        setRetryingLogId(logId);
        try {
            const res = await axios.post(`/api/admin/payment-logs/${logId}/retry`);
            toast.success(res.data?.message || '重试成功');
            await fetchOrders();
            if (orderId != null) await refreshOrderDetail(orderId);
        } catch (error: unknown) {
            toast.error(apiErrorMessage(error, '重试失败'));
            if (orderId != null) await refreshOrderDetail(orderId);
        } finally {
            setRetryingLogId(null);
        }
    };

    /** Recover a stale worker claim, reconcile an unknown result, or retry a known failure. */
    const handleDeliveryAction = async (
        taskId: string,
        action: 'recover' | 'reconcile' | 'retry' | 'authorize_compensation' | 'compensate',
    ) => {
        const actionKey = `${taskId}:${action}`;
        setDeliveryActionKey(actionKey);
        try {
            const note = action === 'authorize_compensation'
                ? '管理员已确认上游未生效，可恢复本地权益'
                : action === 'compensate'
                    ? '管理员确认执行本地权益补偿'
                    : undefined;
            const res = await axios.post('/api/admin/upstream-deliveries', { taskId, action, note });
            const state = res.data?.state;
            toast.success(
                state === 'matched'
                    ? '已核对上游状态，交付确认完成'
                    : state === 'mismatch'
                        ? '上游状态不一致，仍需人工核对，未自动重试'
                        : state === 'authorized'
                            ? '已确认上游未生效，可以执行本地补偿'
                        : state === 'applied' || action === 'compensate'
                            ? '已完成本地权益补偿'
                        : action === 'recover'
                            ? '任务已转入人工核对，请先核对上游状态'
                        : res.data?.task?.status === 'succeeded'
                            ? '上游交付重试成功'
                            : '交付任务已更新',
            );
            await fetchOrders();
            if (selectedOrder) await refreshOrderDetail(selectedOrder.id);
        } catch (error: unknown) {
            toast.error(apiErrorMessage(error, '交付任务处理失败'));
            if (selectedOrder) await refreshOrderDetail(selectedOrder.id);
        } finally {
            setDeliveryActionKey(null);
        }
    };

    /** Reload the open order's header + callback trail from the detail endpoint. */
    const refreshOrderDetail = async (orderId: number) => {
        setLogsLoading(true);
        try {
            const res = await axios.get(`/api/admin/orders/${orderId}`);
            if (res.data?.order) setSelectedOrder(res.data.order);
            if (Array.isArray(res.data?.logs)) setOrderLogs(res.data.logs);
        } catch {
            // keep the existing detail open if the refresh fails
        } finally {
            setLogsLoading(false);
        }
    };

    const openDetail = (order: Order) => {
        setSelectedOrder(order);
        setIsDetailModalOpen(true);
        setOrderLogs([]);
        fetchOrderLogs(order.id);
    };

    const openHandleModal = (order: Order, action: (typeof MANUAL_ACTIONS)[number]) => {
        setHandleTarget(order);
        setHandleAction(action);
        setHandleNote('');
    };

    const submitManualAction = async () => {
        if (!handleTarget || !handleAction) return;
        const note = handleNote.trim();
        if (!note) {
            toast.error('请填写处理备注');
            return;
        }
        setSubmitting(true);
        try {
            const res = await axios.put(`/api/admin/orders/${handleTarget.id}`, {
                status: handleAction.status,
                note,
            });
            toast.success(res.data.message || '订单状态已更新');
            closeHandleModal();
            setIsDetailModalOpen(false);
            await fetchOrders();
        } catch (error: unknown) {
            toast.error(apiErrorMessage(error, '订单处理失败'));
        } finally {
            setSubmitting(false);
        }
    };

    const getStatusBadge = (status: string) => {
        const config = statusMap[status.toLowerCase()] || { label: status, color: 'text-gray-600 bg-gray-100 dark:bg-gray-800 dark:text-gray-300', icon: AlertCircle };
        const Icon = config.icon;
        return (
            <div className={clsx("inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium", config.color)}>
                <Icon className="w-3.5 h-3.5" />
                {config.label}
            </div>
        );
    };

    const getTypeLabel = (type: string) => {
        const map: Record<string, string> = {
            subscription: '订阅购买',
            plan_purchase: '套餐购买',
            plan_switch: '套餐切换',
            team_settlement: '代理商方案',
            traffic: '流量充值',
            balance: '余额充值',
            recharge: '余额充值',
            activation: '激活码兑换'
        };
        return map[type] || type;
    };

    return (
        <MotionConfig reducedMotion={reduceMotion ? "always" : "never"}>
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">订单管理</h1>
                    <p className="text-gray-500 dark:text-gray-400 mt-1">查看所有用户的交易记录与订单详情</p>
                </div>
            </div>

            {/* Stats Overview (Optional, could be fetched from API) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6">
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-blue-100 dark:bg-blue-900/30 rounded-xl text-blue-600 dark:text-blue-400">
                            <ShoppingBag className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">今日订单</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{stats.todayOrders}</h3>
                        </div>
                    </div>
                </div>
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-green-100 dark:bg-green-900/30 rounded-xl text-green-600 dark:text-green-400">
                            <CreditCard className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">今日收入</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">
                                {formatWalletAmount(stats.todayRevenue, walletSymbol)}
                            </h3>
                        </div>
                    </div>
                </div>
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-purple-100 dark:bg-purple-900/30 rounded-xl text-purple-600 dark:text-purple-400">
                            <Filter className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">待处理</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{stats.pendingCount}</h3>
                        </div>
                    </div>
                </div>
                <div className="bg-white dark:bg-gray-800 p-6 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-red-100 dark:bg-red-900/30 rounded-xl text-red-600 dark:text-red-400">
                            <AlertCircle className="w-6 h-6" />
                        </div>
                        <div>
                            <p className="text-sm text-gray-500 dark:text-gray-400">失败/取消</p>
                            <h3 className="text-2xl font-bold text-gray-900 dark:text-white">{stats.failedCount}</h3>
                        </div>
                    </div>
                </div>
            </div>

            {/* Filters & Search */}
            <div className="bg-white dark:bg-gray-800 p-4 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm flex flex-col md:flex-row gap-4 justify-between items-center">
                <div className="flex w-full flex-wrap gap-2 md:w-auto md:flex-nowrap">
                    {['all', 'completed', 'pending', 'failed', 'cancelled'].map((status) => (
                        <button
                            key={status}
                            onClick={() => setStatusFilter(status)}
                            className={clsx(
                                "px-4 py-2 rounded-xl text-sm font-medium transition-colors whitespace-nowrap",
                                statusFilter === status
                                    ? "bg-blue-600 text-white shadow-md shadow-blue-200 dark:shadow-none"
                                    : "bg-gray-50 dark:bg-gray-700/50 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                            )}
                        >
                            {status === 'all' ? '全部订单' : statusMap[status]?.label || status}
                        </button>
                    ))}
                </div>
                <div className="relative w-full md:w-64">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                        type="text"
                        placeholder="搜索订单号或用户..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full pl-9 pr-4 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-sm"
                    />
                </div>
            </div>

            {/* Table */}
            <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm">
                <div className="overflow-x-auto rounded-t-2xl">
                    <table className="w-full text-left">
                        <thead>
                            <tr className="border-b border-gray-100 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-900/50">
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">订单编号</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">用户</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">类型</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">金额</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">状态</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">时间</th>
                                <th className="px-6 py-4 text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase text-right">操作</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                            {loading ? (
                                <tr>
                                    <td colSpan={7} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                                        <div className="flex justify-center items-center gap-2">
                                            <Loader2 className="w-5 h-5 animate-spin" />
                                            加载中...
                                        </div>
                                    </td>
                                </tr>
                            ) : orders.length === 0 ? (
                                <tr>
                                    <td colSpan={7} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                                        暂无订单数据
                                    </td>
                                </tr>
                            ) : (
                                orders.map((order) => (
                                    <tr key={order.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors">
                                        <td className="px-6 py-4 font-mono text-sm text-gray-500 dark:text-gray-400">
                                            #{order.id.toString().padStart(6, '0')}
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-2">
                                                <div className="w-6 h-6 rounded-full bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-xs text-gray-600 dark:text-gray-300 font-bold">
                                                    {order.username.charAt(0).toUpperCase()}
                                                </div>
                                                <span className="text-sm font-medium text-gray-900 dark:text-white">{order.username}</span>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-sm text-gray-600 dark:text-gray-300">
                                            {getTypeLabel(order.type)}
                                        </td>
                                        <td className="px-6 py-4 font-mono font-medium text-gray-900 dark:text-white">
                                            {amountSymbolOf(order, walletSymbol)} {order.amount.toFixed(2)}
                                        </td>
                                        <td className="px-6 py-4">
                                            {getStatusBadge(order.status)}
                                        </td>
                                        <td className="px-6 py-4 text-sm text-gray-500 dark:text-gray-400">
                                            {new Date(order.createdAt).toLocaleString('zh-CN')}
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex items-center justify-end gap-1.5">
                                                <button
                                                    onClick={() => openDetail(order)}
                                                    className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-blue-50 hover:text-blue-600 dark:text-gray-400 dark:hover:bg-blue-900/20 dark:hover:text-blue-300"
                                                    title="查看详情与回调日志"
                                                    aria-label={`查看订单 ${order.id} 详情`}
                                                >
                                                    <Eye className="w-4 h-4" />
                                                </button>
                                                {order.type === 'recharge' && !PAID_STATUSES.includes(order.status.toLowerCase()) && (
                                                    <button
                                                        onClick={() => openHandleModal(order, MANUAL_ACTIONS[0])}
                                                        className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-green-50 hover:text-green-600 dark:text-gray-400 dark:hover:bg-green-900/20 dark:hover:text-green-300"
                                                        title="人工确认到账"
                                                        aria-label={`人工确认订单 ${order.id} 到账`}
                                                    >
                                                        <CheckCircle className="w-4 h-4" />
                                                    </button>
                                                )}
                                                {order.type === 'recharge' && PAID_STATUSES.includes(order.status.toLowerCase()) && (
                                                    <button
                                                        onClick={() => openHandleModal(order, MANUAL_ACTIONS[1])}
                                                        className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-red-50 hover:text-red-600 dark:text-gray-400 dark:hover:bg-red-900/20 dark:hover:text-red-300"
                                                        title="撤销结算"
                                                        aria-label={`撤销订单 ${order.id} 的结算`}
                                                    >
                                                        <Ban className="w-4 h-4" />
                                                    </button>
                                                )}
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

            {/* Detail Modal */}
            <AnimatePresence>
                {isDetailModalOpen && selectedOrder && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
                        <motion.div
                            ref={detailDialogRef}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="order-detail-dialog-title"
                            tabIndex={-1}
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[90vh]"
                        >
                            <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700 shrink-0">
                                <h3 id="order-detail-dialog-title" className="text-xl font-bold text-gray-900 dark:text-white">订单详情</h3>
                                <button
                                    onClick={() => setIsDetailModalOpen(false)}
                                    aria-label="关闭订单详情弹窗"
                                    className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 rounded-lg transition-colors"
                                >
                                    <XCircle className="w-5 h-5" />
                                </button>
                            </div>
                            <div className="p-6 space-y-4 overflow-y-auto custom-scrollbar flex-1">
                                <div className="grid grid-cols-2 gap-4">
                                    <div className="space-y-1">
                                        <p className="text-xs text-gray-500 dark:text-gray-400 uppercase">订单号</p>
                                        <p className="font-mono font-medium">#{selectedOrder.id}</p>
                                    </div>
                                    <div className="space-y-1">
                                        <p className="text-xs text-gray-500 dark:text-gray-400 uppercase">创建时间</p>
                                        <p className="font-medium">{new Date(selectedOrder.createdAt).toLocaleString()}</p>
                                    </div>
                                    <div className="space-y-1">
                                        <p className="text-xs text-gray-500 dark:text-gray-400 uppercase">支付金额</p>
                                        <p className="text-xl font-bold text-blue-600">{amountSymbolOf(selectedOrder, walletSymbol)} {selectedOrder.amount.toFixed(2)}</p>
                                    </div>
                                    <div className="space-y-1">
                                        <p className="text-xs text-gray-500 dark:text-gray-400 uppercase">状态</p>
                                        <div>{getStatusBadge(selectedOrder.status)}</div>
                                    </div>
                                    <div className="space-y-1">
                                        <p className="text-xs text-gray-500 dark:text-gray-400 uppercase">网关流水号</p>
                                        <p className="font-mono text-sm text-gray-700 dark:text-gray-300 break-all">
                                            {selectedOrder.gatewayTradeNo || '—'}
                                        </p>
                                    </div>
                                    <div className="space-y-1">
                                        <p className="text-xs text-gray-500 dark:text-gray-400 uppercase">到账时间</p>
                                        <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
                                            {selectedOrder.paidAt ? new Date(selectedOrder.paidAt).toLocaleString('zh-CN') : '—'}
                                        </p>
                                    </div>
                                    <div className="space-y-1">
                                        <p className="text-xs text-gray-500 dark:text-gray-400 uppercase">人工处理</p>
                                        <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
                                            {selectedOrder.handledAt
                                                ? new Date(selectedOrder.handledAt).toLocaleString('zh-CN')
                                                : '—'}
                                        </p>
                                    </div>
                                </div>

                                {selectedOrder.statusNote && (
                                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/40 dark:bg-amber-900/15">
                                        <p className="text-xs font-semibold uppercase text-amber-700 dark:text-amber-300">处理备注</p>
                                        <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">{selectedOrder.statusNote}</p>
                                    </div>
                                )}

                                {selectedOrder.upstreamDeliveryTasks?.length ? (
                                    <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 dark:border-blue-900/40 dark:bg-blue-900/15">
                                        <p className="text-xs font-semibold uppercase text-blue-700 dark:text-blue-300">上游权益交付</p>
                                        <div className="mt-2 space-y-2">
                                            {selectedOrder.upstreamDeliveryTasks.map((task) => (
                                                <div key={task.id} className="rounded-lg border border-blue-100 bg-white/70 p-2.5 text-sm dark:border-blue-900/30 dark:bg-gray-900/40">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="font-medium text-gray-800 dark:text-gray-100">
                                                            {deliveryStatusLabel[task.status] || task.status}
                                                        </span>
                                                        <span className="text-xs text-gray-500 dark:text-gray-400">
                                                            {deliveryKindLabel[task.kind] || task.kind}
                                                        </span>
                                                        <span className="ml-auto text-xs text-gray-500 dark:text-gray-400">尝试 {task.attempts} 次</span>
                                                    </div>
                                                    {task.lastError && <p className="mt-1 text-xs text-red-700 dark:text-red-300">{task.lastError}</p>}
                                                    {task.compensationStatus && task.compensationStatus !== 'none' ? (
                                                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                                                            <span className={clsx(
                                                                'rounded-full border px-2 py-0.5',
                                                                task.compensationStatus === 'applied'
                                                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-300'
                                                                    : task.compensationStatus === 'blocked'
                                                                        ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300'
                                                                        : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-300',
                                                            )}>
                                                                {deliveryCompensationLabel[task.compensationStatus] || task.compensationStatus}
                                                            </span>
                                                            {task.compensationNote && <span className="text-gray-500 dark:text-gray-400">{task.compensationNote}</span>}
                                                        </div>
                                                    ) : null}
                                                    {task.status === 'needs_reconcile' && task.compensationStatus === 'none' ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeliveryAction(task.id, 'authorize_compensation')}
                                                            disabled={deliveryActionKey !== null}
                                                            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-100 disabled:opacity-50 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-300 dark:hover:bg-amber-900/35"
                                                        >
                                                            {deliveryActionKey === `${task.id}:authorize_compensation` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AlertCircle className="h-3.5 w-3.5" />}
                                                            确认上游未生效
                                                        </button>
                                                    ) : null}
                                                    {task.compensationStatus === 'eligible' ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeliveryAction(task.id, 'compensate')}
                                                            disabled={deliveryActionKey !== null}
                                                            className="mt-2 ml-2 inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-300 dark:hover:bg-emerald-900/35"
                                                        >
                                                            {deliveryActionKey === `${task.id}:compensate` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                                                            执行本地补偿
                                                        </button>
                                                    ) : null}
                                                    {task.status === 'running' || task.status === 'needs_reconcile' || task.status === 'failed' ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeliveryAction(
                                                                task.id,
                                                                task.status === 'running'
                                                                    ? 'recover'
                                                                    : task.status === 'needs_reconcile'
                                                                        ? 'reconcile'
                                                                        : 'retry',
                                                            )}
                                                            disabled={deliveryActionKey !== null}
                                                            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-50 dark:border-blue-900/40 dark:bg-blue-900/20 dark:text-blue-300 dark:hover:bg-blue-900/35"
                                                        >
                                                            {deliveryActionKey === `${task.id}:${task.status === 'running' ? 'recover' : task.status === 'needs_reconcile' ? 'reconcile' : 'retry'}` ? (
                                                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                            ) : (
                                                                <RefreshCw className="h-3.5 w-3.5" />
                                                            )}
                                                            {task.status === 'running'
                                                                ? '恢复人工核对'
                                                                : task.status === 'needs_reconcile'
                                                                    ? '核对上游状态'
                                                                    : '重试权益交付'}
                                                        </button>
                                                    ) : null}
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                ) : null}

                                {/* Payment gateway callback trail */}
                                <div className="pt-4 border-t border-gray-100 dark:border-gray-700">
                                    <div className="mb-2 flex items-center justify-between">
                                        <p className="text-xs uppercase text-gray-500 dark:text-gray-400">支付回调日志</p>
                                        {logsLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-400" />}
                                    </div>
                                    {orderLogs.length === 0 && !logsLoading ? (
                                        <p className="rounded-xl bg-gray-50 p-3 text-sm text-gray-500 dark:bg-gray-900 dark:text-gray-400">
                                            暂无回调记录
                                        </p>
                                    ) : (
                                        <ul className="space-y-2">
                                            {orderLogs.map((log) => (
                                                <li
                                                    key={log.id}
                                                    className="rounded-xl border border-gray-100 bg-gray-50/60 p-3 dark:border-gray-700 dark:bg-gray-900/60"
                                                >
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span
                                                            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                                                RESULT_STYLE[log.result] || RESULT_STYLE.ignored
                                                            }`}
                                                        >
                                                            {RESULT_LABEL[log.result] || log.result}
                                                        </span>
                                                        <span className="font-mono text-xs text-gray-500 dark:text-gray-400">
                                                            {log.gateway} / {log.event}
                                                        </span>
                                                        <span className="ml-auto text-xs text-gray-400 dark:text-gray-500">
                                                            {new Date(log.createdAt).toLocaleString('zh-CN')}
                                                        </span>
                                                    </div>
                                                    {log.message && (
                                                        <p className="mt-1.5 text-sm text-gray-700 dark:text-gray-300">{log.message}</p>
                                                    )}
                                                    {log.remoteAddr && (
                                                        <p className="mt-0.5 font-mono text-xs text-gray-400 dark:text-gray-500">
                                                            来源 {log.remoteAddr}
                                                        </p>
                                                    )}
                                                    {(log.result === 'failed' || log.result === 'ignored') && log.orderId != null && (
                                                        <div className="mt-2 flex items-center gap-2">
                                                            <button
                                                                type="button"
                                                                onClick={() => handleRetryLog(log.id, log.orderId)}
                                                                disabled={retryingLogId === log.id}
                                                                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-50 dark:border-blue-900/40 dark:bg-blue-900/20 dark:text-blue-300 dark:hover:bg-blue-900/35"
                                                            >
                                                                {retryingLogId === log.id ? (
                                                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                                ) : (
                                                                    <RefreshCw className="h-3.5 w-3.5" />
                                                                )}
                                                                一键重试回调
                                                            </button>
                                                            <span className="text-xs text-gray-400 dark:text-gray-500">
                                                                重新验签并幂等结算，不会重复入账
                                                            </span>
                                                        </div>
                                                    )}
                                                    <details className="mt-2">
                                                        <summary className="cursor-pointer text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
                                                            查看原始报文
                                                        </summary>
                                                        <pre className="mt-2 overflow-x-auto rounded-lg bg-gray-900 p-3 font-mono text-xs text-gray-200 dark:bg-black/60">
                                                            {(() => {
                                                                try {
                                                                    return JSON.stringify(JSON.parse(log.payload), null, 2);
                                                                } catch {
                                                                    return log.payload;
                                                                }
                                                            })()}
                                                        </pre>
                                                    </details>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>

                                <div className="pt-4 border-t border-gray-100 dark:border-gray-700">
                                    <p className="text-xs text-gray-500 dark:text-gray-400 uppercase mb-2">订单详情数据</p>
                                    <div className="bg-gray-50 dark:bg-gray-900 p-4 rounded-xl overflow-x-auto">
                                        <pre className="text-xs font-mono text-gray-600 dark:text-gray-300 whitespace-pre-wrap">
                                            {(() => {
                                                if (!selectedOrder?.details) return '无详细数据';
                                                try {
                                                    return JSON.stringify(JSON.parse(selectedOrder.details), null, 2);
                                                } catch (e) {
                                                    return selectedOrder.details;
                                                }
                                            })()}
                                        </pre>
                                    </div>
                                </div>
                            </div>
                            <div className="flex flex-col-reverse gap-2 border-t border-gray-100 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:p-6 dark:border-gray-700">
                                <button
                                    onClick={() => setIsDetailModalOpen(false)}
                                    className="w-full px-4 py-2 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-xl hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors sm:w-auto"
                                >
                                    关闭
                                </button>
                                <div className="flex flex-wrap gap-2 sm:justify-end">
                                    {selectedOrder.type === 'recharge' && !PAID_STATUSES.includes(selectedOrder.status.toLowerCase()) && (
                                        <button
                                            onClick={() => openHandleModal(selectedOrder, MANUAL_ACTIONS[0])}
                                            className="inline-flex items-center gap-1.5 rounded-xl bg-green-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-green-700"
                                        >
                                            <CheckCircle className="w-4 h-4" />
                                            确认到账
                                        </button>
                                    )}
                                    {selectedOrder.type === 'recharge' && PAID_STATUSES.includes(selectedOrder.status.toLowerCase()) && (
                                        <button
                                            onClick={() => openHandleModal(selectedOrder, MANUAL_ACTIONS[1])}
                                            className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-red-700"
                                        >
                                            <Ban className="w-4 h-4" />
                                            标记失败并撤销结算
                                        </button>
                                    )}
                                    {!PAID_STATUSES.includes(selectedOrder.status.toLowerCase()) && selectedOrder.status.toLowerCase() !== 'cancelled' && (
                                        <button
                                            onClick={() => openHandleModal(selectedOrder, MANUAL_ACTIONS[2])}
                                            className="inline-flex items-center gap-1.5 rounded-xl bg-gray-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-700"
                                        >
                                            <XCircle className="w-4 h-4" />
                                            标记取消
                                        </button>
                                    )}
                                </div>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* Manual handling modal */}
            <AnimatePresence>
                {handleTarget && handleAction && (
                    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
                        <motion.div
                            ref={handleDialogRef}
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="order-handle-dialog-title"
                            tabIndex={-1}
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
                        >
                            <div className="flex items-center justify-between p-6 border-b border-gray-100 dark:border-gray-700 shrink-0">
                                <h3 id="order-handle-dialog-title" className="text-lg font-bold text-gray-900 dark:text-white">
                                    {handleAction.label}
                                </h3>
                                <button
                                    type="button"
                                    onClick={closeHandleModal}
                                    aria-label="关闭处理弹窗"
                                    className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 rounded-lg transition-colors"
                                >
                                    <XCircle className="w-5 h-5" />
                                </button>
                            </div>
                            <div className="p-6 space-y-4 overflow-y-auto custom-scrollbar flex-1">
                                <div className="flex flex-wrap gap-2">
                                    {MANUAL_ACTIONS.map((action) => (
                                        <button
                                            key={action.status}
                                            type="button"
                                            onClick={() => setHandleAction(action)}
                                            className={clsx(
                                                'rounded-xl px-3 py-1.5 text-sm font-medium transition-colors',
                                                handleAction.status === action.status
                                                    ? action.tone
                                                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-700/60 dark:text-gray-300 dark:hover:bg-gray-700'
                                            )}
                                        >
                                            {action.label}
                                        </button>
                                    ))}
                                </div>

                                <div className="rounded-xl bg-gray-50 p-4 text-sm text-gray-600 dark:bg-gray-900/60 dark:text-gray-300">
                                    <div className="flex items-center justify-between gap-4">
                                        <span className="text-xs uppercase text-gray-500 dark:text-gray-400">订单</span>
                                        <span className="font-mono text-gray-900 dark:text-white">
                                            #{handleTarget.id} / {handleTarget.username}
                                        </span>
                                    </div>
                                    <div className="mt-2 flex items-center justify-between gap-4">
                                        <span className="text-xs uppercase text-gray-500 dark:text-gray-400">订单金额</span>
                                        <span className="font-medium text-gray-900 dark:text-white">{amountSymbolOf(handleTarget, walletSymbol)} {handleTarget.amount.toFixed(2)}</span>
                                    </div>
                                    {handleTarget.type === 'recharge' && (
                                        <div className="mt-2 flex items-center justify-between gap-4">
                                            <span className="text-xs uppercase text-gray-500 dark:text-gray-400">
                                                {handleAction.status === 'completed' ? '将入账' : '将扣回'}
                                            </span>
                                            <span className="font-mono font-medium text-blue-600 dark:text-blue-400">
                                                {walletSymbol} {creditOf(handleTarget).toFixed(2)}
                                            </span>
                                        </div>
                                    )}
                                </div>

                                <p className="text-sm text-gray-600 dark:text-gray-400">{handleAction.hint}</p>

                                {handleTarget.type === 'recharge'
                                    && handleAction.status !== 'completed'
                                    && PAID_STATUSES.includes(handleTarget.status.toLowerCase()) && (
                                    <div className="flex gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/40 dark:bg-red-900/15 dark:text-red-300">
                                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                                        <span>该订单已结算过，此操作会从用户余额扣回入账金额。</span>
                                    </div>
                                )}

                                <div>
                                    <label
                                        htmlFor="order-handle-note"
                                        className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                                    >
                                        处理备注（必填）
                                    </label>
                                    <textarea
                                        id="order-handle-note"
                                        rows={3}
                                        value={handleNote}
                                        onChange={(e) => setHandleNote(e.target.value)}
                                        placeholder="例如：用户已付款但回调丢失，核对支付宝流水后人工补单"
                                        className="w-full rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-900 dark:text-white dark:placeholder-gray-500"
                                    />
                                    <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
                                        备注会写入订单审计字段与支付日志，便于后续追溯。
                                    </p>
                                </div>
                            </div>
                            <div className="flex items-center justify-end gap-3 border-t border-gray-100 p-4 sm:p-6 dark:border-gray-700">
                                <Button variant="ghost" onClick={closeHandleModal} disabled={submitting}>
                                    取消
                                </Button>
                                <Button
                                    variant={handleAction.status === 'completed' ? 'primary' : 'danger'}
                                    onClick={submitManualAction}
                                    isLoading={submitting}
                                >
                                    {submitting ? '处理中' : handleAction.confirmLabel}
                                </Button>
                            </div>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>
        </div>
        </MotionConfig>
    );
}
