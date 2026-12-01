'use client';

import { Plus, RefreshCcw, Wallet } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';
import { UpButton } from '../upstream/UpUi';
import { RechargeButton } from './RechargeButton';
import type { WalletUser } from './useWallet';
import { useSubscriptionCopy } from '@/context/useSubscriptionCopy';

interface BalanceSlabProps {
  /** `undefined` until `/api/auth/me` lands, which is what drives the skeleton. */
  balance: number | undefined;
  onRefresh: () => void;
  isRefreshing: boolean;
  user: WalletUser | undefined;
}

/**
 * Upstream's `pr()`: the 账户余额 slab that sits above the plan grid. Every class
 * is verbatim so the orb hover, the primary-tinted wallet chip and the tabular
 * amount render the same in light and dark.
 */
export function BalanceSlab({ balance, onRefresh, isRefreshing, user }: BalanceSlabProps) {
  const t = useSubscriptionCopy();
  const loading = balance === undefined;
  // 钱包单位由后台「货币设置」决定，上游复刻的默认值就是 `$`。
  const walletSymbol = useWalletSymbol();

  return (
    <div className="pg-slab group relative overflow-hidden rounded-2xl p-5 sm:p-6">
      <div className="pointer-events-none absolute -right-16 -top-16 h-52 w-52 rounded-full bg-primary/10 blur-3xl transition-all duration-500 group-hover:bg-primary/15" />
      <div className="relative flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/[0.08] text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:bg-primary/[0.14] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
            <Wallet className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <p className="text-xs font-medium text-muted-foreground">{t.sub_balance}</p>
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                className="cursor-pointer rounded-md p-1 hover:bg-foreground/10 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                title={t.sub_refresh_balance}
                aria-label={t.sub_refresh_balance}
              >
                <RefreshCcw className={cn('h-3 w-3', isRefreshing && 'animate-spin')} />
              </button>
            </div>
            {loading ? (
              <div className="mt-1 h-7 w-24 animate-pulse rounded-lg bg-foreground/10" />
            ) : (
              <p className="mt-0.5 font-display text-2xl font-bold tabular-nums tracking-tight text-foreground sm:text-3xl">
                {walletSymbol}{Number(balance ?? 0).toFixed(2)}
              </p>
            )}
          </div>
        </div>

        <RechargeButton user={user}>
          <UpButton
            id="btn-recharge"
            className="shrink-0 gap-2 rounded-xl border border-primary/35 bg-primary/[0.12] font-semibold text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] hover:border-primary/55 hover:bg-primary/[0.18] hover:text-primary dark:text-foreground dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09)] dark:hover:text-foreground"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">{t.sub_recharge}</span>
          </UpButton>
        </RechargeButton>
      </div>
    </div>
  );
}
