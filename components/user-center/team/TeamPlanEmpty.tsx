'use client';

import { ArrowRight, CircleCheck, Gauge, Plus, ShieldCheck, Users, Zap } from 'lucide-react';

import { UpButton } from '@/components/user-center/upstream/UpUi';
import { useTeamCopy } from '@/context/useTeamCopy';

/**
 * Upstream `Ea`: shown when the account has no team/family subscription. The
 * three minimum-order tiles and the 支付前请先联系客服审核 notice are verbatim.
 */
const TILE_TITLE_CLASS = 'flex items-center gap-2 text-xs text-muted-foreground';
const TILE_VALUE_CLASS = 'mt-1.5 font-display text-xl font-semibold text-foreground';

export default function TeamPlanEmpty({ onCreate }: { onCreate: () => void }) {
  const t = useTeamCopy();
  return (
    <div className="pg-slab overflow-hidden rounded-2xl">
      <div className="p-5 sm:p-7">
        <div className="flex items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
              {t.tm_team_benefits_title}
            </h2>
            <p className="mt-1.5 max-w-xl text-sm leading-6 text-muted-foreground">
              {t.tm_team_benefits_desc}
            </p>
          </div>
        </div>
        <dl className="mt-7 grid gap-y-5 sm:grid-cols-3 sm:gap-y-0">
          <div className="sm:border-r sm:border-foreground/8 sm:pr-5">
            <dt className={TILE_TITLE_CLASS}>
              <Gauge className="h-3.5 w-3.5 text-primary" />
              {t.tm_global_minimum}
            </dt>
            <dd className={TILE_VALUE_CLASS}>10 TB</dd>
          </div>
          <div className="sm:border-r sm:border-foreground/8 sm:px-5">
            <dt className={TILE_TITLE_CLASS}>
              <Zap className="h-3.5 w-3.5 text-primary" />
              {t.tm_premium_minimum}
            </dt>
            <dd className={TILE_VALUE_CLASS}>5 TB</dd>
          </div>
          <div className="sm:pl-5">
            <dt className={TILE_TITLE_CLASS}>
              <Users className="h-3.5 w-3.5 text-primary" />
              {t.tm_member_quota}
            </dt>
            <dd className={TILE_VALUE_CLASS}>{t.tm_calculated_automatically}</dd>
          </div>
        </dl>
      </div>
      <div className="flex flex-col gap-4 border-t border-foreground/8 bg-foreground/[0.025] px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-7">
        <div className="flex items-start gap-2.5">
          <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div>
            <p className="text-sm font-medium text-foreground">{t.tm_review_before_payment}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t.tm_review_before_payment_desc}
            </p>
          </div>
        </div>
        <UpButton
          className="h-10 w-full shrink-0 whitespace-nowrap rounded-lg px-4 active:scale-[0.98] sm:w-auto"
          onClick={onCreate}
        >
          <Plus className="mr-1.5 h-4 w-4" />
          {t.tm_create_team_plan}
          <ArrowRight className="ml-1 h-4 w-4" />
        </UpButton>
      </div>
    </div>
  );
}
