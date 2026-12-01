'use client';

import { useLanguage } from '@/context/LanguageContext';
import { mediaRequestsDictionary } from '@/locales/media-requests';

/** Media-request feature copy in the active locale, with a closed key union. */
export function useMediaRequestsCopy() {
  const { locale } = useLanguage();
  return mediaRequestsDictionary[locale];
}
