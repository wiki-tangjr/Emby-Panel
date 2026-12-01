'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { startAuthentication } from '@simplewebauthn/browser';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import {
  Clapperboard,
  Copy,
  Globe,
  KeyRound,
  Lock,
  LockOpen,
  Pencil,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { ReactNode } from 'react';

import SegmentedTabs from '@/components/ui/SegmentedTabs';
import {
  UpButton,
  UpDialog,
  UpDone,
  UpField,
  UpNotice,
  UpSlab,
  UpSlabHeader,
  UpSteps,
} from '@/components/user-center/upstream/UpUi';
import { copyText } from '@/lib/client-copy';
import { localizedApiError } from '@/lib/localized-api-error';
import { isPasskeyAbort, splitCeremony } from '@/lib/passkey-client';
import { useLanguage } from '@/context/LanguageContext';
import { useSecurityCopy } from '@/context/useSecurityCopy';

/**
 * Upstream's third security card (`Zs`): every live credential of the account
 * with per-row lock / rename / revoke, plus the API Key creation dialog (`Js`).
 * Copy, structure and hover behaviour are transcribed from
 * /tmp/upchunks/security-CR0V9N5l.js.
 */

export type CredentialType = 'platform' | 'stream' | 'platform_api_key';

type DeviceRow = {
  id: string;
  credential_type: CredentialType;
  device_name: string | null;
  ip: string | null;
  locked: boolean;
  last_active_at: string;
  expires_at: string;
  is_current?: boolean;
};

type ApiKeyResult = { id: string; name: string; token: string; expires_at: string };

type FlowPurpose = 'api_key_create';
type FlowStep = 'identity' | 'recovery' | 'action' | 'done';
type FlowView = {
  flow_id: string;
  step: FlowStep;
  recovery_channels: string[];
  channel?: string | null;
  challenge_id?: string | null;
  requires_totp?: boolean;
};

const CREDENTIAL_ORDER: CredentialType[] = ['platform', 'stream', 'platform_api_key'];

function credentialLabel(
  type: CredentialType,
  labels: Record<CredentialType, string>,
) {
  return labels[type];
}

function CredentialIcon({ type }: { type: CredentialType }) {
  if (type === 'platform_api_key') return <KeyRound className="size-4" />;
  if (type === 'stream') return <Clapperboard className="size-4" />;
  return <Globe className="size-4" />;
}

/** Upstream renders every timestamp with date-fns `yyyy-MM-dd HH:mm`. */
function formatStamp(value: string | null | undefined, fallback: string) {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const RESET_CODES = ['SECURITY_OPERATION_EXPIRED', 'SECURITY_OPERATION_STEP_INVALID'];

function isFlowReset(error: unknown) {
  if (!axios.isAxiosError<{ error_code?: string | null }>(error)) return false;
  return RESET_CODES.includes(String(error.response?.data?.error_code ?? ''));
}

/** Upstream's `Ce` empty state. */
function UpEmpty({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return (
    <div className="flex flex-col items-center px-5 py-10 text-center">
      <div className="mb-3 flex size-11 items-center justify-center rounded-xl border border-border/70 bg-muted/35 text-muted-foreground">
        {icon}
      </div>
      <p className="font-medium">{title}</p>
      <p className="mt-1 max-w-sm text-sm leading-5 text-muted-foreground">{description}</p>
    </div>
  );
}

interface ApiKeyDialogProps {
  open: boolean;
  onClose: () => void;
  hasTotp: boolean;
  hasPasskey: boolean;
  hasEmail: boolean;
}

/**
 * Upstream's `Js`: two hard gates first (no recovery email, then no second
 * factor), otherwise the shared three-step verification wizard whose `action`
 * step collects a name and reveals the one-time token.
 */
function ApiKeyDialog({ open, onClose, hasTotp, hasPasskey, hasEmail }: ApiKeyDialogProps) {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const stepLabels = [copy.sec_step_identity, copy.sec_step_recovery, copy.sec_step_action];
  const [flow, setFlow] = useState<FlowView | null>(null);
  const [step, setStep] = useState<FlowStep>('identity');
  const [pending, setPending] = useState(false);
  const [password, setPassword] = useState('');
  const [totpValue, setTotpValue] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [created, setCreated] = useState<ApiKeyResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setFlow(null);
    setStep('identity');
    setPassword('');
    setTotpValue('');
    setChallengeId('');
    setCode('');
    setName('');
    setCreated(null);
  }, [open]);

  function reset(message?: string) {
    setFlow(null);
    setStep('identity');
    setPassword('');
    setTotpValue('');
    setChallengeId('');
    setCode('');
    if (message) toast.error(message);
  }

  async function run<T>(request: Promise<T>, fallback: string): Promise<T | null> {
    setPending(true);
    try {
      return await request;
    } catch (error) {
      if (isFlowReset(error)) {
        reset(localizedApiError(error, locale, copy.sec_operation_expired));
        return null;
      }
      toast.error(localizedApiError(error, locale, fallback));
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
    setStep(data.step);
  }

  async function openFlow() {
    const res = await run(
      axios.post('/api/user/security/flows', { purpose: 'api_key_create' as FlowPurpose }),
      copy.sec_flow_init_failed,
    );
    if (res?.data?.data) adopt(res.data.data as FlowView);
  }

  // The dialog opens without a flow; bootstrap one once the gates are passed.
  useEffect(() => {
    if (!open || flow || created) return;
    if (!hasEmail || (!hasTotp && !hasPasskey)) return;
    openFlow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, flow, created, hasEmail, hasTotp, hasPasskey]);

  async function verifyIdentity() {
    if (!flow) return;
    if (!password) {
      toast.error(copy.sec_enter_password);
      return;
    }
    if (hasTotp && !/^\d{6}$/.test(totpValue.trim())) {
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

  /**
   * Upstream lets the API Key wizard prove identity with a Passkey instead of
   * the password. The assertion mints a `reauthentication_token` bound to this
   * flow's purpose, which the same verify-identity endpoint then accepts.
   */
  async function verifyIdentityWithPasskey() {
    if (!flow) return;
    const purpose = 'api_key_create';
    setPending(true);
    try {
      const optionsRes = await axios.post('/api/user/security/reauthentication/passkey/options', { purpose });
      const options = optionsRes.data?.data;
      if (!options) throw new Error(localizedApiError(optionsRes.data, locale, copy.sec_passkey_start_failed));
      const { ceremonyId, optionsJSON } = splitCeremony(options as Record<string, unknown> & { ceremony_id: string });
      const credential = await startAuthentication({
        optionsJSON: optionsJSON as unknown as PublicKeyCredentialRequestOptionsJSON,
      });
      const verifyRes = await axios.post('/api/user/security/reauthentication/passkey/verify', {
        purpose,
        ceremony_id: ceremonyId,
        credential,
      });
      const token = String(verifyRes.data?.data?.reauthentication_token ?? '');
      if (!token) throw new Error(localizedApiError(verifyRes.data, locale, copy.sec_passkey_failed));
      const res = await axios.post(`/api/user/security/flows/${flow.flow_id}/verify-identity`, {
        reauthentication_token: token,
      });
      if (res.data?.data) adopt(res.data.data as FlowView);
      else reset(localizedApiError(res.data, locale, copy.sec_identity_failed));
    } catch (error) {
      if (isFlowReset(error)) reset(localizedApiError(error, locale, copy.sec_operation_expired));
      else if (!isPasskeyAbort(error)) toast.error(localizedApiError(error, locale, copy.sec_passkey_failed));
    } finally {
      setPending(false);
    }
  }

  async function sendCode() {
    if (!flow) return;
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/send-code`, {}),
      copy.sec_send_code_failed,
    );
    if (res?.data?.data) {
      const data = res.data.data as FlowView;
      setFlow(data);
      setChallengeId(String(data.challenge_id ?? ''));
      setCode('');
      toast.success(copy.sec_code_sent_email);
    }
  }

  async function verifyCode() {
    if (!flow) return;
    if (!challengeId || !/^\d{6}$/.test(code.trim())) {
      toast.error(copy.sec_send_and_enter_code);
      return;
    }
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/verify-code`, {
        code: code.trim(),
        challenge_id: challengeId,
      }),
      copy.sec_recovery_verify_failed,
    );
    if (res?.data?.data) adopt(res.data.data as FlowView);
  }

  async function submitCreate() {
    if (!flow) return;
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(copy.sec_key_name_required);
      return;
    }
    const res = await run(
      axios.post('/api/user/api-keys', { flow_id: flow.flow_id, name: trimmed }),
      copy.sec_key_create_failed,
    );
    if (res?.data?.data) {
      setCreated(res.data.data as ApiKeyResult);
      toast.success(copy.sec_key_created);
    }
  }

  async function copyKey() {
    if (!created) return;
    if (await copyText(created.token)) toast.success(copy.sec_key_copied);
  }

  const gate = !hasEmail
    ? copy.sec_key_gate_email
    : !hasTotp && !hasPasskey
      ? copy.sec_key_gate_factor
      : null;

  if (gate) {
    return (
      <UpDialog
        open={open}
        onClose={onClose}
        icon={<KeyRound className="size-4" />}
        title={copy.sec_key_title}
        description={copy.sec_key_gate_desc}
        closeLabel={copy.sec_close_dialog}
      >
        <UpNotice tone="danger">{gate}</UpNotice>
      </UpDialog>
    );
  }

  const stepIndex = step === 'identity' ? 0 : step === 'recovery' ? 1 : 2;

  return (
    <UpDialog
      open={open}
      onClose={onClose}
      icon={<ShieldCheck className="size-4" />}
      title={copy.sec_key_title}
      description={copy.sec_key_desc}
      closeLabel={copy.sec_close_dialog}
      footer={
        created ? (
          <UpButton onClick={onClose}>{copy.sec_key_saved}</UpButton>
        ) : step === 'action' ? (
          <UpButton className="min-w-28" disabled={pending} onClick={submitCreate}>
            {pending ? copy.sec_processing : copy.sec_key_create}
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
      {created ? (
        <div className="space-y-4">
          <UpDone>{copy.sec_key_created}</UpDone>
          <UpNotice tone="warning">{copy.sec_key_save_warning}</UpNotice>
          <div className="rounded-xl border border-border/70 bg-muted/25 p-4">
            <div className="flex items-start gap-3">
              <code className="min-w-0 flex-1 break-all text-sm leading-6">{created.token}</code>
              <UpButton
                size="icon-sm"
                variant="outline"
                className="rounded-xl"
                onClick={copyKey}
                aria-label={copy.sec_key_copy}
              >
                <Copy className="size-3.5" />
              </UpButton>
            </div>
          </div>
        </div>
      ) : (
        <>
          {step !== 'action' ? (
            <UpSteps labels={stepLabels} current={stepIndex} ariaLabel={copy.sec_progress} />
          ) : null}

          {step === 'identity' ? (
            <div className="space-y-5 pt-1">
              {/* Same KeyRound hint strip the other two wizards render. */}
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
                  onChange={(next) => setTotpValue(next.replace(/\D/g, '').slice(0, 6))}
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
                  onClick={verifyIdentityWithPasskey}
                >
                  <ShieldCheck className="size-4" />
                  {copy.sec_use_passkey}
                </UpButton>
              ) : null}
            </div>
          ) : null}

          {step === 'recovery' ? (
            <div className="space-y-5 pt-1">
              <UpDone>{copy.sec_identity_confirmed}</UpDone>
              <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-4">
                <UpButton variant="secondary" className="h-10 w-full" disabled={pending} onClick={sendCode}>
                  {challengeId ? copy.sec_resend_code : copy.sec_send_code}
                </UpButton>
              </div>
              <UpField
                label={copy.sec_recovery_code}
                value={code}
                onChange={(next) => setCode(next.replace(/\D/g, '').slice(0, 6))}
                maxLength={6}
                disabled={!challengeId}
                autoComplete="one-time-code"
                inputMode="numeric"
                helper={challengeId ? copy.sec_key_email_code_helper : copy.sec_send_code_first}
              />
            </div>
          ) : null}

          {step === 'action' ? (
            <div className="space-y-4">
              <UpDone>{copy.sec_identity_and_recovery_verified}</UpDone>
              <UpField
                label={copy.sec_key_name}
                value={name}
                onChange={setName}
                maxLength={64}
                placeholder={copy.sec_key_name_placeholder}
                autoComplete="off"
                helper={copy.sec_key_name_helper}
              />
              <UpNotice>{copy.sec_key_notice}</UpNotice>
            </div>
          ) : null}
        </>
      )}
    </UpDialog>
  );
}

interface ActiveSessionsProps {
  hasTotp: boolean;
  hasPasskey: boolean;
  hasEmail: boolean;
}

export default function ActiveSessions({ hasTotp, hasPasskey, hasEmail }: ActiveSessionsProps) {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const credentialLabels: Record<CredentialType, string> = {
    platform: copy.sec_credential_platform,
    stream: copy.sec_credential_stream,
    platform_api_key: copy.sec_credential_api_key,
  };
  const [rows, setRows] = useState<DeviceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lockingId, setLockingId] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<DeviceRow | null>(null);
  const [renaming, setRenaming] = useState<DeviceRow | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [keyOpen, setKeyOpen] = useState(false);
  const [filter, setFilter] = useState<string>('all');

  const load = useCallback(async () => {
    try {
      const res = await axios.get('/api/user/devices');
      setRows((res.data?.data ?? []) as DeviceRow[]);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const availableTypes = useMemo(
    () => CREDENTIAL_ORDER.filter((type) => rows.some((row) => row.credential_type === type)),
    [rows],
  );

  // Upstream snaps the filter back to 全部 when the selected type disappears.
  useEffect(() => {
    if (filter !== 'all' && !rows.some((row) => row.credential_type === filter)) setFilter('all');
  }, [filter, rows]);

  const visible = useMemo(
    () => (filter === 'all' ? rows : rows.filter((row) => row.credential_type === filter)),
    [filter, rows],
  );

  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    try {
      await axios.delete(`/api/user/devices/${revoking.id}`);
      toast.success(copy.sec_sessions_revoked);
      const wasSelf = revoking.is_current;
      setRevoking(null);
      await load();
      // Revoking the session in use leaves no valid credential behind.
      if (wasSelf) window.location.href = '/login';
    } catch (error) {
      toast.error(localizedApiError(error, locale, copy.sec_sessions_revoke_failed));
    } finally {
      setBusy(false);
    }
  }

  async function saveRename() {
    if (!renaming) return;
    const next = renameValue.trim();
    if (!next) {
      toast.error(copy.sec_sessions_name_required);
      return;
    }
    setBusy(true);
    try {
      await axios.patch(`/api/user/devices/${renaming.id}`, { name: next });
      toast.success(copy.sec_sessions_renamed);
      setRenaming(null);
      await load();
    } catch (error) {
      toast.error(localizedApiError(error, locale, copy.sec_sessions_rename_failed));
    } finally {
      setBusy(false);
    }
  }

  async function toggleLock(row: DeviceRow) {
    setLockingId(row.id);
    const fallback = row.locked ? copy.sec_sessions_unlock_failed : copy.sec_sessions_lock_failed;
    try {
      await axios.patch(`/api/user/devices/${row.id}/lock`, { locked: !row.locked });
      toast.success(row.locked ? copy.sec_sessions_unlocked : copy.sec_sessions_locked_toast);
      await load();
    } catch (error) {
      toast.error(localizedApiError(error, locale, fallback));
    } finally {
      setLockingId(null);
    }
  }

  return (
    <>
      <UpSlab>
        <UpSlabHeader
          icon={<Globe className="size-5" />}
          title={copy.sec_sessions_title}
          description={copy.sec_sessions_desc}
          action={
            <UpButton
              size="sm"
              variant="outline"
              className="h-9 rounded-xl border-border/70 bg-background/60 px-3.5 shadow-none active:scale-[0.98]"
              onClick={() => setKeyOpen(true)}
            >
              <KeyRound className="size-4" />
              {copy.sec_sessions_create_key}
            </UpButton>
          }
        />

        {loading ? (
          <div className="space-y-3 p-5 sm:p-6">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-[86px] animate-pulse rounded-xl bg-muted/55" />
            ))}
          </div>
        ) : failed ? (
          <div className="p-5 sm:p-6">
            <UpNotice tone="danger">{copy.sec_sessions_load_failed}</UpNotice>
          </div>
        ) : rows.length === 0 ? (
          <UpEmpty
            icon={<Globe className="size-5" />}
            title={copy.sec_sessions_empty_title}
            description={copy.sec_sessions_empty_desc}
          />
        ) : (
          <>
            {availableTypes.length > 1 ? (
              <div className="border-b border-border/60 px-4 py-3 sm:px-6">
                <div className="no-scrollbar -mx-1 -my-2 overflow-x-auto px-1 py-2">
                  <div className="min-w-max">
                    <SegmentedTabs
                      variant="pill"
                      size="sm"
                      activeKey={filter}
                      onSelect={setFilter}
                      items={[
                        { key: 'all', label: copy.sec_sessions_all, count: rows.length },
                        ...availableTypes.map((type) => ({
                          key: type,
                          label: credentialLabel(type, credentialLabels),
                          count: rows.filter((row) => row.credential_type === type).length,
                        })),
                      ]}
                    />
                  </div>
                </div>
              </div>
            ) : null}

            <div className="divide-y divide-border/60">
              {visible.map((row) => {
                const label = row.device_name || copy.sec_sessions_unnamed;
                return (
                  <div
                    key={row.id}
                    className="flex flex-col items-stretch gap-3 px-4 py-4 transition-colors hover:bg-muted/20 sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:px-6"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/45 text-muted-foreground">
                        <CredentialIcon type={row.credential_type} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-medium">{label}</p>
                          <span className="rounded-md border border-border/60 bg-muted/30 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                            {credentialLabel(row.credential_type, credentialLabels)}
                          </span>
                          {row.locked ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/8 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                              <Lock className="size-3" />
                              {copy.sec_sessions_locked}
                            </span>
                          ) : null}
                          {row.is_current ? (
                            <span className="rounded-md border border-emerald-500/25 bg-emerald-500/8 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
                              {copy.sec_sessions_current}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">{row.ip || copy.sec_sessions_unknown_ip}</p>
                        <div className="mt-2 grid gap-x-5 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
                          <span>
                            {copy.sec_sessions_last_active.replace(
                              '{time}',
                              formatStamp(row.last_active_at, copy.sec_sessions_unknown_time),
                            )}
                          </span>
                          <span>
                            {copy.sec_sessions_expires.replace(
                              '{time}',
                              formatStamp(row.expires_at, copy.sec_sessions_unknown_time),
                            )}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center justify-end gap-1 border-t border-border/50 pt-2 sm:border-0 sm:pt-0">
                      {row.credential_type !== 'platform_api_key' ? (
                        <UpButton
                          size="icon"
                          variant="ghost"
                          className="rounded-xl text-muted-foreground"
                          disabled={lockingId === row.id}
                          onClick={() => toggleLock(row)}
                          aria-label={(row.locked ? copy.sec_sessions_unlock_aria : copy.sec_sessions_lock_aria)
                            .replace('{name}', label)}
                        >
                          {row.locked ? <LockOpen className="size-3.5" /> : <Lock className="size-3.5" />}
                        </UpButton>
                      ) : null}
                      <UpButton
                        size="icon"
                        variant="ghost"
                        className="rounded-xl text-muted-foreground"
                        onClick={() => {
                          setRenaming(row);
                          setRenameValue(row.device_name ?? '');
                        }}
                        aria-label={copy.sec_sessions_rename_aria.replace('{name}', label)}
                      >
                        <Pencil className="size-3.5" />
                      </UpButton>
                      <UpButton
                        size="icon"
                        variant="ghost"
                        className="rounded-xl text-muted-foreground hover:text-destructive"
                        onClick={() => setRevoking(row)}
                        aria-label={copy.sec_sessions_revoke_aria.replace('{name}', label)}
                      >
                        <Trash2 className="size-3.5" />
                      </UpButton>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </UpSlab>

      <UpDialog
        open={revoking !== null}
        onClose={() => !busy && setRevoking(null)}
        icon={<Trash2 className="size-4" />}
        tone="danger"
        title={copy.sec_sessions_revoke_title}
        description={copy.sec_sessions_revoke_desc}
        closeLabel={copy.sec_close_dialog}
        footer={
          <>
            <UpButton variant="ghost" onClick={() => setRevoking(null)} disabled={busy}>
              {copy.sec_cancel}
            </UpButton>
            <UpButton variant="destructive" disabled={busy} onClick={revoke}>
              {busy ? copy.sec_sessions_revoking : copy.sec_sessions_confirm_revoke}
            </UpButton>
          </>
        }
      >
        <UpNotice tone="danger">{copy.sec_sessions_revoke_warning}</UpNotice>
        {revoking ? (
          <div className="rounded-xl border border-border/70 bg-muted/25 p-4">
            <p className="font-medium">{revoking.device_name || copy.sec_sessions_unnamed}</p>
            <p className="mt-1 break-all text-sm text-muted-foreground">
              {revoking.ip || copy.sec_sessions_unknown_ip}
            </p>
            <div className="mt-3 grid gap-1 text-xs text-muted-foreground">
              <span>{credentialLabel(revoking.credential_type, credentialLabels)}</span>
              <span>
                {copy.sec_sessions_expires.replace(
                  '{time}',
                  formatStamp(revoking.expires_at, copy.sec_sessions_unknown_time),
                )}
              </span>
            </div>
          </div>
        ) : null}
      </UpDialog>

      <UpDialog
        open={renaming !== null}
        onClose={() => !busy && setRenaming(null)}
        icon={<Pencil className="size-4" />}
        title={copy.sec_sessions_rename_title}
        description={copy.sec_sessions_rename_desc}
        closeLabel={copy.sec_close_dialog}
        footer={
          <>
            <UpButton variant="ghost" onClick={() => setRenaming(null)} disabled={busy}>
              {copy.sec_cancel}
            </UpButton>
            <UpButton disabled={busy} onClick={saveRename}>
              {busy ? copy.sec_processing : copy.sec_sessions_save_name}
            </UpButton>
          </>
        }
      >
        <UpField
          label={copy.sec_sessions_name}
          value={renameValue}
          onChange={setRenameValue}
          maxLength={64}
          autoComplete="off"
        />
      </UpDialog>

      <ApiKeyDialog
        open={keyOpen}
        onClose={() => {
          setKeyOpen(false);
          load();
        }}
        hasTotp={hasTotp}
        hasPasskey={hasPasskey}
        hasEmail={hasEmail}
      />
    </>
  );
}
