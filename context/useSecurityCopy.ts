'use client';

import { useLanguage } from '@/context/LanguageContext';
import { securityDictionary } from '@/locales/security';

/** Security-centre copy in the active locale, with no widened `t()` key union. */
export function useSecurityCopy() {
  const { locale } = useLanguage();
  return securityDictionary[locale];
}
