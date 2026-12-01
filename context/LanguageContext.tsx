'use client';

import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  ReactNode,
} from 'react';
import { dictionary, Locale } from '@/locales/dictionary';

interface LanguageContextType {
  locale: Locale;
  t: <K extends keyof typeof dictionary.zh>(key: K) => typeof dictionary.zh[K];
  toggleLanguage: () => void;
  setLocale: (locale: Locale) => void;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);
const localeChangeEvent = 'site-locale-change';
const htmlLanguage: Record<Locale, string> = {
  zh: 'zh-CN',
  'zh-TW': 'zh-TW',
  en: 'en',
  ko: 'ko',
  ja: 'ja',
};

function isLocale(value: string | null): value is Locale {
  return value === 'zh' || value === 'zh-TW' || value === 'en' || value === 'ko' || value === 'ja';
}

function getStoredLocale(): Locale {
  const savedLocale = localStorage.getItem('site_locale');
  return isLocale(savedLocale) ? savedLocale : 'zh';
}

/** `useLayoutEffect` warns during SSR, where it never runs anyway. */
const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function LanguageProvider({ children }: { children: ReactNode }) {
  // Keep the server render and the first client render identical, then restore the saved locale.
  const [locale, setLocaleState] = useState<Locale>('zh');
  /** Whether the lang effect below has already consumed its mount pass. */
  const langApplied = useRef(false);

  // Before first paint, so a non-zh visit never flashes a Chinese `lang` (the
  // value the inline script in `app/layout.tsx` already applied stays put).
  useBeforePaint(() => {
    const stored = getStoredLocale();
    document.documentElement.lang = htmlLanguage[stored];
    setLocaleState(stored);
  }, []);

  useEffect(() => {
    const syncLocale = () => setLocaleState(getStoredLocale());
    window.addEventListener('storage', syncLocale);
    window.addEventListener(localeChangeEvent, syncLocale);
    return () => {
      window.removeEventListener('storage', syncLocale);
      window.removeEventListener(localeChangeEvent, syncLocale);
    };
  }, []);

  useBeforePaint(() => {
    // On the mount commit `locale` is still the SSR placeholder `'zh'`, and the
    // restore above has already written the true value - skip that pass so we
    // do not clobber it back to `zh-CN`. Every later switch applies normally.
    if (!langApplied.current) {
      langApplied.current = true;
      return;
    }
    document.documentElement.lang = htmlLanguage[locale];
  }, [locale]);

  const setLocale = (newLocale: Locale) => {
    localStorage.setItem('site_locale', newLocale);
    setLocaleState(newLocale);
    window.dispatchEvent(new Event(localeChangeEvent));
  };

  const toggleLanguage = () => {
    const newLocale = locale === 'zh' ? 'en' : 'zh';
    setLocale(newLocale);
  };

  const t = <K extends keyof typeof dictionary.zh>(key: K): typeof dictionary.zh[K] => {
    return dictionary[locale][key] ?? dictionary.zh[key];
  };

  return (
    <LanguageContext.Provider value={{ locale, t, toggleLanguage, setLocale }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (context === undefined) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
}
