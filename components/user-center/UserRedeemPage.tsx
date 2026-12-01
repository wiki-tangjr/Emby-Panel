'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import clsx from 'clsx';
import { CheckCircle2, Copy, Gift, Loader2, RefreshCcw, Sparkles, Ticket, WalletCards } from 'lucide-react';
import { copyText } from '@/lib/client-copy';
import { formatWalletAmount } from '@/lib/currency';
import { localeDateTag } from '@/lib/locale-date';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { useLanguage } from '@/context/LanguageContext';
import type { Locale } from '@/locales/dictionary';
import { localizedApiError } from '@/lib/localized-api-error';
import { LoadFailureNotice, PanelLoadFailure, settleLoads } from './LoadFailure';

type GeneratedCode = {
  id: number;
  code: string;
  type: string;
  value: number;
  isUsed: boolean;
  usedBy?: string | null;
  usedAt?: string | null;
  createdAt: string;
};

function formatDate(value: string | null | undefined, locale: Locale) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(localeDateTag(locale));
}

const TYPE_LABEL_KEYS = {
  balance: 'rd_type_balance',
  traffic: 'rd_type_traffic',
  days: 'rd_type_days',
} as const;

/** 卡密面值跟随钱包单位：余额卡是直接从 `user.balance` 扣的（见 `app/api/redeem/generate/route.ts`）。 */
function valueLabel(
  item: Pick<GeneratedCode, 'type' | 'value'>,
  walletSymbol: string,
  daysSuffix: string,
) {
  if (item.type === 'balance') return formatWalletAmount(item.value, walletSymbol);
  if (item.type === 'traffic') return `${Number(item.value || 0)} GB`;
  if (item.type === 'days') return `${Number(item.value || 0)} ${daysSuffix}`;
  return String(item.value);
}

export default function UserRedeemPage() {
  const { t, locale } = useLanguage();
  const walletSymbol = useWalletSymbol();
  const [code, setCode] = useState('');
  const [amount, setAmount] = useState('');
  const [codes, setCodes] = useState<GeneratedCode[]>([]);
  const [loading, setLoading] = useState(true);
  const [redeeming, setRedeeming] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [failed, setFailed] = useState<string[]>([]);

  /**
   * The generated-code list is money the member already paid for, so a failed
   * load must not render as 「暂无生成记录」 and the refresh button must not
   * report success it did not achieve.
   */
  async function loadCodes() {
    const failedSources = await settleLoads({
      codes: async () => {
        const res = await axios.get('/api/redeem/my-codes');
        setCodes(Array.isArray(res.data) ? res.data : []);
      },
    });
    setFailed(failedSources);
    return failedSources;
  }

  useEffect(() => {
    loadCodes().finally(() => setLoading(false));
  }, []);

  async function refresh() {
    setRefreshing(true);
    setMessage(null);
    try {
      const failedSources = await loadCodes();
      setMessage(
        failedSources.length === 0
          ? { type: 'success', text: t('rd_reload_success') }
          : { type: 'error', text: t('rd_reload_failed') },
      );
    } finally {
      setRefreshing(false);
    }
  }

  async function redeem(event: React.FormEvent) {
    event.preventDefault();
    setRedeeming(true);
    setMessage(null);
    try {
      const res = await axios.post('/api/redeem', { code });
      setCode('');
      setMessage({ type: 'success', text: t('rd_redeem_success') });
      await loadCodes();
    } catch (error: unknown) {
      setMessage({
        type: 'error',
        text: localizedApiError(error, locale, t('rd_redeem_failed')),
      });
    } finally {
      setRedeeming(false);
    }
  }

  async function generate(event: React.FormEvent) {
    event.preventDefault();
    setGenerating(true);
    setMessage(null);
    try {
      const res = await axios.post('/api/redeem/generate', { amount: Number(amount) });
      setAmount('');
      setMessage({ type: 'success', text: t('rd_generate_success') });
      await loadCodes();
    } catch (error: unknown) {
      setMessage({
        type: 'error',
        text: localizedApiError(error, locale, t('rd_generate_failed')),
      });
    } finally {
      setGenerating(false);
    }
  }

  async function copyCode(value: string) {
    const copied = await copyText(value);
    setMessage({
      type: copied ? 'success' : 'error',
      text: copied ? t('rd_copy_success') : t('rd_copy_failed'),
    });
  }

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-orange-300/60" />
      </div>
    );
  }

  return (
    <div className="flex min-h-[50vh] flex-col gap-7 pb-10">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs uppercase tracking-[0.22em] text-orange-300">{t('rd_eyebrow')}</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-foreground">{t('rd_title')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{t('rd_desc')}</p>
        </div>
        <button
          onClick={refresh}
          className="inline-flex w-fit items-center gap-2 rounded-full border border-foreground/10 bg-foreground/5 px-4 py-2.5 text-sm text-foreground/70 transition hover:-translate-y-0.5 hover:bg-foreground/10 hover:text-foreground"
        >
          <RefreshCcw className={clsx('h-4 w-4', refreshing && 'animate-spin')} />
          {t('rd_refresh')}
        </button>
      </div>

      {failed.length > 0 && (
        <LoadFailureNotice labels={[t('rd_source_codes')]} onRetry={refresh} busy={refreshing} />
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

      <div className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
        <form onSubmit={redeem} className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-400/12 text-orange-300">
              <Ticket className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-foreground">{t('rd_use_title')}</h2>
              <p className="text-xs text-muted-foreground">{t('rd_use_desc')}</p>
            </div>
          </div>
          <input
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            className="mt-6 h-14 w-full rounded-2xl border border-foreground/10 bg-black/20 px-4 font-mono text-lg uppercase tracking-[0.16em] text-foreground outline-none transition focus:border-orange-300/40"
            placeholder={t('rd_code_placeholder')}
            required
          />
          <button
            type="submit"
            disabled={redeeming}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-orange-400 px-5 py-3 text-sm font-semibold text-black transition hover:-translate-y-0.5 hover:brightness-110 disabled:opacity-60"
          >
            {redeeming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
            {t('rd_redeem_now')}
          </button>
        </form>

        <form onSubmit={generate} className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-400/12 text-emerald-300">
              <WalletCards className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-foreground">{t('rd_generate_title')}</h2>
              <p className="text-xs text-muted-foreground">{t('rd_generate_desc')}</p>
            </div>
          </div>
          <div className="mt-6 flex overflow-hidden rounded-2xl border border-foreground/10 bg-black/20">
            <span className="flex items-center border-r border-foreground/10 px-4 text-muted-foreground">{walletSymbol}</span>
            <input
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              type="number"
              min="1"
              step="0.01"
              placeholder="1.00"
              className="h-14 min-w-0 flex-1 bg-transparent px-4 text-foreground outline-none"
              required
            />
          </div>
          <button
            type="submit"
            disabled={generating}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full border border-orange-400/35 bg-orange-400/10 px-5 py-3 text-sm font-semibold text-orange-200 transition hover:-translate-y-0.5 hover:bg-orange-400 hover:text-black disabled:opacity-60"
          >
            {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {t('rd_generate_action')}
          </button>
        </form>
      </div>

      <div className="overflow-hidden rounded-[30px] border border-foreground/8 bg-foreground/5">
        <div className="flex items-center justify-between border-b border-foreground/8 px-6 py-5">
          <div>
            <h2 className="text-xl font-semibold text-foreground">{t('rd_mine_title')}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t('rd_mine_desc')}</p>
          </div>
          <span className="rounded-full border border-foreground/10 px-3 py-1 text-xs text-muted-foreground">{t('rd_all_records')}</span>
        </div>

        <div className="divide-y divide-foreground/8">
          {codes.map((item) => (
            <div key={item.id} className="grid gap-4 px-6 py-5 text-sm lg:grid-cols-[1.3fr_0.7fr_0.7fr_0.8fr_0.4fr] lg:items-center">
              <div>
                <p className="font-mono text-base font-semibold tracking-[0.08em] text-foreground">{item.code}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t('rd_generated_at').replace('{date}', formatDate(item.createdAt, locale))}
                </p>
              </div>
              <span className="text-foreground/60">
                {TYPE_LABEL_KEYS[item.type as keyof typeof TYPE_LABEL_KEYS]
                  ? t(TYPE_LABEL_KEYS[item.type as keyof typeof TYPE_LABEL_KEYS])
                  : item.type}
              </span>
              <span className="font-semibold text-foreground">{valueLabel(item, walletSymbol, t('rd_days_suffix'))}</span>
              <span
                className={clsx(
                  'inline-flex w-fit items-center gap-1 rounded-full border px-2.5 py-1 text-xs',
                  item.isUsed
                    ? 'border-foreground/10 bg-foreground/5 text-muted-foreground'
                    : 'border-emerald-400/20 bg-emerald-400/10 text-emerald-300'
                )}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {item.isUsed ? `${t('rd_used')}${item.usedBy ? ` · ${item.usedBy}` : ''}` : t('rd_unused')}
              </span>
              <button
                onClick={() => copyCode(item.code)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-foreground/10 text-muted-foreground transition hover:bg-foreground/8 hover:text-foreground"
                title={t('rd_copy_title')}
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
          ))}

          {failed.includes('codes') ? (
            <PanelLoadFailure onRetry={refresh} busy={refreshing} className="mx-6 my-6 border-foreground/8 bg-foreground/5" />
          ) : codes.length === 0 ? (
            <div className="px-6 py-16 text-center text-sm text-muted-foreground">
              {t('rd_empty')}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
