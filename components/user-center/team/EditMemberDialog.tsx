'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { Activity, Key, Loader2 } from 'lucide-react';

import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import {
  UpDialogDescription,
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from '@/components/user-center/upstream/UpDialogShell';
import { UpSectionLabel } from '@/components/user-center/upstream/UpSectionLabel';
import { useTeamCopy } from '@/context/useTeamCopy';
import MemberValidityField, { type ValidityMode } from './MemberValidityField';
import {
  teamPasswordError,
  toExpireAtInput,
  toExpireAtParam,
  translateTeamError,
  validateTeamPassword,
  type TeamMember,
} from './team-shared';

/**
 * Upstream `Ca`: the 编辑成员信息 dialog. Only changed fields are submitted,
 * and the 已用流量 input keeps upstream's guard - editing it together with any
 * other field is rejected because that write has to go through on its own.
 */

const DIALOG_CLASS =
  'flex max-h-[calc(100dvh-1rem)] w-full max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden rounded-2xl border-border/70 bg-popover/92 p-0 shadow-2xl backdrop-blur-xl sm:max-h-[calc(100dvh-2rem)] sm:max-w-md';
const INPUT_CLASS = 'bg-foreground/5 border-foreground/5 rounded-xl h-11';
const FIELD_TITLE_CLASS = 'flex items-center gap-1.5';
const HINT_CLASS = 'text-micro text-muted-foreground';
const SUB_LABEL_CLASS = 'text-micro text-muted-foreground';

interface EditMemberDialogProps {
  /** `null` keeps the dialog closed, like upstream's `member` prop. */
  member: TeamMember | null;
  onClose: () => void;
  canCustomizeActiveVideoDeliveryLimit: boolean;
  onUpdated?: () => void;
}

export default function EditMemberDialog({
  member,
  onClose,
  canCustomizeActiveVideoDeliveryLimit,
  onUpdated,
}: EditMemberDialogProps) {
  const t = useTeamCopy();
  const [mode, setMode] = useState<ValidityMode>('days');
  const [days, setDays] = useState<number | ''>('');
  const [expireAt, setExpireAt] = useState('');
  const [renewDay, setRenewDay] = useState<number | ''>(1);
  const [trafficLimit, setTrafficLimit] = useState<number | ''>(0);
  const [trafficUsed, setTrafficUsed] = useState<number | ''>(0);
  const [password, setPassword] = useState('');
  const [streamLimit, setStreamLimit] = useState<number | ''>(0);
  const [pending, setPending] = useState(false);

  const originalExpireAt = member ? toExpireAtInput(member.expireDate) : '';

  // Upstream re-seeds every field from `member` whenever the dialog target
  // changes (its effect keys off `member?.id`). Keying off the whole object
  // would wipe in-progress edits on every parent re-render.
  useEffect(() => {
    if (!member) return;
    setTrafficLimit(member.trafficLimit ?? 0);
    setTrafficUsed(member.trafficUsed ?? 0);
    setMode('days');
    setDays('');
    setExpireAt(toExpireAtInput(member.expireDate));
    setRenewDay(member.renewDay ?? 1);
    setPassword('');
    setStreamLimit(member.activeVideoDeliveryLimit ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member?.id]);

  async function submit() {
    if (!member) return;

    if (password) {
      const passwordError = validateTeamPassword(password);
      if (passwordError) {
        toast.error(teamPasswordError(passwordError, t));
        return;
      }
    }

    const usedChanged = Number(trafficUsed) !== member.trafficUsed;
    const streams = Number(streamLimit);
    const streamChanged =
      canCustomizeActiveVideoDeliveryLimit && streams !== (member.activeVideoDeliveryLimit ?? 0);
    const resetDay = Number(renewDay);
    const renewChanged = resetDay !== (member.renewDay ?? 1);
    const dayCount = typeof days === 'number' ? days : 0;
    const validityChanged =
      mode === 'days' ? dayCount !== 0 : expireAt !== originalExpireAt;
    const limitChanged = Number(trafficLimit) !== member.trafficLimit;
    // Upstream refuses a combined write: the traffic-usage reset has to land
    // on its own request.
    const otherChanged =
      Boolean(password) || validityChanged || renewChanged || limitChanged || streamChanged;

    if (usedChanged && otherChanged) {
      toast.error(t.tm_traffic_used_separate);
      return;
    }
    if (
      mode === 'days' &&
      dayCount !== 0 &&
      (!Number.isInteger(dayCount) || dayCount < -1096 || dayCount > 1096)
    ) {
      toast.error(t.tm_adjust_days_error);
      return;
    }
    if (mode === 'expireAt' && !expireAt) {
      toast.error(t.tm_select_member_expiry);
      return;
    }
    if (!Number.isInteger(resetDay) || resetDay < 1 || resetDay > 31) {
      toast.error(t.tm_reset_day_error);
      return;
    }
    const limit = typeof trafficLimit === 'number' ? trafficLimit : 0;
    if (limit !== member.trafficLimit && (limit < 1 || limit > 4096)) {
      toast.error(t.tm_total_quota_error);
      return;
    }
    if (
      canCustomizeActiveVideoDeliveryLimit &&
      (streamLimit === '' || !Number.isInteger(streams) || streams < 0 || streams > 64)
    ) {
      toast.error(t.tm_stream_limit_error);
      return;
    }
    const used = typeof trafficUsed === 'number' ? trafficUsed : 0;
    if (used !== member.trafficUsed && (used < 0 || used > 4096000)) {
      toast.error(t.tm_used_traffic_error);
      return;
    }

    setPending(true);
    try {
      // The API resolves and authorizes the local member id; upstream IDs stay
      // server-side and are used only by the adapter.
      await axios.put(`/api/members/${member.id}`, {
        password: password || undefined,
        ...(mode === 'days' && dayCount !== 0
          ? { days: dayCount }
          : mode === 'expireAt' && validityChanged
            ? { expireAt: toExpireAtParam(expireAt) }
            : {}),
        renewDay: renewChanged ? resetDay : undefined,
        trafficLimit: limitChanged ? limit : undefined,
        trafficUsed: usedChanged ? used : undefined,
        activeVideoDeliveryLimit: streamChanged ? streams : undefined,
      });
      toast.success(t.tm_update_member_success);
      onUpdated?.();
      onClose();
    } catch (error) {
      toast.error(translateTeamError(error, t, t.tm_update_member_failed));
    } finally {
      setPending(false);
    }
  }

  return (
    <UpDialogShell
      open={Boolean(member)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={DIALOG_CLASS}
    >
      <UpDialogHeader className="shrink-0 border-b border-foreground/8 px-5 py-4 pr-12 text-left sm:px-6">
        <UpDialogTitle>{t.tm_edit_member_title}</UpDialogTitle>
        <UpDialogDescription>
          {t.tm_editing_member.replace('{name}', member?.username ?? '')}
        </UpDialogDescription>
      </UpDialogHeader>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5">
        {canCustomizeActiveVideoDeliveryLimit ? (
          <div className="space-y-2">
            <UpSectionLabel as="label" className={FIELD_TITLE_CLASS}>
              <Activity className="h-3.5 w-3.5" />
              {t.tm_simultaneous_streams}
            </UpSectionLabel>
            <div className="space-y-1.5">
              <UpInput
                type="number"
                placeholder={t.tm_stream_placeholder}
                value={streamLimit}
                onChange={(event) =>
                  setStreamLimit(event.target.value === '' ? '' : parseInt(event.target.value, 10))
                }
                min={0}
                max={64}
                className={INPUT_CLASS}
              />
              <p className={HINT_CLASS}>{t.tm_member_stream_hint}</p>
            </div>
          </div>
        ) : null}

        <div className="space-y-2">
          <UpSectionLabel as="label" className={FIELD_TITLE_CLASS}>
            <Key className="h-3.5 w-3.5" />
            {t.tm_reset_password}
          </UpSectionLabel>
          <UpInput
            type="text"
            placeholder={t.tm_password_unchanged_placeholder}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={INPUT_CLASS}
            autoComplete="new-password"
          />
        </div>

        <MemberValidityField
          label={t.tm_adjust_validity}
          mode={mode}
          onModeChange={setMode}
          days={days}
          onDaysChange={setDays}
          expireAt={expireAt}
          onExpireAtChange={setExpireAt}
          allowNegativeDays
        />

        <div className="space-y-2">
          <UpSectionLabel as="label" className={FIELD_TITLE_CLASS}>
            <Activity className="h-3.5 w-3.5" />
            {t.tm_traffic_control}
          </UpSectionLabel>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className={SUB_LABEL_CLASS}>{t.tm_total_quota_gb}</div>
              <UpInput
                type="number"
                value={trafficLimit === '' ? '' : trafficLimit}
                onChange={(event) =>
                  setTrafficLimit(event.target.value === '' ? '' : parseInt(event.target.value, 10))
                }
                min={1}
                max={4096}
                className={INPUT_CLASS}
              />
            </div>
            <div className="space-y-1.5">
              <div className={`flex items-center justify-between ${SUB_LABEL_CLASS}`}>
                <span>{t.tm_used_mb}</span>
                <button
                  type="button"
                  onClick={() => setTrafficUsed(0)}
                  className="text-primary hover:text-primary/80 transition-colors"
                >
                  {t.tm_reset_to_zero}
                </button>
              </div>
              <UpInput
                type="number"
                value={trafficUsed === '' ? '' : trafficUsed}
                onChange={(event) =>
                  setTrafficUsed(event.target.value === '' ? '' : parseInt(event.target.value, 10))
                }
                min={0}
                max={4096000}
                className={INPUT_CLASS}
              />
            </div>
          </div>
          <div className="mt-3 space-y-1.5">
            <div className={SUB_LABEL_CLASS}>{t.tm_monthly_traffic_reset_day}</div>
            <UpInput
              type="number"
              value={renewDay === '' ? '' : renewDay}
              onChange={(event) =>
                setRenewDay(event.target.value === '' ? '' : parseInt(event.target.value, 10))
              }
              min={1}
              max={31}
              className={INPUT_CLASS}
            />
          </div>
        </div>
      </div>

      <UpDialogFooter className="shrink-0 border-t border-foreground/8 bg-background/80 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl sm:px-6 sm:py-4">
        <UpButton className="h-11 w-full rounded-xl active:scale-[0.98]" onClick={submit} disabled={pending}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
          {t.tm_confirm_edit}
        </UpButton>
      </UpDialogFooter>
    </UpDialogShell>
  );
}
