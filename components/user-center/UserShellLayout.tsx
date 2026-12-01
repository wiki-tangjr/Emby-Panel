'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, LogOut, Menu } from 'lucide-react';
import clsx from 'clsx';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import Sidebar from '@/components/Sidebar';
import HeaderControls from '@/components/HeaderControls';
import Footer from '@/components/Footer';
import PopupNoticeDialog from '@/components/user-center/PopupNoticeDialog';
import { usePathname } from 'next/navigation';
import axios from 'axios';
import { useLanguage } from '@/context/LanguageContext';
import type { DictionaryTextKey } from '@/locales/dictionary';

/* Route -> dictionary key, translated on render so the topbar title follows the
   site-wide language switcher. */
const pageTitleMap: Record<string, DictionaryTextKey> = {
  '/user': 'uc_nav_dashboard',
  '/user/security': 'uc_nav_security',
  '/user/fund-orders': 'uc_nav_fund_orders',
  '/user/subscription/plans': 'uc_nav_plans',
  '/user/subscription/records': 'uc_nav_records',
  '/user/redeem': 'uc_nav_redeem',
  '/user/invite': 'uc_nav_invite',
  '/user/help/support': 'uc_page_support',
  '/user/help/announcements': 'uc_page_announcements',
  '/user/help/tutorial': 'uc_page_tutorial',
  '/user/help/media-requests': 'uc_nav_requests',
  '/user/help/media-requests/mine': 'uc_nav_my_requests',
  '/user/help/media-requests/plaza': 'uc_nav_request_plaza',
  '/user/help/tickets': 'uc_nav_tickets',
  '/user/agent': 'agent_data',
  '/stream': 'uc_page_discover',
  '/stream/movies': 'uc_page_movies',
  '/stream/series': 'uc_page_series',
  '/stream/favorites': 'uc_page_favorites',
  '/speed': 'uc_nav_speed',
};

function getPageTitleKey(pathname: string): DictionaryTextKey {
  if (pageTitleMap[pathname]) {
    return pageTitleMap[pathname];
  }

  if (pathname.startsWith('/user/help/tutorial/')) {
    return 'uc_page_tutorial_detail';
  }

  return 'uc_shell_title';
}

export default function UserShellLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { t } = useLanguage();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [userName, setUserName] = useState('…');
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const accountRootRef = useRef<HTMLDivElement>(null);
  const accountTriggerRef = useRef<HTMLButtonElement>(null);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const sidebarTriggerRef = useRef<HTMLButtonElement>(null);
  // One shell owns one account menu. A literal id keeps the server and first
  // client render identical even when the layout's authenticated data resolves
  // at different times.
  const accountMenuId = 'user-account-menu';
  const reduceMotion = useReducedMotion();

  const closeSidebar = useCallback(() => {
    if (!isSidebarOpen) return;

    setIsSidebarOpen(false);
    window.requestAnimationFrame(() => sidebarTriggerRef.current?.focus());
  }, [isSidebarOpen]);

  async function handleLogout() {
    try {
      await axios.post('/api/auth/logout');
    } catch {
      // The local session is cleared by the redirect even if the request races navigation.
    }
    localStorage.clear();
    sessionStorage.clear();
    window.location.href = '/login';
  }

  useEffect(() => {
    axios
      .get('/api/auth/me')
      .then((res) => {
        if (res.data.user?.username) {
          setUserName(res.data.user.username);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isSidebarOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSidebar();
    };
    const previousOverflow = document.body.style.overflow;
    const previousOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      document.documentElement.style.overscrollBehavior = previousOverscroll;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [closeSidebar, isSidebarOpen]);

  useEffect(() => {
    // Defer the reset to the next animation frame so route transitions do not
    // synchronously cascade another render from inside the effect.
    const frame = window.requestAnimationFrame(() => {
      setIsSidebarOpen(false);
      setUserMenuOpen(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pathname]);

  useEffect(() => {
    if (!userMenuOpen) return;

    const frame = window.requestAnimationFrame(() => accountMenuRef.current?.focus());
    const handlePointerDown = (event: PointerEvent) => {
      if (accountRootRef.current && !accountRootRef.current.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setUserMenuOpen(false);
        accountTriggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [userMenuOpen]);

  const currentPageLabel = useMemo(() => {
    return t(getPageTitleKey(pathname));
  }, [pathname, t]);

  /*
   * `app-scrollbars relative isolate` mirrors upstream's user-layout root
   * (`app-scrollbars relative isolate flex min-h-screen overflow-x-hidden
   * bg-background`) so the user center gets the same thin, thumb-only scrollbars
   * from the `:root:has(.app-scrollbars)` block instead of the global unscoped
   * ones, plus the same stacking isolation. `user-shell` and the explicit dark
   * base stay because our light theme is an extension that `.light .user-shell`
   * repaints via `--user-bg`.
   */
  return (
    <div className="user-shell app-scrollbars relative isolate flex min-h-screen overflow-x-hidden bg-[#090c13]">
      <div className="pointer-events-none fixed inset-0 bg-page-glow" />

      <Sidebar
        isOpen={isSidebarOpen}
        onClose={closeSidebar}
        isCollapsed={isCollapsed}
        toggleCollapse={() => setIsCollapsed((value) => !value)}
      />

      <div
        className={clsx(
          // min-w-0 matters: flex items default to min-width:auto, so a wide
          // child (e.g. the session filter's min-w-max row) pushes this column
          // past the viewport. overflow-x-hidden on the shell only clipped it.
          'relative flex min-h-screen min-w-0 flex-1 flex-col transition-all duration-300',
          isCollapsed ? 'xl:ml-[60px]' : 'xl:ml-60'
        )}
      >
        <header className="user-topbar sticky top-0 z-20 flex h-14 items-center border-b border-foreground/8 bg-[#090c13]/80 px-4 backdrop-blur-xl md:px-6">
          <div className="flex items-center gap-3">
            <button
              ref={sidebarTriggerRef}
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              aria-expanded={isSidebarOpen}
              aria-controls="user-sidebar"
              aria-label={t('uc_open_nav')}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-foreground/70 transition-colors active:scale-[0.94] hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 xl:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="text-sm font-semibold text-foreground">{currentPageLabel}</span>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <HeaderControls className="user-preferences-desktop" idPrefix="user-preferences-desktop" />
            <HeaderControls compact className="user-preferences-compact" idPrefix="user-preferences-compact" />
            <div ref={accountRootRef} className="relative hidden md:block">
              <button
                ref={accountTriggerRef}
                type="button"
                onClick={() => setUserMenuOpen((value) => !value)}
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                aria-controls={accountMenuId}
                className="flex cursor-pointer items-center gap-2 rounded-xl border border-border/80 bg-card/80 px-3 py-1.5 text-sm shadow-sm transition-colors active:scale-[0.98] hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                <span className="max-w-[120px] truncate font-medium text-foreground">{userName}</span>
                <ChevronDown
                  className={clsx(
                    'h-3.5 w-3.5 text-muted-foreground/70 transition-transform duration-200',
                    userMenuOpen && 'rotate-180'
                  )}
                />
              </button>
              <AnimatePresence>
                {userMenuOpen && (
                <motion.div
                  ref={accountMenuRef}
                  id={accountMenuId}
                  role="menu"
                  tabIndex={-1}
                  initial={reduceMotion ? false : { opacity: 0, y: -6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
                  transition={reduceMotion ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' }}
                  className="absolute right-0 top-[calc(100%+8px)] z-50 w-auto border-none bg-transparent p-0 shadow-none outline-none"
                >
                  {/* Upstream's menu holds a single `pg-float` logout pill; the
                      account-security entry lives in the sidebar nav instead. */}
                  <button
                    type="button"
                    onClick={handleLogout}
                    role="menuitem"
                    className="pg-float flex min-w-[104px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium text-muted-foreground transition-all duration-200 hover:border-red-500/30 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                  >
                    <LogOut className="h-4 w-4" />
                    {t('uc_logout')}
                  </button>
                </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </header>

        <main className="user-main relative flex-1 overflow-x-hidden px-4 py-6 md:px-6 md:py-8">
          {/*
            Page transition, matching upstream byte-for-byte: its `user-layout.js`
            renders a plain div with
            `animate-in fade-in slide-in-from-bottom-3 duration-layout mx-auto max-w-6xl`
            keyed on `pathname`. That is a CSS-only *enter* animation (fade plus a
            0.75rem rise over `--duration-layout`, 0.3s) with no exit animation and
            no blur, so a navigation remounts the subtree while the old page is
            still painted rather than waiting for an exit to finish. Keeping the
            `key` reproduces that remount; the animation utilities supply the rest.
            A leftover `filter` here would also become the containing block for
            every fixed-position dialog, which is why the dialog host below sits
            outside this wrapper.
          */}
          <div
            key={pathname}
            className="user-content animate-in fade-in slide-in-from-bottom-3 duration-layout mx-auto max-w-6xl"
          >
            {children}
          </div>
        </main>
        <Footer />
        {/* Dialog host: inside `.user-shell` so the theme-scoped light overrides
            still apply, but outside the page-transition wrapper whose residual
            `filter: blur()` would otherwise become the containing block for
            every `position: fixed` overlay inside the user center. */}
        <div id="user-dialog-root" />
        {/*
          「首页弹出」公告：member centre home only. It fetches its own copy of
          `/api/public/notices` rather than reading the dashboard's state, so a
          dashboard loader failing cannot suppress (or fabricate) the popup.
        */}
        {pathname === '/user' ? <PopupNoticeDialog /> : null}
      </div>
    </div>
  );
}
