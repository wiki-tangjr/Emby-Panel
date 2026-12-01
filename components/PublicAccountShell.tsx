'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { useLanguage } from '@/context/LanguageContext';
import type { Locale } from '@/locales/dictionary';

type AccountVariant = 'login' | 'signup' | 'forgot';

const accountCopy: Record<Locale, Record<AccountVariant, {
  eyebrow: string;
  title: string;
  description: string;
  formTitle: string;
  formDescription: string;
  points: string[];
}>> = {
  zh: {
    login: { eyebrow: 'SHIYU ACCOUNT', title: '登录视屿影业', description: '连接你的账户，继续访问个人收藏、观看记录与流媒体订阅服务。', formTitle: '登录视屿影业', formDescription: '登录你的账号，继续访问媒体服务与个人中心。', points: ['简洁直达的账户流程', '稳定、安全的访问体验', '面向流媒体业务的统一账户体系'] },
    signup: { eyebrow: 'SHIYU ACCOUNT', title: '创建视屿影业账户', description: '注册后即可获得跨设备同步能力，随时管理你的流媒体订阅与片单。', formTitle: '创建视屿影业账户', formDescription: '填写账户信息，注册后即可进入个人中心。', points: ['简洁直达的账户流程', '稳定、安全的访问体验', '面向流媒体业务的统一账户体系'] },
    forgot: { eyebrow: 'SHIYU ACCOUNT', title: '恢复账户', description: '使用用户名和已绑定邮箱恢复密码，或解除丢失的唯一动态验证码。', formTitle: '恢复账户', formDescription: '选择验证方式并完成账户恢复。', points: ['简洁直达的账户流程', '稳定、安全的访问体验', '面向流媒体业务的统一账户体系'] },
  },
  'zh-TW': {
    login: { eyebrow: 'SHIYU ACCOUNT', title: '登入視屿影業', description: '連接你的帳戶，繼續存取個人收藏、觀看記錄與串流訂閱服務。', formTitle: '登入視屿影業', formDescription: '登入你的帳戶，繼續使用媒體服務與個人中心。', points: ['簡潔直達的帳戶流程', '穩定、安全的存取體驗', '面向串流媒體業務的統一帳戶體系'] },
    signup: { eyebrow: 'SHIYU ACCOUNT', title: '建立視屿影業帳戶', description: '註冊後即可獲得跨裝置同步能力，隨時管理你的串流訂閱與片單。', formTitle: '建立視屿影業帳戶', formDescription: '填寫帳戶資訊，註冊後即可進入個人中心。', points: ['簡潔直達的帳戶流程', '穩定、安全的存取體驗', '面向串流媒體業務的統一帳戶體系'] },
    forgot: { eyebrow: 'SHIYU ACCOUNT', title: '恢復帳戶', description: '使用使用者名稱與已綁定信箱恢復密碼，或解除遺失的唯一動態驗證碼。', formTitle: '恢復帳戶', formDescription: '選擇驗證方式並完成帳戶恢復。', points: ['簡潔直達的帳戶流程', '穩定、安全的存取體驗', '面向串流媒體業務的統一帳戶體系'] },
  },
  en: {
    login: { eyebrow: 'SHIYU ACCOUNT', title: 'Sign in to Shiyu', description: 'Connect your account to continue with saved lists, viewing history and media subscriptions.', formTitle: 'Sign in to Shiyu', formDescription: 'Sign in to continue to your media service and account center.', points: ['A direct account flow', 'Stable and secure access', 'One account for every service'] },
    signup: { eyebrow: 'SHIYU ACCOUNT', title: 'Create your Shiyu account', description: 'Register for cross-device sync and manage your streaming subscriptions and lists.', formTitle: 'Create your Shiyu account', formDescription: 'Enter your details to open the account center.', points: ['A direct account flow', 'Stable and secure access', 'One account for every service'] },
    forgot: { eyebrow: 'SHIYU ACCOUNT', title: 'Recover your account', description: 'Recover your password with your username and registered email, or remove a lost authenticator code.', formTitle: 'Recover your account', formDescription: 'Choose a verification method and recover your account.', points: ['A direct account flow', 'Stable and secure access', 'One account for every service'] },
  },
  ko: {
    login: { eyebrow: 'SHIYU ACCOUNT', title: 'Shiyu 로그인', description: '계정을 연결해 개인 목록, 시청 기록, 미디어 구독을 계속 이용하세요.', formTitle: 'Shiyu 로그인', formDescription: '미디어 서비스와 계정 센터를 이용하려면 로그인하세요.', points: ['간결한 계정 흐름', '안정적이고 안전한 이용', '모든 서비스를 위한 하나의 계정'] },
    signup: { eyebrow: 'SHIYU ACCOUNT', title: 'Shiyu 계정 만들기', description: '기기 간 동기화와 스트리밍 구독 및 목록 관리를 위해 가입하세요.', formTitle: 'Shiyu 계정 만들기', formDescription: '정보를 입력하면 계정 센터로 이동합니다.', points: ['간결한 계정 흐름', '안정적이고 안전한 이용', '모든 서비스를 위한 하나의 계정'] },
    forgot: { eyebrow: 'SHIYU ACCOUNT', title: '계정 복구', description: '사용자 이름과 등록 이메일로 비밀번호를 복구하거나 분실한 인증 코드를 해제하세요.', formTitle: '계정 복구', formDescription: '인증 방법을 선택하고 계정을 복구하세요.', points: ['간결한 계정 흐름', '안정적이고 안전한 이용', '모든 서비스를 위한 하나의 계정'] },
  },
  ja: {
    login: { eyebrow: 'SHIYU ACCOUNT', title: 'Shiyu にログイン', description: 'アカウントに接続して、リスト、視聴履歴、メディア購読を引き続き利用できます。', formTitle: 'Shiyu にログイン', formDescription: 'メディアサービスとアカウントセンターへログインします。', points: ['迷わないアカウントフロー', '安定した安全なアクセス', 'すべてのサービスをひとつのアカウントで'] },
    signup: { eyebrow: 'SHIYU ACCOUNT', title: 'Shiyu アカウントを作成', description: '端末間同期とストリーミング購読、リスト管理を利用するために登録します。', formTitle: 'Shiyu アカウントを作成', formDescription: '情報を入力するとアカウントセンターへ進みます。', points: ['迷わないアカウントフロー', '安定した安全なアクセス', 'すべてのサービスをひとつのアカウントで'] },
    forgot: { eyebrow: 'SHIYU ACCOUNT', title: 'アカウントを復旧', description: 'ユーザー名と登録メールアドレスでパスワードを復旧するか、紛失した認証コードを解除します。', formTitle: 'アカウントを復旧', formDescription: '確認方法を選び、アカウントを復旧します。', points: ['迷わないアカウントフロー', '安定した安全なアクセス', 'すべてのサービスをひとつのアカウントで'] },
  },
};

function replaceBrand(value: string, siteName: string) {
  return value
    .replaceAll('视屿影业', siteName)
    .replaceAll('視屿影業', siteName)
    .replaceAll('Shiyu', siteName)
    .replaceAll('SHIYU', siteName);
}

export default function PublicAccountShell({ variant, children }: { variant: AccountVariant; children: ReactNode }) {
  const { locale } = useLanguage();
  const [siteName, setSiteName] = useState('视屿影业');

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : {}))
      .then((config: { site_name?: string }) => {
        const next = config.site_name?.trim();
        if (next) setSiteName(next);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const rawCopy = accountCopy[locale][variant];
  const copy = {
    eyebrow: replaceBrand(rawCopy.eyebrow, siteName),
    title: replaceBrand(rawCopy.title, siteName),
    description: replaceBrand(rawCopy.description, siteName),
    formTitle: replaceBrand(rawCopy.formTitle, siteName),
    formDescription: replaceBrand(rawCopy.formDescription, siteName),
    points: rawCopy.points.map((point) => replaceBrand(point, siteName)),
  };

  return (
    <div className={`public-account-page public-account-${variant} flex min-h-screen flex-col`}>
      <Header />
      <main className="public-account-main flex-1">
        <div className="public-account-layout">
          <section className="public-account-story" aria-labelledby="public-account-title">
            <p className="public-account-eyebrow">{copy.eyebrow}</p>
            <h1 id="public-account-title">{copy.title}</h1>
            <p>{copy.description}</p>
            <div className="public-account-points">
              {copy.points.map((point) => <p key={point}>{point}</p>)}
            </div>
          </section>

          <section className="public-account-card" aria-label={copy.title}>
            <header className="public-account-mobile-intro">
              <p className="public-account-eyebrow">{copy.eyebrow}</p>
              <h1>{copy.title}</h1>
              <p>{copy.description}</p>
            </header>
            <header className="public-account-form-heading">
              <h2>{copy.formTitle}</h2>
            </header>
            <div className="public-account-form-content">{children}</div>
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
