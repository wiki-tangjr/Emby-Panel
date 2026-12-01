'use client';

import { useLanguage } from '@/context/LanguageContext';
import { subscriptionDictionary } from '@/locales/subscription';

/** Subscription copy in the active locale. */
export function useSubscriptionCopy() {
  const { locale } = useLanguage();
  return subscriptionDictionary[locale];
}
