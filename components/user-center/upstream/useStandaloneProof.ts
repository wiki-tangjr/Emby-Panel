'use client';

import { useCallback, useEffect, useReducer, useRef } from 'react';
import toast from 'react-hot-toast';

import { useLanguage } from '@/context/LanguageContext';
import { localizedApiError } from '@/lib/localized-api-error';
import { securityDictionary } from '@/locales/security';
import { isPasskeyAbort, isRecoveryCode, normalizeCode, reauthenticateWithPasskey } from '@/lib/passkey-client';

/**
 * Transcription of upstream's shared dialog reducer `Bs` + hook `ee`
 * (/tmp/up-assets-1789422361/security-CR0V9N5l.js).
 *
 * The security *dialogs* that live outside the three-step wizard all prove
 * identity the same way: an optional recovery-channel code, an optional
 * password, an optional live TOTP code, and an optional Passkey assertion whose
 * result is carried forward as a purpose-bound `reauthentication_token`.
 * Upstream keeps that state machine in one place so every dialog reports the
 * same wording for the same missing factor; this hook is that place for us.
 *
 * `mode` is upstream's `requireLoginProof(mode)` switch:
 * - `base`             password **or** Passkey, plus a live TOTP code when an
 *                      authenticator is already bound (启用动态验证码).
 * - `password`         password **and** a live TOTP code (Passkey 恢复删除).
 * - `password-passkey` password **and** a Passkey assertion, no live code
 *                      (移除动态验证码 with a Passkey bound).
 * - `password-only`    password alone, no live code (移除动态验证码 without one).
 *
 * `mode` is also carried in state and handed to `reauthenticationPurpose`, so a
 * dialog whose proof mode is chosen at submit time uses a neutral label for its
 * own initial state: 移除动态验证码 uses `"unbind"`, and 添加 Telegram uses
 * `"recovery-channel-change"` before submitting with `"base"`.
 */
export type ProofMode =
  | 'base'
  | 'password'
  | 'password-passkey'
  | 'password-only'
  | 'unbind'
  /** 「添加 Telegram」's initial label; it submits with `requireLoginProof("base")`. */
  | 'recovery-channel-change';

export type ChallengeView = {
  challenge_id: string;
  channel: string;
  masked_target?: string;
  expires_at?: string;
};

type State = {
  mode: ProofMode;
  channel: string;
  challenge?: ChallengeView;
  recoveryCode: string;
  password: string;
  totpCode: string;
  reauthenticationToken: string;
  pending: boolean;
};

type Action =
  | { type: 'reset' | 'change-mode'; mode: ProofMode; channel: string }
  | { type: 'select-channel'; channel: string }
  | { type: 'set-recovery-code'; value: string }
  | { type: 'set-password'; value: string }
  | { type: 'set-totp-code'; value: string }
  | { type: 'challenge-issued'; challenge: ChallengeView }
  | { type: 'reauthenticated'; token: string }
  | { type: 'set-pending'; value: boolean };

/** Upstream's `Bs`: mode switches wipe every credential collected so far. */
function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'reset':
    case 'change-mode':
      return {
        mode: action.mode,
        channel: action.channel,
        recoveryCode: '',
        password: '',
        totpCode: '',
        reauthenticationToken: '',
        pending: false,
      };
    case 'select-channel':
      // A code minted for one channel cannot prove another, so switching drops it.
      return { ...state, channel: action.channel, challenge: undefined, recoveryCode: '' };
    case 'set-recovery-code':
      return { ...state, recoveryCode: action.value.replace(/\D/g, '') };
    case 'set-password':
      return { ...state, password: action.value };
    case 'set-totp-code':
      return { ...state, totpCode: action.value };
    case 'challenge-issued':
      return { ...state, challenge: action.challenge };
    case 'reauthenticated':
      return { ...state, reauthenticationToken: action.token };
    case 'set-pending':
      return { ...state, pending: action.value };
    default:
      return state;
  }
}

const TOTP_CODE_PATTERN = /^\d{6}$/;

export type StandaloneProofOptions = {
  open: boolean;
  /** Upstream resets on `open` *and* on this key (the Passkey id, "totp", ...). */
  resetKey?: string;
  channels: string[];
  initialMode: ProofMode;
  hasTotp: boolean;
  /** Mints the recovery-channel code; upstream names the purpose per dialog. */
  issueChallenge: (channel: string, mode: ProofMode) => Promise<ChallengeView>;
  /** Absent when the dialog has no Passkey branch (Passkey 恢复删除). */
  reauthenticationPurpose?: (mode: ProofMode) => string;
  /** Localised fallback and validation copy. Defaults preserve legacy callers. */
  messages?: {
    sendFailed?: string;
    sentEmail?: string;
    sentTelegram?: string;
    passkeyFailed?: string;
    passkeySuccess?: string;
    verifyRecoveryFirst?: string;
    passwordOrPasskey?: string;
    passwordRequired?: string;
    totpRequired?: string;
    passkeyRequired?: string;
  };
};

export function useStandaloneProof({
  open,
  resetKey,
  channels,
  initialMode,
  hasTotp,
  issueChallenge,
  reauthenticationPurpose,
  messages,
}: StandaloneProofOptions) {
  const { locale } = useLanguage();
  const defaultMessages = securityDictionary[locale];
  const firstChannel = channels[0] ?? 'email';
  const [state, dispatch] = useReducer(reducer, {
    mode: initialMode,
    channel: firstChannel,
    recoveryCode: '',
    password: '',
    totpCode: '',
    reauthenticationToken: '',
    pending: false,
  });

  // Upstream resets whenever the dialog opens or the subject changes.
  useEffect(() => {
    if (open) dispatch({ type: 'reset', mode: initialMode, channel: firstChannel });
  }, [open, resetKey, initialMode, firstChannel]);

  // The challenge issuer and purpose live in the caller's render scope; keeping
  // them in a ref stops the callbacks below from changing identity every render.
  const issuerRef = useRef({ issueChallenge, reauthenticationPurpose });
  issuerRef.current = { issueChallenge, reauthenticationPurpose };

  /** Upstream's `f()`: pending wrapper, with ceremony aborts silenced. */
  const run = useCallback(async <T,>(task: () => Promise<T>, fallback: string, silentAbort = false): Promise<T | undefined> => {
    dispatch({ type: 'set-pending', value: true });
    try {
      return await task();
    } catch (error) {
      if (!(silentAbort && isPasskeyAbort(error))) {
        toast.error(localizedApiError(error, locale, fallback));
      }
      return undefined;
    } finally {
      dispatch({ type: 'set-pending', value: false });
    }
  }, [locale]);

  const reset = useCallback(() => {
    dispatch({ type: 'reset', mode: initialMode, channel: firstChannel });
  }, [initialMode, firstChannel]);

  const changeMode = useCallback((mode: ProofMode) => {
    dispatch({ type: 'change-mode', mode, channel: firstChannel });
  }, [firstChannel]);

  const selectChannel = useCallback((channel: string) => {
    dispatch({ type: 'select-channel', channel });
  }, []);

  /** Upstream's `b()`: send the code, then name the channel it landed on. */
  const sendChallenge = useCallback(
    async (
      errorMessage = messages?.sendFailed ?? defaultMessages.sec_recovery_challenge_failed,
      successMessage = state.channel === 'email'
        ? (messages?.sentEmail ?? defaultMessages.sec_code_sent_email)
        : (messages?.sentTelegram ?? defaultMessages.sec_code_sent_telegram),
    ) => {
      // Upstream threads `errorMessage` into its unwrap call, so a server that
      // answers without a `msg` still surfaces the dialog's own wording.
      const challenge = await run(
        () => issuerRef.current.issueChallenge(state.channel, state.mode),
        errorMessage,
      );
      if (challenge) {
        dispatch({ type: 'challenge-issued', challenge });
        toast.success(successMessage);
      }
      return challenge;
    },
    [defaultMessages, messages, run, state.channel, state.mode],
  );

  /** Upstream's `w()`: a device assertion replaces the password step. */
  const verifyWithPasskey = useCallback(async () => {
    const purposeOf = issuerRef.current.reauthenticationPurpose;
    if (!purposeOf) return;
    const token = await run(
      () => reauthenticateWithPasskey(purposeOf(state.mode)),
      messages?.passkeyFailed ?? defaultMessages.sec_passkey_failed,
      true,
    );
    if (token) {
      dispatch({ type: 'reauthenticated', token });
      toast.success(messages?.passkeySuccess ?? defaultMessages.sec_passkey_success);
    }
  }, [defaultMessages, messages, run, state.mode]);

  /** Upstream's `N()`. */
  const requireRecoveryProof = useCallback(
    (errorMessage = messages?.verifyRecoveryFirst ?? defaultMessages.sec_verify_recovery_first) => {
      if (!state.challenge || !isRecoveryCode(state.recoveryCode)) {
        toast.error(errorMessage);
        return false;
      }
      return true;
    },
    [defaultMessages, messages, state.challenge, state.recoveryCode],
  );

  /** Upstream's `L()`, including its per-dialog message overrides. */
  const requireLoginProof = useCallback(
    (mode: ProofMode, overrides: { password?: string; totp?: string; passkey?: string } = {}) => {
      if (mode === 'base' && !state.reauthenticationToken && !state.password) {
        toast.error(overrides.password ?? messages?.passwordOrPasskey ?? defaultMessages.sec_enter_password_or_passkey);
        return false;
      }
      if (mode !== 'base' && !state.password) {
        toast.error(overrides.password ?? messages?.passwordRequired ?? defaultMessages.sec_enter_password);
        return false;
      }
      const needsTotp = (mode === 'base' && !state.reauthenticationToken && hasTotp) || (mode === 'password' && hasTotp);
      if (needsTotp && !TOTP_CODE_PATTERN.test(state.totpCode)) {
        toast.error(overrides.totp ?? messages?.totpRequired ?? defaultMessages.sec_enter_current_totp);
        return false;
      }
      if (mode === 'password-passkey' && reauthenticationPurpose && !state.reauthenticationToken) {
        toast.error(overrides.passkey ?? messages?.passkeyRequired ?? defaultMessages.sec_passkey_required);
        return false;
      }
      return true;
    },
    [defaultMessages, hasTotp, messages, reauthenticationPurpose, state.password, state.reauthenticationToken, state.totpCode],
  );

  /** Upstream's `R()`: a token stands in for both password and live code. */
  const liveLoginProof = useCallback(
    () => ({
      password: state.reauthenticationToken ? undefined : state.password,
      totp_code: state.reauthenticationToken ? undefined : state.totpCode || undefined,
      reauthentication_token: state.reauthenticationToken || undefined,
    }),
    [state.password, state.reauthenticationToken, state.totpCode],
  );

  /** Upstream's `T()`. */
  const recoveryProof = useCallback(
    () => ({
      recovery_challenge_id: state.challenge?.challenge_id ?? '',
      recovery_channel: state.channel,
      recovery_code: normalizeCode(state.recoveryCode),
    }),
    [state.challenge?.challenge_id, state.channel, state.recoveryCode],
  );

  return {
    ...state,
    setPassword: (value: string) => dispatch({ type: 'set-password', value }),
    setTotpCode: (value: string) => dispatch({ type: 'set-totp-code', value }),
    setRecoveryCode: (value: string) => dispatch({ type: 'set-recovery-code', value }),
    reset,
    changeMode,
    selectChannel,
    run,
    sendChallenge,
    verifyWithPasskey,
    requireRecoveryProof,
    requireLoginProof,
    liveLoginProof,
    recoveryProof,
  };
}

export type StandaloneProof = ReturnType<typeof useStandaloneProof>;
