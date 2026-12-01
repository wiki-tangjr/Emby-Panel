'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Users } from 'lucide-react';

import CreateMemberDialog from '@/components/user-center/team/CreateMemberDialog';
import EditMemberDialog from '@/components/user-center/team/EditMemberDialog';
import RemoveMemberDialog from '@/components/user-center/team/RemoveMemberDialog';
import TeamMemberList from '@/components/user-center/team/TeamMemberList';
import TeamPlanCard from '@/components/user-center/team/TeamPlanCard';
import TeamPlanEmpty from '@/components/user-center/team/TeamPlanEmpty';
import TeamPlanSkeleton from '@/components/user-center/team/TeamPlanSkeleton';
import TeamPlanWizard from '@/components/user-center/team/TeamPlanWizard';
import TeamStreamLimitDialog from '@/components/user-center/team/TeamStreamLimitDialog';
import { useTeamCopy } from '@/context/useTeamCopy';
import type {
  TeamMember,
  TeamSubscription,
} from '@/components/user-center/team/team-shared';

/**
 * Upstream `Ei` (assets/team-*.js): the 团队管理 console. The page is a thin
 * shell over the copied components - it owns the `mySub` fetch plus the four
 * dialog toggles, and nothing else.
 */

type TeamResponse = {
  subscription?: TeamSubscription | null;
  members?: TeamMember[];
  settings?: {
    teamManagementEnabled?: boolean;
  };
};

export default function UserTeamPage() {
  const t = useTeamCopy();
  const [data, setData] = useState<TeamResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);
  const [error, setError] = useState(false);
  // Upstream's `c`/`f`: the settlement wizard. Its `u`/`h` pair drives the
  // 同时播放数 dialog.
  const [wizardOpen, setWizardOpen] = useState(false);
  const [streamDialogOpen, setStreamDialogOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editMember, setEditMember] = useState<TeamMember | null>(null);
  const [removeMember, setRemoveMember] = useState<TeamMember | null>(null);
  const loadSequence = useRef(0);

  const load = useCallback(async (silent = false) => {
    const sequence = ++loadSequence.current;
    if (silent) setIsFetching(true);
    else setLoading(true);
    try {
      const response = await axios.get<TeamResponse>('/api/team/members');
      if (sequence !== loadSequence.current) return;
      setData(response.data ?? null);
      setError(false);
    } catch {
      if (sequence === loadSequence.current) setError(true);
    } finally {
      if (sequence === loadSequence.current) {
        setLoading(false);
        setIsFetching(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      // Late results belong to the old page instance (including StrictMode's
      // effect replay), and must not commit data, errors or loading flags.
      loadSequence.current += 1;
    };
  }, [load]);

  const reload = useCallback(() => {
    void load(true);
  }, [load]);

  const subscription = data?.subscription ?? null;
  const members = data?.members ?? [];
  const teamManagementEnabled = data?.settings?.teamManagementEnabled !== false;
  const plan = subscription?.plan;
  // Upstream's `i`: family plans share the console chrome, so both count.
  const isTeamPlan = plan?.plan_type === 'team' || plan?.plan_type === 'family';
  const canCustomizeStreamLimit = plan?.plan_type === 'team';
  const defaultStreamLimit = Number(plan?.active_video_delivery_limit ?? 0) || 0;

  /**
   * Upstream seeds its wizard (`fs`) from `initialValues` whenever the account
   * already has a team/family plan, so 升级或续费 lands on the current line,
   * traffic, stream limit and team name instead of the defaults.
   */
  const wizardInitialValues = isTeamPlan && plan
    ? {
        orderType: plan.order_type ?? 'global',
        trafficGB: plan.team_traffic_limit ?? undefined,
        teamName: plan.name,
        activeVideoDeliveryLimit: plan.active_video_delivery_limit ?? 0,
      }
    : undefined;

  function openPlanWizard() {
    setWizardOpen(true);
  }

  return (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-7 pb-20">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary">
          <Users className="h-5 w-5" />
        </div>
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            {t.tm_title}
          </h1>
        </div>
      </div>

      <div className="flex flex-col gap-7">
        {loading ? (
          <TeamPlanSkeleton />
        ) : !teamManagementEnabled ? (
          <div
            className="pg-slab flex min-h-48 flex-col items-center justify-center rounded-2xl px-6 py-12 text-center"
            data-testid="team-management-disabled"
            role="status"
          >
            <Users className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
            <p className="mt-4 text-sm font-medium text-foreground">{t.tm_management_disabled}</p>
          </div>
        ) : isTeamPlan && subscription ? (
          <>
            <TeamPlanCard
              subscription={subscription}
              onUpgrade={openPlanWizard}
              isFetching={isFetching}
              onRefresh={reload}
              onEditPlaybackLimit={() => setStreamDialogOpen(true)}
              onDownloadChanged={reload}
            />

            <TeamMemberList
              members={members}
              isTeamPlan={isTeamPlan}
              loading={loading}
              error={error}
              onRetry={() => void load()}
              onCreate={() => setCreateOpen(true)}
              onEdit={setEditMember}
              onRemove={setRemoveMember}
            />
          </>
        ) : !error ? (
          <>
            <TeamPlanEmpty onCreate={openPlanWizard} />
            <TeamMemberList
              members={members}
              isTeamPlan={isTeamPlan}
              loading={loading}
              error={error}
              onRetry={() => void load()}
              onCreate={() => setCreateOpen(true)}
              onEdit={setEditMember}
              onRemove={setRemoveMember}
            />
          </>
        ) : null}
      </div>

      {teamManagementEnabled ? (
        <>
          <CreateMemberDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            defaultActiveVideoDeliveryLimit={defaultStreamLimit}
            canCustomizeActiveVideoDeliveryLimit={canCustomizeStreamLimit}
            onCreated={reload}
          />

          <EditMemberDialog
            member={editMember}
            onClose={() => setEditMember(null)}
            canCustomizeActiveVideoDeliveryLimit={canCustomizeStreamLimit}
            onUpdated={reload}
          />

          <RemoveMemberDialog
            member={removeMember}
            onClose={() => setRemoveMember(null)}
            onRemoved={reload}
          />

          <TeamPlanWizard
            open={wizardOpen}
            onOpenChange={setWizardOpen}
            onSuccess={reload}
            initialValues={wizardInitialValues}
          />

          <TeamStreamLimitDialog
            open={streamDialogOpen}
            onOpenChange={setStreamDialogOpen}
            currentLimit={defaultStreamLimit}
            onSaved={reload}
          />
        </>
      ) : null}
    </div>
  );
}
