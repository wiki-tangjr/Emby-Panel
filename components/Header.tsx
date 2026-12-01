'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Bell,
  BookOpen,
  Bot,
  ChevronDown,
  ExternalLink,
  Home,
  Menu,
  Tag,
  Users,
  X,
} from 'lucide-react';
import HeaderControls from './HeaderControls';
import { useLanguage } from '@/context/LanguageContext';
import { localImageOrEmpty } from '@/lib/local-assets';
import { updatePointerGlowPosition } from '@/lib/pointer-glow';
import { externalLinkProps, safeHref } from '@/lib/safe-link';
import { usePublicAccount, type PublicAccountState } from '@/lib/use-public-account';

type SiteConfig = Record<string, string>;
type CommunityLink = {
  icon: typeof Bot;
  labelKey:
    | 'community_support_center'
    | 'community_tutorials'
    | 'community_announcements'
  | 'community_online_support'
  | 'community_group'
    | 'community_channel'
    | 'community_official_bot';
  descKey:
    | 'community_support_desc'
    | 'community_tutorials_desc'
    | 'community_announcements_desc'
    | 'community_online_support_desc'
    | 'community_group_desc'
    | 'community_channel_desc'
    | 'community_official_bot_desc';
  href: string;
  color: string;
  bg: string;
};

function BrandLogo({ src, alt }: { src: string; alt: string }) {
  const [displaySrc, setDisplaySrc] = useState(src);
  const brandMark = Array.from(alt.trim())[0] || '视';

  if (!displaySrc) {
    return (
      <div className="flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-xs font-bold text-white md:h-8 md:w-8">
        {brandMark}
      </div>
    );
  }

  return (
    <span className="flex h-7 w-7 items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-white/90 shadow-[0_0_18px_rgba(255,255,255,0.08)] md:h-8 md:w-8">
      <img
        src={displaySrc}
        alt={alt}
        className="h-full w-full object-contain p-0.5"
        onError={() => setDisplaySrc((current) => (current === '/logo.png' ? '' : '/logo.png'))}
      />
    </span>
  );
}

function resolveCommunityLinks(config: SiteConfig): CommunityLink[] {
  // Disabled means no community entry anywhere. An enabled-but-empty configuration
  // also renders nothing instead of falling back to another operator's channels.
  if (config.social_telegram_enabled !== 'true') return [];

  const links: CommunityLink[] = [];
  const supportBot = config.tg_support_url || config.social_telegram || config.tg_bot_url;
  const groupUrl = config.tg_group_url || config.tg_group_link;
  const channelUrl = config.tg_channel_url || config.tg_channel_link;
  const officialBot = config.tg_official_bot_url || config.tg_bot_url;

  if (channelUrl) {
    const href = safeHref(channelUrl);
    if (href) {
      links.push({
        icon: Bell,
        labelKey: 'community_channel',
        descKey: 'community_channel_desc',
        href,
        color: 'text-violet-400',
        bg: 'bg-violet-500/10',
      });
    }
  }

  if (groupUrl) {
    const href = safeHref(groupUrl);
    if (href) {
      links.push({
        icon: Users,
        labelKey: 'community_group',
        descKey: 'community_group_desc',
        href,
        color: 'text-indigo-400',
        bg: 'bg-indigo-500/10',
      });
    }
  }

  if (supportBot) {
    const href = safeHref(supportBot);
    if (href) {
      links.push({
        icon: Bot,
        labelKey: 'community_online_support',
        descKey: 'community_online_support_desc',
        href,
        color: 'text-blue-400',
        bg: 'bg-blue-500/10',
      });
    }
  }

  if (officialBot && officialBot !== supportBot) {
    const href = safeHref(officialBot);
    if (href) {
      links.push({
        icon: Bot,
        labelKey: 'community_official_bot',
        descKey: 'community_official_bot_desc',
        href,
        color: 'text-pink-400',
        bg: 'bg-pink-500/10',
      });
    }
  }

  return links.slice(0, 4);
}

function CommunityDropdown({ links }: { links: CommunityLink[] }) {
  const pathname = usePathname();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const reduceMotion = useReducedMotion();
  const { t } = useLanguage();
  const open = openPath === pathname;

  function getMenuItems() {
    return Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  }

  function focusMenuItem(position: 'first' | 'last' | 'next' | 'previous', currentTarget?: EventTarget | null) {
    const items = getMenuItems();
    if (!items.length) return;

    const currentIndex = currentTarget instanceof HTMLElement ? items.indexOf(currentTarget) : -1;
    const targetIndex = position === 'first'
      ? 0
      : position === 'last'
        ? items.length - 1
        : position === 'next'
          ? (currentIndex + 1 + items.length) % items.length
          : (currentIndex - 1 + items.length) % items.length;

    items[targetIndex]?.focus();
  }

  function openAndFocus(position: 'first' | 'last') {
    setOpenPath(pathname);
    window.requestAnimationFrame(() => focusMenuItem(position));
  }

  useEffect(() => {
    if (!open) return;

    function handleClickOutside(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpenPath(null);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpenPath(null);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener('pointerdown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // Every hook above must run before this early return. The header starts with
  // an empty config (no links), then receives the fetched config and becomes
  // enabled; returning before `useEffect` made the hook count grow on that
  // second render and crashed React with "Rendered more hooks than during the
  // previous render", freezing every page that embeds this header.
  if (!links.length) return null;

  return (
    <div ref={rootRef} className="relative hidden md:block">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpenPath((current) => (current === pathname ? null : pathname))}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'Home') {
            event.preventDefault();
            openAndFocus('first');
          }
          if (event.key === 'ArrowUp' || event.key === 'End') {
            event.preventDefault();
            openAndFocus('last');
          }
        }}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={menuId}
        data-pointer-glow="true"
        className={clsx(
          'flex items-center gap-1 rounded-full px-3 py-2 text-sm transition-colors duration-200 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70',
          open ? 'bg-white/10 text-white' : 'text-white/60 hover:bg-white/6 hover:text-white'
        )}
      >
        {t('nav_community')}
        <ChevronDown
          className={clsx('h-3.5 w-3.5 transition-transform duration-200', open && 'rotate-180')}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            id={menuId}
            role="menu"
            initial={reduceMotion ? false : { opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
            transition={reduceMotion ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' }}
            className="site-community-menu absolute left-1/2 top-[calc(100%+8px)] z-50 w-64 -translate-x-1/2 overflow-hidden rounded-2xl border border-white/8 bg-[#0a0c12]/80 shadow-2xl shadow-black/40 backdrop-blur-xl"
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                focusMenuItem('next', event.target);
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                focusMenuItem('previous', event.target);
              }
              if (event.key === 'Home') {
                event.preventDefault();
                focusMenuItem('first');
              }
              if (event.key === 'End') {
                event.preventDefault();
                focusMenuItem('last');
              }
            }}
          >
            <div className="border-b border-white/8 px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-widest text-white/40">
                {t('community_title')}
              </p>
            </div>
            <div className="p-2">
              {links.map((item) => {
                const Icon = item.icon;
                return (
                  <a
                    key={item.labelKey}
                    href={item.href}
                    target={item.href.startsWith('http') ? '_blank' : undefined}
                    rel={item.href.startsWith('http') ? 'noopener noreferrer' : undefined}
                    onClick={() => setOpenPath(null)}
                    role="menuitem"
                    className="group flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/65"
                  >
                    <div
                      className={clsx(
                        'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                        item.bg
                      )}
                    >
                      <Icon className={clsx('h-4 w-4', item.color)} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white">{t(item.labelKey)}</p>
                      <p className="text-xs text-white/45">{t(item.descKey)}</p>
                    </div>
                    <ExternalLink className="ml-auto h-3 w-3 shrink-0 text-white/30 transition group-hover:text-white/55" />
                  </a>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function Header({ account }: { account?: PublicAccountState } = {}) {
  const pathname = usePathname();
  const { t } = useLanguage();
  const [config, setConfig] = useState<SiteConfig>({});
  const [mobileOpenPath, setMobileOpenPath] = useState<string | null>(null);
  const ownAccount = usePublicAccount(account === undefined);
  const { loggedIn } = account ?? ownAccount;
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const mobileMenuId = useId();
  const reduceMotion = useReducedMotion();
  const [headerScrolled, setHeaderScrolled] = useState(false);
  const mobileOpen = mobileOpenPath === pathname;

  useEffect(() => {
    const updateHeaderScrolled = () => {
      const nextScrolled = window.scrollY > 40;
      setHeaderScrolled((current) => (current === nextScrolled ? current : nextScrolled));
    };

    updateHeaderScrolled();
    window.addEventListener('scroll', updateHeaderScrolled, { passive: true });
    return () => window.removeEventListener('scroll', updateHeaderScrolled);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((res) => res.json())
      .then((data) => {
        if (!controller.signal.aborted) setConfig(data);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
      });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;

    const previousBodyOverflow = document.body.style.overflow;
    const previousHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Let the language popover close first when it has keyboard focus.
        if (
          event.target instanceof Element &&
          event.target.closest('[data-language-popover]')
        ) {
          return;
        }
        setMobileOpenPath(null);
        mobileTriggerRef.current?.focus();
        return;
      }

      if (event.key === 'Tab') {
        const focusable = Array.from(mobileMenuRef.current?.querySelectorAll<HTMLElement>(
          'a[href]:not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
        ) ?? []).filter((element) => !element.hasAttribute('hidden'));
        if (!focusable.length) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    document.addEventListener('keydown', handleKeyDown);

    const focusFrame = window.requestAnimationFrame(() => {
      const firstFocusable = mobileMenuRef.current?.querySelector<HTMLElement>(
        'a[href]:not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
      );
      firstFocusable?.focus();
    });

    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overscrollBehavior = previousHtmlOverscroll;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileOpen]);

  const isLanding =
    pathname === '/pub' || pathname === '/pub/' || pathname === '/pub/landing' || pathname === '/';

  const navLinks = useMemo(
    () => [
      { href: '/pub', label: t('nav_home'), active: isLanding, icon: Home },
      { href: '/pricing', label: t('pricing'), active: pathname === '/pub/pricing' || pathname === '/pricing', icon: Tag },
    ],
    [isLanding, pathname, t]
  );

  const siteName = config.site_name || '视屿影业';
  const logoSrc = localImageOrEmpty(config.site_logo) || '/logo.png';
  const communityLinks = useMemo(() => resolveCommunityLinks(config), [config]);
  const docsHref = safeHref(config.site_docs_url || config.site_help_url) || '/docs';
  const docsLinkProps = externalLinkProps(docsHref);
  const primaryHref = loggedIn ? '/user' : '/login?redirect=/user/subscription/plans';
  const primaryLabel = loggedIn ? t('nav_enter_dashboard') : t('nav_join');

  return (
    <header
      onPointerMove={updatePointerGlowPosition}
      className={clsx('site-header sticky top-0 z-50 bg-[#090c13]/70 backdrop-blur-md', headerScrolled && 'site-header-scrolled')}
    >
      <div className="site-header-frame mx-auto max-w-7xl">
        <div className="site-header-content flex items-center justify-between px-4 py-3 md:px-8 md:py-3.5">
        <Link href="/pub" className="flex items-center gap-2.5">
          <BrandLogo key={logoSrc} src={logoSrc} alt={siteName} />
          <div>
            <div className="text-[14px] font-semibold text-white md:text-[15px]">{siteName}</div>
            <div className="mt-1 text-[0.54rem] uppercase tracking-[0.34em] text-white/55">Media Service</div>
          </div>
        </Link>

        <nav className="site-primary-navigation hidden items-center gap-0.5 md:flex">
          {navLinks.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={clsx(
                'landing-nav-action rounded-full px-3 py-2 text-sm transition',
                item.active ? 'text-white' : 'text-white/60 hover:text-white'
              )}
              data-pointer-glow="true"
            >
              {item.label}
            </Link>
          ))}
          <CommunityDropdown links={communityLinks} />
          <a
            href={docsHref}
            {...docsLinkProps}
            className="landing-nav-action flex items-center gap-1 rounded-full px-3 py-2 text-sm text-white/60 transition hover:text-white"
            data-pointer-glow="true"
          >
            {t('nav_help_center')}
            <ExternalLink className="h-3 w-3 opacity-50" />
          </a>
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          <HeaderControls className="site-header-controls" compact={isLanding} />
          <Link
            href={primaryHref}
            // Upstream renders <Button size="sm" className="rounded-full bg-white text-black hover:bg-white/90">,
            // which tailwind-merge resolves to h-8 px-3 gap-1.5 font-medium plus the base button styles.
            className="landing-header-cta inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-white px-3 text-sm font-medium text-black outline-none transition-all hover:bg-white/90 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            data-pointer-glow="true"
          >
            {primaryLabel}
          </Link>
        </div>

        <button
          ref={mobileTriggerRef}
          type="button"
          onClick={() => setMobileOpenPath((current) => (current === pathname ? null : pathname))}
          aria-expanded={mobileOpen}
          aria-controls={mobileMenuId}
          tabIndex={mobileOpen ? -1 : 0}
          aria-hidden={mobileOpen ? true : undefined}
          className="site-mobile-trigger flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-white/6 text-white transition-colors active:scale-[0.94] hover:bg-white/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 md:hidden"
          aria-label={mobileOpen ? t('nav_close_menu') : t('nav_open_menu')}
          data-pointer-glow="true"
        >
          {mobileOpen ? <X className="h-4.5 w-4.5" /> : <Menu className="h-4.5 w-4.5" />}
        </button>
        </div>
      </div>

      <div className="h-px bg-gradient-to-r from-transparent via-white/12 to-transparent" />

      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence initial={false}>
        {mobileOpen && (
          <motion.div
            ref={mobileMenuRef}
            className="pointer-events-none fixed inset-0 z-[60] md:hidden"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={reduceMotion ? { duration: 0 } : { duration: 0.3, ease: 'easeOut' }}
          >
            <button
              type="button"
              aria-label={t('nav_close_menu')}
              tabIndex={-1}
              aria-hidden="true"
              className="site-mobile-overlay pointer-events-auto absolute inset-0 w-full bg-[rgba(2,3,6,0.9)]"
              onClick={() => {
                setMobileOpenPath(null);
                window.requestAnimationFrame(() => mobileTriggerRef.current?.focus());
              }}
            />
            <button
              type="button"
              aria-label={t('nav_close_menu')}
              className="site-mobile-close pointer-events-auto fixed right-5 top-6 z-[62] flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-white/10 text-white transition-colors hover:bg-white/16 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 md:hidden"
              onClick={() => {
                setMobileOpenPath(null);
                mobileTriggerRef.current?.focus();
              }}
            >
              <X className="h-4 w-4" />
            </button>
            <motion.nav
              id={mobileMenuId}
              role="dialog"
              aria-modal="true"
              aria-label={t('nav_site_navigation')}
              tabIndex={-1}
              initial={reduceMotion ? false : { y: '100%' }}
              animate={{ y: 0 }}
              exit={reduceMotion ? { y: '100%' } : { y: '100%' }}
              transition={reduceMotion ? { duration: 0 } : { duration: mobileOpen ? 0.38 : 0.3, ease: [0.32, 0.72, 0, 1] }}
              className="site-mobile-sheet pointer-events-auto fixed inset-x-0 bottom-0 z-[61] overflow-hidden rounded-t-[28px] border-x border-t border-white/[0.08] bg-[#07090f] pb-[env(safe-area-inset-bottom)] shadow-[0_-20px_80px_rgba(0,0,0,0.65)]"
            >
              <div className="relative z-20 flex justify-center pb-2 pt-3.5">
                <div className="h-[3px] w-10 rounded-full bg-white/20" aria-hidden="true" />
              </div>
              <div className="site-mobile-sheet-scroll max-h-[78vh] overflow-y-auto overscroll-contain">
                <div className="px-4 pb-2 pt-1">
              {navLinks.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpenPath(null)}
                    className={clsx(
                      'flex h-[51px] items-center gap-3 rounded-xl px-2.5 text-[0.95rem] font-medium transition-colors active:bg-white/8',
                      item.active ? 'text-white' : 'text-white/75 hover:bg-white/5 hover:text-white'
                    )}
                    data-pointer-glow="true"
                  >
                    <div className="flex h-6 w-6 shrink-0 items-center justify-center">
                      <Icon className="h-[18px] w-[18px] text-white/55" strokeWidth={1.7} />
                    </div>
                    <span>{item.label}</span>
                  </Link>
                );
              })}

              <a
                href={docsHref}
                {...docsLinkProps}
                onClick={() => setMobileOpenPath(null)}
                className="flex h-[51px] items-center gap-3 rounded-xl px-2.5 text-[0.95rem] font-medium text-white/75 transition-colors hover:bg-white/5 hover:text-white active:bg-white/8"
                data-pointer-glow="true"
              >
                <div className="flex h-6 w-6 shrink-0 items-center justify-center">
                  <BookOpen className="h-[18px] w-[18px] text-white/55" strokeWidth={1.7} />
                </div>
                <span>{t('nav_help_center')}</span>
                <ExternalLink className="ml-auto h-3.5 w-3.5 text-white/35" />
              </a>
            </div>

                {communityLinks.length > 0 && (
                  <>
                    <div className="mx-5 h-px bg-white/[0.07]" />

                    <div className="px-4 py-4">
                      <p className="mb-3 px-1 text-[0.65rem] font-semibold uppercase tracking-[0.15em] text-white/35">
                        {t('nav_community_channels')}
                      </p>
                      <div className="grid grid-cols-2 gap-2.5">
                        {communityLinks.map((item) => {
                          const Icon = item.icon;
                          return (
                            <a
                              key={item.labelKey}
                              href={item.href}
                              target={item.href.startsWith('http') ? '_blank' : undefined}
                              rel={item.href.startsWith('http') ? 'noopener noreferrer' : undefined}
                              onClick={() => setMobileOpenPath(null)}
                              className="site-community-card group flex min-h-[109px] flex-col gap-2 rounded-[18px] border border-white/[0.07] bg-white/[0.025] p-3.5 transition-[background-color,border-color,transform] duration-200 hover:border-white/[0.12] hover:bg-white/[0.05] active:scale-[0.97]"
                              data-pointer-glow="true"
                            >
                              <div
                                className={clsx(
                                  'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
                                  item.bg
                                )}
                              >
                                <Icon className={clsx('h-4 w-4', item.color)} />
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm font-medium leading-snug text-white">{t(item.labelKey)}</p>
                                <p className="text-xs text-white/45">{t(item.descKey)}</p>
                              </div>
                            </a>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                <div className="mx-5 h-px bg-white/[0.07]" />

                <div className="p-4 pt-3">
                  <div className="flex items-center gap-2">
                    <Link
                      href={primaryHref}
                      onClick={() => setMobileOpenPath(null)}
                      className="flex h-10 min-w-0 flex-1 items-center justify-center rounded-full bg-white px-4 text-sm font-semibold text-black transition active:scale-[0.98] hover:bg-white/90"
                      data-pointer-glow="true"
                    >
                      {primaryLabel}
                    </Link>
                    <HeaderControls compact />
                  </div>
                  {!isLanding && (
                    <Link
                      href="/login"
                      onClick={() => setMobileOpenPath(null)}
                      className="mt-2 flex h-10 w-full items-center justify-center rounded-full border border-white/12 px-4 text-center text-sm text-white/70 transition hover:bg-white/8 hover:text-white active:scale-[0.98]"
                      data-pointer-glow="true"
                    >
                      {t('nav_go_login')}
                    </Link>
                  )}
                </div>
              </div>
            </motion.nav>
          </motion.div>
        )}
        </AnimatePresence>,
        document.body
      )}
    </header>
  );
}
