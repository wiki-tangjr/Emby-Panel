'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useAdminBase } from '@/lib/use-admin-base';
import { 
  Users, 
  DollarSign, 
  ShoppingCart, 
  Activity, 
  UserPlus, 
  TrendingUp, 
  Server, 
  Clock, 
  ArrowUpRight,
  Shield,
  Zap,
  AlertTriangle,
  Copy,
  CheckCircle2,
  XCircle,
  ChevronDown,
  Check
} from 'lucide-react';
import axios from 'axios';
import clsx from 'clsx';
import toast from 'react-hot-toast';
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from 'framer-motion';
import Modal from '@/components/Modal';
import { copyText } from '@/lib/client-copy';
import { orderAmountSymbol } from '@/lib/currency';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

function formatTraffic(gb: number) {
    if (!gb) return '0 GB';
    return `${gb} GB`;
}

function formatDate(dateStr: string | Date) {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

export default function AdminDashboard() {
  const adminBase = useAdminBase();
  const reduceMotion = useReducedMotion();
  const walletSymbol = useWalletSymbol();
  const [stats, setStats] = useState({
      totalUsers: 0,
      totalAgents: 0,
      totalIncome: 0,
      agentTodayIncome: 0,
      todayNewUsers: 0,
      todayAgentNewUsers: 0,
      todayOrders: 0,
      teamTraffic: null as any
  });
  const [recentUsers, setRecentUsers] = useState<any[]>([]);
  const [recentOrders, setRecentOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [hasDashboardData, setHasDashboardData] = useState(false);
  const dashboardRequestSeq = useRef(0);
  const hasDashboardDataRef = useRef(false);
  const [uhdStatus, setUhdStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [endpoints, setEndpoints] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<{
      expiringIn3Days: any[],
      expiringIn7Days: any[],
      lowTrafficUsers: any[]
  }>({
      expiringIn3Days: [],
      expiringIn7Days: [],
      lowTrafficUsers: []
  });

  const [copyModal, setCopyModal] = useState<{
      isOpen: boolean;
      type: 'exp3' | 'exp7' | 'traffic';
      title: string;
      allUsers: any[];
      newUsers: any[];
      lastCopyTime: number | null;
      agents: string[];
      selectedAgent: string; // 'all' | 'direct' | agentName
  }>({
      isOpen: false,
      type: 'exp3',
      title: '',
      allUsers: [],
      newUsers: [],
      lastCopyTime: null,
      agents: [],
      selectedAgent: 'all'
  });

  const [agentDropdownOpen, setAgentDropdownOpen] = useState(false);

  const [trafficRefreshInterval, setTrafficRefreshInterval] = useState(5 * 60 * 1000); // Default 5 minutes

  const [trafficDropdownOpen, setTrafficDropdownOpen] = useState(false);
  const [lastTrafficUpdate, setLastTrafficUpdate] = useState<Date | null>(null);

  const [teamSize, setTeamSize] = useState(0); // 0 until the real upstream member count arrives
  const [teamSizeInput, setTeamSizeInput] = useState('');
  const [teamSizeModalOpen, setTeamSizeModalOpen] = useState(false);

  const [activeAlertTab, setActiveAlertTab] = useState<'exp3' | 'exp7' | 'traffic'>('exp3');
  const [slideDirection, setSlideDirection] = useState(0);

  const slideVariants = {
    enter: (direction: number) => ({
      x: direction > 0 ? 200 : -200,
      opacity: 0
    }),
    center: {
      x: 0,
      opacity: 1
    },
    exit: (direction: number) => ({
      x: direction < 0 ? 200 : -200,
      opacity: 0
    })
  };

  const handleTabChange = (newTab: 'exp3' | 'exp7' | 'traffic') => {
    if (newTab === activeAlertTab) return;
    const tabs = ['exp3', 'exp7', 'traffic'];
    const oldIndex = tabs.indexOf(activeAlertTab);
    const newIndex = tabs.indexOf(newTab);
    setSlideDirection(newIndex > oldIndex ? 1 : -1);
    setActiveAlertTab(newTab);
  };
  // Removed refreshKey as it was used for entrance animation trigger

  useEffect(() => {
    // Load saved team size
    const savedSize = localStorage.getItem('team_size_setting');
    if (savedSize) {
        setTeamSize(parseInt(savedSize));
        setTeamSizeInput(savedSize);
    }
    fetchData();
    checkUhdStatus();
  }, []);

  const handleSaveTeamSize = () => {
      const size = parseInt(teamSizeInput);
      if (isNaN(size) || size < 0) {
          toast.error('请输入有效的人数');
          return;
      }
      setTeamSize(size);
      localStorage.setItem('team_size_setting', size.toString());
      setTeamSizeModalOpen(false);
      toast.success('代理账号规模设置已更新');
  };

  useEffect(() => {
    // Traffic auto-refresh timer
    const timer = setInterval(() => {
        // Only refresh traffic part ideally, but fetchData refreshes everything which is fine
        // Or we can make a specific function for traffic
        fetchData();
    }, trafficRefreshInterval);
    return () => clearInterval(timer);
  }, [trafficRefreshInterval]);

  const checkUhdStatus = async () => {
    try {
      setUhdStatus('checking');
      const res = await axios.get('/api/admin/uhd-status');
      setUhdStatus(res.data.status);
      setEndpoints(res.data.endpoints || []);
    } catch (e) {
      setUhdStatus('offline');
      setEndpoints([]);
    }
  };

  const fetchData = async (showLoading = false) => {
    const requestSeq = ++dashboardRequestSeq.current;
    if (showLoading) setLoading(true);

    try {
        const res = await axios.get('/api/admin/dashboard');
        if (requestSeq !== dashboardRequestSeq.current) return;
        const data = res.data;
        
        if (data.stats) setStats(data.stats);
        if (data.recentUsers) setRecentUsers(data.recentUsers);
        if (data.recentOrders) setRecentOrders(data.recentOrders);
        if (data.alerts) setAlerts(data.alerts);

        // Keep the displayed headcount honest: follow the upstream member count
        // unless the admin pinned a manual override (persisted in localStorage, so
        // the refresh timer never reads a stale value from a captured closure).
        const pinned = typeof window !== 'undefined' && !!localStorage.getItem('team_size_setting');
        const upstreamMembers = Number(data.stats?.teamTraffic?.members);
        if (!pinned && Number.isFinite(upstreamMembers) && upstreamMembers > 0) {
            setTeamSize(upstreamMembers);
            setTeamSizeInput(String(upstreamMembers));
        }
        
        setLastTrafficUpdate(new Date());
        hasDashboardDataRef.current = true;
        setHasDashboardData(true);
        setDashboardError(null);
        // setRefreshKey(prev => prev + 1); // Animation trigger removed
    } catch (error) {
        if (requestSeq !== dashboardRequestSeq.current) return;
        console.error('Failed to fetch dashboard data:', error);
        setDashboardError(hasDashboardDataRef.current
            ? '仪表盘数据刷新失败，已保留上次成功加载的数据。'
            : '仪表盘数据加载失败，请刷新重试。');
    } finally {
        if (requestSeq === dashboardRequestSeq.current) setLoading(false);
    }
  };

  const copyToClipboard = async (text: string) => {
      const copied = await copyText(text);
      copied ? toast.success('已复制到剪贴板') : toast.error('复制失败，请手动复制');
  };

  const formatCopyText = (users: any[], title: string, type: 'exp3' | 'exp7' | 'traffic') => {
      const now = new Date();
      const timeStr = now.toLocaleString('zh-CN', { hour12: false }); // YYYY/MM/DD HH:mm:ss
      
      let content = '';
      
      if (type === 'traffic') {
          content = users.map(u => {
              const limitGB = u.trafficLimit || 0;
              const usedMB = u.trafficUsed || 0;
              const limitMB = limitGB * 1024;
              const remainingMB = Math.max(0, limitMB - usedMB);
              
              const usedStr = usedMB >= 1024 ? `${(usedMB/1024).toFixed(2)}GB` : `${usedMB.toFixed(0)}MB`;
              const limitStr = `${limitGB}GB`;
              const remainingStr = remainingMB >= 1024 ? `${(remainingMB/1024).toFixed(2)}GB` : `${remainingMB.toFixed(0)}MB`;
              const percent = limitMB > 0 ? ((usedMB / limitMB) * 100).toFixed(1) : '0';

              return `用户名: ${u.username}\n已用流量: ${usedStr} / ${limitStr} (${percent}%)\n剩余流量: ${remainingStr}`;
          }).join('\n------------------------\n');
      } else {
          content = users.map(u => {
              const expireDate = new Date(u.expireDate);
              const now = new Date();
              const diffTime = expireDate.getTime() - now.getTime();
              const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
              const daysStr = diffDays > 0 ? `剩余 ${diffDays} 天` : '已过期';
              return `用户名: ${u.username}\n到期时间: ${formatDate(expireDate)}\n状态: ${daysStr}`;
          }).join('\n------------------------\n');
      }

      return `【${title}】\n导出时间: ${timeStr}\n\n${content}`;
  };

  const handleCopyClick = (users: any[], title: string, type: 'exp3' | 'exp7' | 'traffic') => {
      if (!users || users.length === 0) {
          toast.error('暂无数据可复制');
          return;
      }

      const storageKey = `copy_history_${type}`;
      const historyStr = localStorage.getItem(storageKey);
      
      // Extract unique agents
      const agents = Array.from(new Set(users.map((u: any) => u.agentName).filter(Boolean))) as string[];

      if (!historyStr) {
          setCopyModal({
              isOpen: true,
              type,
              title,
              allUsers: users,
              newUsers: users, // All are new if no history
              lastCopyTime: null,
              agents,
              selectedAgent: 'all'
          });
          return;
      }

      // Has history, check for new users
      const history = JSON.parse(historyStr);
      const lastUserIds = new Set(history.userIds);
      const newUsers = users.filter(u => !lastUserIds.has(u.id || u.username));
      
      setCopyModal({
          isOpen: true,
          type,
          title,
          allUsers: users,
          newUsers,
          lastCopyTime: history.timestamp,
          agents,
          selectedAgent: 'all'
      });
  };

  const confirmCopy = (mode: 'all' | 'new') => {
      const { allUsers, newUsers, title, type, selectedAgent } = copyModal;
      let usersToCopy = mode === 'new' ? newUsers : allUsers;
      
      // Filter by agent
      if (selectedAgent === 'direct') {
          usersToCopy = usersToCopy.filter(u => !u.agentName);
      } else if (selectedAgent !== 'all') {
          usersToCopy = usersToCopy.filter(u => u.agentName === selectedAgent);
      }

      if (usersToCopy.length === 0) {
          toast.error('该筛选条件下没有用户数据');
          return;
      }

      let finalTitle = title;
      if (selectedAgent === 'direct') finalTitle += ' (直属用户)';
      else if (selectedAgent !== 'all') finalTitle += ` (代理: ${selectedAgent})`;
      
      if (mode === 'new') finalTitle += ' (新增)';

      const text = formatCopyText(usersToCopy, finalTitle, type);
      copyToClipboard(text);

      localStorage.setItem(`copy_history_${type}`, JSON.stringify({
          timestamp: Date.now(),
          userIds: allUsers.map(u => u.id || u.username)
      }));

      setCopyModal(prev => ({ ...prev, isOpen: false }));
  };

  const allStats = [
    { 
        name: '总用户数', 
        value: stats.totalUsers, 
        icon: Users, 
        trend: '+12%', 
        trendUp: true,
        color: 'text-blue-600 dark:text-blue-400', 
        bg: 'bg-blue-50 dark:bg-blue-500/10',
        border: 'border-blue-100 dark:border-blue-500/20'
    },
    { 
        name: '总收入', 
        // 新订单的充值本金、套餐和代理商结算均按人民币记账；展示符号跟随
        // 后台钱包设置，默认就是 `¥`。
        value: `${walletSymbol}${stats.totalIncome.toFixed(2)}`, 
        icon: DollarSign, 
        trend: '+24%', 
        trendUp: true,
        color: 'text-emerald-600 dark:text-emerald-400', 
        bg: 'bg-emerald-50 dark:bg-emerald-500/10',
        border: 'border-emerald-100 dark:border-emerald-500/20'
    },
    { 
        name: '今日订单', 
        value: stats.todayOrders, 
        icon: ShoppingCart, 
        trend: 'Live', 
        trendUp: true,
        color: 'text-cyan-600 dark:text-cyan-400', 
        bg: 'bg-cyan-50 dark:bg-cyan-500/10',
        border: 'border-cyan-100 dark:border-cyan-500/20'
    },
    { 
        name: 'API 状态', 
        value: uhdStatus === 'checking' ? '检测中...' : uhdStatus === 'online' ? '运行正常' : '连接异常', 
        icon: Activity, 
        trend: uhdStatus === 'online' ? '99.9%' : 'Error',
        trendUp: uhdStatus === 'online',
        color: uhdStatus === 'online' ? 'text-emerald-600 dark:text-emerald-400' : uhdStatus === 'checking' ? 'text-yellow-600 dark:text-yellow-400' : 'text-red-600 dark:text-red-400', 
        bg: uhdStatus === 'online' ? 'bg-emerald-50 dark:bg-emerald-500/10' : uhdStatus === 'checking' ? 'bg-yellow-50 dark:bg-yellow-500/10' : 'bg-red-50 dark:bg-red-500/10',
        border: uhdStatus === 'online' ? 'border-emerald-100 dark:border-emerald-500/20' : uhdStatus === 'checking' ? 'border-yellow-100 dark:border-yellow-500/20' : 'border-red-100 dark:border-red-500/20'
    },
    { name: '总代理数', value: stats.totalAgents, icon: Shield, color: 'text-indigo-600 dark:text-indigo-400', bg: 'bg-indigo-50 dark:bg-indigo-500/10' },
    { name: '代理今日收入', value: `${walletSymbol}${stats.agentTodayIncome.toFixed(2)}`, icon: TrendingUp, color: 'text-orange-600 dark:text-orange-400', bg: 'bg-orange-50 dark:bg-orange-500/10' },
    { name: '今日新用户', value: stats.todayNewUsers, icon: UserPlus, color: 'text-purple-600 dark:text-purple-400', bg: 'bg-purple-50 dark:bg-purple-500/10' },
    { name: '代理新用户', value: stats.todayAgentNewUsers, icon: UserPlus, color: 'text-pink-600 dark:text-pink-400', bg: 'bg-pink-50 dark:bg-pink-500/10' },
  ];

  return (
    <MotionConfig reducedMotion={reduceMotion ? "always" : "never"}>
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white tracking-tight">概览仪表盘</h1>
          <p className="text-gray-500 dark:text-gray-400 text-sm mt-1">实时监控系统各项核心指标与业务数据。</p>
        </div>
        <button 
          onClick={() => { fetchData(true); checkUhdStatus(); }}
          aria-label="刷新数据"
          className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-[#161b22] border border-gray-200 dark:border-gray-800 rounded-lg text-sm font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors shadow-sm"
        >
          <Activity size={16} className={loading ? 'animate-spin' : ''} />
          刷新数据
        </button>
      </div>

      {dashboardError && (
        <div
          role="alert"
          data-dashboard-error
          className="flex flex-col gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200 sm:flex-row sm:items-center"
        >
          <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{dashboardError}</p>
            <p className="mt-1 text-xs text-red-700 dark:text-red-300">
              {hasDashboardData ? '当前页面继续显示最近一次成功获取的数据。' : '请检查本地服务或数据库状态后重试。'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => fetchData(true)}
            disabled={loading}
            className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 transition-colors hover:bg-red-100 disabled:cursor-wait disabled:opacity-60 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200 dark:hover:bg-red-900/40"
          >
            {loading ? '重新加载中...' : '重新加载'}
          </button>
        </div>
      )}

      {(!dashboardError || hasDashboardData) && (
      <>
      
      {/* Stats Grid */}
      <div className="space-y-6">
        {/* Core Stats - Taller, Vertical Layout */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {allStats.slice(0, 4).map((stat, i) => {
            const Icon = stat.icon;
            
            // Calculate trend based on real data
            let trendValue = stat.trend;
            let isTrendUp = stat.trendUp;
            
            // Custom trend logic for specific stats
            if (stat.name === '总用户数') {
                // Compare today's new users to total users (approximate daily growth)
                const growth = stats.totalUsers > 0 ? (stats.todayNewUsers / stats.totalUsers * 100) : 0;
                trendValue = growth > 0 ? `+${growth.toFixed(1)}%` : '0%';
                isTrendUp = true;
            } else if (stat.name === '总收入') {
                trendValue = stats.todayOrders > 0 ? `+${stats.todayOrders} 单` : '无订单';
                isTrendUp = stats.todayOrders > 0;
            } else if (stat.name === '今日订单') {
                trendValue = 'Live';
                isTrendUp = true;
            }

            return (
              <div 
                key={i} 
                data-dashboard-stat={stat.name === '总用户数' ? 'total-users' : undefined}
                className="bg-white dark:bg-[#161b22] rounded-2xl p-6 border border-gray-100 dark:border-gray-800 shadow-sm hover:shadow-md hover:border-blue-100 dark:hover:border-blue-900/30 transition-all duration-300 group"
              >
                <div className="flex flex-col h-full justify-between gap-4">
                  <div className="flex justify-between items-start">
                    <div className={`p-3 rounded-xl ${stat.bg} group-hover:scale-110 transition-transform duration-300`}>
                      <Icon className={`w-6 h-6 ${stat.color}`} />
                    </div>
                    <div className={`flex items-center gap-1 text-xs font-bold px-2 py-1 rounded-full ${isTrendUp ? 'bg-green-50 text-green-600 dark:bg-green-500/10 dark:text-green-400' : 'bg-gray-50 text-gray-500 dark:bg-gray-800 dark:text-gray-400'}`}>
                      {isTrendUp && <ArrowUpRight size={12} />}
                      {trendValue}
                    </div>
                  </div>
                  <div>
                    <h3 data-stat-value className="text-3xl font-bold text-gray-900 dark:text-white tracking-tight mb-1">
                      {loading ? <div className="h-8 w-24 bg-gray-200 dark:bg-gray-800 animate-pulse rounded"/> : stat.value}
                    </h3>
                    <p className="text-sm font-medium text-gray-500 dark:text-gray-400">{stat.name}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Agent & Growth Stats - Same style as first row but slightly more compact */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {allStats.slice(4, 8).map((stat, i) => {
            const Icon = stat.icon;
            
            // Calculate trend based on real data for second row
            let trendValue = null;
            let isTrendUp = true;

            if (stat.name === '总代理数') {
               // No trend data readily available
            } else if (stat.name === '代理今日收入') {
               trendValue = stats.agentTodayIncome > 0 ? '今日入账' : '无入账';
               isTrendUp = stats.agentTodayIncome > 0;
            } else if (stat.name === '今日新用户') {
               trendValue = stats.todayNewUsers > 0 ? `+${stats.todayNewUsers} 人` : '无新增';
               isTrendUp = stats.todayNewUsers > 0;
            } else if (stat.name === '代理新用户') {
               trendValue = stats.todayAgentNewUsers > 0 ? `+${stats.todayAgentNewUsers} 人` : '无新增';
               isTrendUp = stats.todayAgentNewUsers > 0;
            }

            return (
              <div 
                key={i + 4} 
                className="bg-white dark:bg-[#161b22] rounded-2xl p-6 border border-gray-100 dark:border-gray-800 shadow-sm hover:shadow-md hover:border-purple-100 dark:hover:border-purple-900/30 transition-all duration-300 group"
              >
                <div className="flex flex-col h-full justify-between gap-4">
                  <div className="flex justify-between items-start">
                    <div className={`p-3 rounded-xl ${stat.bg} group-hover:scale-110 transition-transform duration-300`}>
                      <Icon className={`w-6 h-6 ${stat.color}`} />
                    </div>
                    {trendValue && (
                        <div className={`flex items-center gap-1 text-xs font-bold px-2 py-1 rounded-full ${isTrendUp ? 'bg-green-50 text-green-600 dark:bg-green-500/10 dark:text-green-400' : 'bg-gray-50 text-gray-500 dark:bg-gray-800 dark:text-gray-400'}`}>
                            {isTrendUp && <ArrowUpRight size={12} />}
                            {trendValue}
                        </div>
                    )}
                  </div>
                  <div>
                    <h3 className="text-3xl font-bold text-gray-900 dark:text-white tracking-tight mb-1">
                      {loading ? <div className="h-8 w-24 bg-gray-200 dark:bg-gray-800 animate-pulse rounded"/> : stat.value}
                    </h3>
                    <p className="text-sm font-medium text-gray-500 dark:text-gray-400">{stat.name}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left Column (Traffic, API, Users) */}
        <div className="xl:col-span-2 space-y-6">
             {/* Traffic Monitor */}
            <div className="bg-white dark:bg-[#161b22] rounded-2xl p-6 shadow-sm border border-gray-100 dark:border-gray-800">
                <div className="flex items-center gap-3 mb-6 justify-between">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-purple-50 dark:bg-purple-500/10 rounded-lg">
                            <Activity className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                        </div>
                        <div>
                            <h3 className="font-bold text-gray-900 dark:text-white">代理流量监控</h3>
                            <p className="text-xs text-gray-500 dark:text-gray-400">实时统计代理业务已用流量与剩余额度</p>
                        </div>
                    </div>
                    
                    <div className="flex items-center gap-3">
                        {lastTrafficUpdate && (
                            <span className="text-xs text-gray-500 dark:text-gray-400 font-medium flex items-center gap-1.5 bg-gray-100 dark:bg-gray-800 px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700">
                                <Clock size={12} />
                                {lastTrafficUpdate.toLocaleTimeString()}
                            </span>
                        )}

                        <button 
                            onClick={() => setTeamSizeModalOpen(true)}
                            className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300 font-medium hover:bg-gray-100 dark:hover:bg-gray-800 transition-all bg-white dark:bg-gray-800 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm"
                            title="设置代理账号规模"
                        >
                            <Users size={14} />
                            {teamSize}人
                        </button>
                        
                        <div className="relative">
                            <button 
                                onClick={() => setTrafficDropdownOpen(!trafficDropdownOpen)}
                                className="flex items-center gap-2 text-sm text-purple-600 dark:text-purple-400 font-medium hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-all bg-white dark:bg-gray-800 px-3 py-1.5 rounded-lg border border-purple-200 dark:border-purple-800 shadow-sm"
                            >
                                <Clock size={14} />
                                {trafficRefreshInterval / 60000}分钟刷新
                                <ChevronDown size={14} className={`transition-transform duration-200 ${trafficDropdownOpen ? 'rotate-180' : ''}`} />
                            </button>
                            <AnimatePresence>
                                {trafficDropdownOpen && (
                                    <>
                                        <div 
                                            className="fixed inset-0 z-10" 
                                            onClick={() => setTrafficDropdownOpen(false)}
                                        />
                                        <motion.div
                                            initial={{ opacity: 0, y: -10, scale: 0.95 }}
                                            animate={{ opacity: 1, y: 0, scale: 1 }}
                                            exit={{ opacity: 0, y: -10, scale: 0.95 }}
                                            transition={{ duration: 0.1 }}
                                            className="absolute right-0 top-full mt-1 w-32 bg-white dark:bg-[#1c2128] border border-gray-100 dark:border-gray-700 rounded-lg shadow-lg overflow-hidden z-20"
                                        >
                                            {[5, 10, 30, 60].map(mins => (
                                                <button
                                                    key={mins}
                                                    onClick={() => {
                                                        setTrafficRefreshInterval(mins * 60 * 1000);
                                                        setTrafficDropdownOpen(false);
                                                    }}
                                                    className={`w-full text-left px-4 py-2.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors flex justify-between items-center ${trafficRefreshInterval === mins * 60 * 1000 ? 'text-purple-600 font-medium bg-purple-50 dark:bg-purple-900/10' : 'text-gray-600 dark:text-gray-400'}`}
                                                >
                                                    {mins}分钟
                                                    {trafficRefreshInterval === mins * 60 * 1000 && <Check size={14} />}
                                                </button>
                                            ))}
                                        </motion.div>
                                    </>
                                )}
                            </AnimatePresence>
                        </div>
                    </div>
                </div>

                {loading ? (
                     <div className="animate-pulse space-y-4">
                         <div className="flex justify-between">
                             <div className="h-4 w-20 bg-gray-200 dark:bg-gray-700 rounded"></div>
                             <div className="h-4 w-20 bg-gray-200 dark:bg-gray-700 rounded"></div>
                         </div>
                         <div className="h-3 w-full bg-gray-200 dark:bg-gray-700 rounded-full"></div>
                         <div className="flex justify-between mt-2">
                             <div className="h-3 w-24 bg-gray-200 dark:bg-gray-700 rounded"></div>
                             <div className="h-3 w-24 bg-gray-200 dark:bg-gray-700 rounded"></div>
                         </div>
                     </div>
                ) : (
                    <div>
                        {(() => {
                            const usedMB = parseFloat(stats.teamTraffic?.traffic || 0);
                            
                            // Prefer the real per-member aggregate reported by upstream. The manual
                            // team-size estimate (1 user = 100GB = 102400MB) is only a fallback for
                            // when the aggregate is unavailable.
                            const aggregatedTotalMB = parseFloat(stats.teamTraffic?.total || stats.teamTraffic?.limit || 0);
                            const calculatedTotalMB = teamSize * 100 * 1024;
                            const usingAggregate = aggregatedTotalMB > 0;
                            const totalMB = usingAggregate ? aggregatedTotalMB : calculatedTotalMB;
                            
                            const usedGB = (usedMB / 1024).toFixed(2);
                            const totalGB = (totalMB / 1024).toFixed(2);
                            
                            const percent = totalMB > 0 ? Math.min(100, (usedMB / totalMB) * 100) : 0;
                            const percentStr = percent.toFixed(1) + '%';
                            
                            const remainingMB = Math.max(0, totalMB - usedMB);
                            const remainingPercent = totalMB > 0 ? (remainingMB / totalMB) * 100 : 100;
                            
                            let warningLevel = 'normal'; // normal, warning (<30%), critical (<10%)
                            let warningMessage = '';
                            let progressColor = 'from-purple-600 to-indigo-700';
                            let textColor = 'text-purple-600 dark:text-purple-400';
                            let bgIconColor = 'bg-purple-50 dark:bg-purple-500/10';
                            
                            if (remainingPercent < 10) {
                                warningLevel = 'critical';
                                warningMessage = '严重警告：剩余流量不足10%，请立即充值！';
                                progressColor = 'from-red-500 to-red-600';
                                textColor = 'text-red-600 dark:text-red-400';
                                bgIconColor = 'bg-red-50 dark:bg-red-500/10';
                            } else if (remainingPercent < 30) {
                                warningLevel = 'warning';
                                warningMessage = '警告：剩余流量不足30%，请注意使用情况。';
                                progressColor = 'from-orange-500 to-orange-600';
                                textColor = 'text-orange-600 dark:text-orange-400';
                                bgIconColor = 'bg-orange-50 dark:bg-orange-500/10';
                            }

                            return (
                                <>
                                    <div className="flex justify-between items-end mb-2">
                                        <div className="flex flex-col">
                                            <span className="text-xs text-gray-500 dark:text-gray-400 mb-1">已用流量</span>
                                            <span className={`text-2xl font-bold ${textColor}`}>
                                                {usedGB} <span className="text-sm font-medium text-gray-500 dark:text-gray-400">GB</span>
                                            </span>
                                        </div>
                                        <div className="flex flex-col items-end">
                                            <span className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                                                总额度 {usingAggregate ? '(代理商下级用户聚合)' : `(${teamSize} 个下级用户 × 100GB)`}
                                            </span>
                                            <span className="text-xl font-bold text-gray-700 dark:text-gray-200">
                                                {totalGB} <span className="text-sm font-medium text-gray-500 dark:text-gray-400">GB</span>
                                            </span>
                                        </div>
                                    </div>
                                    
                                    <div className="relative h-4 bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
                                        <motion.div 
                                            initial={{ width: 0 }}
                                            animate={{ width: `${percent}%` }}
                                            transition={{ duration: 1, ease: "easeOut" }}
                                            className={`absolute top-0 left-0 h-full rounded-full bg-gradient-to-r ${progressColor} ${totalMB <= 0 && 'w-full opacity-20'}`}
                                        />
                                    </div>
                                    
                                    <div className="flex justify-between mt-2 items-start">
                                        <div className="flex flex-col">
                                            <span className="text-xs text-gray-400">
                                                使用率: {percentStr}
                                            </span>
                                            {warningMessage && (
                                                <motion.span 
                                                    initial={{ opacity: 0, y: 5 }}
                                                    animate={{ opacity: 1, y: 0 }}
                                                    className={`text-xs font-bold mt-1 ${warningLevel === 'critical' ? 'admin-traffic-critical soft-pulse motion-reduce:animate-none' : 'text-orange-500'}`}
                                                >
                                                    {warningMessage}
                                                </motion.span>
                                            )}
                                        </div>
                                        {totalMB > 0 && (
                                            <span className="text-xs text-gray-400">
                                                剩余: {(remainingMB / 1024).toFixed(2)} GB
                                            </span>
                                        )}
                                    </div>
                                    
                                    {remainingPercent < 30 && (
                                        <motion.div 
                                            initial={{ opacity: 0, height: 0 }}
                                            animate={{ opacity: 1, height: 'auto' }}
                                            className="mt-4 flex justify-end"
                                        >
                                            <a
                                                href={`${adminBase}/users`}
                                                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold text-white shadow-lg transition-transform hover:scale-105 active:scale-95 ${remainingPercent < 10 ? 'bg-gradient-to-r from-red-600 to-red-500 shadow-red-500/30' : 'bg-gradient-to-r from-orange-500 to-orange-400 shadow-orange-500/30'}`}
                                            >
                                                <Zap size={16} className="fill-current" />
                                                管理用户
                                            </a>
                                        </motion.div>
                                    )}
                                </>
                            );
                        })()}
                    </div>
                )}
            </div>

            {/* API Status Details */}
            {endpoints.length > 0 && (
              <div className="bg-white dark:bg-[#161b22] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 p-6">
                  <div className="flex items-center justify-between mb-6">
                    <div className="flex items-center gap-3">
                      <div className="p-2 bg-blue-50 dark:bg-blue-500/10 rounded-lg">
                        <Server className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                      </div>
                      <div>
                        <h2 className="text-lg font-bold text-gray-900 dark:text-white">系统节点状态</h2>
                        <p className="text-xs text-gray-500 dark:text-gray-400">实时监控各节点延迟与连通性</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                       <span className="flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-2 w-2 rounded-full bg-emerald-400 opacity-75"></span>
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                       </span>
                       <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">Live Monitoring</span>
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                      {endpoints.map((ep, i) => (
                          <motion.div 
                            key={i} 
                            whileHover={{ scale: 1.05 }}
                            className="group relative overflow-hidden flex flex-col items-center justify-center p-4 bg-gray-50 dark:bg-[#0f1117] rounded-xl border border-gray-100 dark:border-gray-800 hover:border-blue-200 dark:hover:border-blue-500/30 transition-all duration-300"
                          >
                              <div className={`absolute top-0 right-0 p-2 opacity-0 group-hover:opacity-100 transition-opacity`}>
                                 <Activity size={12} className="text-gray-400" />
                              </div>
                              <div className={`w-2.5 h-2.5 rounded-full mb-3 ${ep.status === 'online' ? 'bg-emerald-500 shadow-[0_0_12px_rgba(16,185,129,0.4)]' : 'bg-red-500 shadow-[0_0_12px_rgba(239,68,68,0.4)]'}`}></div>
                              <span className="text-sm font-bold text-gray-700 dark:text-gray-200 mb-1">{ep.name}</span>
                              <div className={`text-xs px-2 py-0.5 rounded-full ${ep.status === 'online' ? 'bg-emerald-100 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-red-100 text-red-600'} font-mono`}>
                                  {ep.status === 'online' ? `${ep.latency}ms` : 'Offline'}
                              </div>
                          </motion.div>
                      ))}
                  </div>
              </div>
            )}

            {/* Recent Users */}
            <div className="bg-white dark:bg-[#161b22] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden flex flex-col">
              <div className="p-6 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                 <div className="flex items-center gap-3">
                   <div className="p-2 bg-indigo-50 dark:bg-indigo-500/10 rounded-lg">
                     <Users className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                   </div>
                   <h2 className="text-lg font-bold text-gray-900 dark:text-white">最新注册用户</h2>
                 </div>
                 <Link href={`${adminBase}/users`} className="text-sm text-blue-600 dark:text-blue-400 hover:underline">
                   查看全部
                 </Link>
              </div>
              <div className="flex-1 overflow-auto">
                <div className="min-w-[600px]">
                  {loading ? (
                      <div className="p-8 text-center text-gray-500">
                        <div className="animate-spin w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full mx-auto mb-2"></div>
                        加载中...
                      </div>
                  ) : recentUsers.length === 0 ? (
                      <div className="p-8 text-center text-gray-500">暂无数据</div>
                  ) : (
                    <table className="w-full">
                      <thead className="bg-gray-50/50 dark:bg-[#0f1117]/50 text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wider font-semibold">
                        <tr>
                          <th className="px-6 py-4 text-left">用户</th>
                          <th className="px-6 py-4 text-left">流量限制</th>
                          <th className="px-6 py-4 text-left">注册时间</th>
                          <th className="px-6 py-4 text-right">状态</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-50 dark:divide-gray-800/50">
                        {recentUsers.map((u, i) => (
                          <tr 
                            key={i} 
                            className="group hover:bg-gray-50/80 dark:hover:bg-gray-800/20 transition-colors"
                          >
                            <td className="px-6 py-4">
                              <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-full bg-gradient-to-br from-blue-600 to-indigo-700 flex items-center justify-center text-white font-bold text-sm shadow-md ring-2 ring-white dark:ring-[#161b22]">
                                  {u.username ? u.username.charAt(0).toUpperCase() : 'U'}
                                </div>
                                <div>
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold text-gray-900 dark:text-white text-sm">{u.username}</span>
                                    {u.agentName && (
                                        <span className="text-[10px] bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 px-1.5 py-0.5 rounded border border-purple-200 dark:border-purple-800">
                                            {u.agentName}
                                        </span>
                                    )}
                                  </div>
                                  <span className="text-xs text-gray-400 font-mono">{u.id}</span>
                                </div>
                              </div>
                            </td>
                            <td className="px-6 py-4">
                               <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 border border-blue-100 dark:border-blue-800">
                                  {formatTraffic(u.trafficLimit)}
                               </span>
                            </td>
                            <td className="px-6 py-4">
                              <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                                <Clock size={14} />
                                {u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-CA') : '-'}
                              </div>
                            </td>
                            <td className="px-6 py-4 text-right">
                               <div className="flex justify-end">
                                 <div className="w-2 h-2 bg-emerald-500 rounded-full shadow-[0_0_8px_rgba(16,185,129,0.4)]"></div>
                               </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
        </div>

        {/* Right Column (Alerts, Orders) */}
        <div className="xl:col-span-1 space-y-6">
            {/* Unified Alerts Center */}
            <div className="bg-white dark:bg-[#161b22] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 flex flex-col">
                <div className="p-4 border-b border-gray-100 dark:border-gray-800">
                     <div className="flex items-center gap-2 mb-4">
                        <AlertTriangle className="w-5 h-5 text-orange-500" />
                        <h2 className="text-lg font-bold text-gray-900 dark:text-white">预警中心</h2>
                     </div>
                     <div className="flex gap-2 p-1 bg-gray-100 dark:bg-gray-800 rounded-lg">
                        <button 
                            onClick={() => handleTabChange('exp3')}
                            className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all ${activeAlertTab === 'exp3' ? 'bg-white dark:bg-gray-700 text-red-600 shadow-sm' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'}`}
                        >
                            3天 ({alerts.expiringIn3Days.length})
                        </button>
                        <button 
                            onClick={() => handleTabChange('exp7')}
                            className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all ${activeAlertTab === 'exp7' ? 'bg-white dark:bg-gray-700 text-orange-600 shadow-sm' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'}`}
                        >
                            7天 ({alerts.expiringIn7Days.length})
                        </button>
                        <button 
                            onClick={() => handleTabChange('traffic')}
                            className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-all ${activeAlertTab === 'traffic' ? 'bg-white dark:bg-gray-700 text-yellow-600 shadow-sm' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'}`}
                        >
                            流量 ({alerts.lowTrafficUsers.length})
                        </button>
                     </div>
                </div>
                
                <div className="relative p-4 min-h-[300px] max-h-[400px] overflow-y-auto overflow-x-hidden custom-scrollbar">
                     <div className="flex justify-between items-center mb-3">
                        <span className="text-xs text-gray-500">
                            {activeAlertTab === 'exp3' && '3天内到期用户'}
                            {activeAlertTab === 'exp7' && '7天内到期用户'}
                            {activeAlertTab === 'traffic' && '流量告急用户'}
                        </span>
                        <button 
                            onClick={() => {
                                const list = activeAlertTab === 'exp3' ? alerts.expiringIn3Days : activeAlertTab === 'exp7' ? alerts.expiringIn7Days : alerts.lowTrafficUsers;
                                handleCopyClick(list, activeAlertTab === 'exp3' ? '3天内到期' : activeAlertTab === 'exp7' ? '7天内到期' : '流量告急', activeAlertTab);
                            }}
                            className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium"
                        >
                            <Copy size={12} /> 复制名单
                        </button>
                     </div>
                     
                     <AnimatePresence mode="popLayout" custom={slideDirection}>
                        <motion.div
                            key={activeAlertTab}
                            custom={slideDirection}
                            variants={slideVariants}
                            initial="enter"
                            animate="center"
                            exit="exit"
                            transition={{ type: "spring", stiffness: 300, damping: 30 }}
                            className="space-y-2 w-full"
                        >
                            {(() => {
                                const list = activeAlertTab === 'exp3' ? alerts.expiringIn3Days : activeAlertTab === 'exp7' ? alerts.expiringIn7Days : alerts.lowTrafficUsers;
                                if (loading) return <div className="text-center py-8 text-gray-400 text-xs">加载中...</div>;
                                if (list.length === 0) return <div className="text-center py-8 text-gray-400 text-xs">暂无相关预警</div>;
                                
                                return list.map((u: any, i: number) => {
                                    if (activeAlertTab === 'traffic') {
                                        const limitMB = (u.trafficLimit || 0) * 1024;
                                        const usedMB = u.trafficUsed || 0;
                                        const percent = limitMB > 0 ? (usedMB / limitMB * 100).toFixed(1) : '0';
                                        return (
                                            <div key={i} className="flex justify-between items-center p-2.5 rounded-lg bg-gray-50 dark:bg-gray-800/50 border border-gray-100 dark:border-gray-800">
                                                <div className="flex items-center gap-2">
                                                    <div className="w-1.5 h-1.5 rounded-full bg-yellow-500"></div>
                                                    <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{u.username}</span>
                                                </div>
                                                <span className="text-xs text-gray-500">已用 {percent}%</span>
                                            </div>
                                        );
                                    }
                                    return (
                                        <div key={i} className="flex justify-between items-center p-2.5 rounded-lg bg-gray-50 dark:bg-gray-800/50 border border-gray-100 dark:border-gray-800">
                                            <div className="flex items-center gap-2">
                                                <div className={`w-1.5 h-1.5 rounded-full ${activeAlertTab === 'exp3' ? 'bg-red-500' : 'bg-orange-500'}`}></div>
                                                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{u.username}</span>
                                            </div>
                                            <span className="text-xs text-gray-500">{formatDate(u.expireDate)}</span>
                                        </div>
                                    );
                                });
                            })()}
                        </motion.div>
                     </AnimatePresence>
                </div>
            </div>

            {/* Recent Orders */}
            <div className="bg-white dark:bg-[#161b22] rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden flex flex-col">
              <div className="p-6 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                <div className="flex items-center gap-3">
                   <div className="p-2 bg-emerald-50 dark:bg-emerald-500/10 rounded-lg">
                     <ShoppingCart className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                   </div>
                   <h2 className="text-lg font-bold text-gray-900 dark:text-white">最新订单</h2>
                </div>
              </div>
              <div className="flex-1 overflow-auto p-2 min-h-[200px]">
                 {loading ? (
                    <div className="p-8 text-center text-gray-500">加载中...</div>
                 ) : recentOrders.length === 0 ? (
                    <div className="p-8 text-center text-gray-500">暂无数据</div>
                 ) : (
                   <div className="space-y-2">
                      {recentOrders.map((order: any, i: number) => (
                      <div 
                        key={i} 
                        className="flex items-center justify-between p-4 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800/30 transition-all border border-transparent hover:border-gray-100 dark:hover:border-gray-800 group"
                      >
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-full bg-emerald-50 dark:bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 group-hover:scale-110 transition-transform">
                            <DollarSign size={14} />
                          </div>
                          <div>
                            <p className="text-gray-900 dark:text-white font-bold text-xs">#{order.id}</p>
                            <p className="text-gray-500 dark:text-gray-400 text-[10px] flex items-center gap-1">
                               {order.user?.username || 'Unknown'}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-col items-end">
                           {/* 逐行判币种：充值行的 `amount` 是网关实收的人民币，
                               套餐/流量行才是钱包单位，见 `lib/currency.ts`。 */}
                           <span className="text-emerald-600 dark:text-emerald-400 font-bold text-xs">+{orderAmountSymbol(order, walletSymbol)}{order.amount.toFixed(2)}</span>
                        </div>
                      </div>
                    ))}
                   </div>
                 )}
              </div>
              <div className="p-4 border-t border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-[#0f1117]/30">
                 <Link
                    href={`${adminBase}/orders`}
                    className="w-full py-2 text-sm font-medium text-gray-600 dark:text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors flex items-center justify-center gap-1"
                 >
                    查看所有订单 <ArrowUpRight size={14} />
                 </Link>
              </div>
            </div>
        </div>
      </div>
      </>
      )}
      
      {/* Team Size Modal */}
      <Modal
          isOpen={teamSizeModalOpen}
          onClose={() => setTeamSizeModalOpen(false)}
          title="设置代理账号规模"
      >
          <div className="space-y-4">
              <p className="text-sm text-gray-500 dark:text-gray-400">
                  请输入代理账号规模（购买人数）。系统将根据 <strong>1人 = 100GB</strong> 的标准自动计算代理流量额度。
              </p>
              
              <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">代理账号数</label>
                  <div className="relative">
                      <input
                          type="number"
                          min="0"
                          value={teamSizeInput}
                          onChange={(e) => setTeamSizeInput(e.target.value)}
                          className="w-full px-4 py-2 pl-10 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all"
                          placeholder="例如: 450"
                      />
                      <Users className="absolute left-3 top-2.5 text-gray-400" size={18} />
                  </div>
              </div>

              <div className="bg-blue-50 dark:bg-blue-900/20 p-4 rounded-lg flex items-start gap-3">
                  <Server className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                  <div>
                      <h4 className="font-bold text-gray-900 dark:text-white text-sm">预计总额度</h4>
                      <p className="text-lg font-bold text-blue-600 dark:text-blue-400 mt-1">
                          {parseInt(teamSizeInput || '0') * 100} GB
                      </p>
                  </div>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                  <button
                      onClick={() => setTeamSizeModalOpen(false)}
                      className="px-4 py-2 text-sm text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg transition-colors"
                  >
                      取消
                  </button>
                  <button
                      onClick={handleSaveTeamSize}
                      className="px-4 py-2 text-sm text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shadow-sm"
                  >
                      保存设置
                  </button>
              </div>
          </div>
      </Modal>

      {/* Copy Options Modal */}
      <Modal
          isOpen={copyModal.isOpen}
          onClose={() => setCopyModal(prev => ({ ...prev, isOpen: false }))}
          title="导出选项"
      >
          <div className="space-y-4">
              <div className="bg-blue-50 dark:bg-blue-900/20 p-4 rounded-xl flex items-start gap-3">
                  <Clock className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                  <div>
                      <h4 className="font-bold text-gray-900 dark:text-white text-sm">上次导出记录</h4>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                          时间: {copyModal.lastCopyTime ? new Date(copyModal.lastCopyTime).toLocaleString() : '无'}
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                          发现 {copyModal.newUsers.length} 位新用户 (共 {copyModal.allUsers.length} 位)
                      </p>
                  </div>
              </div>

              {/* Agent Filter */}
              <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">筛选来源</label>
                  <div className="relative">
                      <button
                          type="button"
                          onClick={() => setAgentDropdownOpen(!agentDropdownOpen)}
                          className="w-full px-3 py-2 border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-left text-sm focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none flex items-center justify-between text-gray-900 dark:text-white"
                      >
                          <span>
                              {copyModal.selectedAgent === 'all' && `全部用户 (${copyModal.allUsers.length})`}
                              {copyModal.selectedAgent === 'direct' && `直属用户 (无代理) (${copyModal.allUsers.filter(u => !u.agentName).length})`}
                              {copyModal.selectedAgent !== 'all' && copyModal.selectedAgent !== 'direct' && `代理: ${copyModal.selectedAgent} (${copyModal.allUsers.filter(u => u.agentName === copyModal.selectedAgent).length})`}
                          </span>
                          <ChevronDown size={16} className={`text-gray-400 transition-transform duration-200 ${agentDropdownOpen ? 'rotate-180' : ''}`} />
                      </button>

                      <AnimatePresence>
                          {agentDropdownOpen && (
                              <>
                                  <div 
                                      className="fixed inset-0 z-40" 
                                      onClick={() => setAgentDropdownOpen(false)}
                                  />
                                  <motion.div
                                      initial={{ opacity: 0, y: -10, scale: 0.95 }}
                                      animate={{ opacity: 1, y: 0, scale: 1 }}
                                      exit={{ opacity: 0, y: -10, scale: 0.95 }}
                                      transition={{ duration: 0.1 }}
                                      className="absolute z-50 w-full mt-1 bg-white dark:bg-[#1c2128] border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl max-h-60 overflow-y-auto custom-scrollbar"
                                  >
                                      <div className="p-1 space-y-0.5">
                                          <button
                                              onClick={() => {
                                                  setCopyModal(prev => ({ ...prev, selectedAgent: 'all' }));
                                                  setAgentDropdownOpen(false);
                                              }}
                                              className={`w-full px-3 py-2 text-left text-sm rounded-md flex items-center justify-between group transition-colors ${
                                                  copyModal.selectedAgent === 'all' 
                                                      ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400' 
                                                      : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700/50'
                                              }`}
                                          >
                                              <span>全部用户 ({copyModal.allUsers.length})</span>
                                              {copyModal.selectedAgent === 'all' && <Check size={14} className="text-blue-500" />}
                                          </button>
                                          
                                          <button
                                              onClick={() => {
                                                  setCopyModal(prev => ({ ...prev, selectedAgent: 'direct' }));
                                                  setAgentDropdownOpen(false);
                                              }}
                                              className={`w-full px-3 py-2 text-left text-sm rounded-md flex items-center justify-between group transition-colors ${
                                                  copyModal.selectedAgent === 'direct' 
                                                      ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400' 
                                                      : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700/50'
                                              }`}
                                          >
                                              <span>直属用户 (无代理) ({copyModal.allUsers.filter(u => !u.agentName).length})</span>
                                              {copyModal.selectedAgent === 'direct' && <Check size={14} className="text-blue-500" />}
                                          </button>

                                          {copyModal.agents.length > 0 && <div className="h-px bg-gray-100 dark:bg-gray-700 my-1 mx-2" />}

                                          {copyModal.agents.map(agent => (
                                              <button
                                                  key={agent}
                                                  onClick={() => {
                                                      setCopyModal(prev => ({ ...prev, selectedAgent: agent }));
                                                      setAgentDropdownOpen(false);
                                                  }}
                                                  className={`w-full px-3 py-2 text-left text-sm rounded-md flex items-center justify-between group transition-colors ${
                                                      copyModal.selectedAgent === agent 
                                                          ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400' 
                                                          : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700/50'
                                                  }`}
                                              >
                                                  <span>代理: {agent} ({copyModal.allUsers.filter(u => u.agentName === agent).length})</span>
                                                  {copyModal.selectedAgent === agent && <Check size={14} className="text-blue-500" />}
                                              </button>
                                          ))}
                                      </div>
                                  </motion.div>
                              </>
                          )}
                      </AnimatePresence>
                  </div>
              </div>

              <div className="grid grid-cols-1 gap-3">
                  {copyModal.newUsers.length > 0 && (
                      <button
                          onClick={() => confirmCopy('new')}
                          className="flex items-center justify-between w-full p-4 border border-blue-200 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-900/10 hover:bg-blue-100 dark:hover:bg-blue-900/20 rounded-xl transition-all group"
                      >
                          <div className="flex items-center gap-3">
                              <div className="p-2 bg-blue-100 dark:bg-blue-900/30 rounded-lg text-blue-600 dark:text-blue-400">
                                  <UserPlus className="w-5 h-5" />
                              </div>
                              <div className="text-left">
                                  <div className="font-bold text-gray-900 dark:text-white">仅复制新增用户</div>
                                  <div className="text-xs text-gray-500 dark:text-gray-400">
                                      {copyModal.selectedAgent === 'all' 
                                          ? `导出自上次复制以来新增的 ${copyModal.newUsers.length} 位用户`
                                          : `导出该筛选条件下新增的用户`}
                                  </div>
                              </div>
                          </div>
                      </button>
                  )}

                  <button
                      onClick={() => confirmCopy('all')}
                      className="flex items-center justify-between w-full p-4 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 rounded-xl transition-all group"
                  >
                      <div className="flex items-center gap-3">
                          <div className="p-2 bg-gray-100 dark:bg-gray-800 rounded-lg text-gray-600 dark:text-gray-400">
                              <Copy className="w-5 h-5" />
                          </div>
                          <div className="text-left">
                              <div className="font-bold text-gray-900 dark:text-white">复制符合条件的用户</div>
                              <div className="text-xs text-gray-500 dark:text-gray-400">
                                  {copyModal.selectedAgent === 'all'
                                      ? `导出当前列表中的所有 ${copyModal.allUsers.length} 位用户`
                                      : `导出该筛选条件下的所有用户`}
                              </div>
                          </div>
                      </div>
                  </button>
              </div>
          </div>
      </Modal>
    </div>
    </MotionConfig>
  );
}
