'use client';

import { useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { ExternalLink, Send, ShieldCheck } from 'lucide-react';

import {
  UpButton,
  UpDialog,
  UpDone,
  UpField,
  UpNotice,
} from '@/components/user-center/upstream/UpUi';
import {
  useStandaloneProof,
  type ChallengeView,
} from '@/components/user-center/upstream/useStandaloneProof';
import { useSecurityCopy } from '@/context/useSecurityCopy';
import { useLanguage } from '@/context/LanguageContext';
import { unwrapEnvelope, unwrapOk } from '@/lib/client-api';
import { externalLinkProps, safeHref } from '@/lib/safe-link';

/**
 * Upstream's 「添加 Telegram」 dialog `et`
 * (/tmp/up-assets-1789422361/security-CR0V9N5l.js, offset ~38522).
 *
 * Unlike 「解绑 Telegram」 (`at`, which drives the three-step wizard with
 * purpose `telegram_unbind`), adding is a *single screen*: the login proof and
 * the recovery-email code are collected inline and posted together to
 * `tg/bind-link`, which answers with the one-time `token`. The user then opens
 * the bot deep link, Telegram delivers `/start bind<token>` to our webhook, and
 * this page is refreshed to pick up the binding.
 *
 * The dialog is not dismissible upstream (`onInteractOutside` /
 * `onEscapeKeyDown` both `preventDefault`), because an abandoned half-proof
 * would leave a stale challenge row behind.
 */
type BindLink = { token: string; bot_username: string; bind_url?: string };

interface TelegramBindDialogProps {
  /** Upstream's `existing`: the profile snapshot the card already has. */
  existing: { email?: string | null };
  hasTotp: boolean;
  hasPasskey: boolean;
  onClose: () => void;
}

export default function TelegramBindDialog({ existing, hasTotp, hasPasskey, onClose }: TelegramBindDialogProps) {
  const copy = useSecurityCopy();
  const { locale } = useLanguage();
  const [link, setLink] = useState<BindLink | null>(null);

  const proof = useStandaloneProof({
    open: true,
    // Upstream resets on `existing.email ?? ""`, so a profile refresh mid-dialog
    // starts the proof over instead of keeping a code for the wrong address.
    resetKey: existing.email ?? '',
    // The credential being added can never vouch for itself: email only.
    channels: ['email'],
    initialMode: 'recovery-channel-change',
    hasTotp,
    issueChallenge: async () => {
      const res = await axios.post('/api/user/security/recovery-channel-challenges', {
        channel: 'email',
        purpose: 'recovery_channel_change',
      });
      return unwrapEnvelope<ChallengeView>(res, copy.sec_tg_email_code_failed, locale);
    },
    reauthenticationPurpose: () => 'recovery_channel_change',
    messages: {
      sendFailed: copy.sec_tg_email_code_failed,
      sentEmail: copy.sec_code_sent_email,
      sentTelegram: copy.sec_code_sent_telegram,
      passkeyFailed: copy.sec_passkey_failed,
      passkeySuccess: copy.sec_passkey_success,
      verifyRecoveryFirst: copy.sec_tg_verify_email_first,
      passwordOrPasskey: copy.sec_enter_password_or_passkey,
      passwordRequired: copy.sec_enter_password,
      totpRequired: copy.sec_enter_current_totp,
      passkeyRequired: copy.sec_passkey_required,
    },
  });

  /** Upstream's `n()`: login proof, then recovery proof, then mint the link. */
  async function requestBindLink() {
    if (!proof.requireLoginProof('base', { totp: copy.sec_enter_totp })) return;
    if (!proof.requireRecoveryProof(copy.sec_tg_verify_email_first)) return;
    await proof.run(async () => {
      const data = await unwrapOk<BindLink>(
        axios.post('/api/user/telegram/bind-link', {
          ...proof.liveLoginProof(),
          current_challenge_id: proof.challenge?.challenge_id ?? '',
          current_channel: 'email',
          current_code: proof.recoveryCode,
        }),
        copy.sec_tg_bind_link_failed,
        locale,
      );
      setLink({ token: data.token, bot_username: data.bot_username });
      toast.success(copy.sec_tg_verify_complete);
    }, copy.sec_tg_bind_link_failed);
  }

  /** Upstream hardcodes its bot; ours comes from the response. */
  function openTelegram() {
    if (!link) return;
    const href = safeHref(link.bind_url) || safeHref(`https://t.me/${link.bot_username}?start=bind${link.token}`);
    if (!href) {
      toast.error(copy.sec_tg_bind_link_failed);
      return;
    }
    window.open(href, externalLinkProps(href).target, 'noopener,noreferrer');
  }

  return (
    <UpDialog
      open
      onClose={onClose}
      dismissible={false}
      closeLabel={copy.sec_close_dialog}
      icon={<Send className="size-4" />}
      title={copy.sec_tg_add_title}
      description={copy.sec_tg_add_desc}
      footer={
        existing.email ? (
          <UpButton
            type="button"
            className="min-w-36"
            disabled={proof.pending}
            onClick={link ? openTelegram : requestBindLink}
          >
            {link ? (
              <>
                {copy.sec_tg_open}
                <ExternalLink className="size-4" />
              </>
            ) : proof.pending ? (
              copy.sec_verifying
            ) : (
              copy.sec_tg_verify_continue
            )}
          </UpButton>
        ) : null
      }
    >
      {existing.email ? (
        <>
          {proof.reauthenticationToken ? (
            <UpDone>{copy.sec_passkey_identity_verified}</UpDone>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-xl border border-border/70 bg-muted/25 p-3.5">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
                <p className="text-sm leading-5 text-muted-foreground">
                  {copy.sec_tg_add_hint}
                </p>
              </div>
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

          <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-4">
            <p className="text-[13px] font-medium">{copy.sec_verify_recovery_email}</p>
            <UpButton
              type="button"
              variant="secondary"
              className="h-10 w-full"
              disabled={proof.pending}
              onClick={() => proof.sendChallenge(copy.sec_tg_email_code_failed, copy.sec_code_sent_email)}
            >
              {proof.challenge ? copy.sec_resend_code : copy.sec_send_email_code}
            </UpButton>
            <UpField
              label={copy.sec_totp_channel_code.replace('{channel}', copy.sec_channel_email)}
              value={proof.recoveryCode}
              onChange={proof.setRecoveryCode}
              maxLength={12}
              autoComplete="one-time-code"
            />
          </div>

          {link ? (
            <UpNotice tone="success">
              {copy.sec_tg_added_notice}
            </UpNotice>
          ) : null}
        </>
      ) : (
        <UpNotice tone="danger">{copy.sec_tg_bind_email_first}</UpNotice>
      )}
    </UpDialog>
  );
}
