'use client';

import { useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  ArrowRight,
  Download,
  PenLine,
  RefreshCcw,
  ShieldCheck,
} from 'lucide-react';

import { UpButton } from '@/components/user-center/upstream/UpUi';
import { UpBadge } from '@/components/user-center/upstream/UpMediaPrimitives';
import { cn } from '@/lib/cn';
import { useTeamCopy } from '@/context/useTeamCopy';
import {
  formatDatePart,
  formatTimePart,
  streamLabel,
  translateTeamError,
  type TeamSubscription,
} from './team-shared';

/**
 * Upstream `_a`: the plan slab on /user/team - title row with 团队版 / Global
 * badges, the four stat tiles, and the download switch plus 同时播放 editor in
 * the footer strip.
 */

const TILE_TITLE_CLASS = 'text-xs text-muted-foreground';
const TILE_VALUE_CLASS =
  'mt-1.5 font-display text-2xl font-semibold tabular-nums text-foreground';
const TILE_UNIT_CLASS = 'ml-1 text-sm font-normal text-muted-foreground';

interface TeamPlanCardProps {
  subscription: TeamSubscription;
  /** Upstream `onUpgrade`: opens the settlement wizard. */
  onUpgrade: () => void;
  isFetching: boolean;
  onRefresh: () => void;
  onEditPlaybackLimit: () => void;
  onDownloadChanged?: () => void;
}

export default function TeamPlanCard({
  subscription,
  onUpgrade,
  isFetching,
  onRefresh,
  onEditPlaybackLimit,
  onDownloadChanged,
}: TeamPlanCardProps) {
  const t = useTeamCopy();
  const plan = subscription.plan;
  const usage = subscription.member_usage ?? 0;
  const quota = plan.member_quota ?? 0;
  const remaining = Math.max(quota - usage, 0);
  const cancelled =
    Boolean(subscription.cancelled_at) &&
    new Date(subscription.cancelled_at as string).getTime() <= Date.now();
  const isTeamPlan = plan.plan_type === 'team';
  const allowDownload = Boolean(plan.allow_download);
  // Upstream passes its mutation's `isPending` in as `isUpdatingDownload`.
  const [updatingDownload, setUpdatingDownload] = useState(false);

  async function toggleDownload(next: boolean) {
    setUpdatingDownload(true);
    try {
      await axios.put('/api/team/settings', { allowDownload: next });
      onDownloadChanged?.();
      toast.success(next ? t.tm_downloads_allowed : t.tm_downloads_forbidden);
    } catch (error) {
      toast.error(translateTeamError(error, t, t.tm_update_download_failed));
    } finally {
      setUpdatingDownload(false);
    }
  }

  return (
    <div className="pg-slab overflow-hidden rounded-2xl">
      <div className="flex flex-col gap-5 border-b border-foreground/8 p-5 sm:flex-row sm:items-start sm:justify-between sm:p-6">
        <div className="flex min-w-0 items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate font-display text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
                {plan.name}
              </h2>
              {cancelled ? (
                <UpBadge variant="outline" className="border-destructive/25 bg-destructive/10 text-destructive">
                  {t.tm_cancelled}
                </UpBadge>
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <UpBadge variant="outline" className="border-primary/20 bg-primary/8 text-primary">
                {plan.plan_type === 'team' ? t.tm_team_plan : t.tm_family_plan}
              </UpBadge>
              {plan.order_type ? (
                <UpBadge
                  variant="outline"
                  className="border-foreground/10 bg-foreground/5 text-foreground/70"
                >
                  {plan.order_type === 'premium' ? 'Premium' : 'Global'}
                </UpBadge>
              ) : null}
              <span>{t.tm_remaining_members.replace('{count}', String(remaining))}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <UpButton
            variant="outline"
            size="icon"
            className="h-9 w-9 rounded-lg"
            onClick={onRefresh}
            disabled={isFetching}
              aria-label={t.tm_refresh_plan}
          >
            <RefreshCcw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
          </UpButton>
          <UpButton size="sm" className="h-9 whitespace-nowrap rounded-lg px-4" onClick={onUpgrade}>
            {plan.plan_type === 'family' ? t.tm_change_to_team : t.tm_upgrade_or_renew}
            <ArrowRight className="ml-1.5 h-4 w-4" />
          </UpButton>
        </div>
      </div>

      <dl className="grid grid-cols-2 sm:grid-cols-4">
        <div className="border-b border-r border-foreground/8 p-4 sm:border-b-0 sm:p-5">
          <dt className={TILE_TITLE_CLASS}>{t.tm_member_quota}</dt>
          <dd className={TILE_VALUE_CLASS}>
            {usage}
            <span className={TILE_UNIT_CLASS}>/ {quota || t.tm_unlimited}</span>
          </dd>
        </div>
        <div className="border-b border-foreground/8 p-4 sm:border-b-0 sm:border-r sm:p-5">
          <dt className={TILE_TITLE_CLASS}>{t.tm_team_traffic}</dt>
          <dd className={TILE_VALUE_CLASS}>
            {(plan.team_traffic_limit ?? 0).toLocaleString()}
            <span className={TILE_UNIT_CLASS}>GB</span>
          </dd>
        </div>
        <div className="border-r border-foreground/8 p-4 sm:p-5">
          <dt className={TILE_TITLE_CLASS}>{t.tm_simultaneous_streams}</dt>
          <dd className="mt-1.5 flex items-center gap-2">
            <span className="font-display text-2xl font-semibold tabular-nums text-foreground">
              {streamLabel(plan.active_video_delivery_limit, t)}
            </span>
            {isTeamPlan ? (
              <button
                type="button"
                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-primary active:scale-[0.98]"
                onClick={onEditPlaybackLimit}
                aria-label={t.tm_edit_stream_sync_members}
              >
                <PenLine className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </dd>
        </div>
        <div className="p-4 sm:p-5">
          <dt className={TILE_TITLE_CLASS}>{t.tm_plan_expiry}</dt>
          <dd className="mt-1.5 font-display text-lg font-semibold tabular-nums text-foreground">
            {formatDatePart(subscription.expires_at)}
          </dd>
          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
            {formatTimePart(subscription.expires_at)}
          </p>
        </div>
      </dl>

      <div className="flex flex-col gap-3 border-t border-foreground/8 bg-foreground/[0.02] px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-foreground/8 bg-foreground/5 text-muted-foreground">
            <Download className="h-4 w-4" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">{t.tm_allow_downloads}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {isTeamPlan ? t.tm_team_download_description : t.tm_family_download_description}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 pl-11 sm:pl-0">
          <span
            className={cn('text-xs font-medium', allowDownload ? 'text-emerald-400' : 'text-muted-foreground')}
          >
            {allowDownload ? t.tm_allowed : t.tm_forbidden}
          </span>
          {isTeamPlan ? (
            <button
              type="button"
              role="switch"
              aria-checked={allowDownload}
              aria-label={t.tm_allow_team_downloads_aria}
              disabled={updatingDownload}
              onClick={() => toggleDownload(!allowDownload)}
              className={cn(
                'relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors disabled:cursor-not-allowed disabled:opacity-50 active:scale-[0.98]',
                allowDownload ? 'bg-primary' : 'bg-foreground/15',
              )}
            >
              <span
                className={cn(
                  'pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform',
                  allowDownload ? 'translate-x-5' : 'translate-x-0',
                )}
              />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
