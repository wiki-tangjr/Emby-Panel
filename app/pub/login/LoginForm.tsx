'use client';

import { Suspense, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import axios from 'axios';
import toast from 'react-hot-toast';
import { startAuthentication } from '@simplewebauthn/browser';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { useLanguage } from '@/context/LanguageContext';
import { getAccountFormCopy, getApiError } from '@/app/pub/form-copy';
import { isPasskeyAbort, splitCeremony } from '@/lib/passkey-client';
import { localizedApiError } from '@/lib/localized-api-error';

function LoginFormInner() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [passkeyPending, setPasskeyPending] = useState(false);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { locale } = useLanguage();
  const copy = getAccountFormCopy(locale).login;
  const redirectTo = searchParams.get('redirect') || '/user';

  async function handleLogin(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError('');

    try {
      await axios.post('/api/auth/login', { username, password, totpCode, rememberMe: true });
      toast.success(copy.loginSuccess);
      startTransition(() => {
        router.push(redirectTo);
        router.refresh();
      });
    } catch (err: unknown) {
      setError(getApiError(err, copy.error, locale));
    } finally {
      setLoading(false);
    }
  }

  /**
   * Upstream's Passkey mutation: options -> startAuthentication -> verify.
   * A cancelled prompt stays silent (`isPasskeyAbort`), everything else toasts
   * the server's own message.
   */
  async function handlePasskeyLogin() {
    setPasskeyPending(true);
    setError('');

    try {
      const optionsRes = await axios.post<{ ok?: boolean; data?: Record<string, unknown> & { ceremony_id?: string }; error?: string }>(
        '/api/auth/passkey/options',
      );
      const optionsData = optionsRes.data?.data;
      if (!optionsRes.data?.ok || !optionsData) {
        throw new Error(localizedApiError(optionsRes.data, locale, copy.passkeyStartFailed));
      }

      const { ceremonyId, optionsJSON } = splitCeremony(optionsData);
      const credential = await startAuthentication({
        optionsJSON: optionsJSON as unknown as PublicKeyCredentialRequestOptionsJSON,
      });

      await axios.post('/api/auth/passkey/verify', { ceremony_id: ceremonyId, credential });

      toast.success(copy.loginSuccess);
      startTransition(() => {
        router.push(redirectTo);
        router.refresh();
      });
    } catch (err: unknown) {
      if (!isPasskeyAbort(err)) {
        toast.error(localizedApiError(err, locale, copy.passkeyFailed));
      }
    } finally {
      setPasskeyPending(false);
    }
  }

  return (
    <>
      <form onSubmit={handleLogin} className="public-account-form space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="login-username" className="text-sm font-medium text-white/76">{copy.username}</label>
          <input
            id="login-username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={copy.usernamePlaceholder}
            autoComplete="username"
            className="h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 text-white placeholder:text-white/28 outline-none transition focus:border-orange-300/40 focus:bg-white/8"
            required
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="login-password" className="text-sm font-medium text-white/76">{copy.password}</label>
          <input
            id="login-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={copy.passwordPlaceholder}
            autoComplete="current-password"
            className="h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 text-white placeholder:text-white/28 outline-none transition focus:border-orange-300/40 focus:bg-white/8"
            required
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium text-white/76" htmlFor="login-totp">{copy.totp}</label>
          <input
            id="login-totp"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={totpCode}
            onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder={copy.totpPlaceholder}
            className="h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 tracking-[0.18em] text-white placeholder:text-white/28 placeholder:tracking-normal outline-none transition focus:border-orange-300/40 focus:bg-white/8"
          />
        </div>

        <div className="flex items-center justify-end text-sm">
          <Link href="/forgot-password" className="text-orange-300 hover:text-orange-200">
            {copy.forgotPassword}
          </Link>
        </div>

        {error && (
          <div className="rounded-2xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200" role="alert">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-orange-400 text-sm font-medium text-black transition hover:brightness-110 disabled:opacity-60"
        >
          {loading ? copy.loading : copy.submit}
        </button>

        <button
          type="button"
          className="public-account-secondary-action"
          disabled={passkeyPending}
          onClick={handlePasskeyLogin}
        >
          <span>{passkeyPending ? copy.passkeyWaiting : copy.passkey}</span>
        </button>
      </form>

      <div className="public-account-login-footer">
        {copy.noAccount}
        <Link href="/signup" className="ml-1 text-orange-300 hover:text-orange-200">
          {copy.signup}
        </Link>
      </div>

    </>
  );
}

/** `useSearchParams` needs a Suspense boundary for static prerendering. */
export default function LoginForm() {
  return (
    <Suspense fallback={null}>
      <LoginFormInner />
    </Suspense>
  );
}
