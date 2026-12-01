'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import { startAuthentication } from '@simplewebauthn/browser';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { Fingerprint, KeyRound, Mail, MailCheck, Send, ShieldCheck, Smartphone } from 'lucide-react';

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
  UpSlabRow,
  UpSteps,
  UpHint,
} from '@/components/user-center/upstream/UpUi';
import ActiveSessions from '@/components/user-center/upstream/ActiveSessions';
import Passkeys, { type PasskeyRow } from '@/components/user-center/upstream/Passkeys';
import TelegramBindDialog from '@/components/user-center/upstream/TelegramBind';
import TelegramGuideBanner from '@/components/user-center/TelegramGuideBanner';
import {
  EnableAuthenticatorDialog,
  RemoveAuthenticatorDialog,
} from '@/components/user-center/upstream/Authenticator';
import { validateLocalPassword } from '@/lib/password-policy';
import { isPasskeyAbort, splitCeremony } from '@/lib/passkey-client';
import { useSecurityCopy } from '@/context/useSecurityCopy';
import { useLanguage } from '@/context/LanguageContext';
import { localizedApiError } from '@/lib/localized-api-error';

type SecurityUser = {
  id: number;
  username: string;
  email?: string | null;
  telegramId?: string | null;
  totp_enabled?: boolean;
  recovery_channels?: string[];
};

type FlowStep = 'identity' | 'recovery' | 'action' | 'done';
type FlowPurpose =
  | 'password_change'
  | 'recovery_channel_change'
  | 'telegram_unbind';

type FlowView = {
  flow_id: string;
  step: FlowStep;
  purpose: FlowPurpose;
  recovery_channels: string[];
  channel?: string | null;
  challenge_id?: string | null;
  requires_totp?: boolean;
};

type WizardKey = 'password' | 'email' | 'telegram_unbind' | null;
type TotpDialog = 'enable' | 'remove' | null;

/** Upstream resets the whole wizard when the server reports these codes. */
const RESET_CODES = ['SECURITY_OPERATION_EXPIRED', 'SECURITY_OPERATION_STEP_INVALID'];
const CODE_PATTERN = /^\d{6}$/;
/** 「稍后再说」的本次会话记忆键。 */
const TG_GUIDE_DISMISS_KEY = 'tg-bind-guide-dismissed';
/** One purpose per wizard entry point, mirroring upstream's dialog registry. */
const PURPOSE_BY_KEY: Record<Exclude<WizardKey, null>, FlowPurpose> = {
  password: 'password_change',
  email: 'recovery_channel_change',
  telegram_unbind: 'telegram_unbind',
};

function apiMessage(error: unknown, fallback: string, locale: ReturnType<typeof useLanguage>['locale']) {
  return localizedApiError(error, locale, fallback);
}

function isFlowReset(error: unknown) {
  if (!axios.isAxiosError<{ error_code?: string | null }>(error)) return false;
  return RESET_CODES.includes(String(error.response?.data?.error_code ?? ''));
}

export default function UserSecurityPage() {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const stepLabels = [copy.sec_step_identity, copy.sec_step_recovery, copy.sec_step_action];
  const [user, setUser] = useState<SecurityUser | null>(null);
  const [loading, setLoading] = useState(true);

  // Flow wizard state, mirroring upstream's single `Y` dialog component.
  const [wizard, setWizard] = useState<WizardKey>(null);
  const [flow, setFlow] = useState<FlowView | null>(null);
  const [step, setStep] = useState<FlowStep>('identity');
  const [pending, setPending] = useState(false);
  const [password, setPassword] = useState('');
  const [totpValue, setTotpValue] = useState('');
  const [channel, setChannel] = useState('email');
  const [challengeId, setChallengeId] = useState('');
  const [code, setCode] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const codeInputRef = useRef<HTMLInputElement>(null);

  // Upstream keeps these three outside the wizard: 「添加 Telegram」 is its own
  // single-screen dialog, and so are the two authenticator dialogs.
  const [telegramDialog, setTelegramDialog] = useState(false);
  const [totpDialog, setTotpDialog] = useState<TotpDialog>(null);

  // 后台「启用 Telegram 绑定引导」(enable_tg_bind_guide)。该键是 `=== 'true'`
  // 口径：未保存 = 关，所以横幅默认不出现，避免给不想引导的运营者造成噪声。
  const [tgGuide, setTgGuide] = useState<{ enabled: boolean; groupUrl: string; channelUrl: string } | null>(null);
  const [tgGuideDismissed, setTgGuideDismissed] = useState(false);

  const hasTotp = Boolean(user?.totp_enabled);
  /** 引导三条件：后台开着、本人未绑定、本次会话没点过「稍后再说」。 */
  const showTgGuide = Boolean(
    !loading && user && !user.telegramId && tgGuide?.enabled && !tgGuideDismissed,
  );
  const recoveryChannels = useMemo<string[]>(() => user?.recovery_channels ?? [], [user]);
  const isRebind = wizard === 'email';
  const isTelegramUnbind = wizard === 'telegram_unbind';
  const dialogTitle =
    wizard === 'password'
      ? copy.sec_dialog_change_password
      : isTelegramUnbind
        ? copy.sec_dialog_unbind_telegram
        : isRebind
          ? user?.email
            ? copy.sec_dialog_change_email
            : copy.sec_dialog_bind_email
          : '';

  const loadUser = useCallback(async () => {
    const res = await axios.get('/api/auth/me');
    setUser((res.data?.user ?? null) as SecurityUser | null);
  }, []);

  // Upstream keeps the Passkey list in its own query (`["passkeys"]`) and the
  // security card reads `T.length > 0` to decide `hasPasskey`.
  const [passkeys, setPasskeys] = useState<PasskeyRow[]>([]);
  const [passkeysLoading, setPasskeysLoading] = useState(true);
  const [sessionsNonce, setSessionsNonce] = useState(0);

  const loadPasskeys = useCallback(async () => {
    try {
      const res = await axios.get('/api/user/passkeys');
      setPasskeys((res.data?.data ?? []) as PasskeyRow[]);
    } catch {
      setPasskeys([]);
    } finally {
      setPasskeysLoading(false);
    }
  }, []);

  const hasPasskey = passkeys.length > 0;

  /** Upstream's `k()`: a Passkey change invalidates me, passkeys and devices. */
  const refreshSecurity = useCallback(async () => {
    setSessionsNonce((value) => value + 1);
    await Promise.all([loadUser().catch(() => undefined), loadPasskeys()]);
  }, [loadUser, loadPasskeys]);

  useEffect(() => {
    loadUser()
      .catch(() => toast.error(copy.sec_security_info_failed))
      .finally(() => setLoading(false));
  }, [copy.sec_security_info_failed, loadUser]);

  useEffect(() => {
    loadPasskeys();
  }, [loadPasskeys]);

  // 绑定引导只在未绑定时才有意义，所以等 /api/auth/me 回来再决定要不要发这个请求。
  useEffect(() => {
    if (loading || user?.telegramId) return;
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((response) => response.json())
      .then((config: Record<string, string>) => {
        setTgGuide({
          enabled: config.enable_tg_bind_guide === 'true',
          groupUrl: config.tg_group_url || '',
          channelUrl: config.tg_channel_url || '',
        });
      })
      .catch(() => undefined);
    // 「稍后再说」只压到本次标签页会话结束：换设备/换标签页仍可被引导一次。
    try {
      setTgGuideDismissed(sessionStorage.getItem(TG_GUIDE_DISMISS_KEY) === '1');
    } catch {
      // sessionStorage 在隐私模式下可能抛错，忽略即回落到「不压」的行为。
    }
    return () => controller.abort();
  }, [loading, user?.telegramId]);

  const dismissTgGuide = useCallback(() => {
    setTgGuideDismissed(true);
    try {
      sessionStorage.setItem(TG_GUIDE_DISMISS_KEY, '1');
    } catch {
      /* 同上，写不进去就只是本次渲染内生效 */
    }
  }, []);

  // Reset the wizard on every open, exactly like upstream's effect on `open`.
  useEffect(() => {
    if (!wizard) return;
    setFlow(null);
    setStep('identity');
    setPassword('');
    setTotpValue('');
    setChallengeId('');
    setCode('');
    setNewEmail('');
    setNewPassword('');
    setConfirmPassword('');
    setChannel(recoveryChannels[0] ?? 'email');
  }, [wizard, recoveryChannels]);

  /** Focus the code field once a challenge exists, matching upstream. */
  useEffect(() => {
    if (challengeId) codeInputRef.current?.focus();
  }, [challengeId]);

  async function resetWizard(message?: string) {
    setFlow(null);
    setStep('identity');
    setPassword('');
    setTotpValue('');
    setChallengeId('');
    setCode('');
    if (message) toast.error(message);
  }

  function closeWizard() {
    setWizard(null);
  }

  /** Run one flow hop, mapping upstream's error codes onto reset behaviour. */
  async function run<T>(request: Promise<T>, fallback: string): Promise<T | null> {
    setPending(true);
    try {
      return await request;
    } catch (error) {
      if (isFlowReset(error)) {
        await resetWizard(apiMessage(error, copy.sec_operation_expired, locale));
        return null;
      }
      toast.error(apiMessage(error, fallback, locale));
      return null;
    } finally {
      setPending(false);
    }
  }

  function adoptFlow(data: FlowView) {
    setFlow(data);
    setStep(data.step);
    if (data.step === 'action') {
      // Whatever challenge proved the previous step is already consumed, so the
      // action panel must start from a clean slate (a rebind needs a fresh code).
      setChallengeId('');
      setCode('');
      return;
    }
    setChannel(data.recovery_channels[0] ?? data.channel ?? 'email');
  }

  async function openFlow(key: Exclude<WizardKey, null>) {
    setWizard(key);
    const purpose: FlowPurpose = PURPOSE_BY_KEY[key];
    const res = await run(axios.post('/api/user/security/flows', { purpose }), copy.sec_flow_init_failed);
    if (res?.data?.data) adoptFlow(res.data.data as FlowView);
    // A rejected open leaves no flow to drive the wizard; closing beats showing
    // an inert dialog whose buttons can do nothing.
    else setWizard(null);
  }

  async function verifyIdentity() {
    if (!flow) return;
    if (!password) {
      toast.error(copy.sec_enter_password);
      return;
    }
    if (hasTotp && !CODE_PATTERN.test(totpValue.trim())) {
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
    if (res?.data?.data) adoptFlow(res.data.data as FlowView);
  }

  /**
   * Upstream's `_e()`: an assertion with an already-bound Passkey replaces the
   * password step. The token is purpose-bound, so it can only unlock the flow
   * that asked for it.
   */
  async function verifyIdentityWithPasskey() {
    if (!flow) return;
    setPending(true);
    try {
      const purpose = flow.purpose;
      const optionsRes = await axios.post('/api/user/security/reauthentication/passkey/options', {
        purpose,
      });
      const options = optionsRes.data?.data;
      if (!options) throw new Error(apiMessage(optionsRes.data, copy.sec_passkey_start_failed, locale));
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
      if (res.data?.data) adoptFlow(res.data.data as FlowView);
      else await resetWizard(localizedApiError(res.data, locale, copy.sec_identity_failed));
    } catch (error) {
      if (!isPasskeyAbort(error)) toast.error(apiMessage(error, copy.sec_passkey_failed, locale));
    } finally {
      setPending(false);
    }
  }

  async function sendRecoveryCode() {
    if (!flow) return;
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/send-code`, { channel }),
      copy.sec_send_code_failed,
    );
    if (res?.data?.data) {
      const data = res.data.data as FlowView & { masked_target?: string };
      setFlow(data);
      setChallengeId(String(data.challenge_id ?? ''));
      setCode('');
      // Upstream names the channel it actually delivered to.
      toast.success(data.channel === 'telegram' ? copy.sec_code_sent_telegram : copy.sec_code_sent_email);
    }
  }

  async function verifyRecoveryCode() {
    if (!flow) return;
    if (!challengeId || !CODE_PATTERN.test(code.trim())) {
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
    if (res?.data?.data) adoptFlow(res.data.data as FlowView);
  }

  async function sendNewEmailCode() {
    if (!flow || !newEmail) return;
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/send-code`, { new_email: newEmail }),
      copy.sec_new_email_code_failed,
    );
    if (res?.data?.data) {
      const data = res.data.data as FlowView;
      setFlow(data);
      setChallengeId(String(data.challenge_id ?? ''));
      setCode('');
      toast.success(copy.sec_new_email_code_sent);
    }
  }

  async function submitPasswordChange() {
    if (!flow) return;
    const byteError = validateLocalPassword(newPassword, { label: 'new' });
    if (byteError) {
      toast.error(byteError);
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(copy.sec_password_mismatch);
      return;
    }
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/complete`, { new_password: newPassword }),
      copy.sec_password_update_failed,
    );
    if (res) {
      // Upstream revokes other sessions here; ours keeps them alive so media
      // clients do not drop mid-playback, hence the shorter toast.
      toast.success(copy.sec_password_updated);
      await loadUser();
      closeWizard();
    }
  }

  async function submitEmailChange() {
    if (!flow) return;
    if (!CODE_PATTERN.test(code.trim())) {
      toast.error(copy.sec_enter_six_digit_code);
      return;
    }
    const res = await run(
      axios.post(`/api/user/security/flows/${flow.flow_id}/complete`, {
        code: code.trim(),
        challenge_id: challengeId,
      }),
      copy.sec_email_update_failed,
    );
    if (res) {
      toast.success(user?.email ? copy.sec_email_changed : copy.sec_email_bound);
      await loadUser();
      closeWizard();
    }
  }

  /**
   * The bot webhook writes `telegramId` behind our back, so closing the dialog
   * re-reads the profile: upstream's card does the same via `onChanged`.
   */
  async function closeTelegramDialog() {
    setTelegramDialog(false);
    await loadUser().catch(() => undefined);
  }

  async function submitTelegramUnbind() {
    if (!flow) return;
    const res = await run(
      axios.post('/api/user/telegram/unbind', { flow_id: flow.flow_id }),
      copy.sec_telegram_unbind_failed,
    );
    if (res) {
      toast.success(copy.sec_telegram_unbound);
      // Clear the card immediately after the confirmed mutation. The profile
      // refresh below remains the source of truth, but the local update keeps
      // the action state and row label in sync before that request resolves.
      setUser((current) => (current ? { ...current, telegramId: null } : current));
      await loadUser();
      closeWizard();
    }
  }

  // The action step replaces the verification panels, like upstream's `action`.
  const showSteps = step !== 'action' && wizard !== null;
  const blockedPasswordChange = wizard === 'password' && step === 'action' && recoveryChannels.length === 0;
  const footerHint = step === 'identity' ? copy.sec_footer_identity : copy.sec_footer_recovery;

  return (
    <div className="user-security-scope w-full space-y-5 pb-10 sm:space-y-6 sm:pb-14">
      <AnimatePresence initial={false}>
        {showTgGuide ? (
          <TelegramGuideBanner
            groupUrl={tgGuide?.groupUrl ?? ''}
            channelUrl={tgGuide?.channelUrl ?? ''}
            hasEmail={Boolean(user?.email)}
            onBind={() => setTelegramDialog(true)}
            onDismiss={dismissTgGuide}
          />
        ) : null}
      </AnimatePresence>
      <UpSlab>
        <UpSlabHeader
          icon={<Fingerprint className="size-5" />}
          title={copy.sec_source_identity}
          description={copy.sec_identity_description}
        />
        <div className="grid divide-y divide-border/60 sm:grid-cols-2 sm:divide-y-0 sm:[&>*:nth-child(n+3)]:border-t sm:[&>*:nth-child(odd)]:border-r [&>*]:border-border/60">
          <UpSlabRow
            icon={<KeyRound className="size-5" />}
            title={copy.sec_password}
            description={copy.sec_password_description}
            value={copy.sec_set}
            action={copy.sec_edit}
            disabled={loading}
            onAction={() => openFlow('password')}
          />
          <UpSlabRow
            icon={<Mail className="size-5" />}
            title={copy.sec_recovery_email}
            description={copy.sec_recovery_email_description}
            value={loading ? copy.sec_loading : user?.email || copy.sec_unbound}
            configured={Boolean(user?.email)}
            action={user?.email ? copy.sec_change : copy.sec_bind}
            disabled={loading}
            onAction={() => openFlow('email')}
          />
          <UpSlabRow
            icon={<Send className="size-5" />}
            title={copy.sec_telegram}
            description={copy.sec_telegram_description}
            value={loading ? copy.sec_loading : user?.telegramId ? `ID ${user.telegramId}` : copy.sec_unbound}
            configured={Boolean(user?.telegramId)}
            action={user?.telegramId ? copy.sec_unbind : copy.sec_add}
            disabled={loading}
            onAction={() => (user?.telegramId ? openFlow('telegram_unbind') : setTelegramDialog(true))}
          />
          <UpSlabRow
            icon={<Smartphone className="size-5" />}
            title={copy.sec_totp}
            description={copy.sec_totp_description}
            value={loading ? copy.sec_loading : hasTotp ? copy.sec_enabled : copy.sec_disabled}
            configured={hasTotp}
            action={hasTotp ? copy.sec_remove : copy.sec_enable}
            disabled={loading}
            onAction={() => setTotpDialog(hasTotp ? 'remove' : 'enable')}
          />
        </div>
      </UpSlab>

      {/* Upstream's card order: 身份与恢复 -> Passkeys -> 会话. The nonce remount
          re-runs ActiveSessions' own device fetch after a Passkey change. */}
      <Passkeys
        items={passkeys}
        isLoading={passkeysLoading}
        hasTotp={hasTotp}
        hasEmail={Boolean(user?.email)}
        recoveryChannels={recoveryChannels}
        onChanged={refreshSecurity}
      />

      <ActiveSessions
        key={sessionsNonce}
        hasTotp={hasTotp}
        hasPasskey={hasPasskey}
        hasEmail={Boolean(user?.email)}
      />

      <UpDialog
        open={wizard !== null}
        onClose={closeWizard}
        icon={<ShieldCheck className="size-4" />}
        title={dialogTitle}
        closeLabel={copy.sec_close_dialog}
        description={
          wizard === 'password'
            ? copy.sec_dialog_password_desc
            : isTelegramUnbind
              ? copy.sec_dialog_unbind_telegram_desc
              : user?.email
                ? copy.sec_dialog_rebind_email_desc
                : copy.sec_dialog_bind_email_desc
        }
        topStrip={
          step === 'action' ? (
            <div className="border-b border-border/60 px-6 py-4">
              <UpSteps labels={stepLabels} current={2} ariaLabel={copy.sec_progress} />
            </div>
          ) : null
        }
        footer={
          step === 'action' ? (
            isTelegramUnbind ? (
              <UpButton variant="destructive" className="min-w-28" disabled={pending} onClick={submitTelegramUnbind}>
                {pending ? copy.sec_processing : copy.sec_dialog_unbind_telegram}
              </UpButton>
            ) : (
              <UpButton
                className="min-w-28"
                disabled={pending || blockedPasswordChange}
                onClick={isRebind ? submitEmailChange : submitPasswordChange}
              >
                {pending
                  ? isRebind ? copy.sec_confirming : copy.sec_submitting
                  : isRebind
                    ? user?.email ? copy.sec_dialog_change_email : copy.sec_dialog_bind_email
                    : copy.sec_update_password}
              </UpButton>
            )
          ) : (
            <>
              <span className="mr-auto hidden text-xs text-muted-foreground sm:block">{footerHint}</span>
              <UpButton
                className="min-w-28"
                disabled={pending || (step === 'recovery' && !challengeId)}
                onClick={step === 'identity' ? verifyIdentity : verifyRecoveryCode}
              >
                {pending ? copy.sec_verifying : copy.sec_continue}
              </UpButton>
            </>
          )
        }
      >
        {showSteps ? (
          <UpSteps
            labels={stepLabels}
            current={step === 'identity' ? 0 : 1}
            ariaLabel={copy.sec_progress}
          />
        ) : null}

        {step === 'identity' ? (
          <div className="space-y-5 pt-1">
            {/* Upstream's hint strip uses KeyRound, not the Send icon `UpHint` carries. */}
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
            <div className="space-y-2">
              <p className="text-[13px] font-medium">{copy.sec_choose_recovery}</p>
              <UpChannelPicker
                channels={flow?.recovery_channels?.length ? flow.recovery_channels : recoveryChannels}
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
              <UpHint icon={MailCheck} bordered={false}>
                {copy.sec_code_expiry}
              </UpHint>
              <UpButton
                type="button"
                variant="secondary"
                className="h-10 w-full"
                disabled={pending}
                onClick={sendRecoveryCode}
              >
                {challengeId ? copy.sec_resend_code : copy.sec_send_code}
              </UpButton>
            </UpSendPanel>
            <UpField
              label={copy.sec_recovery_code}
              value={code}
              onChange={(next) => setCode(next.replace(/\D/g, '').slice(0, 12))}
              maxLength={12}
              disabled={!challengeId}
              inputRef={codeInputRef}
              autoComplete="one-time-code"
              helper={challengeId ? copy.sec_enter_recovery_code : copy.sec_send_code_first}
            />
          </div>
        ) : null}

        {step === 'action' && wizard === 'password' ? (
          blockedPasswordChange ? (
            <UpNotice tone="danger">{copy.sec_bind_recovery_first}</UpNotice>
          ) : (
            <div className="space-y-5 pt-1">
              <UpDone>{copy.sec_identity_and_recovery_confirmed}</UpDone>
              <UpField
                label={copy.sec_new_password}
                type="password"
                value={newPassword}
                onChange={setNewPassword}
                autoComplete="new-password"
                helper={copy.sec_password_change_revokes}
              />
              <UpField
                label={copy.sec_confirm_password}
                type="password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                autoComplete="new-password"
              />
            </div>
          )
        ) : null}

        {step === 'action' && isTelegramUnbind ? (
          <div className="space-y-5 pt-1">
            <UpDone>{copy.sec_identity_and_recovery_verified}</UpDone>
            <UpNotice tone="danger">
              {copy.sec_unbind_telegram_warning}
            </UpNotice>
          </div>
        ) : null}

        {step === 'action' && isRebind ? (
          <div className="space-y-5 pt-1">
            <UpDone>{user?.email ? copy.sec_existing_recovery_verified : copy.sec_identity_confirmed}</UpDone>
            <UpField
              label={copy.sec_new_email}
              type="email"
              value={newEmail}
              onChange={(next) => {
                setNewEmail(next);
                setChallengeId('');
                setCode('');
              }}
              disabled={pending}
              autoComplete="email"
            />
            <UpSendPanel>
              <UpNotice>{copy.sec_new_email_code_expiry}</UpNotice>
              <UpButton
                type="button"
                variant="secondary"
                className="h-10 w-full"
                disabled={pending || !newEmail}
                onClick={sendNewEmailCode}
              >
                {challengeId ? copy.sec_resend_code : copy.sec_send_new_email_code}
              </UpButton>
            </UpSendPanel>
            <UpField
              label={copy.sec_new_email_code}
              value={code}
              onChange={(next) => setCode(next.replace(/\D/g, '').slice(0, 12))}
              maxLength={12}
              disabled={!challengeId || pending}
              inputRef={codeInputRef}
              autoComplete="one-time-code"
              helper={challengeId ? copy.sec_enter_new_email_code : copy.sec_send_code_first}
            />
          </div>
        ) : null}
      </UpDialog>

      {/* Upstream's `et`: a single-screen dialog, not a wizard. Closing it
          re-reads the profile so the bot webhook's write shows up immediately. */}
      {telegramDialog ? (
        <TelegramBindDialog
          existing={{ email: user?.email }}
          hasTotp={hasTotp}
          hasPasskey={hasPasskey}
          onClose={closeTelegramDialog}
        />
      ) : null}

      {/* Upstream's `$s` / `st`: the authenticator dialogs collect their own
          recovery code and login proof, so they own all of that state. */}
      {totpDialog === 'enable' ? (
        <EnableAuthenticatorDialog
          recoveryChannels={user?.email ? recoveryChannels : []}
          hasTotp={hasTotp}
          hasPasskey={hasPasskey}
          onClose={() => setTotpDialog(null)}
          onChanged={refreshSecurity}
        />
      ) : null}

      {totpDialog === 'remove' ? (
        <RemoveAuthenticatorDialog
          hasPasskey={hasPasskey}
          hasEmail={Boolean(user?.email)}
          recoveryChannels={recoveryChannels}
          onClose={() => setTotpDialog(null)}
          onChanged={refreshSecurity}
        />
      ) : null}
    </div>
  );
}
