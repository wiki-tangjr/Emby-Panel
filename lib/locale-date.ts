import type { Locale } from '@/locales/dictionary';

/** BCP-47 tags used by `Intl`/`Date#toLocaleString` for UI languages. */
export const LOCALE_DATE_TAGS: Record<Locale, string> = {
  zh: 'zh-CN',
  'zh-TW': 'zh-TW',
  en: 'en-US',
  ko: 'ko-KR',
  ja: 'ja-JP',
};

export function localeDateTag(locale: Locale): string {
  return LOCALE_DATE_TAGS[locale] || LOCALE_DATE_TAGS.zh;
}
