'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CircleCheck, MailMinus, ShieldCheck } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import type { Locale } from '@/locales/dictionary';
import Footer from '@/components/Footer';

const DEFAULT_BRAND = '视屿影业';

type UnsubscribeCopy = {
  eyebrow: string;
  title: string;
  description: string;
  backHome: string;
  login: string;
  confirmed: string;
  cardTitle: string;
  processed: string;
  cardBody: string;
  safetyNote: string;
};

/**
 * Five-language table for a standalone page, the same convention as
 * `PublicAccountShell` and `PublicDocs`: it is not in `locales/dictionary.ts`
 * because nothing else on the site uses these strings.
 */
function buildUnsubscribeCopy(brand: string): Record<Locale, UnsubscribeCopy> {
  return {
  zh: {
    eyebrow: `${brand} 邮件偏好`,
    title: '邮件退订请求已收到',
    description: '我们已收到这封邮件对应的退订请求。验证码、账户安全验证等必要邮件仍可能继续发送，以保障账号安全。',
    backHome: '返回首页',
    login: '登录账户',
    confirmed: '已确认',
    cardTitle: '退订确认',
    processed: '已处理',
    cardBody: '该页面用于确认邮件退订入口可访问，不需要填写信息或执行其他操作。',
    safetyNote: '安全相关邮件不会被关闭，例如登录验证、密码重置和邮箱变更验证码。',
  },
  'zh-TW': {
    eyebrow: `${brand} 郵件偏好`,
    title: '郵件退訂請求已收到',
    description: '我們已收到這封郵件對應的退訂請求。驗證碼、帳戶安全驗證等必要郵件仍可能繼續發送，以保障帳號安全。',
    backHome: '返回首頁',
    login: '登入帳戶',
    confirmed: '已確認',
    cardTitle: '退訂確認',
    processed: '已處理',
    cardBody: '該頁面用於確認郵件退訂入口可存取，不需要填寫資訊或執行其他操作。',
    safetyNote: '安全相關郵件不會被關閉，例如登入驗證、密碼重設與信箱變更驗證碼。',
  },
  en: {
    eyebrow: `${brand} email preferences`,
    title: 'Unsubscribe request received',
    description: 'We have received the unsubscribe request for this email address. Verification codes and other security emails may still be sent to protect your account.',
    backHome: 'Back to home',
    login: 'Sign in',
    confirmed: 'Confirmed',
    cardTitle: 'Unsubscribe confirmation',
    processed: 'Processed',
    cardBody: 'This page confirms that the unsubscribe link works. Nothing needs to be filled in or done here.',
    safetyNote: 'Security emails stay on, such as sign-in verification, password resets and email change codes.',
  },
  ko: {
    eyebrow: `${brand} 이메일 설정`,
    title: '구독 취소 요청이 접수되었습니다',
    description: '이 이메일 주소의 구독 취소 요청을 접수했습니다. 계정 보호를 위해 인증 코드 등 필수 이메일은 계속 발송될 수 있습니다.',
    backHome: '홈으로 돌아가기',
    login: '로그인',
    confirmed: '확인됨',
    cardTitle: '구독 취소 확인',
    processed: '처리됨',
    cardBody: '이 페이지는 구독 취소 링크가 작동하는지 확인하는 용도이며, 입력하거나 실행할 작업이 없습니다.',
    safetyNote: '로그인 인증, 비밀번호 재설정, 이메일 변경 인증 코드 등 보안 메일은 계속 발송됩니다.',
  },
  ja: {
    eyebrow: `${brand} メール設定`,
    title: '配信停止のリクエストを受け付けました',
    description: 'このメールアドレスの配信停止リクエストを受け付けました。アカウント保護のため、認証コードなど重要なメールは引き続き送信される場合があります。',
    backHome: 'ホームへ戻る',
    login: 'ログイン',
    confirmed: '確認済み',
    cardTitle: '配信停止の確認',
    processed: '処理済み',
    cardBody: 'このページは配信停止のリンクが有効かを確認するためのもので、入力や操作は不要です。',
    safetyNote: 'ログイン認証、パスワード再設定、メールアドレス変更の認証コードなど、セキュリティに関するメールは停止されません。',
  },
  };
}

// Shared button chrome, mirroring upstream's <Button> base plus size="lg" and
// the `rounded-full px-7` overrides after tailwind-merge resolves conflicts.
const buttonBase =
  'inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full px-7 text-sm font-medium outline-none transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 has-[>svg]:px-4 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4';

export default function UnsubscribePanel() {
  const { locale } = useLanguage();
  const [brand, setBrand] = useState(DEFAULT_BRAND);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((response) => response.json())
      .then((config: { site_name?: string }) => {
        const next = config.site_name?.trim();
        if (next) setBrand(next);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const copy = useMemo(() => {
    const localized = buildUnsubscribeCopy(brand);
    return localized[locale] ?? localized.zh;
  }, [brand, locale]);

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <main className="flex-1">
        <section className="relative isolate flex min-h-screen items-center overflow-hidden px-4 py-16 sm:px-6 lg:px-8">
        <div className="pointer-events-none absolute inset-0 -z-10 bg-page-glow" />
        <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-px bg-gradient-to-r from-transparent via-border to-transparent" />

        <div className="mx-auto grid w-full max-w-5xl gap-10 lg:grid-cols-[1fr_360px] lg:items-center">
          <div className="max-w-2xl">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-border bg-background/70 px-3 py-1.5 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur">
              <MailMinus className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              {copy.eyebrow}
            </div>

            <h1 className="font-display text-3xl font-semibold leading-tight text-foreground sm:text-5xl">
              {copy.title}
            </h1>

            <p className="mt-5 max-w-xl text-sm leading-7 text-muted-foreground sm:text-base">
              {copy.description}
            </p>

            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link href="/" className={`${buttonBase} bg-primary text-primary-foreground hover:bg-primary/90`}>
                {copy.backHome}
              </Link>
              <Link
                href="/login"
                className={`${buttonBase} border bg-background text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50`}
              >
                {copy.login}
              </Link>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-lg shadow-slate-200/60 backdrop-blur dark:shadow-black/20">
            <div className="flex items-center gap-3 border-b border-border/60 px-6 py-4">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <CircleCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-emerald-600 dark:text-emerald-400">
                  {copy.confirmed}
                </p>
                <h2 className="text-sm font-semibold text-foreground">{copy.cardTitle}</h2>
              </div>
              <span className="ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                {copy.processed}
              </span>
            </div>

            <div className="px-6 py-5">
              <p className="text-sm leading-6 text-muted-foreground">
                {copy.cardBody}
              </p>
              <div className="mt-4 rounded-xl border border-emerald-500/20 bg-emerald-500/8 p-4">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <p className="text-sm leading-6 text-foreground/70">
                    {copy.safetyNote}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
