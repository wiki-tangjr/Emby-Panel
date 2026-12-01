'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import clsx from 'clsx';
import { CreditCard, Loader2, ReceiptText, RefreshCcw, Wallet } from 'lucide-react';
import { orderAmountSymbol } from '@/lib/currency';
import { localeDateTag } from '@/lib/locale-date';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { useLanguage } from '@/context/LanguageContext';
import { localizedApiError } from '@/lib/localized-api-error';
import { safeHref } from '@/lib/safe-link';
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

type PaymentMethod = {
  id: number;
  name: string;
  gateway: string;
  feePercent?: number;
  feeFixed?: number;
};

const ORDER_TYPE_LABELS: Record<string, DictionaryTextKey> = {
  recharge: 'fo_type_recharge',
  plan_purchase: 'fo_type_plan_purchase',
  plan_switch: 'fo_type_plan_switch',
  team_settlement: 'fo_type_team_settlement',
  traffic: 'fo_type_traffic',
  activation: 'fo_type_activation',
  redeem_generate: 'fo_type_redeem_generate',
};

const ORDER_STATUS_LABELS: Record<string, DictionaryTextKey> = {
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

export default function UserFundOrdersPage() {
  const { t, locale } = useLanguage();
  /**
   * 流水列表是混币的：`recharge` 行的 `amount` 是网关实收（人民币），
   * 其余类型由钱包扣减而来（跟随后台货币设置）。所以符号必须逐行判，
   * 见 `orderAmountSymbol`。
   */
  const walletSymbol = useWalletSymbol();
  const [orders, setOrders] = useState<Order[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [amount, setAmount] = useState('50');
  const [selectedMethod, setSelectedMethod] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);

  /**
   * Both panels are independent, and neither may masquerade as empty when its
   * endpoint 500s: `.catch(() => ({ data: [] }))` used to render 「暂无资金流水」
   * and 「暂无可用支付方式」 over a plain failure, with no way for the member to
   * tell a broken ledger from a genuinely empty one.
   */
  async function loadData() {
    const failedSources = await settleLoads({
      orders: async () => {
        const res = await axios.get('/api/shop/all-orders?pageSize=50');
        setOrders(Array.isArray(res.data) ? res.data : []);
      },
      methods: async () => {
        const res = await axios.get('/api/shop/payment-methods');
        const availableMethods = Array.isArray(res.data) ? res.data : [];
        setMethods(availableMethods);
        setSelectedMethod((current) => current || availableMethods[0]?.id || null);
      },
    });
    setFailed(failedSources);
    return failedSources;
  }

  async function retryFailed() {
    setRetrying(true);
    try {
      const stillFailing = await loadData();
      if (stillFailing.length === 0) setMessage({ type: 'success', text: t('fo_reload_success') });
    } finally {
      setRetrying(false);
    }
  }

  useEffect(() => {
    loadData().finally(() => setLoading(false));
  }, []);

  async function createRechargeOrder() {
    setSubmitting(true);
    setMessage(null);
    try {
      const value = Number(amount);
      if (!value || value <= 0) {
        setMessage({ type: 'error', text: t('fo_invalid_amount') });
        return;
      }
      if (!selectedMethod) {
        setMessage({ type: 'error', text: t('fo_no_payment_method') });
        return;
      }

      const res = await axios.post('/api/recharge', {
        amount: value,
        paymentMethodId: selectedMethod,
      });
      const payUrl = res.data.payUrl || res.data.url;
      setMessage({
        type: 'success',
        text: t('fo_order_created').replace('{id}', String(res.data.id)),
      });
      await loadData();
      const safePayUrl = safeHref(payUrl);
      if (safePayUrl) {
        window.location.href = safePayUrl;
      }
    } catch (error: unknown) {
      setMessage({
        type: 'error',
        text: localizedApiError(error, locale, t('fo_order_failed')),
      });
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-orange-300/60" />
      </div>
    );
  }

  return (
    <div className="flex min-h-[50vh] flex-col gap-8 pb-10">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs uppercase tracking-[0.22em] text-orange-300">{t('fo_eyebrow')}</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-foreground">{t('fo_title')}</h1>
          <p className="mt-2 text-sm leading-7 text-muted-foreground">
            {t('fo_desc')}
          </p>
        </div>
        <button
          onClick={() => loadData()}
          className="inline-flex w-fit items-center gap-2 rounded-full border border-foreground/10 bg-foreground/5 px-4 py-2.5 text-sm text-foreground/70 transition hover:bg-foreground/10 hover:text-foreground"
        >
          <RefreshCcw className="h-4 w-4" />
          {t('fo_refresh')}
        </button>
      </div>

      {failed.length > 0 && (
        <LoadFailureNotice
          labels={failed.map((source) => (
            source === 'orders' ? t('fo_source_orders') : source === 'methods' ? t('fo_source_methods') : source
          ))}
          onRetry={retryFailed}
          busy={retrying}
        />
      )}

      {message && (
        <div
          className={clsx(
            'rounded-3xl border px-5 py-4 text-sm',
            message.type === 'success'
              ? 'border-emerald-400/20 bg-emerald-400/10 text-emerald-200'
              : 'border-rose-400/20 bg-rose-400/10 text-rose-200'
          )}
        >
          {message.text}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[0.9fr_1.1fr]">
        <div className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-orange-400/12 text-orange-300">
              <Wallet className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-foreground">{t('fo_create_title')}</h2>
              <p className="text-xs text-muted-foreground">{t('fo_create_desc')}</p>
            </div>
          </div>

          <div className="mt-6 space-y-4">
            <label className="block">
              <span className="text-sm font-medium text-foreground/70">{t('fo_amount')}</span>
              <div className="mt-2 flex overflow-hidden rounded-2xl border border-foreground/10 bg-foreground/5">
                {/* 刻意不跟随后台货币设置：这里提交的是 `/api/recharge` 的 legacy
                    `amount` 字段，服务端按人民币收单（易支付网关实收恒为 CNY）。 */}
                <span className="flex items-center border-r border-foreground/10 px-4 text-muted-foreground">¥</span>
                <input
                  type="number"
                  min="1"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  className="h-12 min-w-0 flex-1 bg-transparent px-4 text-foreground outline-none"
                />
              </div>
            </label>

            <div>
              <p className="mb-2 text-sm font-medium text-foreground/70">{t('fo_payment_method')}</p>
              <div className="grid gap-2">
                {methods.map((method) => (
                  <button
                    key={method.id}
                    type="button"
                    onClick={() => setSelectedMethod(method.id)}
                    className={clsx(
                      'flex items-center justify-between rounded-2xl border px-4 py-3 text-left transition',
                      selectedMethod === method.id
                        ? 'border-orange-400/35 bg-orange-400/10 text-foreground'
                        : 'border-foreground/10 bg-foreground/5 text-foreground/60 hover:bg-foreground/8 hover:text-foreground'
                    )}
                  >
                    <span className="font-medium">{method.name}</span>
                    <span className="text-xs uppercase text-muted-foreground">{method.gateway}</span>
                  </button>
                ))}
                {failed.includes('methods') ? (
                  <PanelLoadFailure onRetry={retryFailed} busy={retrying} compact />
                ) : methods.length === 0 ? (
                  <div className="rounded-2xl border border-foreground/10 bg-foreground/5 px-4 py-4 text-sm text-muted-foreground">
                    {t('fo_no_methods')}
                  </div>
                ) : null}
              </div>
            </div>

            <button
              type="button"
              onClick={createRechargeOrder}
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-orange-400 px-5 py-3 text-sm font-semibold text-black transition hover:brightness-110 disabled:opacity-60"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
              {t('fo_create_order')}
            </button>
          </div>
        </div>

        <div className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
          <div className="mb-5 flex items-center gap-3">
            <ReceiptText className="h-5 w-5 text-orange-300" />
            <h2 className="text-xl font-semibold text-foreground">{t('fo_recent_orders')}</h2>
          </div>

          <div className="space-y-3">
            {orders.map((order) => (
              <div
                key={order.id}
                className="flex flex-col gap-3 rounded-2xl border border-foreground/8 bg-black/20 p-4 md:flex-row md:items-center md:justify-between"
              >
                <div>
                  <p className="font-medium text-foreground">
                    #{order.id} · {ORDER_TYPE_LABELS[order.type] ? t(ORDER_TYPE_LABELS[order.type]) : order.type}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {new Date(order.createdAt).toLocaleString(localeDateTag(locale))}
                  </p>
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
                <div className="text-left md:text-right">
                  <p className="font-mono text-lg font-semibold text-foreground">{orderAmountSymbol(order, walletSymbol)}{Number(order.amount || 0).toFixed(2)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {ORDER_STATUS_LABELS[order.status]
                      ? t(ORDER_STATUS_LABELS[order.status])
                      : order.status}
                  </p>
                </div>
              </div>
            ))}
            {failed.includes('orders') ? (
              <PanelLoadFailure onRetry={retryFailed} busy={retrying} />
            ) : orders.length === 0 ? (
              <div className="rounded-2xl border border-foreground/8 bg-black/20 p-8 text-center text-sm text-muted-foreground">
                {t('fo_empty')}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
