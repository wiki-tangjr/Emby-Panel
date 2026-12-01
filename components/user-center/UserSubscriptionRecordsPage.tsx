'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import clsx from 'clsx';
import { ArrowRight, Clock, Loader2, ReceiptText, RefreshCcw, RotateCcw } from 'lucide-react';
import { orderAmountSymbol } from '@/lib/currency';
import { localeDateTag } from '@/lib/locale-date';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { useLanguage } from '@/context/LanguageContext';
import type { DictionaryTextKey } from '@/locales/dictionary';
import { LoadFailureNotice, PanelLoadFailure, settleLoads } from './LoadFailure';

type Order = {
  id: number;
  amount: number;
  type: string;
  status: string;
  details?: string | null;
  createdAt: string;
  upstreamDeliveryTasks?: Array<{
    id: string;
    kind: string;
    status: string;
    compensationStatus?: string;
    completedAt?: string | null;
  }>;
};

type SubscriptionDetails = {
  action?: string;
  switchType?: string;
  planName?: string;
  fromPlanName?: string;
  toPlanName?: string;
  months?: number;
  days?: number;
  traffic?: number;
  listAmount?: number;
  couponDiscount?: number;
  credit?: number;
  refundToBalance?: number;
};

const ACTION_LABELS: Record<string, DictionaryTextKey> = {
  new: 'sr_action_new',
  renew: 'sr_action_renew',
  change: 'sr_action_change',
  switch: 'sr_action_switch',
  auto_renew: 'sr_action_auto_renew',
};

const SWITCH_TYPE_LABELS: Record<string, DictionaryTextKey> = {
  upgrade: 'sr_switch_upgrade',
  downgrade: 'sr_switch_downgrade',
  lateral: 'sr_switch_lateral',
};

const STATUS_LABELS: Record<string, DictionaryTextKey> = {
  pending: 'fo_status_pending',
  success: 'fo_status_success',
  completed: 'fo_status_completed',
  paid: 'fo_status_paid',
  failed: 'fo_status_failed',
};

const DELIVERY_STATUS_LABELS: Record<string, DictionaryTextKey> = {
  pending: 'fo_delivery_pending',
  running: 'fo_delivery_running',
  succeeded: 'fo_delivery_succeeded',
  failed: 'fo_delivery_failed',
  needs_reconcile: 'fo_delivery_needs_reconcile',
};

const DELIVERY_COMPENSATION_LABELS: Record<string, DictionaryTextKey> = {
  eligible: 'fo_delivery_compensation_eligible',
  applied: 'fo_delivery_compensation_applied',
  blocked: 'fo_delivery_compensation_blocked',
};

function parseDetails(value?: string | null): SubscriptionDetails {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export default function UserSubscriptionRecordsPage() {
  const { t, locale } = useLanguage();
  // 订阅记录只有 plan_purchase / plan_switch，金额都由钱包扣减，跟随后台货币设置。
  const walletSymbol = useWalletSymbol();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);

  async function loadRecords() {
    const failedSources = await settleLoads({
      records: async () => {
        const res = await axios.get('/api/shop/orders');
        setOrders(Array.isArray(res.data) ? res.data : []);
      },
    });
    setFailed(failedSources);
    return failedSources;
  }

  async function retryFailed() {
    setRetrying(true);
    try {
      await loadRecords();
    } finally {
      setRetrying(false);
    }
  }

  useEffect(() => {
    loadRecords().finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-orange-300/60" />
      </div>
    );
  }

  return (
    <div className="flex min-h-[50vh] flex-col gap-8 pb-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs uppercase tracking-[0.22em] text-orange-300">{t('sr_eyebrow')}</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-foreground">{t('sr_title')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{t('sr_desc')}</p>
        </div>
        <button
          onClick={retryFailed}
          disabled={retrying}
          className="inline-flex w-fit items-center gap-2 rounded-full border border-foreground/10 bg-foreground/5 px-4 py-2.5 text-sm text-foreground/70 transition hover:bg-foreground/10 hover:text-foreground disabled:opacity-60"
        >
          {retrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCcw className="h-4 w-4" />}
          {t('sr_refresh')}
        </button>
      </div>

      {failed.length > 0 && (
        <LoadFailureNotice
          labels={failed.map((source) => (source === 'records' ? t('sr_title') : source))}
          onRetry={retryFailed}
          busy={retrying}
        />
      )}

      <div className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-4 backdrop-blur-sm md:p-6">
        <div className="space-y-3">
          {orders.map((order) => {
            const details = parseDetails(order.details);
            const isSwitch = order.type === 'plan_switch';
            const title = isSwitch ? t('sr_plan_switch') : t('sr_plan_order');
            const actionKey = ACTION_LABELS[details.action || (isSwitch ? 'switch' : '')];
            const switchTypeKey = SWITCH_TYPE_LABELS[details.switchType || ''];
            const planName = details.toPlanName || details.planName;
            const statusKey = STATUS_LABELS[order.status];

            return (
              <div
                key={order.id}
                className="flex flex-col gap-4 rounded-2xl border border-foreground/8 bg-black/20 p-4 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-400/10 text-orange-300">
                    <ReceiptText className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-foreground">{title}</p>
                      {actionKey && (
                        <span className="rounded-full border border-orange-400/20 bg-orange-400/10 px-2 py-0.5 text-[11px] text-orange-200">
                          {t(actionKey)}
                        </span>
                      )}
                      {isSwitch && switchTypeKey && (
                        <span className="rounded-full border border-foreground/10 bg-foreground/5 px-2 py-0.5 text-[11px] text-foreground/65">
                          {t(switchTypeKey)}
                        </span>
                      )}
                    </div>

                    {isSwitch && (details.fromPlanName || details.toPlanName) ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-foreground/80">
                        <span className="truncate">{details.fromPlanName || '-'}</span>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-orange-300" />
                        <span className="truncate font-medium text-foreground">{details.toPlanName || '-'}</span>
                      </div>
                    ) : planName ? (
                      <p className="mt-1 truncate text-sm text-foreground/80">{planName}</p>
                    ) : null}

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span>#{order.id}</span>
                      <span aria-hidden>·</span>
                      <span>{details.months || '-'} {t('sr_months_suffix')}</span>
                      <span aria-hidden>·</span>
                      <span>{details.days || '-'} {t('sr_days_suffix')}</span>
                      {!isSwitch && <><span aria-hidden>·</span><span>{details.traffic || '-'} GB</span></>}
                    </div>

                    {isSwitch && (Number(details.credit) > 0 || Number(details.refundToBalance) > 0) && (
                      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {Number(details.credit) > 0 && (
                          <span>{t('sr_credit')} {orderAmountSymbol(order, walletSymbol)}{Number(details.credit).toFixed(2)}</span>
                        )}
                        {Number(details.refundToBalance) > 0 && (
                          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300/80">
                            <RotateCcw className="h-3 w-3" />
                            {t('sr_refund_to_balance')} {orderAmountSymbol(order, walletSymbol)}{Number(details.refundToBalance).toFixed(2)}
                          </span>
                        )}
                      </div>
                    )}

                    {order.upstreamDeliveryTasks?.length ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-muted-foreground">{t('fo_delivery_label')}:</span>
                        {order.upstreamDeliveryTasks.map((task) => (
                          <span key={task.id} className="inline-flex flex-wrap items-center gap-1.5">
                            <span
                              data-delivery-status={task.status}
                              className={clsx(
                                'rounded-full border px-2 py-0.5',
                                task.status === 'succeeded'
                                ? 'border-emerald-400/20 bg-emerald-400/10 text-emerald-700 dark:text-emerald-200'
                                : task.status === 'failed' || task.status === 'needs_reconcile'
                                  ? 'border-rose-400/20 bg-rose-400/10 text-rose-700 dark:text-rose-200'
                                  : 'border-amber-400/20 bg-amber-400/10 text-amber-700 dark:text-amber-200',
                              )}
                            >
                              {DELIVERY_STATUS_LABELS[task.status] ? t(DELIVERY_STATUS_LABELS[task.status]) : task.status}
                            </span>
                            {task.compensationStatus && task.compensationStatus !== 'none' && (
                              <span className="rounded-full border border-sky-400/20 bg-sky-400/10 px-2 py-0.5 text-sky-700 dark:text-sky-200">
                                {DELIVERY_COMPENSATION_LABELS[task.compensationStatus]
                                  ? t(DELIVERY_COMPENSATION_LABELS[task.compensationStatus])
                                  : task.compensationStatus}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="shrink-0 text-left lg:text-right">
                  <p className="font-mono text-lg font-semibold text-foreground">
                    {orderAmountSymbol(order, walletSymbol)}{Number(order.amount || 0).toFixed(2)}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground lg:justify-end">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {new Date(order.createdAt).toLocaleString(localeDateTag(locale))}
                    </span>
                    <span
                      className={clsx(
                        'rounded-full border px-2 py-0.5',
                        order.status === 'failed'
                          ? 'border-rose-400/20 bg-rose-400/10 text-rose-200'
                          : 'border-emerald-400/20 bg-emerald-400/10 text-emerald-200',
                      )}
                    >
                      {statusKey ? t(statusKey) : order.status}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}

          {failed.includes('records') ? (
            <PanelLoadFailure onRetry={retryFailed} busy={retrying} />
          ) : orders.length === 0 ? (
            <div className="rounded-2xl border border-foreground/8 bg-black/20 p-10 text-center text-sm text-muted-foreground">
              {t('sr_empty')}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
