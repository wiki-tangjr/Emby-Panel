'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  ChevronLeft,
  Gauge,
  Info,
  LoaderCircle,
  RefreshCcw,
  Sparkles,
  WalletMinimal,
  Zap,
  type LucideIcon,
} from 'lucide-react';

import { cn } from '@/lib/cn';
import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import {
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from '@/components/user-center/upstream/UpDialogShell';
import { UpSlider } from '@/components/user-center/subscription/UpSlider';
import {
  TEAM_DEFAULT_STREAM_LIMIT,
  TEAM_MAX_STREAM_LIMIT,
  TEAM_MAX_TRAFFIC_GB,
  TEAM_MIN_TRAFFIC_GB,
  TEAM_TRAFFIC_STEP_GB,
  isTeamOrderType,
  teamMinTraffic,
  type TeamOrderType,
} from '@/lib/payment/team';
import type { SubscriptionSwitchType } from '@/lib/payment/subscription';
import { useTeamCopy } from '@/context/useTeamCopy';
import type { TeamDictionary } from '@/locales/team';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { translateTeamError } from './team-shared';

/**
 * Upstream `fs` (assets/team-*.js): the two-step 开通 / 升级团队方案 wizard,
 * opened from both 升级或续费 (plan card) and 创建团队套餐 (empty state). Step
 * `config` is upstream's `cs`, step `preview` is `us`; every class string, label
 * and toast text is copied verbatim. Only the transport differs - upstream calls
 * `subscriptions/team/settlement-preview` then `subscriptions/subscribe`, we call
 * our own `POST /api/team/settlement` with `commit` for the second step.
 */

/** Upstream `Wt`: the switch-type badge recipes. */
const SWITCH_BADGES: Record<
  SubscriptionSwitchType,
  { label: (t: TeamDictionary) => string; Icon: LucideIcon; cls: string }
> = {
  new: {
    label: (t) => t.tm_switch_new,
    Icon: Sparkles,
    cls: 'bg-primary/15 text-primary border-primary/25',
  },
  upgrade: {
    label: (t) => t.tm_switch_upgrade,
    Icon: ArrowUp,
    cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/25',
  },
  downgrade: {
    label: (t) => t.tm_switch_downgrade,
    Icon: ArrowDown,
    cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/25',
  },
  lateral: {
    label: (t) => t.tm_switch_lateral,
    Icon: RefreshCcw,
    cls: 'bg-foreground/10 text-foreground/60 border-foreground/15',
  },
};

const DIALOG_CLASS =
  'flex max-h-[calc(100dvh-1rem)] flex-col overflow-hidden border-border/70 bg-popover/92 p-0 shadow-2xl backdrop-blur-xl sm:max-h-[calc(100dvh-2rem)] sm:max-w-lg';
const CARD_CLASS = 'rounded-2xl border border-foreground/8 bg-foreground/[0.03] p-4';
const LABEL_CLASS = 'text-xs font-medium uppercase tracking-wider text-muted-foreground';
const NUMBER_BOX_CLASS =
  'flex items-center gap-2 rounded-lg border border-foreground/10 bg-background/40 px-2.5 py-1.5';

export type TeamWizardInitialValues = {
  orderType?: TeamOrderType | null;
  trafficGB?: number | null;
  teamName?: string | null;
  activeVideoDeliveryLimit?: number | null;
};

/** Upstream's preview payload, the keys `us` reads off `d`. */
export type TeamSettlementPreview = {
  switch_type: SubscriptionSwitchType;
  new_total_amount: number;
  refund_amount: number;
  fee_rate: number;
  net_amount: number;
  payable_amount: number;
  refundable_amount: number;
  member_quota: number;
};

interface TeamPlanWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
  initialValues?: TeamWizardInitialValues;
}

/** Upstream `Fe`: one 费用明细 row, label left / mono amount right. */
function FeeRow({
  label,
  value,
  valueClass,
}: {
  label: string;
  value: string;
  valueClass?: string;
}) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn('font-mono font-medium text-foreground/80', valueClass)}>{value}</span>
    </div>
  );
}

export default function TeamPlanWizard({
  open,
  onOpenChange,
  onSuccess,
  initialValues,
}: TeamPlanWizardProps) {
  const t = useTeamCopy();
  const [step, setStep] = useState<'config' | 'preview'>('config');
  const [orderType, setOrderType] = useState<TeamOrderType>(
    initialValues?.orderType ?? 'global',
  );
  const [trafficGB, setTrafficGB] = useState<number | ''>(() =>
    teamMinTraffic(initialValues?.trafficGB, initialValues?.orderType ?? 'global'),
  );
  const [months, setMonths] = useState(1);
  const [streamLimit, setStreamLimit] = useState<number | ''>(
    initialValues?.activeVideoDeliveryLimit ?? TEAM_DEFAULT_STREAM_LIMIT,
  );
  const [teamName, setTeamName] = useState('');
  const [preview, setPreview] = useState<TeamSettlementPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);

  // Upstream refills from `initialValues` on open and clears the transient bits
  // on close; it keeps `months` out of that reset deliberately.
  useEffect(() => {
    if (open) {
      if (!initialValues) return;
      const type = isTeamOrderType(initialValues.orderType) ? initialValues.orderType : 'global';
      setOrderType(type);
      setTrafficGB(teamMinTraffic(initialValues.trafficGB, type));
      setStreamLimit(initialValues.activeVideoDeliveryLimit ?? TEAM_DEFAULT_STREAM_LIMIT);
      if (initialValues.teamName) setTeamName(initialValues.teamName);
      return;
    }
    setStep('config');
    setMonths(1);
    setTeamName('');
    setPreview(null);
    // Upstream keys this effect on `open` alone: the seed values are read when
    // the dialog opens, not re-applied while it is on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setStep('config');
      setPreview(null);
    }
    onOpenChange(next);
  };

  /** Upstream `C`: validate, then fetch the settlement preview. */
  async function requestPreview() {
    const traffic = Number(trafficGB) || 0;
    const minTraffic = TEAM_MIN_TRAFFIC_GB[orderType];
    if (traffic < minTraffic) {
      toast.error(t.tm_min_traffic_error.replace('{value}', minTraffic.toLocaleString()));
      return;
    }
    const streams = Number(streamLimit);
    if (!Number.isInteger(streams) || streams < 0 || streams > TEAM_MAX_STREAM_LIMIT) {
      toast.error(t.tm_stream_limit_error);
      return;
    }
    setPending(true);
    try {
      const response = await axios.post<{ ok?: boolean; msg?: string; data: TeamSettlementPreview }>(
        '/api/team/settlement',
        { order_type: orderType, team_traffic_gb: traffic, months },
      );
      if (!response.data?.ok || !response.data.data) {
        toast.error(translateTeamError(response.data, t, t.tm_preview_load_failed));
        return;
      }
      setPreview(response.data.data);
      setStep('preview');
    } catch (error) {
      toast.error(translateTeamError(error, t, t.tm_preview_load_failed));
    } finally {
      setPending(false);
    }
  }

  /** Upstream `w`: the paying step. */
  async function confirmOrder() {
    if (!teamName.trim()) {
      toast.error(t.tm_enter_team_name);
      return;
    }
    setConfirming(true);
    try {
      const response = await axios.post<{ ok?: boolean; msg?: string; message?: string }>(
        '/api/team/settlement',
        {
          commit: true,
          order_type: orderType,
          team_traffic_gb: Number(trafficGB) || 0,
          name: teamName.trim(),
          active_video_delivery_limit: Number(streamLimit),
          months,
        },
      );
      if (!response.data?.ok) {
        toast.error(translateTeamError(response.data, t, t.tm_order_failed));
        return;
      }
      toast.success(t.tm_order_success);
      handleOpenChange(false);
      setTeamName('');
      setStep('config');
      onSuccess?.();
    } catch (error) {
      toast.error(translateTeamError(error, t, t.tm_order_failed));
    } finally {
      setConfirming(false);
    }
  }

  return (
    <UpDialogShell open={open} onOpenChange={handleOpenChange} className={DIALOG_CLASS}>
      {step === 'config' ? (
        <ConfigStep
          orderType={orderType}
          onOrderTypeChange={(next) => {
            setOrderType(next);
            setTrafficGB((current) => teamMinTraffic(current === '' ? undefined : current, next));
            setPreview(null);
          }}
          trafficGB={trafficGB}
          onTrafficChange={(next) => {
            setTrafficGB(next);
            setPreview(null);
          }}
          months={months}
          onMonthsChange={(next) => {
            setMonths(next);
            setPreview(null);
          }}
          activeVideoDeliveryLimit={streamLimit}
          onActiveVideoDeliveryLimitChange={(next) => {
            setStreamLimit(next);
            setPreview(null);
          }}
          onPreview={requestPreview}
          isPending={pending}
        />
      ) : preview ? (
        <PreviewStep
          d={preview}
          orderType={orderType}
          trafficGB={Number(trafficGB)}
          months={months}
          activeVideoDeliveryLimit={Number(streamLimit)}
          teamName={teamName}
          onTeamNameChange={setTeamName}
          onBack={() => {
            setStep('config');
            setPreview(null);
          }}
          onConfirm={confirmOrder}
          isPending={confirming}
        />
      ) : null}
    </UpDialogShell>
  );
}

interface ConfigStepProps {
  orderType: TeamOrderType;
  onOrderTypeChange: (next: TeamOrderType) => void;
  trafficGB: number | '';
  onTrafficChange: (next: number | '') => void;
  months: number;
  onMonthsChange: (next: number) => void;
  activeVideoDeliveryLimit: number | '';
  onActiveVideoDeliveryLimitChange: (next: number | '') => void;
  onPreview: () => void;
  isPending: boolean;
}

/** Upstream `cs`: the 方案类型 / 同时播放 / 团队总流量 / 订购时长 step. */
function ConfigStep({
  orderType,
  onOrderTypeChange,
  trafficGB,
  onTrafficChange,
  months,
  onMonthsChange,
  activeVideoDeliveryLimit,
  onActiveVideoDeliveryLimitChange,
  onPreview,
  isPending,
}: ConfigStepProps) {
  const t = useTeamCopy();
  const traffic = Number(trafficGB) || 0;
  const trafficTB = traffic / 1000;
  const minTraffic = TEAM_MIN_TRAFFIC_GB[orderType];
  const typeTileClass =
    orderType === 'premium'
      ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/[0.06] dark:text-amber-300'
      : 'border-primary/20 bg-primary/[0.06] text-primary';

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="p-5 sm:p-6 space-y-5">
        <UpDialogHeader>
          <UpDialogTitle className="flex items-center gap-2 text-lg">
            <Zap className="h-5 w-5 text-amber-700 dark:text-amber-400" />
            {t.tm_open_upgrade_team}
          </UpDialogTitle>
        </UpDialogHeader>

        <div className="space-y-2.5">
          <label className={LABEL_CLASS}>{t.tm_plan_type}</label>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                {
                  value: 'global',
                  title: 'Global',
                  desc: t.tm_regular_route,
                  cls: 'data-[active=true]:border-primary data-[active=true]:bg-primary/12 data-[active=true]:text-primary',
                },
                {
                  value: 'premium',
                  title: 'Premium',
                  desc: t.tm_premium_route,
                  cls: 'data-[active=true]:border-amber-500/60 data-[active=true]:bg-amber-500/12 data-[active=true]:text-amber-700 dark:data-[active=true]:border-amber-500 dark:data-[active=true]:text-amber-300',
                },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                data-active={orderType === option.value}
                onClick={() => onOrderTypeChange(option.value)}
                className={cn(
                  'rounded-xl border border-foreground/8 bg-foreground/[0.03] px-3.5 py-3 text-left transition-colors hover:bg-foreground/[0.06]',
                  'text-foreground/55 data-[active=true]:font-semibold',
                  option.cls,
                )}
              >
                <span className="block text-sm">{option.title}</span>
                <span className="mt-1 block text-xs opacity-70">{option.desc}</span>
              </button>
            ))}
          </div>
        </div>

        <div className={CARD_CLASS}>
          <div className="flex items-center justify-between gap-4">
            <div>
              <label className={LABEL_CLASS}>{t.tm_simultaneous_streams}</label>
              <p className="mt-1 text-xs text-muted-foreground">
                {t.tm_stream_shared_hint}
              </p>
            </div>
            <div className={NUMBER_BOX_CLASS}>
              <input
                type="number"
                value={activeVideoDeliveryLimit}
                min={0}
                max={TEAM_MAX_STREAM_LIMIT}
                aria-label={t.tm_simultaneous_streams}
                onChange={(event) =>
                  onActiveVideoDeliveryLimitChange(
                    event.target.value === '' ? '' : parseInt(event.target.value, 10),
                  )
                }
                className="w-16 bg-transparent text-right text-base font-bold text-foreground outline-none"
              />
              <span className="text-xs text-muted-foreground">{t.tm_streams_suffix}</span>
            </div>
          </div>
        </div>

        <div className={CARD_CLASS}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <label className={LABEL_CLASS}>{t.tm_team_traffic}</label>
              <p className="mt-1 text-sm text-muted-foreground">
                {trafficTB > 0 ? `${trafficTB.toLocaleString()} TB` : t.tm_traffic_not_set}
              </p>
            </div>
            <div className={NUMBER_BOX_CLASS}>
              <input
                type="number"
                value={trafficGB}
                min={minTraffic}
                max={TEAM_MAX_TRAFFIC_GB}
                step={TEAM_TRAFFIC_STEP_GB}
                aria-label={t.tm_team_traffic}
                onChange={(event) =>
                  onTrafficChange(event.target.value === '' ? '' : parseInt(event.target.value, 10))
                }
                className="w-24 bg-transparent text-right text-base font-bold text-foreground outline-none"
              />
              <span className="text-xs text-muted-foreground">GB</span>
            </div>
          </div>
          <UpSlider
            ariaLabel={t.tm_team_traffic}
            value={traffic}
            min={minTraffic}
            max={TEAM_MAX_TRAFFIC_GB}
            step={TEAM_TRAFFIC_STEP_GB}
            onValueChange={onTrafficChange}
            className="mt-4 py-2"
          />
          <div className="mt-2 flex items-center justify-between text-label text-foreground/35">
            <span>{t.tm_min_traffic.replace('{value}', minTraffic.toLocaleString())}</span>
            <span>{t.tm_max_traffic.replace('{value}', TEAM_MAX_TRAFFIC_GB.toLocaleString())}</span>
          </div>
        </div>

        <div className={CARD_CLASS}>
          <div className="flex items-center justify-between">
            <label className={LABEL_CLASS}>{t.tm_order_duration}</label>
            <span className="text-lg font-bold text-foreground">
              {t.tm_month_count.replace('{count}', String(months))}
            </span>
          </div>
          <UpSlider
            ariaLabel={t.tm_order_duration}
            value={months}
            min={1}
            max={12}
            step={1}
            onValueChange={onMonthsChange}
            className="mt-4 py-2"
          />
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className={cn('rounded-xl border px-3 py-2.5', typeTileClass)}>
            <Zap className="mb-1.5 h-3.5 w-3.5" />
            <p className="text-label opacity-70">{t.tm_type}</p>
            <p className="truncate text-sm font-semibold">
              {orderType === 'premium' ? 'Premium' : 'Global'}
            </p>
          </div>
          <div className="rounded-xl border border-foreground/8 bg-foreground/[0.03] px-3 py-2.5">
            <Gauge className="mb-1.5 h-3.5 w-3.5 text-primary/80" />
            <p className="text-label text-muted-foreground">{t.tm_traffic}</p>
            <p className="truncate text-sm font-semibold text-foreground">
              {traffic.toLocaleString()} GB
            </p>
          </div>
          <div className="rounded-xl border border-foreground/8 bg-foreground/[0.03] px-3 py-2.5">
            <CalendarDays className="mb-1.5 h-3.5 w-3.5 text-primary/80" />
            <p className="text-label text-muted-foreground">{t.tm_duration}</p>
            <p className="truncate text-sm font-semibold text-foreground">
              {t.tm_month_count.replace('{count}', String(months))}
            </p>
          </div>
        </div>

        <UpButton onClick={onPreview} disabled={isPending} className="w-full rounded-xl h-11">
          {isPending ? <LoaderCircle className="h-4 w-4 animate-spin mr-2" /> : null}
          {t.tm_preview_settlement}
        </UpButton>
      </div>
    </div>
  );
}

interface PreviewStepProps {
  d: TeamSettlementPreview;
  orderType: TeamOrderType;
  trafficGB: number;
  months: number;
  activeVideoDeliveryLimit: number;
  teamName: string;
  onTeamNameChange: (next: string) => void;
  onBack: () => void;
  onConfirm: () => void;
  isPending: boolean;
}

/** Upstream `us`: the 结算预览 step with its three settlement-card states. */
function PreviewStep({
  d,
  orderType,
  trafficGB,
  months,
  activeVideoDeliveryLimit,
  teamName,
  onTeamNameChange,
  onBack,
  onConfirm,
  isPending,
}: PreviewStepProps) {
  const t = useTeamCopy();
  const walletSymbol = useWalletSymbol();
  const badge = SWITCH_BADGES[d.switch_type] ?? SWITCH_BADGES.new;
  const isPayable = d.payable_amount > 0;
  const isRefundable = d.refundable_amount > 0;
  const hasFee = d.fee_rate > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 px-5 py-4 border-b border-foreground/8 shrink-0">
        <button
          type="button"
          onClick={onBack}
          aria-label={t.tm_back_to_edit}
          className="flex h-8 w-8 items-center justify-center rounded-lg bg-foreground/5 hover:bg-foreground/10 text-foreground/50 hover:text-foreground transition-colors shrink-0"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex-1 min-w-0">
          <h2 className="text-base font-bold text-foreground">{t.tm_settlement_preview}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t.tm_review_before_confirm}
          </p>
        </div>
        <span
          className={cn(
            'inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border shrink-0',
            badge.cls,
          )}
        >
          <badge.Icon className="h-3 w-3" />
          {badge.label(t)}
        </span>
      </div>

      <div className="shrink-0 border-b border-foreground/5 bg-foreground/[0.02] px-5 py-2.5">
        <p className="text-xs text-muted-foreground">
          <span
            className={cn(
              'font-semibold',
              orderType === 'premium' ? 'text-amber-700 dark:text-amber-400' : 'text-primary',
            )}
          >
            {orderType === 'global' ? 'Global' : 'Premium'}
          </span>
          {' / '}
          {trafficGB.toLocaleString()} GB
          {' / '}
          {t.tm_month_count.replace('{count}', String(months))}
          {' / '}
          {activeVideoDeliveryLimit === 0
            ? t.tm_stream_unlimited
            : t.tm_stream_n.replace('{count}', String(activeVideoDeliveryLimit))}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-5 space-y-3">
        <p className="text-micro font-semibold uppercase tracking-widest text-muted-foreground">
          {t.tm_fee_details}
        </p>
        <FeeRow label={t.tm_new_plan_total} value={`${walletSymbol}${d.new_total_amount.toFixed(2)}`} />
        {d.refund_amount > 0 ? (
          <FeeRow
            label={hasFee ? t.tm_old_plan_credit_with_fee : t.tm_old_plan_credit}
            value={`- ${walletSymbol}${d.refund_amount.toFixed(2)}`}
            valueClass="text-emerald-700 dark:text-emerald-400"
          />
        ) : null}
        {hasFee ? (
          <div className="flex items-center gap-2 rounded-lg border border-amber-500/15 bg-amber-500/8 px-3 py-2 text-label text-amber-800 dark:text-amber-300">
            <Info className="h-3 w-3 shrink-0" />
            {t.tm_downgrade_fee.replace('{rate}', (d.fee_rate * 100).toFixed(0))}
          </div>
        ) : null}
        <div className="border-t border-foreground/5" />
        <FeeRow
          label={t.tm_net_amount}
          value={`${walletSymbol}${d.net_amount.toFixed(2)}`}
          valueClass={
            d.net_amount > 0
              ? 'text-foreground/80'
              : d.net_amount < 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-muted-foreground'
          }
        />
        <FeeRow
          label={t.tm_member_limit}
          value={t.tm_member_limit_value.replace('{count}', String(d.member_quota))}
        />
      </div>

      <div className="px-5 pb-6 pt-4 space-y-3 border-t border-foreground/8 shrink-0 bg-muted/50">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="team-wizard-name">
            {t.tm_team_name}
          </label>
          <UpInput
            id="team-wizard-name"
            placeholder={t.tm_team_name_placeholder}
            value={teamName}
            onChange={(event) => onTeamNameChange(event.target.value)}
            className="bg-foreground/5 border-foreground/8 rounded-xl h-10 text-sm"
          />
        </div>
        <div
          className={cn(
            'flex items-center justify-between rounded-xl px-4 py-3',
            isPayable
              ? 'bg-primary/10 border border-primary/20'
              : isRefundable
                ? 'bg-emerald-500/10 border border-emerald-500/20'
                : 'bg-foreground/5 border border-foreground/8',
          )}
        >
          <div className="flex items-center gap-2">
            <WalletMinimal
              className={cn(
                'h-4 w-4',
                isPayable
                  ? 'text-primary'
                  : isRefundable
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-muted-foreground',
              )}
            />
            <span className="text-sm text-foreground/60">
              {isPayable ? t.tm_additional_payment : isRefundable ? t.tm_expected_refund : t.tm_no_additional_payment}
            </span>
          </div>
          <span
            className={cn(
              'text-2xl font-display font-bold',
              isPayable
                ? 'text-primary'
                : isRefundable
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-muted-foreground',
            )}
          >
            {isPayable
              ? `${walletSymbol}${d.payable_amount.toFixed(2)}`
              : isRefundable
                ? `${walletSymbol}${d.refundable_amount.toFixed(2)}`
                : `${walletSymbol}0.00`}
          </span>
        </div>
        <UpButton
          onClick={onConfirm}
          disabled={isPending}
          className={cn('w-full rounded-xl h-11 font-semibold shadow-lg', 'shadow-primary/20')}
        >
          {isPending ? <LoaderCircle className="h-4 w-4 animate-spin mr-2" /> : null}
          {isPayable
            ? t.tm_confirm_pay.replace('${amount}', `${walletSymbol}${d.payable_amount.toFixed(2)}`)
            : isRefundable
              ? t.tm_confirm_refund.replace('${amount}', `${walletSymbol}${d.refundable_amount.toFixed(2)}`)
              : t.tm_confirm_no_payment}
        </UpButton>
      </div>
    </div>
  );
}
