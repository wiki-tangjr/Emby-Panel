'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { Copy, Eye, EyeOff, Loader2 } from 'lucide-react';

import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import {
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from '@/components/user-center/upstream/UpDialogShell';
import { UpSectionLabel } from '@/components/user-center/upstream/UpSectionLabel';
import { copyText } from '@/lib/client-copy';
import { useTeamCopy } from '@/context/useTeamCopy';
import MemberValidityField, {
  defaultExpireAt,
  type ValidityMode,
} from './MemberValidityField';
import {
  teamPasswordError,
  toExpireAtParam,
  translateTeamError,
  validateTeamPassword,
} from './team-shared';

/**
 * Upstream `Ma`: the 添加新成员 dialog. Every field, hint and toast string is
 * taken from the bundle; only the network call differs (our own
 * `POST /api/team/members` instead of the upstream mutation hook).
 */

const DIALOG_CLASS =
  'flex max-h-[calc(100dvh-1rem)] w-full max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden rounded-2xl border-border/70 bg-popover/92 p-0 shadow-2xl backdrop-blur-xl sm:max-h-[calc(100dvh-2rem)] sm:max-w-md';
const INPUT_CLASS = 'h-11 rounded-xl border-foreground/5 bg-foreground/5';
const ICON_BUTTON_CLASS =
  'flex h-10 w-9 items-center justify-center rounded-lg text-foreground/40 transition-colors hover:bg-foreground/5 hover:text-foreground/70 disabled:opacity-30';

interface CreateMemberDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Upstream `defaultActiveVideoDeliveryLimit`: the plan's current value. */
  defaultActiveVideoDeliveryLimit: number;
  /** Upstream `canCustomizeActiveVideoDeliveryLimit`: team plans only. */
  canCustomizeActiveVideoDeliveryLimit: boolean;
  onCreated?: () => void;
}

export default function CreateMemberDialog({
  open,
  onOpenChange,
  defaultActiveVideoDeliveryLimit,
  canCustomizeActiveVideoDeliveryLimit,
  onCreated,
}: CreateMemberDialogProps) {
  const t = useTeamCopy();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mode, setMode] = useState<ValidityMode>('days');
  const [days, setDays] = useState<number | ''>(30);
  const [expireAt, setExpireAt] = useState(() => defaultExpireAt(30));
  const [trafficLimit, setTrafficLimit] = useState<number | ''>(300);
  const [renewDay, setRenewDay] = useState<number | ''>(new Date().getDate());
  const [streamLimit, setStreamLimit] = useState<number | ''>(
    defaultActiveVideoDeliveryLimit,
  );
  const [pending, setPending] = useState(false);

  // Upstream resets the form each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setStreamLimit(defaultActiveVideoDeliveryLimit);
    setMode('days');
    setDays(30);
    setExpireAt(defaultExpireAt(30));
  }, [open, defaultActiveVideoDeliveryLimit]);

  async function submit() {
    const trimmedName = name.trim();
    const trimmedPassword = password.trim();
    setName(trimmedName);
    setPassword(trimmedPassword);

    if (!trimmedName || trimmedName.length < 3 || trimmedName.length > 16) {
      toast.error(t.tm_username_length_error);
      return;
    }
    const passwordError = validateTeamPassword(trimmedPassword);
    if (passwordError) {
      toast.error(teamPasswordError(passwordError, t));
      return;
    }
    const dayCount = Number(days);
    if (mode === 'days' && (!Number.isInteger(dayCount) || dayCount < 1 || dayCount > 1096)) {
      toast.error(t.tm_validity_days_error);
      return;
    }
    if (mode === 'expireAt' && !expireAt) {
      toast.error(t.tm_select_member_expiry);
      return;
    }
    const resetDay = Number(renewDay);
    if (!Number.isInteger(resetDay) || resetDay < 1 || resetDay > 31) {
      toast.error(t.tm_reset_day_error);
      return;
    }
    const limit = Number(trafficLimit) || 0;
    if (limit < 1 || limit > 4096) {
      toast.error(t.tm_traffic_limit_error);
      return;
    }
    const streams = Number(streamLimit);
    if (
      canCustomizeActiveVideoDeliveryLimit &&
      (streamLimit === '' || !Number.isInteger(streams) || streams < 0 || streams > 64)
    ) {
      toast.error(t.tm_stream_limit_error);
      return;
    }

    setPending(true);
    try {
      await axios.post('/api/team/members', {
        name: trimmedName,
        password: trimmedPassword,
        ...(mode === 'days' ? { days: dayCount } : { expireAt: toExpireAtParam(expireAt) }),
        renewDay: resetDay,
        trafficLimit: limit,
        // Omitted means "inherit the plan default"; the API keeps that as null.
        activeVideoDeliveryLimit: canCustomizeActiveVideoDeliveryLimit ? streams : undefined,
      });
      toast.success(t.tm_create_member_success);
      onOpenChange(false);
      setName('');
      setPassword('');
      onCreated?.();
    } catch (error) {
      toast.error(translateTeamError(error, t, t.tm_create_member_failed));
    } finally {
      setPending(false);
    }
  }

  return (
    <UpDialogShell open={open} onOpenChange={onOpenChange} className={DIALOG_CLASS}>
      <UpDialogHeader className="shrink-0 border-b border-foreground/8 px-5 py-4 pr-12 text-left sm:px-6">
        <UpDialogTitle>{t.tm_add_member_title}</UpDialogTitle>
      </UpDialogHeader>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5">
        <div className="space-y-1.5">
          <UpSectionLabel as="label">{t.tm_username}</UpSectionLabel>
          <div className="relative">
            <UpInput
              placeholder={t.tm_username_placeholder}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={`${INPUT_CLASS} pr-12`}
              minLength={3}
              maxLength={16}
              autoComplete="off"
            />
            <button
              type="button"
              onClick={async () => {
                const copied = await copyText(name);
                if (copied) toast.success(t.tm_username_copied);
                else toast.error(t.tm_copy_failed);
              }}
              disabled={!name}
              className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-foreground/40 transition-colors hover:bg-foreground/5 hover:text-foreground/70 disabled:opacity-30"
              aria-label={t.tm_copy_username_aria}
            >
              <Copy className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <UpSectionLabel as="label">{t.tm_initial_password}</UpSectionLabel>
          <div className="relative">
            <UpInput
              type={showPassword ? 'text' : 'password'}
              placeholder={t.tm_password_placeholder}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={`${INPUT_CLASS} pr-20`}
              autoComplete="new-password"
            />
            <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center">
              <button
                type="button"
                onClick={async () => {
                  const copied = await copyText(password);
                  if (copied) toast.success(t.tm_password_copied);
                  else toast.error(t.tm_copy_failed);
                }}
                disabled={!password}
                className={ICON_BUTTON_CLASS}
                aria-label={t.tm_copy_password_aria}
              >
                <Copy className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                className={ICON_BUTTON_CLASS}
                aria-label={showPassword ? t.tm_hide_password : t.tm_show_password}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>

        <MemberValidityField
          label={t.tm_member_validity}
          mode={mode}
          onModeChange={setMode}
          days={days}
          onDaysChange={setDays}
          expireAt={expireAt}
          onExpireAtChange={setExpireAt}
        />

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <UpSectionLabel as="label">{t.tm_traffic_limit_gb}</UpSectionLabel>
            <UpInput
              type="number"
              value={trafficLimit}
              onChange={(event) =>
                setTrafficLimit(event.target.value === '' ? '' : parseInt(event.target.value, 10))
              }
              min={1}
              max={4096}
              className={`${INPUT_CLASS} rounded-xl h-11`}
            />
          </div>
          <div className="space-y-1.5">
            <UpSectionLabel as="label">{t.tm_monthly_reset_day}</UpSectionLabel>
            <UpInput
              type="number"
              value={renewDay}
              onChange={(event) =>
                setRenewDay(event.target.value === '' ? '' : parseInt(event.target.value, 10))
              }
              min={1}
              max={31}
              className={`${INPUT_CLASS} rounded-xl h-11`}
            />
          </div>
        </div>

        {canCustomizeActiveVideoDeliveryLimit ? (
          <div className="space-y-1.5">
            <UpSectionLabel as="label">{t.tm_simultaneous_streams}</UpSectionLabel>
            <UpInput
              type="number"
              value={streamLimit}
              onChange={(event) =>
                setStreamLimit(event.target.value === '' ? '' : parseInt(event.target.value, 10))
              }
              min={0}
              max={64}
              className={`${INPUT_CLASS} rounded-xl h-11`}
            />
            <p className="text-micro text-muted-foreground">
              {t.tm_default_stream_hint}
            </p>
          </div>
        ) : null}
      </div>

      <UpDialogFooter className="shrink-0 border-t border-foreground/8 bg-background/80 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl sm:px-6 sm:py-4">
        <UpButton className="h-11 w-full rounded-xl active:scale-[0.98]" onClick={submit} disabled={pending}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
          {t.tm_create_member_account}
        </UpButton>
      </UpDialogFooter>
    </UpDialogShell>
  );
}
