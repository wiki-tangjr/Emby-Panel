'use client';

import { useEffect, useState } from 'react';
import { ExternalLink, Landmark, ShieldCheck } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import type { Locale } from '@/locales/dictionary';

const filingCopy: Record<Locale, {
  filingInfo: string;
  icp: string;
  publicSecurity: string;
  separator: string;
}> = {
  zh: { filingInfo: '备案信息', icp: 'ICP备案号', publicSecurity: '公安备案号', separator: '：' },
  'zh-TW': { filingInfo: '備案資訊', icp: 'ICP備案號', publicSecurity: '公安備案號', separator: '：' },
  en: { filingInfo: 'Registration information', icp: 'ICP record', publicSecurity: 'Public security record', separator: ': ' },
  ko: { filingInfo: '备案 정보', icp: 'ICP 등록 번호', publicSecurity: '공안 등록 번호', separator: ': ' },
  ja: { filingInfo: '登録情報', icp: 'ICP登録番号', publicSecurity: '公安登録番号', separator: ': ' },
};

function publicSecurityHref(record: string) {
  const digits = record.replace(/\D/g, '');
  return digits.length >= 6
    ? `https://www.beian.gov.cn/portal/registerSystemInfo?recordcode=${encodeURIComponent(digits)}`
    : 'https://www.beian.gov.cn/portal/index';
}

export default function Footer() {
  const [config, setConfig] = useState<Record<string, string>>({});
  const { locale } = useLanguage();

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((res) => res.json())
      .then((data) => setConfig(data))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const contactEmail = config.site_contact_email || config.contact_email || 'support@shiyu.media';
  const siteName = config.site_name || '视屿影业';
  const copy = filingCopy[locale] ?? filingCopy.zh;
  const icpRecord = config.site_icp_record?.trim() || '';
  const publicSecurityRecord = config.site_public_security_record?.trim() || '';
  const filings = [
    icpRecord
      ? {
          key: 'icp',
          label: copy.icp,
          value: icpRecord,
          href: 'https://beian.miit.gov.cn/',
          Icon: Landmark,
        }
      : null,
    publicSecurityRecord
      ? {
          key: 'public-security',
          label: copy.publicSecurity,
          value: publicSecurityRecord,
          href: publicSecurityHref(publicSecurityRecord),
          Icon: ShieldCheck,
        }
      : null,
  ].filter((filing): filing is NonNullable<typeof filing> => filing !== null);
  const legalCopy = {
    zh: `© 2026 ${siteName}  ·  本站所有视频素材均来源于互联网，仅供学习交流使用。如有侵犯您的权益，请联系我们，核实后及时处理。`,
    'zh-TW': `© 2026 ${siteName}  ·  本站所有視頻素材均來源於互聯網，僅供學習交流使用。如有侵犯您的權益，請聯繫我們，核實後及時處理。`,
    en: `© 2026 ${siteName}. Site content is presented for service information and educational exchange. Contact us with rights concerns.`,
    ko: `© 2026 ${siteName}. 사이트 콘텐츠는 서비스 안내 및 학습 교류 목적으로 제공됩니다. 권리 관련 문의는 이메일로 보내주세요.`,
    ja: `© 2026 ${siteName}。サイト内のコンテンツはサービス案内および学習交流のために掲載しています。権利に関するお問い合わせはメールでご連絡ください。`,
  }[locale];

  return (
    <footer className="public-footer mt-auto border-t border-border/70 px-4 py-8 sm:px-6 md:px-10">
      <div className="mx-auto w-full max-w-7xl">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-6 text-muted-foreground">{legalCopy}</p>
          <a href={`mailto:${contactEmail}`} className="shrink-0 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
            {contactEmail}
          </a>
        </div>
        {filings.length > 0 && (
          <nav className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground" aria-label={copy.filingInfo}>
            {filings.map(({ key, label, value, href, Icon }) => (
              <a
                key={key}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-7 items-center gap-1.5 rounded-md border border-border/70 bg-foreground/[0.025] px-2.5 py-1.5 transition-colors hover:border-foreground/20 hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{label}{copy.separator}{value}</span>
                <ExternalLink className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
              </a>
            ))}
          </nav>
        )}
      </div>
    </footer>
  );
}
