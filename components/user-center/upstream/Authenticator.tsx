'use client';

import { useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { ShieldCheck, Smartphone } from 'lucide-react';

import UpQrCode from '@/components/user-center/upstream/UpQrCode';
import {
  UpButton,
  UpChannelPicker,
  UpDialog,
  UpDone,
  UpField,
  UpNotice,
  UpSendPanel,
} from '@/components/user-center/upstream/UpUi';
import {
  useStandaloneProof,
  type ChallengeView,
} from '@/components/user-center/upstream/useStandaloneProof';
import { useSecurityCopy } from '@/context/useSecurityCopy';
import { useLanguage } from '@/context/LanguageContext';
import { expectOk, unwrapEnvelope, unwrapOk } from '@/lib/client-api';

/**
 * Upstream's two authenticator dialogs, transcribed from
 * /tmp/up-assets-1789422361/security-CR0V9N5l.js:
 *
 * - `$s` 「启用动态验证码」: recovery code first (`authenticator-challenges`,
 *   purpose pinned server-side), then `requireLoginProof("base")`, then
 *   `POST totp/initiate`. Note it asks for no recovery-channel *choice* when the
 *   account has no email at all - it renders the danger notice instead.
 * - `st` 「移除动态验证码」: `requireLoginProof(hasPasskey ? "password-passkey" :
 *   "password-only")` then the recovery code (`totp_unbind`), then
 *   `POST totp/unbind`. It deliberately never asks for a live code, so losing
 *   the phone cannot trap the user on a channel they want to delete.
 *
 * Both dialogs set `onInteractOutside` / `onEscapeKeyDown` to `preventDefault`
 * upstream, which is our `dismissible={false}`.
 */

type TotpChallenge = { secret: string; qr_url: string; otpauth_url?: string };

interface EnableDialogProps {
  recoveryChannels: string[];
  hasTotp: boolean;
  hasPasskey: boolean;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}

/** Upstream's `$s`. */
export function EnableAuthenticatorDialog({
  recoveryChannels,
  hasTotp,
  hasPasskey,
  onClose,
  onChanged,
}: EnableDialogProps) {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const [secret, setSecret] = useState('');
  const [otpauthUrl, setOtpauthUrl] = useState('');
  const [code, setCode] = useState('');

  const proof = useStandaloneProof({
    open: true,
    resetKey: 'totp',
    channels: recoveryChannels,
    initialMode: 'base',
    hasTotp,
    // Upstream's `issueChallenge: (w) => De(w)` - only the channel is sent, the
    // purpose is pinned to `authenticator_bind` by the route itself.
    issueChallenge: async (channel) => {
      const res = await axios.post('/api/user/security/authenticator-challenges', { channel });
      return unwrapEnvelope<ChallengeView>(res, copy.sec_recovery_challenge_failed, locale);
    },
    reauthenticationPurpose: () => 'authenticator_bind',
    messages: {
      sendFailed: copy.sec_recovery_challenge_failed,
      sentEmail: copy.sec_code_sent_email,
      sentTelegram: copy.sec_code_sent_telegram,
      passkeyFailed: copy.sec_passkey_failed,
      passkeySuccess: copy.sec_passkey_success,
      verifyRecoveryFirst: copy.sec_verify_recovery_first,
      passwordOrPasskey: copy.sec_enter_password_or_passkey,
      passwordRequired: copy.sec_enter_password,
      totpRequired: copy.sec_enter_current_totp,
      passkeyRequired: copy.sec_passkey_required,
    },
  });

  /** Upstream's `f()`: recovery proof, then login proof, then issue the secret. */
  async function generateSecret() {
    if (!proof.requireRecoveryProof()) return;
    if (!proof.requireLoginProof('base', { totp: copy.sec_enter_totp })) return;
    await proof.run(async () => {
      const data = await unwrapOk<TotpChallenge>(
        axios.post('/api/user/totp/initiate', {
          ...proof.liveLoginProof(),
          ...proof.recoveryProof(),
        }),
        copy.sec_totp_init_failed,
        locale,
      );
      setSecret(data.secret);
      // Upstream renders `qr_url` client-side with qr-code-styling, so ours is
      // the otpauth string rather than a pre-rendered image.
      setOtpauthUrl(data.otpauth_url || data.qr_url);
    }, copy.sec_totp_bind_failed, true);
  }

  /** Upstream's `b()`. */
  async function confirmEnable() {
    if (!/^\d{6}$/.test(code)) {
      toast.error(copy.sec_enter_totp);
      return;
    }
    await proof.run(async () => {
      await expectOk(axios.post('/api/user/totp/verify', { totp_code: code }), copy.sec_totp_bind_failed, locale);
      toast.success(copy.sec_totp_enabled);
      await onChanged();
      onClose();
    }, copy.sec_totp_bind_failed);
  }

  const channelLabel = proof.channel === 'email' ? copy.sec_channel_email : copy.sec_channel_telegram;

  return (
    <UpDialog
      open
      onClose={onClose}
      dismissible={false}
      closeLabel={copy.sec_close_dialog}
      icon={<Smartphone className="size-4" />}
      title={copy.sec_totp_enable_title}
      description={copy.sec_totp_enable_desc}
      footer={
        secret ? (
          <UpButton className="min-w-28" disabled={proof.pending} onClick={confirmEnable}>
            {proof.pending ? copy.sec_verifying : copy.sec_totp_confirm_enable}
          </UpButton>
        ) : (
          <UpButton className="min-w-28" disabled={proof.pending} onClick={generateSecret}>
            {proof.pending ? copy.sec_processing : copy.sec_totp_generate_secret}
          </UpButton>
        )
      }
    >
      {recoveryChannels.length === 0 ? (
        <UpNotice tone="danger">{copy.sec_totp_bind_email_first}</UpNotice>
      ) : secret ? (
        <>
          <UpNotice>{copy.sec_totp_scan_qr}</UpNotice>
          <UpQrCode value={otpauthUrl} />
          <div className="rounded-xl border border-border/70 bg-muted/30 p-3">
            <p className="mb-1 text-xs font-medium text-muted-foreground">{copy.sec_totp_manual_key}</p>
            <code className="block break-all text-xs">{secret}</code>
          </div>
          <UpField
            label={copy.sec_totp_authenticator_code}
            value={code}
            onChange={(next) => setCode(next.replace(/\D/g, '').slice(0, 6))}
            maxLength={6}
            inputMode="numeric"
            autoComplete="one-time-code"
          />
        </>
      ) : (
        <>
          <div className="space-y-2">
            <p className="text-[13px] font-medium">{copy.sec_recovery_channel}</p>
            <UpChannelPicker
              channels={recoveryChannels}
              value={proof.channel}
              onChange={proof.selectChannel}
              disabled={proof.pending}
              labels={{ email: copy.sec_channel_email, telegram: copy.sec_channel_telegram }}
            />
          </div>

          <UpSendPanel>
            <UpButton
              className="h-10 w-full"
              variant="secondary"
              disabled={proof.pending}
              onClick={() => proof.sendChallenge()}
            >
              {proof.challenge
                ? copy.sec_resend_code
                : proof.channel === 'email'
                  ? copy.sec_totp_send_email_code
                  : copy.sec_totp_send_telegram_code}
            </UpButton>
            <UpField
              label={copy.sec_totp_channel_code.replace('{channel}', channelLabel)}
              value={proof.recoveryCode}
              onChange={proof.setRecoveryCode}
              maxLength={12}
              autoComplete="one-time-code"
            />
          </UpSendPanel>

          {proof.reauthenticationToken ? (
            <UpDone>{copy.sec_passkey_identity_verified}</UpDone>
          ) : (
            <div className="space-y-4">
              <UpField
                label={copy.sec_current_password}
                type="password"
                value={proof.password}
                onChange={proof.setPassword}
                autoComplete="current-password"
              />
              {hasTotp ? (
                <UpField
                  label={copy.sec_current_totp}
                  value={proof.totpCode}
                  onChange={proof.setTotpCode}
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
                  disabled={proof.pending}
                  onClick={proof.verifyWithPasskey}
                >
                  <ShieldCheck className="size-4" />
                  {copy.sec_use_passkey}
                </UpButton>
              ) : null}
            </div>
          )}
        </>
      )}
    </UpDialog>
  );
}

interface RemoveDialogProps {
  hasPasskey: boolean;
  hasEmail: boolean;
  recoveryChannels: string[];
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}

/** Upstream's `st`. */
export function RemoveAuthenticatorDialog({
  hasPasskey,
  hasEmail,
  recoveryChannels,
  onClose,
  onChanged,
}: RemoveDialogProps) {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const proof = useStandaloneProof({
    open: true,
    channels: recoveryChannels,
    initialMode: 'unbind',
    // Upstream hardcodes `hasTotp: !0` here: the dialog only opens when an
    // authenticator is bound, and its login proof never asks for a live code.
    hasTotp: true,
    issueChallenge: async (channel) => {
      const res = await axios.post('/api/user/security/recovery-channel-challenges', {
        channel,
        purpose: 'totp_unbind',
      });
      return unwrapEnvelope<ChallengeView>(res, copy.sec_recovery_challenge_failed, locale);
    },
    reauthenticationPurpose: () => 'totp_unbind',
    messages: {
      sendFailed: copy.sec_recovery_challenge_failed,
      sentEmail: copy.sec_code_sent_email,
      sentTelegram: copy.sec_code_sent_telegram,
      passkeyFailed: copy.sec_passkey_failed,
      passkeySuccess: copy.sec_passkey_success,
      verifyRecoveryFirst: copy.sec_verify_recovery_first,
      passwordOrPasskey: copy.sec_enter_password_or_passkey,
      passwordRequired: copy.sec_enter_password,
      totpRequired: copy.sec_enter_current_totp,
      passkeyRequired: copy.sec_passkey_required,
    },
  });

  async function remove() {
    if (!proof.requireLoginProof(hasPasskey ? 'password-passkey' : 'password-only')) return;
    if (!proof.requireRecoveryProof()) return;
    await proof.run(async () => {
      await expectOk(
        axios.post('/api/user/totp/unbind', {
          password: proof.password,
          reauthentication_token: proof.reauthenticationToken || undefined,
          ...proof.recoveryProof(),
        }),
        copy.sec_totp_remove_failed,
        locale,
      );
      toast.success(copy.sec_totp_removed);
      await onChanged();
      onClose();
    }, copy.sec_totp_remove_failed);
  }

  return (
    <UpDialog
      open
      onClose={onClose}
      dismissible={false}
      closeLabel={copy.sec_close_dialog}
      tone="danger"
      icon={<Smartphone className="size-4" />}
      title={copy.sec_totp_remove_title}
      description={hasPasskey ? copy.sec_totp_remove_desc_passkey : copy.sec_totp_remove_desc}
      footer={
        hasEmail ? (
          <UpButton variant="destructive" className="min-w-28" disabled={proof.pending} onClick={remove}>
            {proof.pending ? copy.sec_processing : copy.sec_totp_remove_action}
          </UpButton>
        ) : null
      }
    >
      {hasEmail ? (
        <>
          <UpNotice tone="warning">{copy.sec_totp_remove_warning}</UpNotice>

          <div className="space-y-2">
            <p className="text-[13px] font-medium">{copy.sec_recovery_channel}</p>
            <UpChannelPicker
              channels={recoveryChannels}
              value={proof.channel}
              onChange={proof.selectChannel}
              disabled={proof.pending}
              labels={{ email: copy.sec_channel_email, telegram: copy.sec_channel_telegram }}
            />
          </div>

          <UpSendPanel>
            <UpButton
              className="h-10 w-full"
              variant="secondary"
              disabled={proof.pending}
              onClick={() => proof.sendChallenge()}
            >
              {proof.challenge ? copy.sec_resend_code : copy.sec_send_code}
            </UpButton>
            <UpField
              label={copy.sec_totp_channel_code.replace(
                '{channel}',
                proof.channel === 'email' ? copy.sec_channel_email : copy.sec_channel_telegram,
              )}
              value={proof.recoveryCode}
              onChange={proof.setRecoveryCode}
              maxLength={12}
              autoComplete="one-time-code"
            />
          </UpSendPanel>

          <UpField
            label={copy.sec_current_password}
            type="password"
            value={proof.password}
            onChange={proof.setPassword}
            autoComplete="current-password"
          />

          {hasPasskey ? (
            proof.reauthenticationToken ? (
              <UpDone>{copy.sec_passkey_verified}</UpDone>
            ) : (
              <UpButton
                type="button"
                variant="outline"
                className="h-11 w-full"
                disabled={proof.pending}
                onClick={proof.verifyWithPasskey}
              >
                <ShieldCheck className="size-4" />
                {copy.sec_verify_passkey}
              </UpButton>
            )
          ) : null}
        </>
      ) : (
        <UpNotice tone="danger">{copy.sec_totp_bind_email_remove}</UpNotice>
      )}
    </UpDialog>
  );
}
