'use client';

import { useLanguage } from '@/context/LanguageContext';
import { uiDictionary } from '@/locales/ui';

/** Shared user-centre UI copy in the active locale. */
export function useUiCopy() {
  const { locale } = useLanguage();
  return uiDictionary[locale];
}
