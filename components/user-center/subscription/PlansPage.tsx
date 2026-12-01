'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2, RefreshCcw, Users } from 'lucide-react';
import { normalizePlans } from '@/lib/plan-utils';
import { cn } from '@/lib/cn';
import { UpButton } from '../upstream/UpUi';
import { BalanceSlab } from './BalanceSlab';
import { PlanCard } from './PlanCard';
import { recommendedIndex, sortUpPlans, toUpPlan, type UpPlan } from './types';
import { useWalletUser } from './useWallet';
import { useWalletCurrency } from '@/lib/use-wallet-symbol';
import { useSubscriptionCopy } from '@/context/useSubscriptionCopy';

type PlansState = {
  plans: UpPlan[];
  isLoading: boolean;
  isError: boolean;
};

/**
 * Upstream's `hr()` — the 订阅服务 page. Its three queries (`useUser`,
 * `usePlans`, `useMySubscription`) collapse into two local ones: the wallet hook
 * already carries `planId` / `expireDate`, so the live-subscription check reads
 * the same record instead of fetching `/api/v1/subscriptions/me` again.
 */
export function PlansPage() {
  const router = useRouter();
  const t = useSubscriptionCopy();
  const { user, balance, refetch: refetchWallet, isRefetching } = useWalletUser();
  // 脚注里的币种名跟着后台「货币单位」走：默认 `CNY` → 渲染成「人民币」，
  // 运营者改成其他单位时脚注不再谎称人民币（与套餐卡的符号同口径）。
  const { unit: walletUnitLabel } = useWalletCurrency();
  const [state, setState] = useState<PlansState>({ plans: [], isLoading: true, isError: false });

  const loadPlans = useCallback(async () => {
    setState((prev) => ({ ...prev, isLoading: prev.plans.length === 0, isError: false }));
    try {
      const response = await fetch('/api/public/plans', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error(String(response.status));
      const plans = sortUpPlans(normalizePlans(await response.json()).map(toUpPlan).filter((plan) => plan.is_active));
      setState({ plans, isLoading: false, isError: false });
    } catch {
      setState({ plans: [], isLoading: false, isError: true });
    }
  }, []);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const plans = state.plans;
  const recommended = plans.length > 0 ? recommendedIndex(plans) : -1;

  // Upstream's `o`: the card matching the live subscription renders 续费 instead.
  const activePlanId = user?.planId ?? null;
  const hasActivePlan = Boolean(activePlanId && user?.expireDate && new Date(user.expireDate) > new Date());

  function onSubscribeSuccess() {
    void refetchWallet();
    void loadPlans();
    router.push('/user');
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground sm:text-2xl">{t.sub_title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t.sub_desc}</p>
      </div>

      <BalanceSlab balance={balance} onRefresh={refetchWallet} isRefreshing={isRefetching} user={user} />

      {state.isLoading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-7 w-7 animate-spin text-primary/60" />
        </div>
      ) : state.isError ? (
        <div className="flex flex-col items-center justify-center gap-3 pg-slab rounded-2xl py-16">
          <p className="text-sm text-muted-foreground">{t.sub_load_error}</p>
          <UpButton variant="ghost" size="sm" onClick={() => void loadPlans()} className="gap-2">
            <RefreshCcw className="h-4 w-4" />
            {t.sub_reload}
          </UpButton>
        </div>
      ) : plans.length === 0 ? (
        <div className="flex items-center justify-center pg-slab rounded-2xl py-16">
          <p className="text-sm text-muted-foreground">{t.sub_empty}</p>
        </div>
      ) : (
        <div
          className={cn(
            'grid gap-4 sm:gap-5',
            plans.length === 1 && 'max-w-sm',
            plans.length === 2 && 'sm:grid-cols-2',
            plans.length === 3 && 'sm:grid-cols-2 lg:grid-cols-3',
            plans.length === 4 && 'sm:grid-cols-2 xl:grid-cols-4',
            plans.length >= 5 && 'sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5',
          )}
        >
          {plans.map((plan, index) => (
            <PlanCard
              key={plan.id}
              plan={plan}
              index={index}
              isRecommended={index === recommended}
              balance={balance ?? 0}
              isCurrentActive={hasActivePlan && activePlanId === plan.id}
              hasActivePlan={hasActivePlan}
              user={user}
              onSubscribeSuccess={onSubscribeSuccess}
            />
          ))}
        </div>
      )}

      {!state.isLoading && plans.length > 0 && (
        <div className="space-y-12">
          <p className="text-center text-xs text-muted-foreground">
            {t.sub_price_footnote.replace('{unit}', walletUnitLabel)}
          </p>
          <div className="pt-12 border-t border-foreground/5">
            <div className="group relative overflow-hidden pg-slab rounded-[2.5rem] p-8 sm:p-12 text-center flex flex-col items-center">
              <div className="absolute top-0 right-0 h-40 w-40 bg-primary/5 blur-[80px]" />
              <div className="absolute bottom-0 left-0 h-40 w-40 bg-primary/5 blur-[80px]" />
              <div className="pg-beam relative mb-6 h-16 w-16 rounded-2xl border border-primary/25 bg-primary/[0.08] flex items-center justify-center text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:bg-primary/[0.14] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] group-hover:scale-110 transition-transform duration-500">
                <Users className="h-8 w-8" />
              </div>
              <h2 className="relative text-2xl font-bold text-foreground mb-3">{t.sub_team_title}</h2>
              <p className="relative text-muted-foreground text-sm max-w-lg mb-8 leading-relaxed">
                {t.sub_team_desc}
              </p>
              <Link
                href="/user/agent"
                className="up-btn relative rounded-full px-10 h-14 text-base font-semibold transition-all active:scale-95"
              >
                {t.sub_team_cta}
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
