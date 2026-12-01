'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Compass, Home, LogIn } from 'lucide-react';

import { useLanguage } from '@/context/LanguageContext';
import Footer from '@/components/Footer';

const DEFAULT_BRAND = '视屿影业';

// Mirrors the shared button chrome used by /unsubscribe so the 404 page does not
// look like it came from a different product.
const buttonBase =
  'inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full px-7 text-sm font-medium outline-none transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50';

export default function NotFound() {
  const { t } = useLanguage();
  const [brand, setBrand] = useState(DEFAULT_BRAND);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((response) => response.json())
      .then((config: { site_name?: string }) => {
        const next = config.site_name?.trim();
        if (next) setBrand(next);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <main className="relative isolate flex flex-1 items-center justify-center overflow-hidden px-4 py-16">
        <div className="pointer-events-none absolute inset-0 -z-10 bg-page-glow" />
      {/* Brand wash so the page reads as intentional instead of a blank error. */}
      <div className="pointer-events-none absolute -left-24 -top-24 -z-10 h-72 w-72 rounded-full bg-primary/8 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 -right-16 -z-10 h-80 w-80 rounded-full bg-blue-500/8 blur-3xl" />

      <div className="w-full max-w-xl text-center">
        <div className="mx-auto mb-8 inline-flex h-16 w-16 items-center justify-center rounded-2xl border border-primary/20 bg-primary/12 text-primary">
          <Compass className="h-8 w-8" aria-hidden="true" />
        </div>

        {/* Brand orange drops to 2.39:1 on the light surface, so the display
            numeral uses the darker ink in light mode and keeps the token in dark. */}
        <p className="font-display text-[clamp(3.5rem,12vw,6rem)] font-semibold leading-none tracking-[-0.05em] text-orange-600 dark:text-primary">
          404
        </p>

        <h1 className="mt-4 font-display text-2xl font-semibold text-foreground sm:text-3xl">
          {t('nf_title')}
        </h1>

        <p className="mx-auto mt-4 max-w-md text-sm leading-7 text-muted-foreground sm:text-base">
          {t('nf_description').replace('{brand}', brand)}
        </p>

        <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
          <Link href="/" className={`${buttonBase} bg-primary text-primary-foreground hover:bg-primary/90`}>
            <Home className="h-4 w-4" aria-hidden="true" />
            {t('nf_back_home')}
          </Link>
          <Link
            href="/login"
            className={`${buttonBase} border border-border bg-background text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50`}
          >
            <LogIn className="h-4 w-4" aria-hidden="true" />
            {t('nf_login')}
          </Link>
        </div>
      </div>
      </main>
      <Footer />
    </div>
  );
}
