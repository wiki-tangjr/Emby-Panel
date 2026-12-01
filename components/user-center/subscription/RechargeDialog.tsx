'use client';

import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Bitcoin, Check, CircleCheck, Clock, Copy, ExternalLink, Landmark, Loader2, RefreshCcw } from 'lucide-react';
import { cn } from '@/lib/cn';
import { localizedApiError } from '@/lib/localized-api-error';
import { fiatRechargeTotal, MAX_RECHARGE_CNY } from '@/lib/payment/recharge-currency';
import { UpDialogDescription, UpDialogHeader, UpDialogShell, UpDialogTitle } from '../upstream/UpDialogShell';
import { UpQrPlate } from '../upstream/UpQrPlate';
import { UpButton, UpInput } from '../upstream/UpUi';
import { useUpMutation, useUpQuery } from '../upstream/useUpQuery';
import { useSubscriptionCopy } from '@/context/useSubscriptionCopy';
import { useLanguage } from '@/context/LanguageContext';
import { externalLinkProps, safeHref } from '@/lib/safe-link';

type PayInfo = {
  currency: 'CNY';
  min_cny: number;
  max_cny: number;
  crypto_cny_rate: number;
  usd2cny: number;
  fee_rate: number;
  fee_fixed: number;
  epay: Array<{ pay_types: string[] }>;
  chains: Array<{ chain: string; supported_tokens: string[] }>;
};

type EpayResult = { order_id?: number; pay_url?: string | null; qr_code?: string | null; amount_cny?: number };

/** Upstream's `/api/recharge` request body for the 易支付 channel. */
type EpayRequest = { pay_type: string; amount_cny: number };

/** Upstream's `/pay/crypto` request body. */
type CryptoRequest = { chain: string; token: string; amount_cny: number };

/** Upstream's `/pay/crypto` payload plus the client-side payment deadline. */
type CryptoResult = {
  amount: number;
  amount_cny: number;
  cny_per_token: number;
  token: string;
  chain: string;
  wallet_address: string;
  /** Upstream never sends this: `Date.now() + 600_000`, ticked locally. */
  expiresAt: number;
};

type PayType = 'epay' | 'crypto';

const PRESET_AMOUNTS = [10, 30, 50, 70];
/** Upstream's crypto deadline is a pure client countdown of 10 minutes. */
const CRYPTO_WINDOW_MS = 600 * 1000;
const QR_EPAY_COLOR = '#ea580c';
const QR_CRYPTO_COLOR = '#059669';

const CONFIRM_CLASS = cn(
  'w-full h-12 rounded-xl text-base transition-all relative overflow-hidden',
  'border-primary/35 bg-primary/[0.12] font-semibold text-primary hover:border-primary/55 hover:bg-primary/[0.18] hover:text-primary',
  'shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_10px_28px_-14px_rgba(47,92,196,0.5)]',
  'dark:text-foreground dark:hover:text-foreground dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_10px_28px_-14px_rgba(95,188,247,0.45)]',
);

const EMERALD_PILL = cn(
  'rounded-lg border-foreground/10 font-mono transition-colors',
  'hover:bg-emerald-500/25',
);

/**
 * Upstream's recharge dialog (`or()`), transcribed from its subscription-plans
 * chunk: the 金额 grid + 其他金额 field, the 法币支付 / 数字货币 cards, the
 * per-channel 选择网络 / 选择主链 / 选择代币 pills, and the second step that
 * hands off to the gateway.
 *
 * Crypto has no hosted gateway here, so our `/api/shop/crypto` answers with the
 * operator-configured deposit address and the order waits for an admin to
 * confirm receipt; the markup and the 10-minute countdown are unchanged.
 *
 * Upstream keeps both cards clickable and simply renders nothing in the panel
 * when a channel has no configuration. We keep that structure and add one line
 * of explanation, because an empty bordered box reads as a broken dialog.
 */
export function RechargeDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useSubscriptionCopy();
  const { locale } = useLanguage();
  const { data, isPending, isError, refetch } = useUpQuery<PayInfo>({ url: '/api/shop/pay-info' });
  const payInfo = data?.ok ? data.data : undefined;

  const [step, setStep] = useState(1);
  const [preset, setPreset] = useState(10);
  const [custom, setCustom] = useState('');
  const hasCustom = custom !== '';
  const [method, setMethod] = useState<PayType>('epay');
  const [payType, setPayType] = useState('');
  const [chain, setChain] = useState('');
  const [token, setToken] = useState('');
  const [cryptoResult, setCryptoResult] = useState<CryptoResult | null>(null);
  const [result, setResult] = useState<EpayResult | null>(null);

  const epay = useUpMutation<EpayRequest, EpayResult>({
    url: () => '/api/recharge',
    body: (input) => input,
  });
  const crypto = useUpMutation<CryptoRequest, CryptoResult>({
    url: () => '/api/shop/crypto',
    body: (input) => input,
  });

  const payTypes = payInfo?.epay[0]?.pay_types ?? [];

  // Upstream seeds the first available channel/token once the pay info lands.
  useEffect(() => {
    if (!payInfo) return;
    if (!payType && payTypes.length > 0) setPayType(payTypes[0]);
    if (!chain && payInfo.chains.length > 0) {
      setChain(payInfo.chains[0].chain);
      if (payInfo.chains[0].supported_tokens.length > 0) setToken(payInfo.chains[0].supported_tokens[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payInfo, payType, chain]);

  // Switching chain must not leave a token the new network does not carry.
  useEffect(() => {
    if (!payInfo || !chain) return;
    const found = payInfo.chains.find((item) => item.chain === chain);
    if (found && found.supported_tokens.length > 0 && !found.supported_tokens.includes(token)) {
      setToken(found.supported_tokens[0]);
    }
  }, [chain, payInfo, token]);

  // Reset the flow shortly after the dialog closes so a reopen starts clean.
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => {
      setStep(1);
      setResult(null);
      setCryptoResult(null);
    }, 300);
    return () => clearTimeout(timer);
  }, [open]);

  const amount = hasCustom ? Number(custom) : preset;
  const minCny = payInfo?.min_cny ?? 1;
  const maxCny = payInfo?.max_cny ?? MAX_RECHARGE_CNY;
  const overLimit = amount > maxCny;
  const canSubmit = amount >= minCny && !Number.isNaN(amount) && !overLimit;
  const cnyTotal = payInfo ? fiatRechargeTotal(amount, payInfo.fee_rate, payInfo.fee_fixed) : 0;
  const submitting = epay.isPending || crypto.isPending;

  async function confirm() {
    if (!canSubmit) return;
    try {
      if (method === 'epay') {
        const response = await epay.mutateAsync({
          pay_type: payType,
          amount_cny: amount,
        });
        if (!response.ok) {
          toast.error(localizedApiError(response.msg, locale, t.sub_amount_mismatch));
          return;
        }
        if (response.data) {
          setResult(response.data);
          setStep(2);
        }
        return;
      }
      const response = await crypto.mutateAsync({ chain, token, amount_cny: amount });
      if (!response.ok) {
        toast.error(localizedApiError(response.msg, locale, t.sub_pay_start_failed));
        return;
      }
      if (response.data) {
        setCryptoResult({ ...response.data, expiresAt: Date.now() + CRYPTO_WINDOW_MS });
        setStep(2);
      }
    } catch (error) {
      toast.error(localizedApiError(error, locale, t.sub_pay_call_failed));
    }
  }

  return (
    <UpDialogShell
      open={open}
      onOpenChange={onOpenChange}
      // Upstream sets `onInteractOutside={preventDefault}`: only the close
      // button (or Escape) ends the flow, never a stray click on the scrim.
      dismissible={false}
      className="max-w-[95%] sm:max-w-[480px] md:max-w-xl w-full border-border/70 bg-popover/92 backdrop-blur-xl shadow-2xl overflow-y-auto max-h-[92vh] p-0 gap-0 scrollbar-none"
    >
      <div className="pointer-events-none absolute -top-24 -left-24 h-48 w-48 rounded-full bg-primary/20 blur-[80px]" />

      {isPending && step === 1 && (
        <div className="flex flex-col items-center justify-center p-12 h-[400px]">
          <Loader2 className="h-8 w-8 animate-spin text-primary/60 mb-4" />
          <p className="text-sm text-muted-foreground">{t.sub_loading_pay}</p>
        </div>
      )}

      {isError && step === 1 && (
        <div className="flex flex-col items-center justify-center p-12 h-[400px]">
          <p className="text-sm text-muted-foreground mb-4">{t.sub_load_pay_failed}</p>
          <UpButton variant="outline" onClick={() => refetch()} className="gap-2">
            <RefreshCcw className="h-4 w-4" /> {t.sub_reload}
          </UpButton>
        </div>
      )}

      {!isPending && !isError && payInfo && step === 1 && (
        <>
          <UpDialogHeader className="px-5 py-4 md:px-6 md:py-5 border-b border-foreground/5 relative">
            <UpDialogTitle className="text-xl font-semibold">{t.sub_recharge_title}</UpDialogTitle>
            <UpDialogDescription className="text-muted-foreground mt-1 text-sm">
              {t.sub_recharge_desc}
            </UpDialogDescription>
          </UpDialogHeader>

          <div className="p-5 md:p-6 space-y-5 md:space-y-7 relative">
            <div className="space-y-3">
              <label className="text-sm font-medium text-foreground/80 shrink-0">{t.sub_amount_cny}</label>
              <div className="grid grid-cols-4 gap-2">
                {PRESET_AMOUNTS.map((value) => (
                  <UpButton
                    key={value}
                    variant="outline"
                    onClick={() => {
                      setPreset(value);
                      setCustom('');
                    }}
                    className={cn(
                      'h-10 border-foreground/10 bg-foreground/5 transition-all',
                      !hasCustom && preset === value
                        ? 'border-primary bg-primary/10 text-primary hover:bg-primary/20'
                        : 'text-foreground/70 hover:bg-foreground/10 hover:text-foreground',
                    )}
                  >
                    ¥{value}
                  </UpButton>
                ))}
              </div>
              <UpInput
                type="number"
                placeholder={t.sub_other_amount}
                value={custom}
                onChange={(event) => setCustom(event.target.value)}
                className="h-11 border-foreground/10 bg-foreground/5 text-foreground placeholder:text-muted-foreground focus-visible:ring-primary/50"
                min="1"
                step="0.01"
                max={maxCny}
              />
              {overLimit && (
                <p className="text-xs text-destructive">
                  {t.sub_over_limit.replace('{count}', `¥${maxCny.toLocaleString()}`)}
                </p>
              )}
            </div>

            <div className="space-y-3">
              <label className="text-sm font-medium text-foreground/80">{t.sub_payment_method}</label>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setMethod('epay')}
                  className={cn(
                    'flex items-center gap-3 p-3 rounded-xl border text-left transition-all',
                    method === 'epay'
                      ? 'border-primary bg-primary/10'
                      : 'border-foreground/10 bg-foreground/5 hover:bg-foreground/10',
                  )}
                >
                  <div
                    className={cn(
                      'flex h-8 w-8 items-center justify-center rounded-lg',
                      method === 'epay' ? 'bg-primary text-primary-foreground' : 'bg-foreground/10 text-foreground/70',
                    )}
                  >
                    <Landmark className="h-4 w-4" />
                  </div>
                  <div className="flex-1">
                    <p className={cn('text-sm font-medium', method === 'epay' ? 'text-primary' : 'text-foreground/80')}>
                      {t.sub_fiat_pay}
                    </p>
                    <p className="text-micro text-muted-foreground">{t.sub_fiat_desc}</p>
                  </div>
                  {method === 'epay' && <CircleCheck className="h-4 w-4 text-primary shrink-0" />}
                </button>

                <button
                  type="button"
                  onClick={() => setMethod('crypto')}
                  className={cn(
                    'flex items-center gap-3 p-3 rounded-xl border text-left transition-all',
                    method === 'crypto'
                      ? 'border-emerald-500 bg-emerald-500/10'
                      : 'border-foreground/10 bg-foreground/5 hover:bg-foreground/10',
                  )}
                >
                  <div
                    className={cn(
                      'flex h-8 w-8 items-center justify-center rounded-lg',
                      method === 'crypto'
                        ? 'bg-emerald-700 text-white dark:bg-emerald-400 dark:text-emerald-950'
                        : 'bg-foreground/10 text-foreground/70',
                    )}
                  >
                    <Bitcoin className="h-4 w-4" />
                  </div>
                  <div className="flex-1">
                    <p
                      className={cn(
                        'text-sm font-medium',
                        method === 'crypto' ? 'text-emerald-700 dark:text-emerald-400' : 'text-foreground/80',
                      )}
                    >
                      {t.sub_crypto_pay}
                    </p>
                    <p className="text-micro text-muted-foreground">{t.sub_crypto_desc}</p>
                  </div>
                  {method === 'crypto' && (
                    <CircleCheck className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-4 rounded-xl border border-foreground/5 bg-muted/60 p-4">
              {method === 'epay' && payInfo.epay.length > 0 && (
                <div className="space-y-3 animate-in fade-in slide-in-from-top-2 duration-layout">
                  <label className="text-xs font-medium text-foreground/60">{t.sub_select_network}</label>
                  <div className="flex flex-wrap gap-2">
                    {payTypes.map((type) => (
                      <UpButton
                        key={type}
                        variant="outline"
                        size="sm"
                        onClick={() => setPayType(type)}
                        className={cn(
                          'rounded-lg border-foreground/10 capitalize transition-colors',
                          payType === type
                            ? type === 'wxpay'
                              ? 'border-[#07c160]/50 bg-[#07c160]/12 text-[#0aa653] hover:bg-[#07c160]/20 hover:text-[#0aa653] dark:text-[#3ddb84] dark:hover:text-[#3ddb84]'
                              : 'border-[#1677ff]/50 bg-[#1677ff]/12 text-[#1677ff] hover:bg-[#1677ff]/20 hover:text-[#1677ff] dark:text-[#5e9bff] dark:hover:text-[#5e9bff]'
                            : 'bg-foreground/5 hover:bg-foreground/10 text-foreground/70',
                        )}
                      >
                        {type === 'alipay' ? t.sub_pay_alipay : type === 'wxpay' ? t.sub_pay_wxpay : type}
                      </UpButton>
                    ))}
                  </div>
                </div>
              )}

              {/* Upstream leaves the panel empty when a channel is not
                  configured; an inline explanation beats a dead-looking box. */}
              {method === 'crypto' && payInfo.chains.length === 0 && (
                <p className="text-xs text-muted-foreground">{t.sub_crypto_unavailable}</p>
              )}

              {method === 'crypto' && payInfo.chains.length > 0 && (
                <div className="animate-in fade-in slide-in-from-top-2 duration-layout space-y-4">
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-foreground/60">{t.sub_select_chain}</label>
                    <div className="flex flex-wrap gap-2">
                      {payInfo.chains.map((item) => (
                        <UpButton
                          key={item.chain}
                          variant="outline"
                          size="sm"
                          onClick={() => setChain(item.chain)}
                          className={cn(
                            EMERALD_PILL,
                            'capitalize',
                            chain === item.chain
                              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                              : 'bg-foreground/5 hover:bg-foreground/10 text-foreground/70',
                          )}
                        >
                          {item.chain}
                        </UpButton>
                      ))}
                    </div>
                  </div>

                  {chain && (
                    <div className="space-y-2">
                      <label className="text-xs font-medium text-foreground/60">{t.sub_select_token}</label>
                      <div className="flex flex-wrap gap-2">
                        {payInfo.chains
                          .find((item) => item.chain === chain)
                          ?.supported_tokens.map((item) => (
                            <UpButton
                              key={item}
                              variant="outline"
                              size="sm"
                              onClick={() => setToken(item)}
                              className={cn(
                                EMERALD_PILL,
                                token === item
                                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                  : 'bg-foreground/5 hover:bg-foreground/10 text-foreground/70',
                              )}
                            >
                              {item}
                            </UpButton>
                          ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="p-5 md:p-6 pt-0 md:pt-0 mt-1 md:mt-2">
            <UpButton onClick={confirm} variant="outline" className={CONFIRM_CLASS} disabled={!canSubmit || submitting}>
              {submitting ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <>
                  {t.sub_confirm_recharge}
                  {method === 'epay' && canSubmit && (
                    <span className="ml-2 rounded-md bg-background/25 px-2 py-0.5 font-mono text-sm font-semibold text-foreground ring-1 ring-background/20">
                      {/* 易支付网关实收恒为人民币，刻意不跟随后台货币设置，
                          见 `lib/currency.ts` 的 `GATEWAY_CNY_SYMBOL`。 */}
                      ¥{cnyTotal.toFixed(2)}
                    </span>
                  )}
                  {method === 'crypto' && canSubmit && (
                    <span className="ml-2 rounded-md bg-background/25 px-2 py-0.5 font-mono text-sm font-semibold text-foreground ring-1 ring-background/20">
                      ¥{amount.toFixed(2)}
                    </span>
                  )}
                </>
              )}
            </UpButton>
            {method === 'epay' && canSubmit && (
              <p className="text-center text-label text-muted-foreground/60 mt-3">
                {t.sub_fee_rate
                  .replace('{rate}', (payInfo.fee_rate * 100).toFixed(0))
                  .replace('{amount}', `¥${cnyTotal.toFixed(2)}`)}
              </p>
            )}
            {method === 'crypto' && canSubmit && (
              <p className="text-center text-label text-muted-foreground/60 mt-3">{t.sub_miner_fee_note}</p>
            )}
          </div>
        </>
      )}

      {step === 2 && cryptoResult && (
        <CryptoStep t={t} result={cryptoResult} onClose={() => onOpenChange(false)} />
      )}
      {step === 2 && !cryptoResult && result && (
        <EpayStep t={t} result={result} cnyTotal={cnyTotal} onClose={() => onOpenChange(false)} />
      )}
    </UpDialogShell>
  );
}

/**
 * Step 2 of the digital-currency flow: our own deposit address instead of a
 * hosted gateway's, so settlement happens when an admin confirms receipt.
 * Everything else (QR plate, copy affordances, 10-minute countdown) is upstream.
 */
function CryptoStep({
  result,
  onClose,
  t,
}: {
  result: CryptoResult;
  onClose: () => void;
  t: ReturnType<typeof useSubscriptionCopy>;
}) {
  const [copied, setCopied] = useState(false);
  // Seed from the deadline so the very first paint is not 00:00.
  const [remaining, setRemaining] = useState(() => Math.max(0, result.expiresAt - Date.now()));
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Upstream ticks the deadline once per second and stops at zero.
  useEffect(() => {
    const timer = setInterval(() => {
      const left = Math.max(0, result.expiresAt - Date.now());
      setRemaining(left);
      if (left === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [result]);

  useEffect(() => () => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
  }, []);

  function copyAddress(value: string) {
    const done = () => {
      setCopied(true);
      toast.success(t.sub_address_copied);
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setCopied(false), 2000);
    };
    try {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(value);
        done();
        return;
      }
      const area = document.createElement('textarea');
      area.value = value;
      area.style.position = 'fixed';
      document.body.appendChild(area);
      area.focus();
      area.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(area);
      if (ok) done();
      else toast.error(t.sub_copy_failed);
    } catch {
      toast.error(t.sub_copy_failed);
    }
  }

  return (
    <div className="p-5 sm:p-8 flex flex-col items-center animate-in fade-in zoom-in-95 duration-layout">
      <div className="flex h-11 w-11 md:h-14 md:w-14 items-center justify-center rounded-2xl bg-emerald-500/10 mb-3 md:mb-4">
        <Bitcoin className="h-6 w-6 text-emerald-700 md:h-7 md:w-7 dark:text-emerald-400" />
      </div>
      <UpDialogTitle className="text-xl md:text-2xl font-bold font-mono tracking-tight text-foreground mb-1">
        ¥{result.amount_cny.toFixed(2)}
      </UpDialogTitle>
      <p className="mb-1 font-mono text-sm text-emerald-700 dark:text-emerald-400">
        {result.amount} {result.token}
      </p>
      <p className="mb-4 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-3 py-0.5 text-xs capitalize text-emerald-700 md:mb-6 md:py-1 md:text-sm dark:text-emerald-400">
        {result.chain} Network
      </p>

      <UpQrPlate value={result.wallet_address} color={QR_CRYPTO_COLOR} className="mb-4 md:mb-6 group shadow-2xl">
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-black/20 p-4 translate-y-full group-hover:translate-y-0 transition-transform flex flex-col items-center justify-center">
          <span className="text-xs font-semibold text-foreground/90">{t.sub_scan_within_10min}</span>
          <span className="text-xs font-semibold text-foreground/90">{t.sub_scan_recharge}</span>
        </div>
      </UpQrPlate>

      <div className="w-full space-y-2 mb-5">
        <div className="flex items-center justify-between px-1">
          <label className="text-xs font-medium text-foreground/60">{t.sub_recharge_address}</label>
          <span className="animate-fade-in text-label font-medium text-emerald-700 dark:text-emerald-400">
            {copied ? t.sub_copied_clipboard : t.sub_click_to_copy}
          </span>
        </div>
        <div
          onClick={() => copyAddress(result.wallet_address)}
          className={cn(
            'flex items-center gap-3 p-3.5 bg-emerald-500/5 hover:bg-emerald-500/10 border rounded-2xl relative group cursor-pointer transition-all active:scale-[0.98]',
            copied ? 'border-emerald-500/50 bg-emerald-500/10' : 'border-foreground/10',
          )}
        >
          <div className="flex-1 min-w-0">
            <p className="break-all px-1 text-left font-mono text-xs leading-normal tracking-wide text-emerald-700 md:text-sm dark:text-emerald-400">
              {result.wallet_address}
            </p>
          </div>
          <button
            type="button"
            aria-label={t.sub_copy_address}
            onClick={(event) => {
              event.stopPropagation();
              copyAddress(result.wallet_address);
            }}
            className={cn(
              'shrink-0 flex items-center justify-center h-10 w-10 rounded-xl transition-all border',
              copied
                ? 'border-transparent bg-emerald-700 text-white dark:bg-emerald-400 dark:text-emerald-950'
                : 'bg-foreground/5 text-foreground/70 hover:text-foreground border-foreground/10 group-hover:bg-foreground/10',
            )}
          >
            {copied ? <Check className="h-4 w-4 animate-in zoom-in" /> : <Copy className="h-4 w-4" />}
          </button>
        </div>
      </div>

      <div className="w-full flex items-center justify-between text-sm px-4 py-2.5 bg-muted/60 rounded-xl border border-red-500/10 mb-5">
        <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
          <Clock className="h-4 w-4 shrink-0" />
          <span className="font-medium text-xs">{t.sub_pay_before_countdown}</span>
        </div>
        <span className="animate-pulse font-mono text-base font-bold tracking-widest text-red-600 dark:text-red-400">
          {Math.floor(remaining / 60000).toString().padStart(2, '0')}:
          {Math.floor((remaining % 60000) / 1000).toString().padStart(2, '0')}
        </span>
      </div>

      <div className="w-full mt-4">
        <UpButton
          variant="outline"
          className="w-full h-11 border-foreground/10 hover:bg-foreground/5 rounded-xl text-sm"
          onClick={onClose}
        >
          {t.sub_i_paid_back}
        </UpButton>
      </div>
    </div>
  );
}

/** Step 2 of the 易支付 flow (`C` in upstream): hand the payer to the gateway. */
function EpayStep({
  result,
  cnyTotal,
  onClose,
  t,
}: {
  result: EpayResult;
  cnyTotal: number;
  onClose: () => void;
  t: ReturnType<typeof useSubscriptionCopy>;
}) {
  const total = Number(result.amount_cny ?? cnyTotal) || cnyTotal;

  return (
    <div className="p-5 sm:p-8 flex flex-col items-center animate-in fade-in zoom-in-95 duration-layout">
      <div className="flex h-11 w-11 md:h-14 md:w-14 items-center justify-center rounded-2xl bg-primary/10 mb-3 md:mb-4">
        <Landmark className="h-6 w-6 md:h-7 md:w-7 text-primary" />
      </div>
      <UpDialogTitle className="text-xl font-bold text-foreground mb-1">{t.sub_secure_recharge}</UpDialogTitle>
      <div className="flex items-baseline gap-1 mb-1.5">
        <span className="text-sm text-primary font-medium">¥</span>
        <span className="text-2xl md:text-3xl font-display font-bold text-primary tracking-tight">
          {total.toFixed(2)}
        </span>
      </div>
      <p className="text-xs md:text-sm text-foreground/60 text-center max-w-xs leading-relaxed mb-4">
        {t.sub_complete_in_new_window}
      </p>
      <div className="flex items-center gap-2 px-3 py-1.5 bg-red-500/10 border border-red-500/20 rounded-full mb-5">
        <Clock className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
        <p className="text-label font-medium text-red-600 md:text-xs dark:text-red-400">{t.sub_pay_within_10min}</p>
      </div>

      {result.qr_code && (
        <UpQrPlate value={result.qr_code} color={QR_EPAY_COLOR} className="mb-5 drop-shadow-2xl" />
      )}

      {safeHref(result.pay_url) && (
        <a
          href={safeHref(result.pay_url) ?? undefined}
          {...externalLinkProps(safeHref(result.pay_url) ?? '')}
          className="up-btn w-full h-11 rounded-xl text-sm md:text-base shadow-lg shadow-primary/20 mb-3 flex items-center justify-center"
        >
          {t.sub_go_pay} <ExternalLink className="h-4 w-4 ml-2" />
        </a>
      )}
      <UpButton
        variant="outline"
        className="w-full border-foreground/10 hover:bg-foreground/5 h-11 rounded-xl text-sm"
        onClick={onClose}
      >
        {t.sub_later}
      </UpButton>
    </div>
  );
}
