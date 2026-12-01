'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import {
  Banknote,
  Copy,
  DollarSign,
  Gift,
  Loader2,
  RefreshCcw,
  Users,
  Wallet,
} from 'lucide-react';
import clsx from 'clsx';
import { copyText } from '@/lib/client-copy';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';
import UserDialogPortal from '@/components/user-center/UserDialogPortal';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { useInviteCopy } from '@/context/useInviteCopy';
import { inviteDictionary, type InviteDictionary } from '@/locales/invite';
import { useLanguage } from '@/context/LanguageContext';
import { localeDateTag } from '@/lib/locale-date';
import { extractApiMessage } from '@/lib/localized-api-error';
import { safeHref } from '@/lib/safe-link';

/** Payload of `GET /api/user/invites`, which serves this page only. */
type InviteData = {
  inviteCode?: string;
  inviteLinkPath?: string;
  settings?: {
    siteUrl?: string;
    commissionRate?: number;
  };
  stats?: {
    totalMembers: number;
    activeMembers: number;
  };
  members?: Array<{ id: number; username: string; createdAt: string; status: string }>;
};

type CommissionRow = {
  id: number;
  orderId: number;
  invitee: string;
  amount: number;
  rate: number;
  orderAmount: number;
  target: string;
  status: string;
  createdAt: string;
};

type WithdrawRow = {
  id: number;
  amount: number;
  method: string;
  account: string;
  status: string;
  note?: string | null;
  createdAt: string;
  handledAt?: string | null;
};

type WithdrawConfig = {
  enabled: boolean;
  threshold: number;
  /** `GET /api/user/withdraw` 已按「货币设置」拼好符号，前端直接渲染。 */
  thresholdLabel?: string;
  methods: string[];
  commissionBalance: number;
};

/** 门槛金额展示。服务端给了 label 就用它，否则本地按钱包符号拼。 */
function thresholdText(config: WithdrawConfig | null, symbol: string): string {
  if (!config) return '';
  return config.thresholdLabel || `${symbol}${Number(config.threshold || 0).toFixed(2)}`;
}

const WITHDRAW_STATUS: Record<
  string,
  { label: keyof InviteDictionary; className: string }
> = {
  pending: { label: 'iv_status_pending', className: 'border-amber-300/25 text-amber-200' },
  approved: { label: 'iv_status_approved', className: 'border-emerald-300/25 text-emerald-200' },
  rejected: { label: 'iv_status_rejected', className: 'border-red-300/25 text-red-200' },
};

function formatDateTime(value: string | null | undefined, localeTag: string) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString(localeTag, { hour12: false });
}

/** Never leak the server's Chinese error into a non-Chinese UI. */
function translateInviteError(
  error: unknown,
  t: InviteDictionary,
  fallback: string,
) {
  const message = extractApiMessage(error);
  if (!message) return fallback;

  if (message.includes('提现功能已关闭')) return t.iv_error_withdraw_disabled;
  if (message.includes('请输入有效提现金额')) return t.iv_error_amount_invalid;
  if (message.includes('暂不支持该提现方式')) return t.iv_error_method_unsupported;
  if (message.includes('提现金额不能低于')) return t.iv_error_below_threshold;
  if (message.includes('可提现佣金不足')) return t.iv_error_insufficient_balance;
  return t === inviteDictionary.zh ? message : fallback;
}

export default function UserInvitePage() {
  const t = useInviteCopy();
  const { locale } = useLanguage();
  const dateTag = localeDateTag(locale);
  const [data, setData] = useState<InviteData | null>(null);
  // 佣金从订单本金派生（lib/payment/commission.ts），与钱包同一单位。
  const symbol = useWalletSymbol();
  const [commissionRows, setCommissionRows] = useState<CommissionRow[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawRow[]>([]);
  const [commissionBalance, setCommissionBalance] = useState(0);
  const [settledAmount, setSettledAmount] = useState(0);
  const [withdrawConfig, setWithdrawConfig] = useState<WithdrawConfig | null>(null);
  const [activeTab, setActiveTab] = useState<'invited' | 'rewards' | 'withdrawals'>('invited');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('');
  const [account, setAccount] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const withdrawDialogRef = useDialogAccessibility(dialogOpen, () => setDialogOpen(false));

  const loadInvite = useCallback(async () => {
    const res = await axios.get<InviteData>('/api/user/invites');
    setData(res.data || null);
  }, []);

  const loadCommissions = useCallback(async () => {
    const res = await axios.get('/api/user/commissions', { params: { page: 1, pageSize: 20 } });
    setCommissionRows(res.data?.list || []);
    setWithdrawals(res.data?.withdrawals || []);
    setCommissionBalance(Number(res.data?.commissionBalance || 0));
    setSettledAmount(Number(res.data?.stats?.settledAmount || 0));
  }, []);

  const loadWithdrawConfig = useCallback(async () => {
    const res = await axios.get('/api/user/withdraw');
    setWithdrawConfig(res.data || null);
    return res.data as WithdrawConfig | null;
  }, []);

  /**
   * The three panels are independent, so a failure in one must not blank the
   * others. `Promise.all` used to do exactly that: a 500 from the rebate ledger
   * also wiped the invite stats, the invite link and the withdrawable balance,
   * and the only trace was a console error.
   */
  const loadAll = useCallback(async () => {
    const [invite, commissions, withdraw] = await Promise.allSettled([
      loadInvite(),
      loadCommissions(),
      loadWithdrawConfig(),
    ]);
    for (const result of [invite, commissions, withdraw]) {
      if (result.status === 'rejected') console.error('Failed to fetch invite data', result.reason);
    }
    const failed = [invite, commissions, withdraw].filter((r) => r.status === 'rejected').length;
    if (invite.status === 'rejected') setMessage(t.iv_error_invite_load);
    else if (failed) setMessage(t.iv_error_partial_load);
    return failed === 0;
  }, [loadInvite, loadCommissions, loadWithdrawConfig, t]);

  useEffect(() => {
    loadAll().finally(() => setLoading(false));
  }, [loadAll]);

  const inviteLink = useMemo(() => {
    if (!data?.inviteLinkPath) return '';
    const configuredSiteUrl = safeHref(data.settings?.siteUrl);
    if (configuredSiteUrl && /^https?:\/\//i.test(configuredSiteUrl)) {
      return `${configuredSiteUrl.replace(/\/$/, '')}${data.inviteLinkPath}`;
    }
    return `${window.location.origin}${data.inviteLinkPath}`;
  }, [data?.inviteLinkPath, data?.settings?.siteUrl]);

  async function copyInviteLink() {
    if (!inviteLink) return;
    const copied = await copyText(inviteLink);
    setMessage(copied ? t.iv_link_copied : t.iv_link_copy_failed);
  }

  async function refresh() {
    setMessage('');
    setLoading(true);
    await loadAll().finally(() => setLoading(false));
  }

  async function openWithdrawDialog() {
    setDialogError('');
    setDialogOpen(true);
    setAmount('');
    setAccount('');
    try {
      const config = await loadWithdrawConfig();
      setMethod(config?.methods?.[0] || '');
      if (config && !config.enabled) {
        setDialogError(t.iv_withdraw_disabled_dialog);
      } else if (config && config.threshold > 0) {
        setDialogError(t.iv_min_withdraw_error.replace('{amount}', thresholdText(config, symbol)));
      }
    } catch {
      setDialogError(t.iv_withdraw_config_load_failed);
    }
  }

  async function submitWithdraw() {
    if (submitting) return;
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      setDialogError(t.iv_amount_invalid);
      return;
    }
    if (!account.trim()) {
      setDialogError(t.iv_account_required);
      return;
    }
    const threshold = Number(withdrawConfig?.threshold || 0);
    if (threshold > 0 && value < threshold) {
      setDialogError(t.iv_min_withdraw_error.replace('{amount}', thresholdText(withdrawConfig, symbol)));
      return;
    }
    setSubmitting(true);
    setDialogError('');
    try {
      const res = await axios.post('/api/user/withdraw', {
        amount: value,
        method,
        account: account.trim(),
      });
      setMessage(
        (t === inviteDictionary.zh && res.data?.message) || t.iv_withdraw_submitted,
      );
      setDialogOpen(false);
      setActiveTab('withdrawals');
      // Reload best-effort: a ledger hiccup must not look like a failed payout,
      // since the request itself already succeeded and the dialog is closed.
      const reloaded = await Promise.allSettled([loadCommissions(), loadWithdrawConfig()]);
      if (reloaded.some((r) => r.status === 'rejected')) setMessage(t.iv_withdraw_reload_failed);
    } catch (error: unknown) {
      // 用类型守卫而不是 `any`：请求被中断/超时时没有 response，直接读属性会炸。
      setDialogError(translateInviteError(error, t, t.iv_withdraw_submit_failed));
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t.iv_loading}
        </span>
      </div>
    );
  }

  const commissionRate = data?.settings?.commissionRate || 0;
  const withdrawDisabled = !withdrawConfig?.enabled || commissionBalance <= 0;

  return (
    <div className="flex min-h-[50vh] flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">{t.iv_title}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t.iv_desc}
          </p>
        </div>
        <button
          onClick={refresh}
          aria-label={t.iv_refresh_aria}
          className="rounded-full border border-foreground/10 bg-foreground/5 p-2 text-foreground/60 transition hover:bg-foreground/10 hover:text-foreground"
        >
          <RefreshCcw className="h-4 w-4" />
        </button>
      </div>

      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
          <p className="text-sm text-muted-foreground">{t.iv_invited}</p>
          <p className="mt-3 text-3xl font-bold text-foreground">{data?.stats?.totalMembers || 0}</p>
        </div>
        <div className="rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
          <p className="text-sm text-muted-foreground">{t.iv_total_reward}</p>
          <p className="mt-3 text-3xl font-bold text-foreground">{symbol}{settledAmount.toFixed(2)}</p>
        </div>
        <div className="rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
          <p className="text-sm text-muted-foreground">{t.iv_withdrawable}</p>
          <p className="mt-3 text-3xl font-bold text-emerald-300">{symbol}{commissionBalance.toFixed(2)}</p>
        </div>
        <div className="rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
          <p className="text-sm text-muted-foreground">{t.iv_rate}</p>
          <p className="mt-3 text-3xl font-bold text-foreground">{commissionRate}%</p>
        </div>
      </div>

      {message && (
        <div className="rounded-3xl border border-emerald-400/20 bg-emerald-400/10 px-5 py-4 text-sm text-emerald-200">
          {message}
        </div>
      )}

      <div className="flex flex-col gap-4 rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm md:flex-row md:items-center md:justify-between">
        <p className="text-sm text-foreground/55">
          {t.iv_rule_prefix}
          <span className="mx-1 font-semibold text-orange-300">{commissionRate}%</span>
          {t.iv_rule_suffix}
        </p>
        <button
          onClick={openWithdrawDialog}
          disabled={withdrawDisabled}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full bg-orange-400 px-5 py-2.5 text-sm font-semibold text-black transition hover:brightness-110 disabled:cursor-not-allowed disabled:bg-foreground/10 disabled:text-muted-foreground disabled:hover:brightness-100"
        >
          <Wallet className="h-4 w-4" />
          {t.iv_withdraw_action}
        </button>
      </div>

      <div className="rounded-[28px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-sm text-muted-foreground">{t.iv_link_title}</p>
            <p className="mt-2 break-all text-sm text-foreground/85">{inviteLink || t.iv_no_invite_code}</p>
          </div>
          <button
            onClick={copyInviteLink}
            className="inline-flex items-center justify-center gap-2 rounded-full border border-foreground/12 bg-foreground/5 px-5 py-2.5 text-sm font-semibold text-foreground/85 transition hover:bg-foreground/10 hover:text-foreground"
          >
            <Copy className="h-4 w-4" />
            {t.iv_copy_link}
          </button>
        </div>
      </div>

      <div className="flex w-full flex-wrap gap-1 rounded-2xl border border-foreground/8 bg-foreground/5 p-1">
        {(
          [
            { id: 'invited', label: t.iv_tab_invited, icon: Users },
            { id: 'rewards', label: t.iv_tab_rewards, icon: DollarSign },
            { id: 'withdrawals', label: t.iv_tab_withdrawals, icon: Banknote },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              aria-pressed={activeTab === item.id}
              className={clsx(
                'flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-medium transition',
                activeTab === item.id ? 'bg-foreground/10 text-foreground' : 'text-muted-foreground hover:text-foreground/80',
              )}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="rounded-[28px] border border-foreground/8 bg-foreground/5 p-8 backdrop-blur-sm">
        {activeTab === 'invited' && (
          data?.members?.length ? (
            <div className="space-y-3 text-left">
              {data.members.map((member) => (
                <div key={member.id} className="flex items-center justify-between rounded-2xl border border-foreground/8 bg-black/20 p-4">
                  <div>
                    <p className="font-semibold text-foreground">{member.username}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{new Date(member.createdAt).toLocaleDateString(dateTag)}</p>
                  </div>
                  <span className="rounded-full border border-foreground/10 px-3 py-1 text-xs text-muted-foreground">
                    {member.status === 'active' ? t.iv_status_active : t.iv_status_inactive}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-6 text-center">
              <Users className="mx-auto h-14 w-14 text-foreground/20" />
              <p className="mt-4 text-lg font-semibold text-foreground/90">
                {t.iv_empty_invited_title.replace('{count}', '0')}
              </p>
              <p className="mt-2 text-sm text-muted-foreground">{t.iv_empty_invited_desc}</p>
            </div>
          )
        )}

        {activeTab === 'rewards' && (
          commissionRows.length ? (
            <div className="space-y-3 text-left">
              {commissionRows.map((row) => (
                <div key={row.id} className="flex flex-col gap-3 rounded-2xl border border-foreground/8 bg-black/20 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-foreground">{row.invitee}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t.iv_spend} {symbol}{Number(row.orderAmount || 0).toFixed(2)} · {row.rate}% · {formatDateTime(row.createdAt, dateTag)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {row.status === 'reversed' ? (
                      <span className="text-sm text-muted-foreground line-through">{symbol}{Number(row.amount || 0).toFixed(2)}</span>
                    ) : (
                      <span className="font-mono text-sm text-emerald-300">+{symbol}{Number(row.amount || 0).toFixed(2)}</span>
                    )}
                    <span className="rounded-full border border-foreground/10 px-2.5 py-1 text-xs text-muted-foreground">
                      {row.status === 'reversed' ? t.iv_status_reversed : row.target === 'balance' ? t.iv_target_balance : t.iv_target_commission}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-6 text-center">
              <Gift className="mx-auto h-14 w-14 text-foreground/20" />
              <p className="mt-4 text-lg font-semibold text-foreground/90">{t.iv_empty_rewards_title}</p>
              <p className="mt-2 text-sm text-muted-foreground">{t.iv_empty_rewards_desc}</p>
            </div>
          )
        )}

        {activeTab === 'withdrawals' && (
          withdrawals.length ? (
            <div className="space-y-3 text-left">
              {withdrawals.map((row) => {
                const meta = WITHDRAW_STATUS[row.status] || { label: null, className: 'border-foreground/10 text-muted-foreground' };
                return (
                  <div key={row.id} className="flex flex-col gap-3 rounded-2xl border border-foreground/8 bg-black/20 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground">
                        {row.method || t.iv_withdraw_default} · <span className="font-mono">{row.account}</span>
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t.iv_applied} {formatDateTime(row.createdAt, dateTag)}
                        {row.handledAt ? ` · ${t.iv_processed} ${formatDateTime(row.handledAt, dateTag)}` : ''}
                      </p>
                      {row.note && <p className="mt-1 truncate text-xs text-muted-foreground">{row.note}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="font-mono text-sm text-foreground/85">{symbol}{Number(row.amount || 0).toFixed(2)}</span>
                      <span className={clsx('rounded-full border px-2.5 py-1 text-xs', meta.className)}>
                        {meta.label ? t[meta.label] : row.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="py-6 text-center">
              <Banknote className="mx-auto h-14 w-14 text-foreground/20" />
              <p className="mt-4 text-lg font-semibold text-foreground/90">{t.iv_empty_withdrawals}</p>
              <p className="mt-2 text-sm text-muted-foreground">
                {withdrawConfig?.enabled
                  ? t.iv_withdraw_threshold_hint.replace('{amount}', thresholdText(withdrawConfig, symbol))
                  : t.iv_withdraw_disabled_hint}
              </p>
            </div>
          )
        )}
      </div>

      {dialogOpen && (
        <UserDialogPortal>
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm">
          <div
            ref={withdrawDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="withdraw-dialog-title"
            tabIndex={-1}
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-[30px] border border-border/70 bg-popover/95 p-6 shadow-2xl shadow-black/40 backdrop-blur-3xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-orange-300">{t.iv_dialog_eyebrow}</p>
                <h2 id="withdraw-dialog-title" className="mt-2 text-2xl font-semibold text-foreground">{t.iv_dialog_title}</h2>
              </div>
              <button
                onClick={() => setDialogOpen(false)}
                aria-label={t.iv_dialog_close_aria}
                className="rounded-full border border-foreground/10 bg-foreground/5 p-2 text-muted-foreground transition hover:bg-foreground/10 hover:text-foreground"
              >
                ×
              </button>
            </div>

            <div className="mt-5 rounded-2xl border border-foreground/8 bg-foreground/5 p-4">
              <p className="text-sm text-muted-foreground">{t.iv_dialog_balance}</p>
              <p className="mt-1 text-2xl font-bold text-emerald-300">{symbol}{commissionBalance.toFixed(2)}</p>
              {withdrawConfig && withdrawConfig.threshold > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t.iv_dialog_min_amount.replace('{amount}', thresholdText(withdrawConfig, symbol))}
                </p>
              )}
            </div>

            <div className="mt-5 space-y-4">
              <label className="block">
                <span className="text-sm text-foreground/60">{t.iv_dialog_amount}</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="0.00"
                  className="mt-2 h-12 w-full rounded-2xl border border-foreground/10 bg-foreground/5 px-4 text-foreground outline-none transition focus:border-orange-300/40"
                />
              </label>

              <div>
                <span className="text-sm text-foreground/60">{t.iv_dialog_method}</span>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(withdrawConfig?.methods?.length ? withdrawConfig.methods : ['USDT']).map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => setMethod(item)}
                      aria-pressed={method === item}
                      className={clsx(
                        'rounded-full border px-4 py-2 text-sm transition',
                        method === item
                          ? 'border-orange-300/40 bg-foreground/10 text-foreground'
                          : 'border-foreground/10 bg-foreground/5 text-muted-foreground hover:text-foreground/80',
                      )}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block">
                <span className="text-sm text-foreground/60">{t.iv_dialog_account}</span>
                <input
                  value={account}
                  onChange={(event) => setAccount(event.target.value)}
                  placeholder={method === 'USDT' ? t.iv_dialog_account_usdt_placeholder : t.iv_dialog_account_other_placeholder}
                  className="mt-2 h-12 w-full rounded-2xl border border-foreground/10 bg-foreground/5 px-4 text-foreground outline-none transition focus:border-orange-300/40"
                />
              </label>
            </div>

            {dialogError && (
              <p className="mt-4 rounded-2xl border border-amber-300/20 bg-amber-300/10 px-4 py-3 text-sm text-amber-200">
                {dialogError}
              </p>
            )}

            <div className="mt-6 flex gap-3">
              <button
                onClick={() => setDialogOpen(false)}
                disabled={submitting}
                className="flex-1 rounded-full border border-foreground/12 bg-foreground/5 py-3 text-sm font-semibold text-foreground/70 transition hover:bg-foreground/10 hover:text-foreground disabled:opacity-50"
              >
                {t.iv_dialog_cancel}
              </button>
              <button
                onClick={submitWithdraw}
                disabled={submitting || !withdrawConfig?.enabled}
                className="flex-1 rounded-full bg-orange-400 py-3 text-sm font-semibold text-black transition hover:brightness-110 disabled:cursor-not-allowed disabled:bg-foreground/10 disabled:text-muted-foreground"
              >
                {submitting ? t.iv_dialog_submitting : t.iv_dialog_submit}
              </button>
            </div>
          </div>
        </div>
        </UserDialogPortal>
      )}
    </div>
  );
}
