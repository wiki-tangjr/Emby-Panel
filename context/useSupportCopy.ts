'use client';

import { useLanguage } from '@/context/LanguageContext';
import { supportDictionary } from '@/locales/support';

/** Support-ticket copy in the active locale. */
export function useSupportCopy() {
  const { locale } = useLanguage();
  return supportDictionary[locale];
}
