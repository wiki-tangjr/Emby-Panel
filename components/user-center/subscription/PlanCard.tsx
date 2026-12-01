'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Check, ChevronRight, Loader2, RefreshCcw, Tag, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { localizedApiError } from '@/lib/localized-api-error';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { useLanguage } from '@/context/LanguageContext';
import {
  UpDialogDescription,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from '../upstream/UpDialogShell';
import { UpButton } from '../upstream/UpUi';
import { useUpMutation } from '../upstream/useUpQuery';
import { RechargeButton } from './RechargeButton';
import { UpSlider } from './UpSlider';
import {
  CHIP_PATHS,
  PLAN_FEATURES,
  SWITCH_BADGES,
  estimateWatchable,
  planPriceLabel,
  planTheme,
  planTrafficLabel,
  type SwitchBadgeKey,
} from './themes';
import type { SettlementData, UpPlan } from './types';
import type { WalletUser } from './useWallet';
import { useSubscriptionCopy } from '@/context/useSubscriptionCopy';

type CheckoutMode = 'renew' | 'switch';
type CheckoutStep = 'configure' | 'preview';

type CheckoutRequest = { plan_id: number; months: number; coupon_code?: string; commit?: boolean };

interface PlanCardProps {
  plan: UpPlan;
  index: number;
  isRecommended: boolean;
  balance: number;
  isCurrentActive: boolean;
  /** True when the wallet holds any live subscription, which decides preview routing. */
  hasActivePlan: boolean;
  user: WalletUser | undefined;
  onSubscribeSuccess: () => void;
}

/** Upstream's `ur()`: the settlement-type pill in the preview step. */
function SwitchBadge({ type }: { type?: SettlementData['switch_type'] }) {
  const t = useSubscriptionCopy();
  const badge = SWITCH_BADGES[(type ?? 'new') as SwitchBadgeKey] ?? SWITCH_BADGES.new;
  const Icon = badge.icon;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold border',
        badge.color,
        badge.bg,
        badge.border,
      )}
    >
      <Icon className="h-3 w-3" />
      {t[badge.labelKey]}
    </span>
  );
}

/**
 * Upstream's `fr()`: one plan card plus the two-step 结算 dialog that lives inside
 * it. Preview and commit hit different local routes than upstream's single
 * `settlement-preview` + `subscribe` pair — a renew (or a first purchase) goes to
 * `/api/shop/purchase`, while changing plan mid-cycle goes to `/api/shop/switch` so
 * the unused portion of the old plan is credited back.
 */
export function PlanCard({
  plan,
  index,
  isRecommended,
  balance,
  isCurrentActive,
  hasActivePlan,
  user,
  onSubscribeSuccess,
}: PlanCardProps) {
  // 套餐价与钱包余额都是钱包单位，符号由后台「货币设置」决定（默认 `$`）。
  const t = useSubscriptionCopy();
  const { locale } = useLanguage();
  const walletSymbol = useWalletSymbol();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<CheckoutMode>('switch');
  const [step, setStep] = useState<CheckoutStep>('configure');
  const [months, setMonths] = useState(1);
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<SettlementData | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const theme = planTheme(plan.name);
  const Icon = theme.icon;
  const yearlySavings = plan.monthly_price * 12 - plan.yearly_price;
  const isFamily = plan.plan_type === 'family';
  const isTeam = plan.plan_type === 'team';
  const showCouponField = !isTeam;
  const trafficLimit = isFamily ? (plan.team_traffic_limit ?? plan.traffic_limit) : plan.traffic_limit;
  const watchable = estimateWatchable(trafficLimit);

  /** `/api/shop/switch` is preview-by-default; purchase commits unless told not to. */
  const usesSwitch = mode === 'switch' && hasActivePlan && !isCurrentActive;

  const preview = useUpMutation<CheckoutRequest, SettlementData>({
    url: () => (usesSwitch ? '/api/shop/switch' : '/api/shop/purchase'),
    body: (input) => (usesSwitch ? input : { ...input, commit: false }),
  });

  const commitMutation = useUpMutation<CheckoutRequest, SettlementData>({
    url: () => (usesSwitch ? '/api/shop/switch' : '/api/shop/purchase'),
    body: (input) => (usesSwitch ? { ...input, commit: true } : { ...input, commit: true }),
  });

  function openCheckout(renew: boolean) {
    setOpen(true);
    setMode(renew ? 'renew' : 'switch');
    setStep('configure');
    setMonths(1);
    setCouponInput('');
    setAppliedCoupon(null);
    setPreviewData(null);
    setPreviewError(null);
  }

  function buildRequest(): CheckoutRequest {
    const request: CheckoutRequest = { plan_id: plan.id, months };
    if (appliedCoupon) request.coupon_code = appliedCoupon;
    return request;
  }

  async function runPreview() {
    setPreviewError(null);
    setPreviewData(null);
    setStep('preview');
    try {
      const response = await preview.mutateAsync(buildRequest());
      if (response.ok && response.data) setPreviewData(response.data);
      else setPreviewError(response.ok ? t.sub_preview_failed : localizedApiError(response.msg, locale, t.sub_preview_failed));
    } catch (error) {
      setPreviewError(localizedApiError(error, locale, t.sub_network_failed));
    }
  }

  function backToConfigure() {
    setStep('configure');
    setPreviewData(null);
    setPreviewError(null);
  }

  function applyCoupon() {
    const code = couponInput.trim();
    if (!code) return;
    setAppliedCoupon(code);
    setCouponInput('');
  }

  function clearCoupon() {
    setAppliedCoupon(null);
    setCouponInput('');
  }

  async function confirm() {
    try {
      const response = await commitMutation.mutateAsync(buildRequest());
      if (response.ok) {
        toast.success(mode === 'renew' ? t.sub_renew_success : t.sub_subscribe_success);
        setOpen(false);
        onSubscribeSuccess();
      } else {
        toast.error(localizedApiError(response.msg, locale, t.sub_op_failed));
      }
    } catch (error) {
      toast.error(localizedApiError(error, locale, t.sub_network_later));
    }
  }

  const payable = previewData?.payable_amount ?? 0;
  const affordable = (previewData?.refundable_amount ?? 0) > 0 || balance >= payable;
  const committing = commitMutation.isPending;
  const previewing = preview.isPending;
  const busy = committing || previewing;

  return (
    <>
      <div
        id={`plan-card-${plan.id}`}
        className={cn(
          'pg-slab animate-in fade-in slide-in-from-bottom-4 fill-mode-both relative flex flex-col overflow-hidden rounded-2xl p-5 transition-all duration-300 hover:-translate-y-1 sm:p-6',
          isRecommended
            ? `${theme.accentBorder} ${theme.accentGlow}`
            : `border-foreground/10 hover:border-foreground/20 ${theme.accentGlow}`,
        )}
        style={{ animationDelay: `${index * 80}ms` }}
      >
        {isRecommended && (
          <div className="absolute right-4 top-4 rounded-full bg-primary px-2.5 py-0.5 text-[11px] font-semibold text-primary-foreground">
            {t.sub_recommended}
          </div>
        )}

        <div
          className={cn(
            'flex h-10 w-10 items-center justify-center rounded-xl border border-primary/25 bg-primary/[0.08] text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:bg-primary/[0.14] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]',
            theme.chipClass,
          )}
        >
          <Icon className={cn('h-5 w-5', theme.iconClass)} />
        </div>

        <p className={cn('mt-4 text-xs font-semibold uppercase tracking-widest', theme.accentText)}>{plan.name}</p>

        <div className="mt-2 flex items-end gap-1">
          <span className="font-display text-3xl font-bold text-foreground sm:text-4xl">
            {walletSymbol}{planPriceLabel(plan.monthly_price)}
          </span>
          <span className="mb-1.5 text-sm text-muted-foreground">{t.sub_per_month}</span>
        </div>

        {plan.yearly_price > 0 && yearlySavings > 0 ? (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/8 px-3 py-2.5">
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              {t.sub_year_price.replace('{price}', `${walletSymbol}${planPriceLabel(plan.yearly_price)}`)}
            </p>
            <p className="shrink-0 text-[11px] text-emerald-700 dark:text-emerald-400/80">
              {t.sub_year_savings.replace('{amount}', `${walletSymbol}${yearlySavings.toFixed(0)}`)}
            </p>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium bg-foreground/5',
              theme.accentBorder,
              theme.accentText,
            )}
          >
            <ChipSvg d={CHIP_PATHS.upload} />
            {planTrafficLabel(trafficLimit)} {isFamily ? t.sub_team_shared_month : t.sub_per_month}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/10 px-2.5 py-1 text-xs font-medium bg-foreground/5 text-foreground/70">
            {t.sub_streams.replace(
              '{value}',
              plan.active_video_delivery_limit === 0
                ? t.sub_stream_unlimited
                : t.sub_stream_count.replace('{count}', String(plan.active_video_delivery_limit)),
            )}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/10 px-2.5 py-1 text-xs font-medium bg-foreground/5 text-foreground/70">
            {t.sub_devices.replace('{count}', String(plan.login_device_limit ?? 10))}
          </span>
          {plan.order_type && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium',
                plan.order_type === 'premium'
                  ? 'border-primary/30 bg-primary/10 text-primary'
                  : 'border-primary/20 bg-primary/8 text-primary',
              )}
            >
              <ChipSvg d={CHIP_PATHS.globe} />
              {plan.order_type === 'premium' ? t.sub_route_premium : t.sub_route_intl}
            </span>
          )}
          {isFamily && (plan.member_quota ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/10 px-2.5 py-1 text-xs font-medium bg-foreground/5 text-foreground/70">
              <ChipSvg d={CHIP_PATHS.users} />
              {t.sub_members_included.replace('{count}', String(plan.member_quota))}
            </span>
          )}
        </div>

        {plan.order_type === 'premium' && (
          <p className="mt-2.5 rounded-lg border border-amber-500/20 bg-amber-500/[0.06] px-2.5 py-1.5 text-[11px] leading-5 text-amber-700 dark:text-amber-400">
            {t.sub_premium_warning}
          </p>
        )}

        <p className="mt-2.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <svg
            className="h-3 w-3 shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.8}
            stroke="currentColor"
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d={CHIP_PATHS.monitor} />
          </svg>
          {t.sub_watch_episodes.replace('{count}', String(watchable.episodes))}
          <span className="text-muted-foreground/55">·</span>
          {t.sub_watch_movies.replace('{count}', String(watchable.movies))}
        </p>

        <div className={cn('my-5 h-px bg-gradient-to-r opacity-20', theme.gradient)} />

        <ul className="flex-1 space-y-2.5">
          {PLAN_FEATURES.map((feature) => (
            <li key={feature} className="flex items-start gap-2.5 text-sm">
              <Check className={cn('mt-0.5 h-4 w-4 shrink-0', theme.accentText)} />
              <span className="text-foreground/80">{t[feature]}</span>
            </li>
          ))}
        </ul>

        <div className="mt-6">
          {isCurrentActive ? (
            <UpButton id={`btn-renew-${plan.id}`} className="w-full rounded-full gap-1.5" onClick={() => openCheckout(true)}>
              <RefreshCcw className="h-3.5 w-3.5" />
              {t.sub_renew}
            </UpButton>
          ) : isRecommended ? (
            <UpButton id={`btn-subscribe-${plan.id}`} className="w-full rounded-full" onClick={() => openCheckout(false)}>
              {t.sub_subscribe_now}
            </UpButton>
          ) : (
            <UpButton
              id={`btn-subscribe-${plan.id}`}
              variant="secondary"
              className="w-full rounded-full border border-foreground/12 bg-foreground/8 text-foreground hover:bg-foreground/15"
              onClick={() => openCheckout(false)}
            >
              {t.sub_choose_plan}
            </UpButton>
          )}
        </div>
      </div>

      <UpDialogShell
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        showCloseButton={false}
        className="sm:max-w-[440px] border-border/70 bg-popover/92 backdrop-blur-xl shadow-2xl overflow-hidden p-0"
      >
        <div className={cn('pointer-events-none absolute -top-24 -left-24 h-48 w-48 rounded-full bg-gradient-to-br blur-[80px] opacity-20', theme.gradient)} />

        <UpDialogHeader className="px-6 py-6 pb-2 relative z-10">
          <div className="flex items-center gap-3">
            <div
              className={cn(
                'flex h-10 w-10 items-center justify-center rounded-xl border border-primary/25 bg-primary/[0.08] text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:bg-primary/[0.14] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]',
                theme.chipClass,
              )}
            >
              <Icon className={cn('h-5 w-5', theme.iconClass)} />
            </div>
            <div>
              <UpDialogTitle className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
                {mode === 'renew' ? t.sub_dialog_renew : t.sub_dialog_subscribe} {plan.name}
                {isFamily && (
                  <span className="px-2 py-0.5 rounded-full bg-foreground/10 text-xs font-normal">{t.sub_family_plan}</span>
                )}
              </UpDialogTitle>
              <UpDialogDescription className="text-xs mt-1">
                {t.sub_traffic_limit.replace(
                  '{value}',
                  watchable.episodes >= 1000 ? t.sub_unlimited_traffic : `${trafficLimit} GB`,
                )}
                {isFamily && plan.member_quota
                  ? t.sub_member_quota.replace('{count}', String(plan.member_quota))
                  : ''}
              </UpDialogDescription>
            </div>
          </div>
        </UpDialogHeader>

        {step === 'configure' && (
          <div className="px-6 py-6 space-y-6 relative z-10">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-sm font-medium text-foreground/80">{t.sub_duration}</span>
                <span className="text-2xl font-display font-bold text-foreground">
                  {months}
                  <span className="ml-1 text-base text-muted-foreground">{t.sub_months_suffix}</span>
                </span>
              </div>
              <UpSlider
                value={months}
                min={1}
                max={12}
                step={1}
                onValueChange={setMonths}
                className="py-2"
                ariaLabel={t.sub_duration}
              />
              <div className="mt-2 flex justify-between text-xs text-muted-foreground">
                <span>{t.sub_month_1}</span>
                <span>{t.sub_month_12_discount}</span>
              </div>
            </div>

            <div className="bg-muted/60 rounded-2xl p-4 border border-foreground/5 space-y-2.5">
              <div className="flex justify-between items-center text-sm">
                <span className="text-foreground/60">{t.sub_current_balance}</span>
                <span className="font-mono text-foreground/90 font-medium">{walletSymbol}{balance.toFixed(2)}</span>
              </div>
              <div className="h-px bg-foreground/5" />
              <div className="flex justify-between items-center text-sm">
                <span className="text-foreground/60">
                  {months === 12 ? t.sub_year_total : t.sub_monthly_x.replace('{count}', String(months))}
                </span>
                <span className="font-mono text-foreground/90">
                  {walletSymbol}{months === 12 ? plan.yearly_price.toFixed(2) : (plan.monthly_price * months).toFixed(2)}
                </span>
              </div>
              {appliedCoupon && (
                <div className="flex justify-between items-center text-sm">
                  <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                    <Tag className="h-3 w-3" />
                    {t.sub_coupon_applied}
                  </span>
                  <span className="font-mono text-xs tracking-wider text-amber-700 dark:text-amber-400">
                    {appliedCoupon}
                  </span>
                </div>
              )}
            </div>

            {showCouponField && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">{t.sub_coupon_optional}</p>
                {appliedCoupon ? (
                  <div className="flex items-center justify-between rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <Tag className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400" />
                      <span className="font-mono text-sm font-semibold tracking-wider text-amber-700 dark:text-amber-400">
                        {appliedCoupon}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={clearCoupon}
                      className="cursor-pointer text-amber-700/70 transition-colors hover:text-amber-800 dark:text-amber-400/70 dark:hover:text-amber-300"
                      aria-label={t.sub_remove_coupon}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Tag className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                      <input
                        value={couponInput}
                        onChange={(event) => setCouponInput(event.target.value.toUpperCase())}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') applyCoupon();
                        }}
                        placeholder={t.sub_coupon_placeholder}
                        aria-label={t.sub_coupon}
                        className="h-9 w-full rounded-xl border border-foreground/10 bg-foreground/5 pl-8 pr-3 font-mono text-xs tracking-wider text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/50"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={applyCoupon}
                      disabled={!couponInput.trim()}
                      className="cursor-pointer shrink-0 h-9 px-4 rounded-xl border border-foreground/10 bg-foreground/5 text-xs text-foreground/60 hover:text-foreground hover:border-foreground/20 transition-colors disabled:opacity-40"
                    >
                      {t.sub_apply}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {step === 'preview' && (
          <div className="px-6 py-6 space-y-4 relative z-10">
            <div className="bg-muted/60 rounded-2xl p-4 border border-foreground/5 space-y-3">
              {previewData && (
                <div className="flex items-center justify-between pb-1">
                  <span className="text-xs text-muted-foreground">{mode === 'renew' ? t.sub_operation_type : t.sub_switch_type}</span>
                  {mode === 'renew' ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      <RefreshCcw className="h-3 w-3" />
                      {t.sub_renew_plan}
                    </span>
                  ) : (
                    <SwitchBadge type={previewData.switch_type} />
                  )}
                </div>
              )}

              <div className="flex justify-between items-center text-sm">
                <span className="text-foreground/60">{t.sub_current_balance}</span>
                <span className="font-mono text-foreground/90 font-medium">{walletSymbol}{balance.toFixed(2)}</span>
              </div>

              {previewing ? (
                <div className="space-y-2.5 py-1">
                  {[0, 1, 2, 3].map((slot) => (
                    <div
                      key={slot}
                      className="h-4 animate-pulse rounded-md bg-foreground/8"
                      style={{ width: `${55 + slot * 12}%` }}
                    />
                  ))}
                </div>
              ) : previewError ? (
                <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-400">
                  {previewError}
                </p>
              ) : previewData ? (
                <>
                  <div className="flex justify-between items-center text-sm">
                    <span className="text-foreground/60">{mode === 'renew' ? t.sub_renew_amount : t.sub_new_plan_amount}</span>
                    <span className="font-mono text-foreground/90">{walletSymbol}{previewData.new_total_amount.toFixed(2)}</span>
                  </div>
                  {previewData.payable_amount > 0 && previewData.refund_amount > 0 && (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-foreground/60">{t.sub_old_plan_credited}</span>
                      <span className="font-mono text-emerald-700 dark:text-emerald-400">
                        -{walletSymbol}{previewData.refund_amount.toFixed(2)}
                      </span>
                    </div>
                  )}
                  {appliedCoupon && (
                    <div className="flex justify-between items-center text-sm">
                      <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                        <Tag className="h-3.5 w-3.5" />
                        {t.sub_coupon_label}
                      </span>
                      <span className="font-mono text-xs text-amber-700/80 dark:text-amber-400/80">{appliedCoupon}</span>
                    </div>
                  )}
                  <div className="h-px bg-foreground/5 w-full my-1" />
                  {previewData.payable_amount > 0 ? (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-foreground/60">{t.sub_due_now}</span>
                      <span className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400">
                        {walletSymbol}{previewData.payable_amount.toFixed(2)}
                      </span>
                    </div>
                  ) : previewData.refundable_amount > 0 ? (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-foreground/60">{t.sub_refund_to_balance}</span>
                      <span className="font-mono text-lg font-bold text-primary">
                        +{walletSymbol}{previewData.refundable_amount.toFixed(2)}
                      </span>
                    </div>
                  ) : (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-foreground/60">{t.sub_due_now}</span>
                      <span className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400">{walletSymbol}0.00</span>
                    </div>
                  )}
                  {previewData.payable_amount > 0 && (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-foreground/60">{mode === 'renew' ? t.sub_balance_after_renew : t.sub_balance_after_purchase}</span>
                      <span className={cn('font-mono font-medium', affordable ? 'text-foreground/90' : 'text-rose-600 dark:text-rose-400')}>
                        {affordable
                          ? `${walletSymbol}${(balance - previewData.payable_amount).toFixed(2)}`
                          : t.sub_insufficient_balance}
                      </span>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
        )}

        <div className="px-6 py-4 bg-foreground/5 border-t border-foreground/5 flex gap-3 relative z-10">
          <UpButton
            variant="ghost"
            className="w-1/3 bg-foreground/5 hover:bg-foreground/10 text-foreground/70 hover:text-foreground"
            onClick={() => (step === 'preview' && !busy ? backToConfigure() : setOpen(false))}
            disabled={busy}
          >
            {step === 'preview' ? t.sub_back_edit : t.sub_cancel}
          </UpButton>

          {step === 'configure' ? (
            <UpButton className="w-2/3 gap-2" onClick={runPreview} disabled={committing}>
              {t.sub_preview_checkout}
              <ChevronRight className="h-4 w-4" />
            </UpButton>
          ) : !previewing && previewData && previewData.payable_amount > 0 && !affordable ? (
            <RechargeButton user={user} className="w-2/3 flex">
              <UpButton className="w-full gap-2">
                {t.sub_go_recharge} <ChevronRight className="h-4 w-4" />
              </UpButton>
            </RechargeButton>
          ) : (
            <UpButton
              className="w-2/3 gap-2"
              onClick={confirm}
              disabled={busy || !!previewError || !previewData}
            >
              {committing ? (
                <RefreshCcw className="h-4 w-4 animate-spin" />
              ) : previewing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : mode === 'renew' ? (
                t.sub_confirm_renew
              ) : (previewData?.refundable_amount ?? 0) > 0 ? (
                t.sub_confirm_switch_refund
              ) : (
                t.sub_confirm_pay
              )}
            </UpButton>
          )}
        </div>
      </UpDialogShell>
    </>
  );
}


/** The heroicons upstream inlines for its chips, copied path-for-path. */
function ChipSvg({ d }: { d: string }) {
  return (
    <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d={d} />
    </svg>
  );
}
