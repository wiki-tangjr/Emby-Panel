'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import axios from 'axios';
import clsx from 'clsx';
import {
  AlertCircle,
  ArrowRightLeft,
  Box,
  ChevronRight,
  ExternalLink,
  HardDrive,
  Info,
  Loader2,
  MonitorSmartphone,
  PlaySquare,
  RefreshCcw,
  Star,
  ShieldCheck,
  TrendingUp,
  Wallet,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { safeHref, externalLinkProps } from '@/lib/safe-link';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';
import UserDialogPortal from '@/components/user-center/UserDialogPortal';
import { LoadFailureNotice, PanelLoadFailure, settleLoads } from '@/components/user-center/LoadFailure';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { useLanguage } from '@/context/LanguageContext';
import type { Locale } from '@/locales/dictionary';
import { localizedApiError } from '@/lib/localized-api-error';

type DashboardUser = {
  id: number;
  username: string;
  email?: string | null;
  telegramId?: string | null;
  balance?: number;
  trafficUsed?: number;
  trafficLimit?: number;
  expireDate?: string | null;
  expireTime?: string | null;
  autoRenew?: boolean;
  /** Upstream's manual-cancellation marker; null/absent means not cancelled. */
  cancelled_at?: string | null;
  inviteCode?: string;
  note?: string | null;
  role?: string;
  uhdMemberId?: string | null;
  trafficResetDay?: number | null;
  planId?: number | null;
  /** Per-member concurrent-stream override; `0` means unlimited. */
  activeVideoDeliveryLimit?: number | null;
  /** Set for team members; the team owner has no `inviterId`. */
  inviterId?: number | null;
  /** Plan metadata shipped by `/api/auth/me` for the devices & playback block. */
  plan?: {
    name?: string | null;
    /** Monthly list price; the overview card shows the plan's price, not the
     *  amount of the member's most recent order. */
    price?: number | null;
    traffic?: number | null;
    isFamily?: boolean | null;
    memberQuota?: number | null;
    loginDeviceLimit?: number | null;
    activeVideoDeliveryLimit?: number | null;
  } | null;
};

/** One live credential row from `GET /api/user/devices`. */
type UserDevice = {
  id: string;
  credential_type: string;
};

type PlanOrder = {
  id: number;
  amount: number;
  status: string;
  type: string;
  details?: string | null;
  createdAt: string;
};

type RechargePreview =
  | {
      method: 'time' | 'balance';
      traffic_gb: number;
      amount?: number;
      balance_before?: number;
      balance_after?: number;
      used_bytes_before: number;
      used_bytes_after: number;
      expires_at_before: string;
      expires_at_after: string;
    }
  | null;

type MediaLine = {
  id: string;
  name: string;
  description: string;
  enabled?: boolean;
};

const FALLBACK_LINE_ID = 'local-primary';

const planStyles = [
  {
    key: 'max',
    gradient: 'from-violet-500 to-purple-400',
    bg: 'bg-violet-500/10',
    text: 'text-violet-400',
    border: 'border-violet-500/20',
    icon: Zap,
  },
  {
    key: 'lite',
    gradient: 'from-blue-500 to-cyan-400',
    bg: 'bg-blue-500/10',
    text: 'text-blue-400',
    border: 'border-blue-500/20',
    icon: Zap,
  },
  {
    key: 'pro',
    gradient: 'from-amber-400 to-orange-400',
    bg: 'bg-amber-400/10',
    text: 'text-amber-400',
    border: 'border-amber-400/20',
    icon: Zap,
  },
  {
    key: 'standard',
    gradient: 'from-emerald-400 to-teal-400',
    bg: 'bg-emerald-400/10',
    text: 'text-emerald-400',
    border: 'border-emerald-400/20',
    icon: Zap,
  },
  {
    key: 'family',
    gradient: 'from-rose-400 to-pink-500',
    bg: 'bg-rose-400/10',
    text: 'text-rose-400',
    border: 'border-rose-400/20',
    icon: Zap,
  },
  {
    key: '',
    gradient: 'from-foreground/80 to-foreground/40',
    bg: 'bg-foreground/10',
    text: 'text-foreground/80',
    border: 'border-foreground/10',
    icon: Zap,
  },
];

function getPlanStyle(planName?: string | null) {
  if (!planName) return planStyles[planStyles.length - 1];
  const match = planStyles.find((item) => item.key && planName.toLowerCase().includes(item.key));
  return match || planStyles[planStyles.length - 1];
}

function bytesToGB(bytes?: number | null) {
  if (!bytes) return '0.00 GB';
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatDate(value: string | null | undefined, locale: string) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

/** Upstream formats cancellation timestamps as `yyyy-MM-dd HH:mm`. */
function formatDateTime(value: Date | null) {
  if (!value || Number.isNaN(value.getTime())) return '-';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

function interpolate(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  ));
}

function daysBetween(futureDate?: string | null) {
  if (!futureDate) return 0;
  const future = new Date(futureDate);
  const now = new Date();
  const diff = future.getTime() - now.getTime();
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
}

function daysUntilMonthlyReset(resetDay?: number | null) {
  const normalizedDay = Math.min(28, Math.max(1, Number(resetDay) || 1));
  const now = new Date();
  const target = new Date(now);
  target.setHours(0, 0, 0, 0);
  target.setDate(normalizedDay);

  if (target.getTime() <= now.getTime()) {
    target.setMonth(target.getMonth() + 1);
    target.setDate(normalizedDay);
  }

  return Math.max(0, Math.ceil((target.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
}

function getPlanNameFromOrder(order?: PlanOrder | null) {
  if (!order?.details) return null;
  try {
    const parsed = JSON.parse(order.details);
    return parsed.planName || null;
  } catch {
    return null;
  }
}

function getRequestErrorMessage(error: unknown, locale: Locale, fallback: string) {
  return localizedApiError(error, locale, fallback);
}

export default function UserOverviewPage() {
  const { t, locale } = useLanguage();
  const dateLocale = locale === 'zh' ? 'zh-CN' : locale;
  const fallbackLineOptions = useMemo<MediaLine[]>(() => [{
    id: FALLBACK_LINE_ID,
    name: t('ov_fallback_line_name'),
    description: t('ov_fallback_line_desc'),
    enabled: false,
  }], [t]);
  const [apiLineOptions, setApiLineOptions] = useState<MediaLine[]>([]);
  const lineOptions = apiLineOptions.length > 0 ? apiLineOptions : fallbackLineOptions;
  const [user, setUser] = useState<DashboardUser | null>(null);
  // 余额与流量扣费预览都按钱包单位计（上游 PlanCard 也写 `$`，见 lib/currency.ts）。
  const symbol = useWalletSymbol();
  const [orders, setOrders] = useState<PlanOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showTrafficModal, setShowTrafficModal] = useState(false);
  const [trafficMode, setTrafficMode] = useState<'time' | 'balance'>('time');
  const [selectedTimePlan, setSelectedTimePlan] = useState<'15d_half' | '30d_full' | null>(null);
  const [balanceTrafficGb, setBalanceTrafficGb] = useState(100);
  const [preview, setPreview] = useState<RechargePreview>(null);
  const [trafficError, setTrafficError] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submitLoading, setSubmitLoading] = useState(false);
  const [showLineModal, setShowLineModal] = useState(false);
  const [selectedLine, setSelectedLine] = useState<string>(FALLBACK_LINE_ID);
  const [refreshingLines, setRefreshingLines] = useState(false);
  const [devices, setDevices] = useState<UserDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [docsHref, setDocsHref] = useState('/docs');
  const [failed, setFailed] = useState<string[]>([]);
  const [profileStatus, setProfileStatus] = useState<number>(0);
  const [retrying, setRetrying] = useState(false);

  function closeTrafficModal() {
    setShowTrafficModal(false);
    setPreview(null);
    setTrafficError('');
  }

  function closeLineModal() {
    setShowLineModal(false);
  }

  const trafficDialogRef = useDialogAccessibility(showTrafficModal, closeTrafficModal);
  const lineDialogRef = useDialogAccessibility(showLineModal, closeLineModal);

  /**
   * Three independent sources. Two of them used to be swallowed into empty
   * defaults, which made a server fault indistinguishable from real data:
   * a failed `/api/shop/orders` dropped `hadSubscription` and the dashboard
   * then told an expired member 「暂无生效的订阅套餐」 with a 「前往选购方案」 button
   * instead of 「服务已过期」 with 「立即续费」.
   */
  async function loadData() {
    const failedSources = await settleLoads({
      profile: async () => {
        try {
          const res = await axios.get('/api/auth/me');
          setUser(res.data.user || null);
          setProfileStatus(200);
        } catch (error) {
          // A 500 is not an expired session; only auth failures may tell the
          // member to log in again.
          setProfileStatus(axios.isAxiosError(error) ? (error.response?.status || 0) : 0);
          throw error;
        }
      },
      orders: async () => {
        const res = await axios.get('/api/shop/orders');
        setOrders(Array.isArray(res.data) ? res.data : []);
      },
      lines: async () => {
        const res = await axios.get('/api/public/media-lines');
        const nextLines = Array.isArray(res.data) ? res.data : [];
        const selectableLines = nextLines.length > 0 ? nextLines : fallbackLineOptions;
        setApiLineOptions(nextLines);
        setSelectedLine((current) => (selectableLines.some((line: MediaLine) => line.id === current) ? current : selectableLines[0].id));
      },
      devices: async () => {
        try {
          const res = await axios.get('/api/user/devices');
          setDevices(Array.isArray(res.data?.data) ? res.data.data : []);
        } finally {
          setDevicesLoading(false);
        }
      },
    });
    if (failedSources.includes('lines')) {
      setApiLineOptions([]);
      setSelectedLine(FALLBACK_LINE_ID);
    }
    setFailed(failedSources);
    return failedSources;
  }

  async function retryFailed() {
    setRetrying(true);
    try {
      await loadData();
    } finally {
      setRetrying(false);
    }
  }

  useEffect(() => {
    loadData().finally(() => setLoading(false));
  }, []);

  // Upstream hardcodes its own docs host; ours is whatever the admin stored in
  // `site_docs_url`, guarded by `safeHref` before it ever reaches an `href`.
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((res) => res.json())
      .then((config: Record<string, string> | null) => {
        if (controller.signal.aborted) return;
        setDocsHref(safeHref(config?.site_docs_url || config?.site_help_url) || '/docs');
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const latestOrder = useMemo(() => orders[0] || null, [orders]);
  const planName = user?.plan?.name || getPlanNameFromOrder(latestOrder) || t('hero_title');
  const planStyle = getPlanStyle(planName);
  const usagePercent = useMemo(() => {
    if (!user?.trafficLimit) return 0;
    const used = user.trafficUsed || 0;
    const total = user.trafficLimit || 1;
    return Math.min(100, Math.max(0, (used / total) * 100));
  }, [user?.trafficLimit, user?.trafficUsed]);

  const remainingPercent = Math.max(0, 100 - usagePercent);
  const serviceDaysLeft = daysBetween(user?.expireDate || user?.expireTime);
  const resetDaysLeft = serviceDaysLeft > 0 ? daysUntilMonthlyReset(user?.trafficResetDay) : 0;
  const availableLineCount = lineOptions.filter((line) => line.enabled !== false && Boolean(line.id)).length;

  // A plan row is present even when it advertises no traffic cap, so the
  // "unlimited" case (traffic_limit = 0) must not be mistaken for "no plan".
  const hasPlanRecord = Boolean(user?.plan || user?.planId);
  const isUnlimitedTraffic = hasPlanRecord && Number(user?.trafficLimit || 0) <= 0;
  const hasActivePlan = serviceDaysLeft > 0 && (Number(user?.trafficLimit || 0) > 0 || isUnlimitedTraffic);
  // Upstream keeps rendering the plan card for any existing subscription
  // record, including an expired one. Only a user with no plan record at all
  // gets the "no active plan" empty state.
  const hasSubscriptionRecord = hasPlanRecord && Boolean(user?.expireDate || user?.expireTime);

  // "Devices & playback" mirrors upstream's `nr` block. API keys are excluded
  // from the count, and a `0` device/stream cap means unlimited.
  const loggedInDevices = devices.filter((device) => device.credential_type !== 'platform_api_key').length;
  const deviceLimit = Number(user?.plan?.loginDeviceLimit ?? 10) || 10;
  const devicePercent = deviceLimit > 0 ? Math.min(100, (loggedInDevices / deviceLimit) * 100) : 0;
  const streamLimit = Number(user?.activeVideoDeliveryLimit ?? user?.plan?.activeVideoDeliveryLimit ?? 0) || 0;
  // This member belongs to a team owner's subscription rather than owning it.
  const isTeamMember = user?.inviterId != null;
  // Upstream labels the fourth plan-detail card by plan type: team/family
  // plans expose the member quota, everything else shows the stream cap.
  const hasMemberQuota = Boolean(user?.plan?.isFamily) || Number(user?.plan?.memberQuota || 0) > 0;
  const memberQuota = Number(user?.plan?.memberQuota || 0);
  const monthlyPrice = Number(user?.plan?.price || 0);

  // Auto-renew mirrors upstream's subscription pill. An expired service is
  // reported as 已退订 and the toggle is inert, matching upstream's `a` state.
  const [autoRenewPending, setAutoRenewPending] = useState(false);
  const autoRenew = Boolean(user?.autoRenew);
  const cancelledAt = user?.cancelled_at ? new Date(user.cancelled_at) : null;
  const isCancelled = Boolean(cancelledAt && !Number.isNaN(cancelledAt.getTime()));
  const hadSubscription = Boolean(user?.expireDate || user?.expireTime) || orders.length > 0;
  const isServiceExpired = !hasActivePlan && hadSubscription;
  const isSubscriptionEnded = isServiceExpired || isCancelled;
  // With the order history unavailable we cannot tell "never subscribed" from
  // "subscription expired", so the dashboard shows a retry instead of guessing.
  const ordersUnknown = failed.includes('orders') && !hadSubscription;

  async function handleToggleAutoRenew() {
    if (isCancelled || isServiceExpired || autoRenewPending) return;
    setAutoRenewPending(true);
    try {
      const response = await axios.post('/api/user/auto-renew', { auto_renew: !autoRenew });
      if (response.data?.ok) {
        toast.success(t(autoRenew ? 'ov_auto_renew_disabled_toast' : 'ov_auto_renew_enabled_toast'));
        await loadData();
      } else {
        toast.error(localizedApiError(response.data, locale, t('ov_action_failed')));
      }
    } catch (error) {
      toast.error(localizedApiError(error, locale, t('ov_network_error')));
    } finally {
      setAutoRenewPending(false);
    }
  }

  async function handleRefreshAll() {
    setRefreshing(true);
    try {
      await loadData();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleRefreshLines() {
    setRefreshingLines(true);
    try {
      const res = await axios.get('/api/public/media-lines');
      const nextLines: MediaLine[] = Array.isArray(res.data) ? res.data : [];
      setApiLineOptions(nextLines);
      const selectableLines = nextLines.length > 0 ? nextLines : fallbackLineOptions;
      setSelectedLine((current) => (
        selectableLines.some((line) => line.id === current) ? current : selectableLines[0].id
      ));
    } catch {
      toast.error(t('ov_line_refresh_failed'));
    } finally {
      setRefreshingLines(false);
    }
  }

  async function requestPreview(payload: Record<string, unknown>) {
    setPreviewLoading(true);
    setPreview(null);
    setTrafficError('');
    try {
      const response = await axios.post('/api/shop/recharge', { ...payload, commit: false });
      if (response.data?.ok && response.data?.data) {
        setPreview(response.data.data);
      } else {
        setTrafficError(localizedApiError(response.data, locale, t('ov_preview_failed')));
      }
    } catch (error) {
      setTrafficError(getRequestErrorMessage(error, locale, t('ov_preview_failed')));
    } finally {
      setPreviewLoading(false);
    }
  }

  async function submitTrafficPurchase() {
    setSubmitLoading(true);
    setTrafficError('');
    try {
      const payload =
        trafficMode === 'time'
          ? { method: 'time', option: selectedTimePlan }
          : { method: 'balance', traffic_gb: balanceTrafficGb };

      const response = await axios.post('/api/shop/recharge', { ...payload, commit: true });
      if (response.data?.ok) {
        toast.success(t('ov_purchase_success'));
        await loadData();
        closeTrafficModal();
      } else {
        setTrafficError(localizedApiError(response.data, locale, t('ov_purchase_failed')));
      }
    } catch (error) {
      setTrafficError(getRequestErrorMessage(error, locale, t('ov_purchase_failed')));
    } finally {
      setSubmitLoading(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center">
        <Loader2 className="mb-4 h-8 w-8 animate-spin text-orange-300/60" />
        <p className="text-sm text-muted-foreground">{t('ov_loading_dashboard')}</p>
      </div>
    );
  }

  if (!user) {
    const sessionLost = profileStatus === 401 || profileStatus === 403;
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center rounded-3xl border border-foreground/8 bg-foreground/5 p-10 text-center">
        <AlertCircle className="mb-4 h-10 w-10 text-rose-400" />
        <h2 className="text-xl font-semibold text-foreground">{t('ov_user_load_failed')}</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {sessionLost ? t('ov_session_lost') : t('ov_service_error')}
        </p>
        {sessionLost ? (
          <Link
            href="/login?redirect=/user"
            className="mt-6 inline-flex items-center gap-2 rounded-full border border-foreground/12 px-5 py-2 text-sm text-foreground/75 transition hover:bg-foreground/8 hover:text-foreground"
          >
            {t('ov_sign_in_again')}
          </Link>
        ) : (
          <button
            type="button"
            onClick={retryFailed}
            disabled={retrying}
            className="mt-6 inline-flex items-center gap-2 rounded-full border border-foreground/12 px-5 py-2 text-sm text-foreground/75 transition hover:bg-foreground/8 hover:text-foreground disabled:opacity-60"
          >
            {retrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCcw className="h-4 w-4" />}
            {t('ov_reload')}
          </button>
        )}
      </div>
    );
  }

  return (
    <div data-testid="user-overview-page" className="flex min-h-[50vh] flex-col gap-6 pb-10 md:gap-8">
      <div className="mb-2 flex items-center justify-between px-2">
        <h1 className="text-xl font-bold tracking-tight text-foreground">{t('ov_title')}</h1>
      </div>

      {failed.filter((source) => source !== 'profile').length > 0 && (
        <LoadFailureNotice
          labels={failed
            .filter((source) => source !== 'profile')
            .map((source) => (
              source === 'orders' ? t('ov_source_orders')
              : source === 'lines' ? t('ov_source_lines')
              : source === 'devices' ? t('ov_source_devices')
              : source
            ))}
          onRetry={retryFailed}
          busy={retrying}
        />
      )}

      {ordersUnknown ? (
        <PanelLoadFailure onRetry={retryFailed} busy={retrying} className="min-h-[280px] rounded-[28px] border-foreground/7 bg-foreground/[0.045]" />
      ) : hasSubscriptionRecord ? (
        <div className="animate-in slide-in-from-bottom-4 fade-in relative overflow-hidden rounded-[28px] border border-foreground/7 bg-foreground/[0.045] backdrop-blur-3xl duration-500">
          <div
            className={clsx(
              'pointer-events-none absolute -left-40 -top-40 h-80 w-80 rounded-full bg-gradient-to-br opacity-20 blur-[120px]',
              planStyle.gradient
            )}
          />

          <div className="grid bg-foreground/5 lg:grid-cols-[1.1fr_1fr]">
            <div className="relative z-10 space-y-8 p-6 md:p-8">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div
                    className={clsx(
                      'flex h-11 w-11 items-center justify-center rounded-2xl border',
                      planStyle.bg,
                      planStyle.text,
                      planStyle.border
                    )}
                  >
                    <planStyle.icon className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="flex items-center gap-3 text-lg font-bold text-foreground/90">{planName}</h2>
                    <div className="mt-1">
                      <span className={clsx(
                        'text-[10px] font-medium',
                        isSubscriptionEnded ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'
                      )}>
                        {isCancelled ? t('ov_cancelled') : isServiceExpired ? t('ov_service_expired') : t('ov_active')}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {/* Upstream occupies the card's top-right slot with the auto-renew pill. */}
                  <button
                    type="button"
                    onClick={handleToggleAutoRenew}
                    disabled={isCancelled || isServiceExpired || autoRenewPending}
                    aria-pressed={autoRenew}
                    className={clsx(
                      'flex items-center gap-1.5 rounded-full border px-3 py-1 transition-colors',
                      isCancelled
                        ? 'cursor-not-allowed border-rose-500/20 bg-rose-500/10'
                        : 'cursor-pointer border-foreground/5 bg-foreground/5 hover:bg-foreground/10',
                      autoRenewPending && 'cursor-wait opacity-70'
                    )}
                  >
                    {autoRenewPending ? (
                      <Loader2 className="h-3 w-3 animate-spin text-foreground/60" />
                    ) : (
                      <span
                        className={clsx(
                          'h-1.5 w-1.5 shrink-0 rounded-full',
                          isCancelled ? 'bg-rose-400' : autoRenew ? 'animate-pulse bg-emerald-500' : 'bg-foreground/40'
                        )}
                      />
                    )}
                    <span className={clsx(
                      'select-none text-[11px] font-medium',
                      isCancelled ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'
                    )}>
                      {isCancelled ? t('ov_unsubscribed') : autoRenew ? t('ov_auto_renew') : t('ov_manual_renew')}
                    </span>
                  </button>

                  <button
                    onClick={handleRefreshAll}
                    className="flex items-center gap-1.5 rounded-full border border-foreground/8 bg-foreground/5 px-3 py-1.5 text-[11px] font-medium text-foreground/60 transition hover:bg-foreground/10"
                  >
                    <RefreshCcw className={clsx('h-3 w-3', refreshing && 'animate-spin')} />
                    {t('ov_refresh')}
                  </button>
                </div>
              </div>

              {/* Upstream swaps the traffic meter for a devices meter whenever
                  the plan advertises unlimited traffic. */}
              {isCancelled ? (
                <div className="flex items-start gap-3 rounded-[22px] border border-rose-500/15 bg-rose-500/5 p-4">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                  <div>
                    <p className="text-sm font-medium text-rose-700 dark:text-rose-300">{t('ov_manual_cancelled')}</p>
                    <p className="mt-1 text-xs text-muted-foreground/70">
                      {interpolate(t('ov_cancelled_at'), { date: formatDateTime(cancelledAt) })}
                    </p>
                  </div>
                </div>
              ) : isUnlimitedTraffic ? (
                <div>
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <MonitorSmartphone className={clsx('h-4 w-4', planStyle.text)} />
                      <span className="text-sm font-medium text-foreground/80">{t('ov_devices_playback')}</span>
                    </div>
                    <span className={clsx('rounded-full px-2.5 py-0.5 text-[10px] font-medium', planStyle.bg, planStyle.text)}>
                      {t('ov_unlimited_traffic')}
                    </span>
                  </div>

                  <div className="mb-4 text-3xl font-bold tracking-tight text-foreground">
                    {devicesLoading ? '–' : loggedInDevices}
                    <span className="ml-1 text-sm font-normal text-muted-foreground">
                      {interpolate(t('ov_devices_logged_in'), { count: deviceLimit })}
                    </span>
                  </div>

                  <div className="group relative mb-2 h-2.5 w-full overflow-hidden rounded-full bg-black/40 shadow-inner">
                    <div
                      className={clsx('absolute left-0 top-0 h-full rounded-full bg-gradient-to-r transition-all duration-1000', planStyle.gradient)}
                      style={{ width: `${devicePercent}%` }}
                    />
                    <div className="user-traffic-shimmer pointer-events-none absolute bottom-0 left-0 top-0 w-[200%] bg-gradient-to-r from-transparent via-foreground/20 to-transparent" />
                  </div>

                  <div className="flex items-center justify-between text-xs font-mono text-muted-foreground">
                    <span>{streamLimit > 0 ? interpolate(t('ov_concurrent_streams'), { count: streamLimit }) : t('ov_concurrent_unlimited')}</span>
                    <span>{t('ov_login_never_expires')}</span>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="mb-3 flex justify-between">
                    <div className="flex items-center gap-2">
                      <HardDrive className={clsx('h-4 w-4', planStyle.text)} />
                      <span className="text-sm font-medium text-foreground/80">{t('ov_traffic_usage')}</span>
                    </div>
                  </div>

                  <div className="mb-4 text-3xl font-bold tracking-tight text-foreground">
                    {remainingPercent.toFixed(0)}%
                    <span className="ml-1 text-sm font-normal text-muted-foreground">{t('ov_remaining')}</span>
                  </div>

                  <div className="group relative mb-2 h-2.5 w-full overflow-hidden rounded-full bg-black/40 shadow-inner">
                    <div
                      className={clsx(
                        'absolute left-0 top-0 h-full rounded-full bg-gradient-to-r transition-all duration-1000',
                        planStyle.gradient
                      )}
                      style={{ width: `${usagePercent}%` }}
                    />
                    <div
                      className="user-traffic-shimmer pointer-events-none absolute bottom-0 left-0 top-0 w-[200%] bg-gradient-to-r from-transparent via-foreground/20 to-transparent"
                    />
                  </div>

                  <div className="flex items-center justify-between text-xs font-mono text-muted-foreground">
                    <span>{interpolate(t('ov_used_value'), { value: bytesToGB(user.trafficUsed) })}</span>
                    <span>{interpolate(t('ov_total_value'), { value: bytesToGB(user.trafficLimit) })}</span>
                  </div>
                </div>
              )}

              {isUnlimitedTraffic ? (
                <Link
                  href="/user/security"
                  className="group flex items-center gap-3 rounded-[22px] border border-foreground/8 bg-foreground/5 p-4 transition-colors hover:bg-foreground/10"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground/90">{t('ov_manage_devices')}</p>
                    <p className="mt-1 text-xs text-muted-foreground/70">{t('ov_manage_devices_hint')}</p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-foreground/40 transition-colors group-hover:text-foreground/80" />
                </Link>
              ) : (
                <div className="flex items-start gap-3 rounded-[22px] border border-foreground/8 bg-foreground/5 p-4">
                  <AlertCircle className={clsx('mt-0.5 h-4 w-4 shrink-0', planStyle.text)} />
                  <div>
                    <p className="text-sm font-medium text-foreground/90">{interpolate(t('ov_reset_in_days'), { days: resetDaysLeft })}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{t('ov_reset_hint')}</p>
                  </div>
                </div>
              )}
            </div>

            <div className="relative z-10 flex flex-col p-6 md:p-8 lg:pl-0">
              <div className="mb-6 flex items-start justify-between gap-4 pt-3 lg:pt-0">
                <div className="flex items-center gap-2">
                  <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
                  <span className="text-sm font-medium text-foreground/90">{t('ov_plan_details')}</span>
                  <button
                    type="button"
                    onClick={handleRefreshAll}
                    title={t('ov_get_latest_status')}
                    aria-label={t('ov_get_latest_status')}
                    className="ml-2 flex h-6 w-6 items-center justify-center rounded-md bg-foreground/5 text-foreground/40 transition-colors hover:bg-foreground/10 hover:text-foreground"
                  >
                    <RefreshCcw className={clsx('h-3.5 w-3.5', refreshing && 'animate-spin')} />
                  </button>
                </div>
                <span className="text-sm font-medium text-foreground/60">
                  <span className={clsx(
                    'mr-1 text-lg font-bold',
                    isSubscriptionEnded
                      ? 'text-rose-600 dark:text-rose-400'
                      : serviceDaysLeft < 7
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-foreground'
                  )}>
                    {isCancelled ? t('ov_cancelled') : isServiceExpired ? t('ov_service_expired') : serviceDaysLeft}
                  </span>
                  {!isSubscriptionEnded && t('ov_expiry_suffix')}
                </span>
              </div>

              <div className="mb-8 grid grid-cols-2 gap-3">
                <div className="rounded-[22px] border border-foreground/5 bg-foreground/5 p-4">
                  <p className="mb-1 text-[11px] text-muted-foreground">
                    {isCancelled ? t('ov_cancellation_date') : t('ov_expiry_date')}
                  </p>
                  <p className="text-[15px] font-semibold text-foreground/90">
                    {isCancelled
                      ? formatDate(cancelledAt?.toISOString(), dateLocale)
                      : formatDate(user.expireDate || user.expireTime, dateLocale)}
                  </p>
                </div>
                <div className="rounded-[22px] border border-foreground/5 bg-foreground/5 p-4">
                  <p className="mb-1 text-[11px] text-muted-foreground">{t('ov_traffic_quota')}</p>
                  <p className="text-[15px] font-semibold text-foreground/90">
                    {isUnlimitedTraffic ? t('ov_unlimited_traffic') : bytesToGB(user.trafficLimit)}
                  </p>
                </div>
                <div className="rounded-[22px] border border-foreground/5 bg-foreground/5 p-4">
                  <p className="mb-1 text-[11px] text-muted-foreground">{t('ov_monthly_fee')}</p>
                  <p className="text-[15px] font-semibold text-foreground/90">
                    {symbol}{monthlyPrice.toFixed(2)}
                  </p>
                </div>
                <div className="rounded-[22px] border border-foreground/5 bg-foreground/5 p-4">
                  <p className="mb-1 text-[11px] text-muted-foreground">
                    {hasMemberQuota ? t('ov_sub_accounts') : t('ov_concurrent_streams_label')}
                  </p>
                  <p className="text-[15px] font-semibold text-foreground/90">
                    {hasMemberQuota
                      ? `${memberQuota} ${t('ov_member_unit')}`
                      : (streamLimit > 0 ? interpolate(t('ov_stream_count'), { count: streamLimit }) : t('ov_concurrent_unlimited'))}
                  </p>
                </div>
              </div>

              <div className="mt-auto grid grid-cols-2 gap-3">
                {isTeamMember ? (
                  <button
                    type="button"
                    disabled
                    className="flex cursor-not-allowed items-center justify-center gap-2 rounded-2xl border border-foreground/5 py-3 text-sm font-medium text-foreground/30 opacity-40"
                  >
                    <RefreshCcw className="h-4 w-4" />
                    {isCancelled ? t('ov_resubscribe') : t('ov_renew_early')}
                  </button>
                ) : (
                  <Link
                    href="/user/subscription/plans"
                    className="flex items-center justify-center gap-2 rounded-2xl border border-foreground/10 py-3 text-sm font-medium text-foreground/90 transition hover:bg-foreground/10"
                  >
                    <RefreshCcw className="h-4 w-4" />
                    {isCancelled ? t('ov_resubscribe') : t('ov_renew_early')}
                  </Link>
                )}

                {isCancelled ? (
                  <button
                    type="button"
                    disabled
                    className="flex cursor-not-allowed items-center justify-center gap-2 rounded-2xl border border-rose-500/20 bg-rose-500/5 py-3 text-sm font-medium text-rose-600/60 dark:text-rose-400/60"
                  >
                    <ArrowRightLeft className="h-4 w-4" />
                    {t('ov_unsubscribed')}
                  </button>
                ) : isTeamMember ? (
                  <button
                    type="button"
                    disabled
                    className="flex cursor-not-allowed items-center justify-center gap-2 rounded-2xl border border-foreground/5 py-3 text-sm font-medium text-foreground/30 opacity-40"
                  >
                    <ArrowRightLeft className="h-4 w-4" />
                    {t('ov_change_plan')}
                  </button>
                ) : (
                  <Link
                    href="/user/subscription/plans"
                    className="flex items-center justify-center gap-2 rounded-2xl border border-foreground/10 py-3 text-sm font-medium text-foreground/70 transition hover:bg-foreground/10 hover:text-foreground"
                  >
                    <ArrowRightLeft className="h-4 w-4" />
                    {t('ov_change_plan')}
                  </Link>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="user-empty-state user-empty-state-overview animate-in slide-in-from-bottom-4 fade-in relative min-h-[390px] overflow-hidden rounded-[28px] border border-foreground/7 bg-[radial-gradient(circle_at_12%_0%,rgba(251,113,35,0.09),transparent_36%),radial-gradient(circle_at_94%_0%,rgba(37,99,235,0.12),transparent_42%),rgba(255,255,255,0.035)] p-8 backdrop-blur-3xl duration-500">
          <div className="flex h-full min-h-[320px] flex-col items-center justify-center text-center">
            <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-foreground/8 text-muted-foreground">
              <Box className="h-8 w-8" />
            </div>
            {isSubscriptionEnded && (
              <span className="mb-4 inline-flex cursor-not-allowed items-center gap-1.5 rounded-full border border-rose-500/20 bg-rose-500/10 px-3 py-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400" />
                {t('ov_unsubscribed')}
              </span>
            )}
            <h2 className="text-2xl font-bold tracking-tight text-foreground">
              {isSubscriptionEnded ? t('ov_service_expired') : t('ov_no_active_plan')}
            </h2>
            <p className="mt-4 max-w-md text-sm leading-7 text-foreground/55">
              {isSubscriptionEnded
                ? t('ov_expired_desc')
                : t('ov_no_plan_desc')}
            </p>
            <Link
              href="/user/subscription/plans"
              className="mt-8 inline-flex items-center justify-center rounded-full bg-orange-400 px-7 py-3 text-sm font-semibold text-black shadow-[0_18px_50px_-22px_rgba(251,146,60,0.95)] transition hover:-translate-y-0.5 hover:brightness-110"
            >
              {isSubscriptionEnded ? t('ov_renew_now') : t('ov_choose_plan')}
            </Link>
          </div>
        </div>
      )}

      <button
        onClick={() => {
          setShowLineModal(true);
        }}
        className="group mt-4 flex w-full items-center justify-between rounded-[28px] border border-foreground/8 bg-foreground/5 p-5 text-left transition hover:bg-foreground/8 lg:p-6"
      >
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-[22px] border border-emerald-500/20 bg-emerald-500/10 text-emerald-400 transition group-hover:bg-emerald-500/20">
            <PlaySquare className="h-7 w-7" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground/90">{t('ov_import_emby')}</h3>
            <p className="mt-1 text-xs font-medium text-muted-foreground">
              {hasActivePlan && availableLineCount > 0
                ? interpolate(t('ov_lines_available'), { count: availableLineCount })
                : t('ov_no_media_lines')}
            </p>
          </div>
        </div>
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-foreground/5 transition group-hover:bg-foreground/10">
          <ChevronRight className="h-5 w-5 text-muted-foreground transition group-hover:text-foreground/80" />
        </div>
      </button>

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
              <Link
              href="/user/subscription/plans"
                className="group relative overflow-hidden rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 transition hover:bg-foreground/8"
              >
          <Wallet className="mb-8 h-5 w-5 text-emerald-400 transition group-hover:scale-110" />
          <p className="text-[28px] font-bold tracking-tight text-foreground/90">
            {symbol}{(user.balance || 0).toFixed(2)}
          </p>
          <p className="mt-1 text-xs font-medium text-muted-foreground">{t('ov_account_balance')}</p>
        </Link>

        <button
          type="button"
          onClick={() => {
            if (!isTeamMember) setShowTrafficModal(true);
          }}
          disabled={isTeamMember}
          className={clsx(
            'group relative overflow-hidden rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 text-left transition hover:bg-foreground/8',
            isTeamMember && 'cursor-not-allowed opacity-40'
          )}
        >
          <TrendingUp className="mb-8 h-5 w-5 text-amber-400 transition group-hover:scale-110" />
          <p className="mt-2 text-lg font-bold text-foreground/90">{t('ov_buy_traffic')}</p>
          <p className="mt-2 text-[13px] font-medium text-muted-foreground">
            {isTeamMember ? t('ov_plan_owner_only') : t('ov_traffic_packages_short')}
          </p>
        </button>

        <Link
          href="/user/subscription/plans"
          className="group relative overflow-hidden rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 transition hover:bg-foreground/8"
        >
          <Zap className="mb-8 h-5 w-5 text-blue-400 transition group-hover:scale-110" />
          <p className="mt-2 text-lg font-bold text-foreground/90">{t('ov_subscription_service')}</p>
          <p className="mt-2 text-[13px] font-medium text-muted-foreground">{t('ov_recharge_change_short')}</p>
        </Link>
      </div>

      {showTrafficModal && (
        <UserDialogPortal>
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm">
          <div ref={trafficDialogRef} role="dialog" aria-modal="true" aria-labelledby="traffic-package-dialog-title" tabIndex={-1} className="max-h-[80vh] w-full max-w-md overflow-y-auto rounded-3xl border border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-3xl">
            <div className="border-b border-foreground/5 px-6 py-6 pb-2">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-400/10 text-amber-400">
                    <TrendingUp className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 id="traffic-package-dialog-title" className="mb-0.5 text-xl font-bold tracking-tight text-foreground">{t('ov_buy_traffic_package')}</h3>
                    <p className="text-xs text-muted-foreground">{t('ov_temp_traffic_topup')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeTrafficModal}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-foreground/10 bg-foreground/5 text-muted-foreground transition hover:bg-foreground/10 hover:text-foreground"
                  aria-label={t('ov_close_traffic_dialog')}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-5 px-6 py-6">
              <div className="rounded-2xl border border-foreground/10 bg-foreground/5 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-sm font-medium text-foreground/80">{t('ov_current_traffic')}</span>
                  <span className="text-sm font-bold text-foreground">{interpolate(t('ov_percent_remaining'), { percent: remainingPercent.toFixed(0) })}</span>
                </div>
                <div className="mb-2 h-2 w-full overflow-hidden rounded-full bg-black/40">
                  <div className="h-full rounded-full bg-blue-500" style={{ width: `${usagePercent}%` }} />
                </div>
                <div className="text-xs text-muted-foreground">
                  {interpolate(t('ov_used_total'), {
                    used: bytesToGB(user.trafficUsed),
                    total: bytesToGB(user.trafficLimit),
                  })}
                </div>
              </div>

              <div className="flex gap-1 rounded-xl border border-foreground/5 bg-black/30 p-1">
                <button
                  onClick={() => {
                    setTrafficMode('time');
                    setPreview(null);
                    setTrafficError('');
                  }}
                  className={clsx(
                    'flex-1 rounded-lg py-2 text-sm font-medium transition-all',
                    trafficMode === 'time' ? 'bg-foreground/10 text-foreground shadow' : 'text-muted-foreground hover:text-foreground/70'
                  )}
                >
                  {t('ov_time_for_traffic')}
                </button>
                <button
                  onClick={() => {
                    setTrafficMode('balance');
                    setPreview(null);
                    setTrafficError('');
                  }}
                  className={clsx(
                    'flex-1 rounded-lg py-2 text-sm font-medium transition-all',
                    trafficMode === 'balance' ? 'bg-foreground/10 text-foreground shadow' : 'text-muted-foreground hover:text-foreground/70'
                  )}
                >
                  {t('ov_buy_with_balance')}
                </button>
              </div>

              {trafficMode === 'time' && (
                <div className="space-y-3">
                  {[
                    {
                      key: '15d_half' as const,
                      title: t('ov_half_month_package'),
                      desc: t('ov_half_month_desc'),
                      sub: t('ov_half_month_sub'),
                      value: t('ov_half_month_value'),
                    },
                    {
                      key: '30d_full' as const,
                      title: t('ov_month_package'),
                      desc: t('ov_month_desc'),
                      sub: t('ov_month_sub'),
                      value: t('ov_month_value'),
                    },
                  ].map((item) => (
                    <button
                      key={item.key}
                      onClick={() => {
                        setSelectedTimePlan(item.key);
                        setTrafficError('');
                        requestPreview({ method: 'time', option: item.key });
                      }}
                      className={clsx(
                        'w-full rounded-2xl border p-4 text-left transition-all',
                        selectedTimePlan === item.key
                          ? 'border-blue-500 bg-blue-500/10'
                          : 'border-foreground/10 bg-foreground/5 hover:bg-foreground/10'
                      )}
                    >
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <h4 className="font-semibold text-foreground">{item.title}</h4>
                          <p className="mt-1 text-[11px] text-muted-foreground">{item.desc}</p>
                          <p className="mt-0.5 text-[11px] text-amber-400/80">{item.sub}</p>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-lg font-bold text-blue-400">{item.value}</div>
                          <div className="text-[10px] text-muted-foreground">{t('ov_duration_cost')}</div>
                        </div>
                      </div>
                    </button>
                  ))}

                  <div className="flex items-start gap-2 rounded-xl border border-amber-500/20 bg-amber-500/10 p-3">
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <p className="text-xs leading-relaxed text-amber-400/80">
                      {t('ov_exchange_note_before')}
                      <span className="font-medium text-amber-300">{t('ov_exchange_note_emphasis')}</span>
                      {t('ov_exchange_note_after')}
                    </p>
                  </div>
                </div>
              )}

              {trafficMode === 'balance' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium text-foreground/80">{t('ov_current_balance')}</span>
                    <span className="font-bold text-emerald-400">{symbol}{(user.balance || 0).toFixed(2)}</span>
                  </div>

                  <div className="space-y-3">
                    <label className="text-sm font-medium text-foreground/80">
                      {t('ov_deduct_used_traffic')} <span className="text-xs text-muted-foreground">{t('ov_min_100gb')}</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <div className="flex flex-1 items-center overflow-hidden rounded-xl border border-foreground/10 bg-foreground/5">
                        <input
                          type="number"
                          min={100}
                          step={100}
                          value={balanceTrafficGb}
                          onChange={(event) => {
                            const value = Math.max(100, Math.round(Number(event.target.value || 100) / 100) * 100);
                            setBalanceTrafficGb(value);
                            setPreview(null);
                            setTrafficError('');
                          }}
                          className="min-w-0 flex-1 bg-transparent px-4 py-3 text-sm font-mono text-foreground outline-none"
                        />
                        <span className="pr-4 text-sm text-muted-foreground">GB</span>
                      </div>
                      <button
                        onClick={() => requestPreview({ method: 'balance', traffic_gb: balanceTrafficGb })}
                        disabled={previewLoading || balanceTrafficGb < 100}
                        className="whitespace-nowrap rounded-xl border border-blue-500/30 bg-blue-500/20 px-4 py-3 text-sm font-medium text-blue-400 transition hover:bg-blue-500/30 disabled:opacity-50"
                      >
                        {previewLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : t('ov_preview')}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {previewLoading && (
                <div className="flex justify-center py-2">
                  <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
                </div>
              )}

              {trafficError && !previewLoading && (
                <div className="flex items-start gap-2 rounded-2xl border border-rose-400/20 bg-rose-400/10 p-3">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                  <p className="text-xs leading-relaxed text-rose-100/80">{trafficError}</p>
                </div>
              )}

              {preview && !previewLoading && (
                <div className="space-y-4 border-t border-foreground/5 pt-2">
                  <div className="space-y-2 rounded-xl border border-foreground/5 bg-black/20 p-4 text-sm">
                    <div className="flex justify-between">
                      <span className="text-foreground/60">{t('ov_deduction_used_traffic')}</span>
                      <span className="font-mono font-bold text-emerald-400">-{preview.traffic_gb} GB</span>
                    </div>
                    {'amount' in preview && preview.amount !== undefined && (
                      <div className="flex justify-between">
                        <span className="text-foreground/60">{t('ov_charge_amount')}</span>
                            <span className="font-mono text-foreground">{symbol}{preview.amount.toFixed(2)}</span>
                      </div>
                    )}
                    {'balance_before' in preview &&
                      'balance_after' in preview &&
                      preview.balance_before !== undefined &&
                      preview.balance_after !== undefined && (
                        <div className="flex justify-between">
                          <span className="text-foreground/60">{t('ov_balance_change')}</span>
                          <span className="font-mono">
                            <span className="text-muted-foreground line-through">{symbol}{preview.balance_before.toFixed(2)}</span>
                            <span className="mx-1 text-muted-foreground">→</span>
                            <span className="text-emerald-400">{symbol}{preview.balance_after.toFixed(2)}</span>
                          </span>
                        </div>
                      )}
                    <div className="mt-2 flex justify-between border-t border-foreground/5 pt-2">
                      <span className="text-foreground/60">{t('ov_used_traffic')}</span>
                      <span className="font-mono">
                        <span className="text-muted-foreground line-through">{bytesToGB(preview.used_bytes_before)}</span>
                        <span className="mx-1 text-muted-foreground">→</span>
                        <span className="text-emerald-400">{bytesToGB(preview.used_bytes_after)}</span>
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-foreground/60">{t('ov_plan_expiry')}</span>
                      <span className="font-mono">
                        <span className="text-muted-foreground line-through">{formatDate(preview.expires_at_before, dateLocale)}</span>
                        <span className="mx-1 text-muted-foreground">→</span>
                        <span className={trafficMode === 'time' ? 'text-rose-400' : 'text-foreground/90'}>
                          {formatDate(preview.expires_at_after, dateLocale)}
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="flex gap-3">
                    <button
                      onClick={closeTrafficModal}
                      disabled={submitLoading}
                      className="flex-1 rounded-xl bg-foreground/5 px-4 py-3 text-foreground/70 transition hover:bg-foreground/10 hover:text-foreground"
                    >
                      {t('ov_cancel')}
                    </button>
                    <button
                      onClick={submitTrafficPurchase}
                      disabled={submitLoading}
                      className="flex-[2] rounded-xl bg-blue-500 px-4 py-3 text-white transition hover:bg-blue-600"
                    >
                      {submitLoading ? t('ov_processing') : t('ov_confirm_purchase')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        </UserDialogPortal>
      )}

      {showLineModal && (
        <UserDialogPortal>
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm">
          <div ref={lineDialogRef} role="dialog" aria-modal="true" aria-labelledby="media-line-dialog-title" tabIndex={-1} className="max-h-[60vh] w-full max-w-md overflow-y-auto rounded-3xl border border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-3xl">
            <div className="border-b border-foreground/5 px-6 py-6 pb-2">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10 text-blue-400">
                  <PlaySquare className="h-5 w-5" />
                </div>
                <div>
                  <div className="mb-0.5 flex items-center gap-2">
                    <h3 id="media-line-dialog-title" className="text-xl font-bold tracking-tight text-foreground">{t('ov_choose_viewing_line')}</h3>
                    <button
                      type="button"
                      onClick={handleRefreshLines}
                      title={t('ov_refresh_lines')}
                      aria-label={t('ov_refresh_lines')}
                      className="mt-0.5 flex h-6 w-6 items-center justify-center rounded-md bg-foreground/5 text-foreground/40 transition-colors hover:bg-foreground/10 hover:text-foreground"
                    >
                      <RefreshCcw className={clsx('h-3.5 w-3.5', refreshingLines && 'animate-spin')} />
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">{t('ov_import_emby_server')}</p>
                </div>
              </div>
            </div>

            <div className="space-y-4 px-6 py-6">
              <div className="mb-4 rounded-xl border border-blue-500/20 bg-blue-500/10 p-3">
                <div className="flex items-start gap-2">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-400" />
                  <div>
                    <p className="text-xs font-semibold text-foreground">{t('ov_before_import')}</p>
                    <p className="mt-0.5 text-xs leading-4 text-muted-foreground">{t('ov_https_port_hint')}</p>
                  </div>
                </div>
                <a
                  href={docsHref}
                  {...externalLinkProps(docsHref)}
                  className="mt-2 flex w-full items-center justify-between rounded-lg border border-blue-500/20 bg-blue-500/8 px-2.5 py-1.5 text-xs font-medium text-blue-400 transition-colors hover:border-blue-500/35 hover:bg-blue-500/12"
                >
                  <span>{t('ov_view_emby_docs')}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              <div className="space-y-3" role="radiogroup" aria-label={t('ov_playback_lines')}>
                {lineOptions.filter((line) => line.enabled !== false && Boolean(line.id)).map((line) => {
                  const active = selectedLine === line.id;
                  return (
                    <div
                      key={line.id}
                      onClick={() => setSelectedLine(line.id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          setSelectedLine(line.id);
                        }
                      }}
                      role="radio"
                      aria-checked={active}
                      tabIndex={0}
                      className={clsx(
                        'flex cursor-pointer items-center justify-between rounded-xl border p-3 transition-all',
                        active
                          ? 'border-blue-500 bg-blue-500/10 ring-1 ring-blue-500/30'
                          : 'border-foreground/10 bg-foreground/5 hover:bg-foreground/10 hover:border-foreground/20'
                      )}
                    >
                      <div className="min-w-0 pr-2">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-foreground/90">{line.name}</span>
                          <span className="shrink-0 rounded border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                            {t('ov_ready')}
                          </span>
                        </div>
                        <div className="mt-1.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                          <span className="truncate text-[11px] text-foreground/60">{line.description}</span>
                        </div>
                      </div>
                      <ShieldCheck className={clsx(
                        'ml-2 h-5 w-5 shrink-0 transition-colors',
                        active ? 'text-blue-400' : 'text-foreground/20'
                      )} aria-label={t('ov_ready')} />
                    </div>
                  );
                })}
                {availableLineCount === 0 && (
                  <div className="rounded-2xl border border-foreground/8 bg-foreground/5 p-6 text-center">
                    <p className="text-sm font-semibold text-foreground/80">{t('ov_no_media_line_assigned')}</p>
                    <p className="mt-2 text-xs leading-6 text-muted-foreground">
                      {hasActivePlan
                        ? t('ov_admin_configure_lines')
                        : t('ov_subscribe_for_lines')}
                    </p>
                    <Link
                      href={hasActivePlan ? '/docs' : '/user/subscription/plans'}
                      className="mt-4 inline-flex rounded-full bg-orange-400 px-5 py-2.5 text-sm font-semibold text-black transition hover:brightness-110"
                    >
                      {hasActivePlan ? t('ov_view_tutorial') : t('ov_choose_plan')}
                    </Link>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-3">
                <button
                  onClick={closeLineModal}
                  className="rounded-xl bg-foreground/5 px-4 py-3 text-foreground/70 transition hover:bg-foreground/10 hover:text-foreground"
                >
                  {t('ov_close')}
                </button>
              </div>
            </div>
          </div>
        </div>
        </UserDialogPortal>
      )}
    </div>
  );
}
