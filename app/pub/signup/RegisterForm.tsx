'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import axios from 'axios';
import Link from 'next/link';
import { useLanguage } from '@/context/LanguageContext';
import { getAccountFormCopy, getApiError } from '@/app/pub/form-copy';

/** 白名单关闭时的默认后缀；与上游注册页的四选一一致。 */
const DEFAULT_EMAIL_DOMAINS = ['@qq.com', '@gmail.com', '@163.com', '@outlook.com'];

export default function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [emailLocal, setEmailLocal] = useState('');
  const [emailDomain, setEmailDomain] = useState('@qq.com');
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [timer, setTimer] = useState(0);
  const [registrationConfigLoaded, setRegistrationConfigLoaded] = useState(false);
  // The server's default is enabled when the setting is absent. Start from the
  // same conservative state while public config is loading, then hide the
  // controls only after the effective setting is confirmed as false.
  const [emailVerificationRequired, setEmailVerificationRequired] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const inviteInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const { locale } = useLanguage();
  const copy = getAccountFormCopy(locale).signup;

  // 后台「邮箱后缀白名单」允许的名单（形如 "@a.com,@b.com"），null = 不限制。
  // 服务端会拒名单外的后缀，所以下拉必须跟着限定，否则用户根本选不到能成功的后缀。
  const [allowedDomains, setAllowedDomains] = useState<string[] | null>(null);
  const domainOptions = allowedDomains && allowedDomains.length > 0 ? allowedDomains : DEFAULT_EMAIL_DOMAINS;

  const email = `${emailLocal}${emailDomain}`.trim().toLowerCase();
  const inviteDigits = Array.from({ length: 6 }, (_, index) => inviteCode[index] ?? '');

  function focusInviteInput(index: number) {
    window.requestAnimationFrame(() => inviteInputRefs.current[index]?.focus());
  }

  function setInviteAt(index: number, value: string) {
    const nextValue = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(-1);
    const next = inviteDigits.slice();
    next[index] = nextValue;
    setInviteCode(next.join(''));
    if (nextValue && index < next.length - 1) focusInviteInput(index + 1);
  }

  function handleInvitePaste(index: number, event: React.ClipboardEvent<HTMLInputElement>) {
    event.preventDefault();
    const pasted = event.clipboardData.getData('text').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6 - index);
    if (!pasted) return;
    const next = inviteDigits.slice();
    pasted.split('').forEach((character, offset) => {
      next[index + offset] = character;
    });
    setInviteCode(next.join(''));
    focusInviteInput(Math.min(index + pasted.length, 5));
  }

  useEffect(() => {
    let cancelled = false;
    fetch('/api/public/config', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((config) => {
        if (cancelled) return;
        setEmailVerificationRequired(config?.register_email_verification_required === 'true');
        if (config?.register_email_domains) {
          const domains = String(config.register_email_domains)
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean);
          if (domains.length > 0) {
            setAllowedDomains(domains);
            // 已选中的默认后缀可能不在名单里，就地纠正到第一个允许的。
            setEmailDomain((current) => (domains.includes(current) ? current : domains[0]));
          }
        }
      })
      // The API defaults to requiring email when its setting is absent. On a
      // config fetch failure, keep the form on that same conservative branch.
      .catch(() => {
        if (!cancelled) setEmailVerificationRequired(true);
      })
      .finally(() => {
        if (!cancelled) setRegistrationConfigLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const invite = searchParams.get('invite');
    if (invite) {
      setInviteCode(invite);
    }
    const plan = searchParams.get('plan');
    if (plan) {
      setSelectedPlanId(plan);
    }
  }, [searchParams]);

  useEffect(() => {
    if (timer <= 0) return;
    const id = setInterval(() => setTimer((current) => current - 1), 1000);
    return () => clearInterval(id);
  }, [timer]);

  async function handleSendCode() {
    if (!emailLocal) {
      setError(copy.emailRequired);
      return;
    }
    setSendingCode(true);
    setError('');
    setMessage('');
    try {
      await axios.post('/api/auth/send-code', { email });
      setTimer(60);
      setMessage(copy.sent);
    } catch (err: unknown) {
      setError(getApiError(err, copy.error, locale));
    } finally {
      setSendingCode(false);
    }
  }

  async function handleRegister(event: React.FormEvent) {
    event.preventDefault();

    // Same rule as upstream's zod schema: optional, but 6 characters when present.
    if (inviteCode && inviteCode.length !== 6) {
      setError(copy.inviteLengthError);
      return;
    }

    setLoading(true);
    setError('');
    setMessage('');

    try {
      await axios.post('/api/auth/register', {
        username,
        password,
        inviteCode,
        planId: selectedPlanId ? Number(selectedPlanId) : undefined,
        ...(emailVerificationRequired ? { email, code } : {}),
      });
      router.push('/user');
      router.refresh();
    } catch (err: unknown) {
      setError(getApiError(err, copy.error, locale));
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
    <form className="public-account-form space-y-4" onSubmit={handleRegister}>
      <div className="space-y-1.5">
        <label htmlFor="signup-username" className="text-sm font-medium text-white/76">{copy.username}</label>
        <input
          id="signup-username"
          type="text"
          placeholder={copy.usernamePlaceholder}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          className="h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 text-white placeholder:text-white/28 outline-none transition focus:border-orange-300/40 focus:bg-white/8"
          required
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor="signup-password" className="text-sm font-medium text-white/76">{copy.password}</label>
        <input
          id="signup-password"
          type="password"
          placeholder={copy.passwordPlaceholder}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          className="h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 text-white placeholder:text-white/28 outline-none transition focus:border-orange-300/40 focus:bg-white/8"
          required
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between">
          <label className="text-sm font-medium text-white/76">{copy.inviteCode}</label>
          <span className="text-xs text-white/40">{inviteCode ? copy.autoFilled : copy.optional}</span>
        </div>
        <div className="public-account-code-inputs" aria-label={copy.inviteCode}>
          {inviteDigits.map((digit, index) => (
            <input
              key={index}
              ref={(element) => { inviteInputRefs.current[index] = element; }}
              type="text"
              inputMode="text"
              autoComplete={index === 0 ? 'one-time-code' : 'off'}
              maxLength={1}
              value={digit}
              onChange={(event) => setInviteAt(index, event.target.value)}
              onPaste={(event) => handleInvitePaste(index, event)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft' && index > 0) {
                  event.preventDefault();
                  focusInviteInput(index - 1);
                }
                if (event.key === 'ArrowRight' && index < 5) {
                  event.preventDefault();
                  focusInviteInput(index + 1);
                }
                if (event.key === 'Backspace' && !digit && index > 0) {
                  event.preventDefault();
                  const next = inviteDigits.slice();
                  next[index - 1] = '';
                  setInviteCode(next.join(''));
                  focusInviteInput(index - 1);
                }
              }}
              aria-label={`${copy.inviteCode} ${index + 1}`}
              className="public-account-code-input"
            />
          ))}
        </div>
      </div>

      {selectedPlanId && (
        <div className="rounded-2xl border border-orange-400/20 bg-orange-400/10 px-4 py-3 text-sm text-orange-100">
          {copy.planNotice(selectedPlanId)}
        </div>
      )}

      {emailVerificationRequired && <div className="space-y-1.5">
          <label htmlFor="signup-email-local" className="text-sm font-medium text-white/76">{copy.email}</label>
        <div className="flex overflow-hidden rounded-xl border border-white/15 bg-white/5">
          <input
            id="signup-email-local"
            type="text"
            placeholder={copy.emailLocalPlaceholder}
            value={emailLocal}
            onChange={(e) => setEmailLocal(e.target.value)}
            autoComplete="email"
            className="h-11 min-w-0 flex-1 bg-transparent px-4 text-white placeholder:text-white/28 outline-none"
            required
          />
          <select
            value={emailDomain}
            onChange={(e) => setEmailDomain(e.target.value)}
            className="border-l border-white/10 bg-black/10 px-4 text-white outline-none"
          >
            {domainOptions.map((domain) => (
              <option key={domain} value={domain}>{domain}</option>
            ))}
          </select>
        </div>
      </div>}

      {emailVerificationRequired && <div className="space-y-1.5">
        <div className="flex items-baseline justify-between">
          <label htmlFor="signup-email-code" className="text-sm font-medium text-white/76">{copy.emailCode}</label>
          <button
            type="button"
            onClick={handleSendCode}
            disabled={sendingCode || timer > 0}
            className="text-xs text-orange-300 hover:text-orange-200 disabled:opacity-50"
          >
            {timer > 0 ? copy.resendIn(timer) : sendingCode ? copy.sending : copy.sendCode}
          </button>
        </div>
        <input
          id="signup-email-code"
          type="text"
          maxLength={6}
          placeholder={copy.codePlaceholder}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6))}
          autoComplete="one-time-code"
          className="h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 text-white placeholder:text-white/28 outline-none transition focus:border-orange-300/40 focus:bg-white/8"
          required
        />
      </div>}

      {message && (
        <div className="rounded-2xl border border-emerald-400/20 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-200" role="status">
          {message}
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200" role="alert">
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={loading || !registrationConfigLoaded}
        className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-orange-400 text-sm font-medium text-black transition hover:brightness-110 disabled:opacity-60"
      >
        {loading ? copy.loading : copy.submit}
      </button>
    </form>
    <div className="public-account-signup-footer">
      {copy.haveAccount}
      <Link href="/login" className="ml-1 text-orange-300 hover:text-orange-200">
        {copy.login}
      </Link>
    </div>
    </>
  );
}
