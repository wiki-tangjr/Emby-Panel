'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import axios from 'axios';
import { useAdminBase } from '@/lib/use-admin-base';
import clsx from 'clsx';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Clock3,
  Database,
  HardDrive,
  Loader2,
  RefreshCw,
  TrendingUp,
  Users,
} from 'lucide-react';

type AdminUser = {
  id: number;
  username: string;
  role?: string;
  trafficUsed?: number;
  trafficLimit?: number;
  expireDate?: string | null;
  inviter?: { username?: string | null } | null;
};

type DashboardResponse = {
  stats?: {
    totalUsers?: number;
    totalAgents?: number;
    teamTraffic?: any;
  };
  alerts?: {
    lowTrafficUsers?: AdminUser[];
    expiringIn3Days?: AdminUser[];
    expiringIn7Days?: AdminUser[];
  };
};

const formatGb = (value: number) => {
  if (!Number.isFinite(value)) return '0 GB';
  if (value >= 1024) return `${(value / 1024).toFixed(2)} TB`;
  return `${value.toFixed(value >= 10 ? 1 : 2)} GB`;
};

const formatPercent = (value: number) => `${Math.min(100, Math.max(0, value)).toFixed(1)}%`;

const getTrafficUsedGb = (user: AdminUser) => Number(user.trafficUsed || 0) / 1024;
const getTrafficLimitGb = (user: AdminUser) => Number(user.trafficLimit || 0);
const getTrafficPercent = (user: AdminUser) => {
  const limit = getTrafficLimitGb(user);
  if (!limit) return 0;
  return (getTrafficUsedGb(user) / limit) * 100;
};

const getDaysLeft = (date?: string | null) => {
  if (!date) return null;
  const timestamp = new Date(date).getTime();
  if (Number.isNaN(timestamp)) return null;
  return Math.ceil((timestamp - Date.now()) / 86_400_000);
};

const readTeamTrafficGb = (teamTraffic: any) => {
  const data = teamTraffic ?? {};
  // Upstream aggregate payload reports MB in `traffic` / `total` / `limit`.
  const usedMb = Number(data.traffic ?? data.usedMb ?? data.usedMB ?? data.used_mb ?? data.trafficUsed ?? NaN);
  const totalMb = Number(data.total ?? data.limit ?? data.totalMb ?? data.limitMb ?? data.total_mb ?? NaN);
  if (Number.isFinite(usedMb) || Number.isFinite(totalMb)) {
    return {
      used: Number.isFinite(usedMb) ? usedMb / 1024 : 0,
      total: Number.isFinite(totalMb) ? totalMb / 1024 : 0,
    };
  }
  // Fallback: values already expressed in GB.
  const used = Number(data.usedGb ?? data.usedGB ?? data.used_gb ?? data.used ?? 0);
  const total = Number(data.limitGb ?? data.limitGB ?? data.limit_gb ?? data.totalGb ?? data.trafficLimit ?? 0);
  return { used: Number.isFinite(used) ? used : 0, total: Number.isFinite(total) ? total : 0 };
};

export default function TrafficPage() {
  const adminBase = useAdminBase();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [dashboardWarning, setDashboardWarning] = useState('');

  const loadData = async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError('');
    setDashboardWarning('');

    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 4000);
      const dashboardRequest = axios.get<DashboardResponse>('/api/admin/dashboard', {
        signal: controller.signal,
      });

      const usersRes = await axios.get('/api/admin/users', {
        params: {
          page: 1,
          pageSize: 100,
          sortBy: 'trafficUsed',
          order: 'desc',
        },
      });
      setUsers(usersRes.data?.list || []);
      setLoading(false);

      try {
        const dashboardRes = await dashboardRequest;
        setDashboard(dashboardRes.data);
      } catch {
        setDashboard(null);
    setDashboardWarning('上游代理流量暂时未返回，本页已先展示本地同步数据。');
      } finally {
        window.clearTimeout(timeout);
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || '流量数据加载失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const stats = useMemo(() => {
    const totalLimit = users.reduce((sum, user) => sum + getTrafficLimitGb(user), 0);
    const totalUsed = users.reduce((sum, user) => sum + getTrafficUsedGb(user), 0);
    // The table is intentionally limited to the highest-usage page for a fast
    // ranking. Risk panels must not inherit that pagination boundary: the
    // dashboard endpoint computes the global alert sets. Fall back to the
    // visible rows only when that endpoint is unavailable.
    const lowTraffic = dashboard?.alerts?.lowTrafficUsers?.length
      ? dashboard.alerts.lowTrafficUsers
      : users.filter((user) => getTrafficPercent(user) >= 80);
    const expired = users.filter((user) => {
      const daysLeft = getDaysLeft(user.expireDate);
      return daysLeft !== null && daysLeft < 0;
    });
    const localExpiringSoon = users.filter((user) => {
      const daysLeft = getDaysLeft(user.expireDate);
      return daysLeft !== null && daysLeft >= 0 && daysLeft <= 7;
    });
    const expiringSoon = dashboard?.alerts?.expiringIn7Days?.length
      ? dashboard.alerts.expiringIn7Days
      : localExpiringSoon;

    return {
      totalLimit,
      totalUsed,
      usedPercent: totalLimit ? (totalUsed / totalLimit) * 100 : 0,
      lowTraffic,
      expired,
      expiringSoon,
      topUsers: [...users].sort((a, b) => getTrafficUsedGb(b) - getTrafficUsedGb(a)).slice(0, 10),
    };
  }, [users, dashboard]);

  const teamTraffic = readTeamTrafficGb(dashboard?.stats?.teamTraffic);

  if (loading) {
    return (
      <div className="flex min-h-[55vh] items-center justify-center">
        <div className="flex items-center gap-3 rounded-2xl border border-gray-200 bg-white px-5 py-4 text-sm text-gray-600 shadow-xl shadow-gray-900/5 dark:border-white/10 dark:bg-white/6 dark:text-white/65 dark:shadow-black/20">
          <Loader2 className="h-4 w-4 animate-spin text-orange-300" />
          正在加载流量报表...
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-orange-300/80">Traffic Analytics</p>
          <h1 className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">流量统计</h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-white/45">实时查看全站流量消耗、风险用户和到期提醒。</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => loadData(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:border-orange-300/45 hover:bg-orange-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-white/7 dark:text-white/75 dark:hover:border-orange-300/35 dark:hover:bg-white/12"
          >
            <RefreshCw className={clsx('h-4 w-4', refreshing && 'animate-spin')} />
            刷新数据
          </button>
          <Link
            href={`${adminBase}/users`}
            className="inline-flex items-center gap-2 rounded-xl bg-orange-400 px-4 py-2 text-sm font-semibold text-black shadow-lg shadow-orange-500/20 transition hover:-translate-y-0.5 hover:brightness-110"
          >
            <Users className="h-4 w-4" />
            管理用户
          </Link>
        </div>
      </div>

      {error ? (
        <div className="rounded-2xl border border-red-400/20 bg-red-500/10 p-4 text-sm text-red-200">
          {error}
        </div>
      ) : null}

      {!error && dashboardWarning ? (
        <div className="rounded-2xl border border-amber-400/20 bg-amber-500/10 p-4 text-sm text-amber-100/85">
          {dashboardWarning}
        </div>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          title="本地已用流量"
          value={formatGb(stats.totalUsed)}
          description={`总配额 ${formatGb(stats.totalLimit)}，已用 ${formatPercent(stats.usedPercent)}`}
          icon={HardDrive}
          tone="orange"
        />
        <MetricCard
          title="上游代理流量"
          value={teamTraffic.total ? `${formatGb(teamTraffic.used)} / ${formatGb(teamTraffic.total)}` : '未返回'}
          description={teamTraffic.total ? `上游使用率 ${formatPercent((teamTraffic.used / teamTraffic.total) * 100)}` : '可在系统设置检查上游 API'}
          icon={Database}
          tone="blue"
        />
        <MetricCard
          title="低余量用户"
          value={`${stats.lowTraffic.length}`}
          description="使用率超过 80% 的账号"
          icon={AlertTriangle}
          tone="red"
        />
        <MetricCard
          title="7 日内到期"
          value={`${stats.expiringSoon.length}`}
          description={`已过期 ${stats.expired.length} 个，需关注续费`}
          icon={Clock3}
          tone="green"
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.35fr_0.85fr]">
        <section className="rounded-3xl border border-gray-100 bg-white p-5 shadow-sm dark:border-white/8 dark:bg-[#10141d]">
          <div className="mb-5 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">流量使用排行</h2>
              <p className="text-sm text-gray-500 dark:text-white/42">按本地同步的已用流量排序，便于快速定位高消耗账号。</p>
            </div>
            <BarChart3 className="h-5 w-5 text-orange-300" />
          </div>

          <div className="space-y-3">
            {stats.topUsers.length ? stats.topUsers.map((user, index) => {
              const percent = getTrafficPercent(user);
              return (
                <div key={user.id} className="rounded-2xl border border-gray-100 bg-gray-50/70 p-4 dark:border-white/8 dark:bg-white/[0.035]">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-black text-xs font-bold text-white dark:bg-white/10">
                        {index + 1}
                      </span>
                      <div>
                        <p className="font-semibold text-gray-900 dark:text-white">{user.username}</p>
                        <p className="text-xs text-gray-500 dark:text-white/38">
                          {user.inviter?.username ? `上级：${user.inviter.username}` : '无上级绑定'}
                        </p>
                      </div>
                    </div>
                    <div className="text-right text-sm">
                      <p className="font-semibold text-gray-900 dark:text-white">
                        {formatGb(getTrafficUsedGb(user))} / {formatGb(getTrafficLimitGb(user))}
                      </p>
                      <p className={clsx('text-xs', percent >= 90 ? 'text-red-400' : percent >= 80 ? 'text-amber-400' : 'text-gray-500 dark:text-white/38')}>
                        {formatPercent(percent)}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-white/8">
                    <div
                      className={clsx(
                        'h-full rounded-full transition-all',
                        percent >= 90 ? 'bg-red-400' : percent >= 80 ? 'bg-amber-400' : 'bg-orange-400'
                      )}
                      style={{ width: `${Math.min(100, percent)}%` }}
                    />
                  </div>
                </div>
              );
            }) : (
              <EmptyState title="暂无用户流量数据" description="同步用户后，这里会显示账号流量排行。" />
            )}
          </div>
        </section>

        <section className="space-y-6">
          <RiskPanel title="低流量预警" users={stats.lowTraffic.slice(0, 8)} type="traffic" />
          <RiskPanel title="到期预警" users={stats.expiringSoon.slice(0, 8)} type="expire" />
        </section>
      </div>
    </div>
  );
}

function MetricCard({
  title,
  value,
  description,
  icon: Icon,
  tone,
}: {
  title: string;
  value: string;
  description: string;
  icon: typeof Activity;
  tone: 'orange' | 'blue' | 'red' | 'green';
}) {
  const tones = {
    orange: 'bg-orange-400/12 text-orange-300 ring-orange-300/20',
    blue: 'bg-blue-400/12 text-blue-300 ring-blue-300/20',
    red: 'bg-red-400/12 text-red-300 ring-red-300/20',
    green: 'bg-emerald-400/12 text-emerald-300 ring-emerald-300/20',
  };

  return (
    <div className="rounded-3xl border border-gray-100 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg dark:border-white/8 dark:bg-[#10141d]">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm text-gray-500 dark:text-white/42">{title}</p>
          <p className="mt-3 text-2xl font-bold text-gray-900 dark:text-white">{value}</p>
        </div>
        <div className={clsx('rounded-2xl p-3 ring-1', tones[tone])}>
          <Icon className="h-5 w-5" />
        </div>
      </div>
      <p className="mt-4 text-xs leading-5 text-gray-500 dark:text-white/38">{description}</p>
    </div>
  );
}

function RiskPanel({ title, users, type }: { title: string; users: AdminUser[]; type: 'traffic' | 'expire' }) {
  const adminBase = useAdminBase();
  return (
    <div className="rounded-3xl border border-gray-100 bg-white p-5 shadow-sm dark:border-white/8 dark:bg-[#10141d]">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white">{title}</h2>
        <TrendingUp className="h-4 w-4 text-orange-300" />
      </div>
      <div className="space-y-3">
        {users.length ? users.map((user) => {
          const daysLeft = getDaysLeft(user.expireDate);
          return (
            <Link
              href={`${adminBase}/users?query=${encodeURIComponent(user.username)}`}
              key={`${type}-${user.id}`}
              className="block rounded-2xl border border-gray-100 bg-gray-50/70 p-3 transition hover:border-orange-300/35 hover:bg-orange-50 dark:border-white/8 dark:bg-white/[0.035] dark:hover:bg-white/[0.06]"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-gray-900 dark:text-white">{user.username}</p>
                  <p className="mt-1 text-xs text-gray-500 dark:text-white/38">
                    {type === 'traffic'
                      ? `已用 ${formatPercent(getTrafficPercent(user))}`
                      : daysLeft === null
                        ? '未设置到期时间'
                        : daysLeft < 0
                          ? `已过期 ${Math.abs(daysLeft)} 天`
                          : `剩余 ${daysLeft} 天`}
                  </p>
                </div>
                <span className="rounded-full bg-orange-400/12 px-2.5 py-1 text-xs font-semibold text-orange-300">
                  查看
                </span>
              </div>
            </Link>
          );
        }) : (
          <EmptyState title="暂无风险用户" description="当前没有需要立即处理的账号。" compact />
        )}
      </div>
    </div>
  );
}

function EmptyState({ title, description, compact = false }: { title: string; description: string; compact?: boolean }) {
  return (
    <div className={clsx('rounded-2xl border border-dashed border-gray-200 text-center dark:border-white/10', compact ? 'p-4' : 'p-8')}>
      <p className="text-sm font-semibold text-gray-700 dark:text-white/70">{title}</p>
      <p className="mt-1 text-xs text-gray-500 dark:text-white/38">{description}</p>
    </div>
  );
}
