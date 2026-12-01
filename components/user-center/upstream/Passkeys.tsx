'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import axios, { type AxiosResponse } from 'axios';
import toast from 'react-hot-toast';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { Fingerprint, KeyRound, MailCheck, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

import {
  UpButton,
  UpChannelPicker,
  UpDialog,
  UpDone,
  UpField,
  UpNotice,
  UpSendPanel,
  UpSlab,
  UpSlabHeader,
  UpSteps,
} from '@/components/user-center/upstream/UpUi';
import { isPasskeyAbort, isRecoveryCode, normalizeCode, splitCeremony } from '@/lib/passkey-client';
import { useSecurityCopy } from '@/context/useSecurityCopy';
import { useLanguage } from '@/context/LanguageContext';
import { localizedApiError } from '@/lib/localized-api-error';

/**
 * Upstream's second security card (`Hs`) plus its two dialogs: the three-step
 * 「添加 Passkey」 wizard (`Ws` + shared `Y`, action step `Gs`) and the removal
 * dialog (`tt`) with its 「可以使用 Passkey」 / 「Passkey 已丢失」 split.
 * Copy, class names and toast wording are transcribed from
 * /tmp/up-assets-1789422361/security-CR0V9N5l.js.
 */

export type PasskeyRow = {
  id: string;
  name: string;
  device_type?: string | null;
  backed_up?: boolean;
  transports?: string[];
  last_used_at?: string | null;
  created_at?: string;
};

type FlowStep = 'identity' | 'recovery' | 'action' | 'done';

type FlowView = {
  flow_id: string;
  step: FlowStep;
  recovery_channels: string[];
  channel?: string | null;
  challenge_id?: string | null;
  requires_totp?: boolean;
};

type CeremonyPayload = Record<string, unknown> & { ceremony_id: string };

/** Upstream resets the whole wizard when the server reports these codes. */
const RESET_CODES = ['SECURITY_OPERATION_EXPIRED', 'SECURITY_OPERATION_STEP_INVALID'];
const TOTP_PATTERN = /^[A-Z0-9]{6}$/;

function apiMessage(error: unknown, fallback: string, locale: ReturnType<typeof useLanguage>['locale']) {
  return localizedApiError(error, locale, fallback);
}

function isFlowReset(error: unknown) {
  if (!axios.isAxiosError<{ error_code?: string | null }>(error)) return false;
  return RESET_CODES.includes(String(error.response?.data?.error_code ?? ''));
}

/** Upstream's `J()`: the payload, or an error carrying the server's own `msg`. */
function payload<T>(res: AxiosResponse<{ ok?: boolean; data?: T }>, fallback: string): T {
  if (!res.data?.ok || res.data.data === undefined) throw new Error(fallback);
  return res.data.data as T;
}

/** Upstream's `ve()`; our routes already return the WebAuthn JSON flat. */
function ceremonyOf(data: CeremonyPayload) {
  return splitCeremony(data);
}

function totpOf(value: string) {
  return value.replace(/\s+/g, '').toUpperCase();
}

/** Upstream's `Ce` empty state, including its optional action slot. */
function UpEmpty({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-5 py-10 text-center">
      <div className="mb-3 flex size-11 items-center justify-center rounded-xl border border-border/70 bg-muted/35 text-muted-foreground">
        {icon ?? <ShieldCheck className="size-5" />}
      </div>
      <p className="font-medium">{title}</p>
      <p className="mt-1 max-w-sm text-sm leading-5 text-muted-foreground">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

interface PasskeysProps {
  items: PasskeyRow[];
  isLoading: boolean;
  hasTotp: boolean;
  hasEmail: boolean;
  recoveryChannels: string[];
  onChanged: () => void | Promise<void>;
}

export default function Passkeys({
  items,
  isLoading,
  hasTotp,
  hasEmail,
  recoveryChannels,
  onChanged,
}: PasskeysProps) {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const [renaming, setRenaming] = useState<PasskeyRow | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<PasskeyRow | null>(null);

  function openRename(row: PasskeyRow) {
    setRenaming(row);
    setRenameValue(row.name);
  }

  async function submitRename() {
    if (!renaming) return;
    const next = renameValue.trim();
    if (!next) {
      toast.error(copy.sec_pk_enter_name);
      return;
    }
    // Upstream closes silently when the name did not actually change.
    if (next === renaming.name) {
      setRenaming(null);
      return;
    }
    setRenameBusy(true);
    try {
      await axios.patch(`/api/user/passkeys/${renaming.id}`, { name: next });
      await onChanged();
      setRenaming(null);
      toast.success(copy.sec_pk_renamed);
    } catch (error) {
      toast.error(apiMessage(error, copy.sec_pk_rename_failed, locale));
    } finally {
      setRenameBusy(false);
    }
  }

  return (
    <>
      <UpSlab>
        <UpSlabHeader
          icon={<Fingerprint className="size-5" />}
          title={copy.sec_pk_title}
          description={copy.sec_pk_description}
          action={
            <UpButton
              size="sm"
              variant="outline"
              className="h-9 rounded-xl border-border/70 bg-background/60 px-3.5 shadow-none active:scale-[0.98]"
              disabled={isLoading}
              onClick={() => setAddOpen(true)}
            >
              <Plus className="size-4" />
              {copy.sec_pk_add}
            </UpButton>
          }
        />

        {isLoading ? (
          <div className="space-y-3 p-5 sm:p-6">
            {[0, 1].map((key) => (
              <div key={key} className="h-[68px] animate-pulse rounded-xl bg-muted/55" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <UpEmpty
            icon={<Fingerprint className="size-5" />}
            title={copy.sec_pk_empty_title}
            description={copy.sec_pk_empty_desc}
            action={
              <UpButton size="sm" variant="outline" className="rounded-xl" onClick={() => setAddOpen(true)}>
                {copy.sec_pk_add_first}
              </UpButton>
            }
          />
        ) : (
          <div className="divide-y divide-border/60">
            {items.map((row) => (
              <div
                key={row.id}
                className="flex items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-muted/20 sm:gap-4 sm:px-6 sm:py-4"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/45 text-muted-foreground">
                    <Fingerprint className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{row.name}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{copy.sec_pk_usage}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
                  <UpButton
                    size="icon"
                    variant="ghost"
                    className="rounded-xl text-muted-foreground"
                    onClick={() => openRename(row)}
                    aria-label={copy.sec_pk_rename_aria.replace('{name}', row.name)}
                  >
                    <Pencil className="size-3.5" />
                  </UpButton>
                  <UpButton
                    size="icon"
                    variant="ghost"
                    className="rounded-xl text-muted-foreground hover:text-destructive"
                    onClick={() => setRemoving(row)}
                    aria-label={copy.sec_pk_remove_aria.replace('{name}', row.name)}
                  >
                    <Trash2 className="size-3.5" />
                  </UpButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </UpSlab>

      {renaming ? (
        <UpDialog
          open
          onClose={() => setRenaming(null)}
          icon={<Pencil className="size-4" />}
          title={copy.sec_pk_rename_title}
          description={copy.sec_pk_rename_desc}
          closeLabel={copy.sec_close_dialog}
          footer={
            <>
              <UpButton variant="ghost" onClick={() => setRenaming(null)} disabled={renameBusy}>
                {copy.sec_cancel}
              </UpButton>
              <UpButton disabled={renameBusy} onClick={submitRename}>
                {renameBusy ? copy.sec_pk_saving : copy.sec_pk_save_name}
              </UpButton>
            </>
          }
        >
          <UpField
            label={copy.sec_pk_name}
            value={renameValue}
            onChange={setRenameValue}
            maxLength={64}
            autoComplete="off"
          />
        </UpDialog>
      ) : null}

      <AddPasskeyDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onChanged={onChanged}
        hasTotp={hasTotp}
        hasPasskey={items.length > 0}
        hasEmail={hasEmail}
      />

      {removing ? (
        <RemovePasskeyDialog
          passkey={removing}
          hasTotp={hasTotp}
          hasEmail={hasEmail}
          recoveryChannels={recoveryChannels}
          onClose={() => setRemoving(null)}
          onChanged={onChanged}
        />
      ) : null}
    </>
  );
}

interface AddPasskeyDialogProps {
  open: boolean;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
  hasTotp: boolean;
  hasPasskey: boolean;
  hasEmail: boolean;
}

/** Upstream's `Ws`: email gate first, otherwise the shared three-step wizard. */
function AddPasskeyDialog({ open, onClose, onChanged, hasTotp, hasPasskey, hasEmail }: AddPasskeyDialogProps) {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const stepLabels = [copy.sec_step_identity, copy.sec_step_recovery, copy.sec_step_action];
  const [flow, setFlow] = useState<FlowView | null>(null);
  const [step, setStep] = useState<FlowStep>('identity');
  const [pending, setPending] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [password, setPassword] = useState('');
  const [totpValue, setTotpValue] = useState('');
  const [channel, setChannel] = useState('email');
  const [challengeId, setChallengeId] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');

  useEffect(() => {
    if (!open) return;
    setFlow(null);
    setStep('identity');
    setPassword('');
    setTotpValue('');
    setChallengeId('');
    setCode('');
    setName('');
    setRegistering(false);
  }, [open]);

  const reset = useCallback((message?: string) => {
    setFlow(null);
    setStep('identity');
    setPassword('');
    setTotpValue('');
    setChallengeId('');
    setCode('');
    if (message) toast.error(message);
  }, []);

  /** Upstream's `I()`: shared pending wrapper + expired-flow reset. */
  async function run<T>(request: Promise<T>, fallback: string): Promise<T | null> {
    setPending(true);
    try {
      return await request;
    } catch (error) {
      if (isFlowReset(error)) {
        reset(apiMessage(error, copy.sec_operation_expired, locale));
        return null;
      }
      toast.error(apiMessage(error, fallback, locale));
      return null;
    } finally {
      setPending(false);
    }
  }

  function adopt(data: FlowView) {
    setFlow(data);
    if (data.step === 'action') {
      setStep('action');
      setChallengeId('');
      setCode('');
      return;
    }
    // The bootstrap flow still sits on the identity step; only a verified
    // identity (or a resumed flow) may advance the wizard.
    if (data.step === 'recovery') {
      setChannel(data.recovery_channels[0] ?? 'email');
      setStep('recovery');
      return;
    }
  }

  async function openFlow() {
    const res = await run(
      axios.post('/api/user/security/flows', { purpose: 'authenticator_bind' }),
      copy.sec_flow_init_failed,
    );
    if (res?.data?.data) adopt(res.data.data as FlowView);
  }

  // The wizard opens without a flow; bootstrap one once the email gate passes.
  useEffect(() => {
    if (!open || flow || !hasEmail) return;
    openFlow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, flow, hasEmail]);

  async function verifyIdentity() {
    if (!flow) return;
    if (!password) {
      toast.error(copy.sec_enter_password);
      return;
    }
    if (hasTotp && !TOTP_PATTERN.test(totpOf(totpValue))) {
      toast.error(copy.sec_enter_totp);
      return;
    }
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/verify-identity`, {
        password,
        totp_code: hasTotp ? totpValue.trim() : undefined,
      }),
      copy.sec_identity_failed,
    );
    if (res?.data?.data) adopt(res.data.data as FlowView);
  }

  /** Upstream's `_e()`: assert with an existing Passkey instead of typing. */
  async function verifyWithPasskey() {
    if (!flow) return;
    setPending(true);
    try {
      const optionsRes = await axios.post('/api/user/security/reauthentication/passkey/options', {
        purpose: 'authenticator_bind',
      });
      const options = payload<CeremonyPayload>(optionsRes, copy.sec_passkey_start_failed);
      const { ceremonyId, optionsJSON } = ceremonyOf(options);
      const credential = await startAuthentication({
        optionsJSON: optionsJSON as unknown as PublicKeyCredentialRequestOptionsJSON,
      });
      const verifyRes = await axios.post('/api/user/security/reauthentication/passkey/verify', {
        purpose: 'authenticator_bind',
        ceremony_id: ceremonyId,
        credential,
      });
      const token = String(
        payload<{ reauthentication_token: string }>(verifyRes, copy.sec_passkey_failed).reauthentication_token,
      );
      const res = await axios.post(`/api/user/security/flows/${flow.flow_id}/verify-identity`, {
        reauthentication_token: token,
      });
      if (res.data?.data) adopt(res.data.data as FlowView);
      else reset(localizedApiError(res.data, locale, copy.sec_identity_failed));
    } catch (error) {
      if (!isPasskeyAbort(error)) toast.error(apiMessage(error, copy.sec_passkey_failed, locale));
    } finally {
      setPending(false);
    }
  }

  async function sendCode() {
    if (!flow) return;
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/send-code`, { channel }),
      copy.sec_send_code_failed,
    );
    if (res?.data?.data) {
      const data = res.data.data as FlowView;
      setFlow(data);
      setChallengeId(String(data.challenge_id ?? ''));
      setCode('');
      toast.success(channel === 'email' ? copy.sec_code_sent_email : copy.sec_code_sent_telegram);
    }
  }

  async function verifyCode() {
    if (!flow) return;
    if (!challengeId || !isRecoveryCode(code)) {
      toast.error(copy.sec_send_and_enter_code);
      return;
    }
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/verify-code`, {
        code,
        challenge_id: challengeId,
      }),
      copy.sec_recovery_verify_failed,
    );
    if (res?.data?.data) {
      adopt(res.data.data as FlowView);
      setStep('action');
    }
  }

  /** Upstream's `Gs` submit: options -> registration -> verify -> close. */
  async function register() {
    if (!flow) return;
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(copy.sec_pk_name_required);
      return;
    }
    setRegistering(true);
    try {
      const optionsRes = await run(
        axios.post('/api/user/passkeys/registration/options', { flow_id: flow.flow_id }),
        copy.sec_pk_register_init_failed,
      );
      if (!optionsRes?.data?.data) return;
      const options = optionsRes.data.data as CeremonyPayload;
      const { ceremonyId, optionsJSON } = ceremonyOf(options);
      const credential = await startRegistration({
        optionsJSON: optionsJSON as unknown as PublicKeyCredentialCreationOptionsJSON,
      });
      const verified = await run(
        axios.post('/api/user/passkeys/registration/verify', {
          flow_id: flow.flow_id,
          ceremony_id: ceremonyId,
          name: trimmed,
          credential,
        }),
        copy.sec_pk_register_failed,
      );
      if (!verified?.data) return;
      toast.success(copy.sec_pk_added);
      await onChanged();
      onClose();
    } catch (error) {
      if (!isPasskeyAbort(error)) toast.error(apiMessage(error, copy.sec_pk_register_failed, locale));
    } finally {
      setRegistering(false);
    }
  }

  if (!hasEmail) {
    return (
      <UpDialog
        open={open}
        onClose={onClose}
        icon={<Fingerprint className="size-4" />}
        title={copy.sec_pk_add}
        description={copy.sec_pk_add_desc}
        closeLabel={copy.sec_close_dialog}
      >
        <UpNotice tone="danger">{copy.sec_pk_bind_email_first}</UpNotice>
      </UpDialog>
    );
  }

  const busy = pending || registering;

  return (
    <UpDialog
      open={open}
      onClose={onClose}
      dismissible={false}
      icon={<ShieldCheck className="size-4" />}
      title={copy.sec_pk_add}
      description={copy.sec_pk_add_dialog_desc}
      closeLabel={copy.sec_close_dialog}
      topStrip={
        step === 'action' ? (
          <div className="border-b border-border/60 px-6 py-4">
            <UpSteps labels={stepLabels} current={2} ariaLabel={copy.sec_progress} />
          </div>
        ) : null
      }
      footer={
        step === 'action' ? (
          <UpButton className="min-w-32" disabled={busy} onClick={register}>
            {busy ? copy.sec_pk_creating : copy.sec_pk_create}
          </UpButton>
        ) : (
          <>
            <span className="mr-auto hidden text-xs text-muted-foreground sm:block">
              {step === 'identity' ? copy.sec_footer_identity : copy.sec_footer_recovery}
            </span>
            <UpButton
              className="min-w-28"
              disabled={pending || (step === 'recovery' && !challengeId)}
              onClick={step === 'identity' ? verifyIdentity : verifyCode}
            >
              {pending ? copy.sec_verifying : copy.sec_continue}
            </UpButton>
          </>
        )
      }
    >
      {step !== 'action' ? (
        <UpSteps
          labels={stepLabels}
          current={step === 'identity' ? 0 : 1}
          ariaLabel={copy.sec_progress}
        />
      ) : null}

      {step === 'identity' ? (
        <div className="space-y-5 pt-1">
          <div className="flex items-start gap-3 rounded-xl border border-border/70 bg-muted/25 p-3.5">
            <KeyRound className="mt-0.5 size-4 shrink-0 text-primary" />
            <p className="text-sm leading-5 text-muted-foreground">
              {copy.sec_identity_hint}
            </p>
          </div>
          <UpField
            label={copy.sec_current_password}
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />
          {hasTotp ? (
            <UpField
              label={copy.sec_totp}
              value={totpValue}
              onChange={setTotpValue}
              maxLength={6}
              inputMode="numeric"
              autoComplete="one-time-code"
            />
          ) : null}
          {hasPasskey ? (
            <UpButton
              type="button"
              variant="outline"
              className="h-11 w-full"
              disabled={pending}
              onClick={verifyWithPasskey}
            >
              <ShieldCheck className="size-4" />
              {copy.sec_use_passkey}
            </UpButton>
          ) : null}
        </div>
      ) : null}

      {step === 'recovery' && flow ? (
        <div className="space-y-5 pt-1">
          <UpDone>{copy.sec_identity_confirmed}</UpDone>
          <div className="space-y-2">
            <p className="text-[13px] font-medium">{copy.sec_choose_recovery}</p>
            <UpChannelPicker
              channels={flow.recovery_channels}
              value={channel}
              disabled={pending}
              onChange={(next) => {
                setChannel(next);
                setChallengeId('');
                setCode('');
              }}
              labels={{ email: copy.sec_channel_email, telegram: copy.sec_channel_telegram }}
            />
          </div>
          <UpSendPanel>
            <div className="flex items-start gap-3">
              <MailCheck className="mt-0.5 size-4 shrink-0 text-primary" />
              <p className="text-sm leading-5 text-muted-foreground">
                {copy.sec_code_expiry}
              </p>
            </div>
            <UpButton
              type="button"
              variant="secondary"
              className="h-10 w-full"
              disabled={pending}
              onClick={sendCode}
            >
              {challengeId ? copy.sec_resend_code : copy.sec_send_code}
            </UpButton>
          </UpSendPanel>
          <UpField
            label={copy.sec_recovery_code}
            value={code}
            onChange={(next) => setCode(next.replace(/\D/g, ''))}
            maxLength={12}
            disabled={!challengeId}
            autoComplete="one-time-code"
            helper={challengeId ? copy.sec_enter_recovery_code : copy.sec_send_code_first}
          />
        </div>
      ) : null}

      {step === 'action' ? (
        <div className="space-y-4">
          <UpDone>{copy.sec_identity_and_recovery_verified}</UpDone>
          <UpField
            label={copy.sec_pk_name}
            value={name}
            onChange={setName}
            placeholder={copy.sec_pk_name_placeholder}
            maxLength={64}
            autoComplete="off"
            helper={copy.sec_pk_name_helper}
          />
          <UpNotice>{copy.sec_pk_register_hint}</UpNotice>
        </div>
      ) : null}
    </UpDialog>
  );
}

type RemovalMode = 'normal' | 'recovery';

interface RemovePasskeyDialogProps {
  passkey: PasskeyRow;
  hasTotp: boolean;
  hasEmail: boolean;
  recoveryChannels: string[];
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}

/**
 * Upstream's `tt` + shared reducer `ee`. The dialog has no flow: the recovery
 * channel code is minted per purpose (`passkey_unbind` when the device can still
 * assert, `passkey_recovery` when the authenticator is lost).
 */
function RemovePasskeyDialog({
  passkey,
  hasTotp,
  hasEmail,
  recoveryChannels,
  onClose,
  onChanged,
}: RemovePasskeyDialogProps) {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const router = useRouter();
  const firstChannel = recoveryChannels[0] ?? 'email';
  const [mode, setMode] = useState<RemovalMode>('normal');
  const [channel, setChannel] = useState(firstChannel);
  const [challengeId, setChallengeId] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [pending, setPending] = useState(false);

  const purpose = mode === 'normal' ? 'passkey_unbind' : 'passkey_recovery';

  function changeMode(next: RemovalMode) {
    setMode(next);
    setChannel(firstChannel);
    setChallengeId('');
    setRecoveryCode('');
    setPassword('');
    setTotpCode('');
  }

  function selectChannel(next: string) {
    setChannel(next);
    setChallengeId('');
    setRecoveryCode('');
  }

  /** Upstream's `f()`: pending wrapper, with abort silenced for ceremonies. */
  async function run(task: () => Promise<void>, fallback: string, silentAbort = false) {
    setPending(true);
    try {
      await task();
    } catch (error) {
      if (!(silentAbort && isPasskeyAbort(error))) toast.error(apiMessage(error, fallback, locale));
    } finally {
      setPending(false);
    }
  }

  async function sendChallenge() {
    await run(async () => {
      const res = await axios.post('/api/user/security/recovery-channel-challenges', {
        channel,
        purpose,
      });
      const data = payload<{ challenge_id: string }>(res, copy.sec_recovery_challenge_failed);
      setChallengeId(data.challenge_id);
      setRecoveryCode('');
      toast.success(channel === 'email' ? copy.sec_code_sent_email : copy.sec_code_sent_telegram);
    }, copy.sec_send_code_failed);
  }

  function requireRecoveryProof() {
    if (!challengeId || !isRecoveryCode(recoveryCode)) {
      toast.error(copy.sec_verify_recovery_first);
      return false;
    }
    return true;
  }

  function requireLoginProof() {
    if (!password) {
      toast.error(copy.sec_enter_password);
      return false;
    }
    if (hasTotp && !TOTP_PATTERN.test(totpOf(totpCode))) {
      toast.error(copy.sec_enter_current_totp);
      return false;
    }
    return true;
  }

  function recoveryProof() {
    return {
      recovery_challenge_id: challengeId,
      recovery_channel: channel,
      recovery_code: recoveryCode,
    };
  }

  /** 「可以使用 Passkey」: recovery code first, then a live assertion. */
  async function removeWithPasskey() {
    if (!requireRecoveryProof()) return;
    await run(async () => {
      const optionsRes = await axios.post(`/api/user/passkeys/${passkey.id}/removal/options`);
      const options = payload<CeremonyPayload>(optionsRes, copy.sec_passkey_start_failed);
      const { ceremonyId, optionsJSON } = ceremonyOf(options);
      const credential = await startAuthentication({
        optionsJSON: optionsJSON as unknown as PublicKeyCredentialRequestOptionsJSON,
      });
      await axios.post(`/api/user/passkeys/${passkey.id}/removal/verify`, {
        ceremony_id: ceremonyId,
        credential,
        ...recoveryProof(),
      });
      toast.success(copy.sec_pk_removed);
      await onChanged();
      onClose();
    }, copy.sec_pk_remove_failed, true);
  }

  /** 「Passkey 已丢失」: password + TOTP + recovery code, then revoke all. */
  async function recoverRemove() {
    if (!requireLoginProof() || !requireRecoveryProof()) return;
    await run(async () => {
      await axios.post(`/api/user/passkeys/${passkey.id}/recover`, {
        password,
        totp_code: hasTotp ? totpCode : undefined,
        ...recoveryProof(),
      });
      toast.success(copy.sec_pk_recovery_removed);
      router.push('/login');
    }, copy.sec_pk_recovery_remove_failed);
  }

  const seg = (target: RemovalMode, label: string) => (
    <UpButton
      type="button"
      size="sm"
      variant="ghost"
      className={
        mode === target
          ? 'border border-border/70 bg-background text-foreground shadow-sm hover:bg-background'
          : 'border border-transparent text-muted-foreground'
      }
      onClick={() => changeMode(target)}
    >
      {label}
    </UpButton>
  );

  return (
    <UpDialog
      open
      onClose={onClose}
      dismissible={false}
      tone="danger"
      icon={<Fingerprint className="size-4" />}
      title={copy.sec_pk_remove_title}
      description={copy.sec_pk_remove_desc.replace('{name}', passkey.name)}
      closeLabel={copy.sec_close_dialog}
      footer={
        hasEmail ? (
          <UpButton
            variant="destructive"
            className="min-w-36"
            disabled={pending}
            onClick={mode === 'recovery' ? recoverRemove : removeWithPasskey}
          >
            {pending ? (
              copy.sec_processing
            ) : mode === 'recovery' ? (
              copy.sec_pk_recover_remove
            ) : (
              <>
                <ShieldCheck className="size-4" />
                {copy.sec_pk_verify_remove}
              </>
            )}
          </UpButton>
        ) : null
      }
    >
      {hasEmail ? (
        <>
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-muted/45 p-1.5">
            {seg('normal', copy.sec_pk_can_use)}
            {seg('recovery', copy.sec_pk_lost)}
          </div>

          {mode === 'recovery' ? (
            <UpNotice tone="warning">
              {copy.sec_pk_lost_warning}
            </UpNotice>
          ) : null}

          <div className="space-y-2">
            <p className="text-[13px] font-medium">{copy.sec_recovery_channel}</p>
            <UpChannelPicker
              channels={recoveryChannels}
              value={channel}
              onChange={selectChannel}
              disabled={pending}
              labels={{ email: copy.sec_channel_email, telegram: copy.sec_channel_telegram }}
            />
          </div>

          <UpSendPanel>
            <UpButton
              className="h-10 w-full"
              variant="secondary"
              disabled={pending}
              onClick={sendChallenge}
            >
              {challengeId ? copy.sec_resend_code : copy.sec_send_code}
            </UpButton>
            <UpField
              label={copy.sec_totp_channel_code.replace(
                '{channel}',
                channel === 'email' ? copy.sec_channel_email : copy.sec_channel_telegram,
              )}
              value={recoveryCode}
              onChange={(next) => setRecoveryCode(next.replace(/\D/g, ''))}
              maxLength={12}
              autoComplete="one-time-code"
            />
          </UpSendPanel>

          {mode === 'normal' ? (
            <UpNotice>{copy.sec_pk_remove_warning}</UpNotice>
          ) : (
            <div className="space-y-4">
              <UpField
                label={copy.sec_current_password}
                type="password"
                value={password}
                onChange={setPassword}
                autoComplete="current-password"
              />
              {hasTotp ? (
                <UpField
                  label={copy.sec_current_totp}
                  value={totpCode}
                  onChange={(next) => setTotpCode(normalizeCode(next))}
                  maxLength={6}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                />
              ) : null}
              {hasTotp ? <UpNotice>{copy.sec_pk_totp_lost_help}</UpNotice> : null}
            </div>
          )}
        </>
      ) : (
        <UpNotice tone="danger">{copy.sec_pk_bind_email_remove}</UpNotice>
      )}
    </UpDialog>
  );
}
