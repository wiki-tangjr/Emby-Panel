'use client';

import { useLanguage } from '@/context/LanguageContext';
import { inviteDictionary } from '@/locales/invite';

/** Invite-rebate copy in the active locale. */
export function useInviteCopy() {
  const { locale } = useLanguage();
  return inviteDictionary[locale];
}
