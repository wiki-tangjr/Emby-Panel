'use client';

import { useLanguage } from '@/context/LanguageContext';
import { teamDictionary } from '@/locales/team';

/** Team-console copy in the active locale, with no widened `t()` key union. */
export function useTeamCopy() {
  const { locale } = useLanguage();
  return teamDictionary[locale];
}
