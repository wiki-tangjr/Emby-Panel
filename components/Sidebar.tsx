'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import axios from 'axios';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  BookOpen,
  ChevronDown,
  CircleUser,
  Ban,
  Film,
  Gauge,
  Gift,
  History,
  House,
  LayoutDashboard,
  LogOut,
  MessageSquareText,
  PackageSearch,
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptText,
  ShieldCheck,
  Ticket,
  Tv,
  Users,
  Wallet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { localImageOrEmpty } from '@/lib/local-assets';
import { safeHref } from '@/lib/safe-link';
import { useLanguage } from '@/context/LanguageContext';
import type { DictionaryTextKey } from '@/locales/dictionary';

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
  isCollapsed: boolean;
  toggleCollapse: () => void;
}

type NavItem = {
  to: string;
  label: DictionaryTextKey;
  icon: LucideIcon;
  external?: boolean;
};

type NavGroup = {
  title: DictionaryTextKey;
  icon: LucideIcon;
  items: NavItem[];
};

const baseNavGroups: NavGroup[] = [
  {
    title: 'uc_group_overview',
    icon: LayoutDashboard,
    items: [{ to: '/user', label: 'uc_nav_dashboard', icon: LayoutDashboard }],
  },
  {
    title: 'uc_group_finance',
    icon: Wallet,
    items: [
      { to: '/user/subscription/plans', label: 'uc_nav_plans', icon: PackageSearch },
      { to: '/user/subscription/records', label: 'uc_nav_records', icon: History },
      { to: '/user/fund-orders', label: 'uc_nav_fund_orders', icon: ReceiptText },
      { to: '/user/redeem', label: 'uc_nav_redeem', icon: Ticket },
    ],
  },
  {
    title: 'uc_group_account',
    icon: CircleUser,
    items: [
      { to: '/user/security', label: 'uc_nav_security', icon: ShieldCheck },
      { to: '/user/invite', label: 'uc_nav_invite', icon: Gift },
    ],
  },
  {
    title: 'agent_group',
    icon: Users,
    items: [{ to: '/user/agent', label: 'agent_data', icon: Users }],
  },
  {
    title: 'uc_group_requests',
    icon: MessageSquareText,
    items: [
      { to: '/user/help/media-requests', label: 'uc_nav_requests', icon: Film },
      { to: '/user/help/media-requests/mine', label: 'uc_nav_my_requests', icon: History },
      { to: '/user/help/media-requests/plaza', label: 'uc_nav_request_plaza', icon: Users },
    ],
  },
];

function getNavGroups(showServiceTools: boolean, isAdmin: boolean, docsHref: string, isAgent: boolean): NavGroup[] {
  // Restriction management is admin-only upstream. Inject the entries only for
  // admins so regular users never reach the "无权查看限制管理" gate.
  const groups = baseNavGroups.filter((group) => isAgent || group.title !== 'agent_group').map((group) => {
    if (!isAdmin || group.title !== 'uc_group_requests') return group;
    // Typed explicitly: the spread array literal alone infers `label: string`.
    const adminItems: NavItem[] = [
      { to: '/user/help/media-requests/title-blocks', label: 'uc_nav_title_blocks', icon: Ban },
      { to: '/user/help/media-requests/user-restrictions', label: 'uc_nav_user_restrictions', icon: Users },
    ];
    return {
      ...group,
      items: [...group.items, ...adminItems],
    };
  });

  const toolItems: NavItem[] = [
    ...(showServiceTools ? ([{ to: '/speed', label: 'uc_nav_speed', icon: Gauge }] as NavItem[]) : []),
    { to: docsHref, label: 'uc_nav_tutorial', icon: BookOpen, external: !docsHref.startsWith('/') },
  ];

  return [
    ...groups,
    {
      title: 'uc_group_tools',
      icon: Tv,
      items: toolItems,
    },
  ];
}

function isGroupActive(pathname: string, group: NavGroup) {
  return group.items.some((item) => !item.external && (
    item.to === '/user' ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`)
  ));
}

function SidebarGroup({
  group,
  pathname,
  onNavigate,
}: {
  group: NavGroup;
  pathname: string;
  onNavigate?: () => void;
}) {
  const { t } = useLanguage();
  const active = isGroupActive(pathname, group);
  const collapsible = group.items.length > 1;
  const [open, setOpen] = useState(active);

  useEffect(() => {
    if (active) {
      setOpen(true);
    }
  }, [active]);

  if (!collapsible) {
    const item = group.items[0];
    const Icon = item.icon;
    // `aria-current` is set explicitly (not left to Next's exact-match default)
    // because it is what the sliding indicator measures against.
    const linkActive = !item.external && (pathname === item.to || pathname.startsWith(`${item.to}/`));
    if (item.external) {
      return (
        <div>
          <p className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground/75">
            {t(group.title)}
          </p>
          <a
            href={item.to}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onNavigate}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted-foreground transition-all duration-200 hover:bg-foreground/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
          >
            <Icon className="h-4 w-4 shrink-0" />
            {t(item.label)}
          </a>
        </div>
      );
    }
    return (
      <div>
        <p className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground/75">
          {t(group.title)}
        </p>
        <Link
          href={item.to}
          onClick={onNavigate}
          aria-current={linkActive ? 'page' : undefined}
          className={clsx(
            'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-all duration-200 active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60',
            linkActive ? 'text-foreground' : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground'
          )}
        >
          <Icon className={clsx('h-4 w-4 shrink-0', linkActive && 'text-primary')} />
          {t(item.label)}
        </Link>
      </div>
    );
  }

  const GroupIcon = group.icon;

  return (
    <div>
      <p className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground/75">
        {t(group.title)}
      </p>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-current={active ? 'page' : undefined}
        className={clsx(
          'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-all duration-200 active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60',
          active ? 'text-foreground' : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground'
        )}
      >
        <GroupIcon className={clsx('h-4 w-4 shrink-0', active && 'text-primary')} />
        <span className="flex-1 text-left">{t(group.title)}</span>
        <ChevronDown
          className={clsx('h-3.5 w-3.5 shrink-0 transition-transform duration-200', !open && '-rotate-90')}
        />
      </button>
      {/* `data-group-collapsed` lets the slider ignore active items inside a
          collapsed group, matching upstream. */}
      <div
        data-group-collapsed={!open}
        className={clsx('overflow-hidden transition-all duration-200', open ? 'max-h-96' : 'max-h-0')}
      >
        <div className="ml-4 mt-0.5 space-y-0.5 border-l border-border/70 pb-1 pl-3">
          {group.items.map((item) => {
            const Icon = item.icon;
            const itemActive = !item.external && (pathname === item.to || pathname.startsWith(`${item.to}/`));
            if (item.external) {
              return (
                <a
                  key={item.to}
                  href={item.to}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={onNavigate}
                  className="flex items-center gap-2 px-3 py-2 rounded-md text-sm text-muted-foreground transition-all duration-200 hover:bg-foreground/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  {t(item.label)}
                </a>
              );
            }
            return (
              <Link
                key={item.to}
                href={item.to}
                onClick={onNavigate}
                aria-current={itemActive ? 'page' : undefined}
                className={clsx(
                  'flex items-center gap-2 px-3 py-2 rounded-md text-sm transition-all duration-200 active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60',
                  itemActive ? 'text-foreground font-medium' : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground'
                )}
              >
                <Icon className={clsx('h-3.5 w-3.5 shrink-0', itemActive && 'text-primary')} />
                {t(item.label)}
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function IconRail({
  groups,
  pathname,
  onExpand,
  onNavigate,
}: {
  groups: NavGroup[];
  pathname: string;
  onExpand: () => void;
  onNavigate: (target?: string) => void;
}) {
  const { t } = useLanguage();

  return (
    <nav className="flex flex-1 flex-col items-center gap-1 py-4">
      {groups.map((group, index) => {
        const active = isGroupActive(pathname, group);
        const Icon = group.icon;
        const single = group.items.length === 1;
        const target = group.items[0]?.to;

        return (
          <button
            key={`${group.title}-${index}`}
            type="button"
            onClick={() => {
              if (single && target) {
                if (group.items[0]?.external) {
                  window.open(target, '_blank', 'noopener,noreferrer');
                  return;
                }
                onNavigate(target);
                return;
              }
              onExpand();
            }}
            title={t(group.title)}
            className={clsx(
              'flex h-10 w-10 items-center justify-center rounded-xl transition-all duration-150 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60',
              active ? 'text-primary' : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground'
            )}
          >
            <Icon className="h-[18px] w-[18px]" />
          </button>
        );
      })}
    </nav>
  );
}

export default function Sidebar({ isOpen, onClose, isCollapsed, toggleCollapse }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { t, locale } = useLanguage();
  const [userName, setUserName] = useState('U');
  const [userRole, setUserRole] = useState('user');
  const [hasActivePlan, setHasActivePlan] = useState(false);
  const [config, setConfig] = useState<Record<string, string>>({});
  const sidebarRef = useRef<HTMLElement>(null);
  const reduceMotion = useReducedMotion();
  const navRef = useRef<HTMLElement>(null);
  const [sliderRect, setSliderRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  /* Upstream slides a single glass indicator between nav rows instead of
     painting a background per row. The active row is found via
     `aria-current="page"` and ignored while its group is collapsed; the
     indicator re-measures on route change, on the collapse transitions
     (`transitionend`) and on resize/font-load. */
  const measureSlider = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const active = nav.querySelector('[aria-current="page"]');
    if (!active || active.closest('[data-group-collapsed="true"]')) {
      setSliderRect(null);
      return;
    }
    const navBox = nav.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    setSliderRect({
      x: box.left - navBox.left,
      y: box.top - navBox.top + nav.scrollTop,
      w: box.width,
      h: box.height,
    });
  }, []);

  useLayoutEffect(() => {
    measureSlider();
  }, [measureSlider, pathname, isCollapsed, locale]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const onEnd = () => measureSlider();
    nav.addEventListener('transitionend', onEnd);
    window.addEventListener('resize', onEnd);
    if (document.fonts?.ready) {
      document.fonts.ready.then(onEnd).catch(() => {});
    }
    return () => {
      nav.removeEventListener('transitionend', onEnd);
      window.removeEventListener('resize', onEnd);
    };
  }, [measureSlider, isCollapsed]);

  useEffect(() => {
    fetch('/api/public/config', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => setConfig(data))
      .catch(() => {});

    axios
      .get('/api/auth/me')
      .then((res) => {
        const user = res.data.user;
        if (user?.username) setUserName(user.username);
        setUserRole(user?.role || 'user');
        setHasActivePlan(Boolean(user?.expireTime && new Date(user.expireTime).getTime() > Date.now() && Number(user?.trafficLimit || 0) > 0));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    onClose();
  }, [onClose, pathname]);

  useEffect(() => {
    if (!isOpen) return;

    const frame = window.requestAnimationFrame(() => sidebarRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  const handleLogout = useCallback(async () => {
    try {
      await axios.post('/api/auth/logout');
    } catch {}
    localStorage.clear();
    sessionStorage.clear();
    router.push('/login');
  }, [router]);

  const handleCollapsedNavigation = useCallback(
    (target?: string) => {
      if (target) {
        router.push(target);
        onClose();
        return;
      }
      toggleCollapse();
    },
    [onClose, router, toggleCollapse]
  );

  const hasMediaAccess = hasActivePlan || userRole === 'agent';

  const docsHref = safeHref(config.site_docs_url) || '/docs';
  const navGroups = useMemo(
    () => getNavGroups(hasMediaAccess, userRole === 'admin', docsHref, userRole === 'agent'),
    [docsHref, hasMediaAccess, userRole]
  );

  const siteName = config.site_name || '视屿影业';
  // Playback stays on this deployment. The server resolves the configured
  // provider line after the member selects an opaque id.
  const mediaUrl = '/stream';
  const mediaIconClass = 'flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground';
  /* Upstream's rotating conic-gradient ring on the stream CTA. */
  const mediaBeamClass = 'pg-beam [--pg-beam-strength:36%] [--pg-beam-duration:9s]';

  return (
    <>
      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.button
            type="button"
            aria-label={t('uc_close_nav')}
            className="fixed inset-0 z-40 bg-black/55 backdrop-blur-sm xl:hidden"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={reduceMotion ? { duration: 0 } : { duration: 0.22, ease: 'easeOut' }}
            onClick={onClose}
          />
        )}
      </AnimatePresence>

      <aside
        ref={sidebarRef}
        id="user-sidebar"
        aria-label={t('uc_nav_label')}
        tabIndex={-1}
        data-collapsed={isCollapsed}
        className={clsx(
          'user-sidebar fixed inset-y-0 left-0 z-50 flex h-screen flex-col overscroll-contain border-r border-foreground/8 bg-[rgba(15,18,27,0.96)] backdrop-blur-2xl transition-[transform,width] duration-[380ms] ease-[cubic-bezier(.32,.72,0,1)] xl:duration-300',
          isOpen ? 'translate-x-0' : '-translate-x-full xl:translate-x-0',
          isCollapsed ? 'w-[60px]' : 'w-60'
        )}
      >
        <div
          className={clsx(
            'flex h-16 shrink-0 items-center border-b border-foreground/8 transition-all duration-300',
            isCollapsed ? 'justify-center px-0' : 'justify-between px-4'
          )}
        >
          {!isCollapsed && (
            <Link href="/" className="flex items-center gap-3 transition-opacity hover:opacity-80">
              {localImageOrEmpty(config.site_logo) ? (
                <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-foreground/10 bg-white/90">
                  <img src={localImageOrEmpty(config.site_logo)} alt={siteName} className="h-full w-full object-contain p-0.5" />
                </span>
              ) : (
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-400 text-sm font-bold text-black">
                  {Array.from(siteName.trim())[0] || '视'}
                </span>
              )}
              <div>
                <p className="text-sm font-bold tracking-wide text-foreground">{siteName}</p>
                <p className="text-[11px] text-muted-foreground">{t('uc_shell_title')}</p>
              </div>
            </Link>
          )}

          <button
            type="button"
            onClick={onClose}
            className="ml-2 flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition active:scale-[0.94] hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 xl:hidden"
            aria-label={t('uc_close_nav')}
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={toggleCollapse}
            className={clsx(
              'hidden h-7 w-7 items-center justify-center rounded-lg border border-foreground/10 text-muted-foreground transition-all hover:border-foreground/20 hover:bg-foreground/8 hover:text-foreground xl:flex',
              isCollapsed && 'mx-auto'
            )}
            title={isCollapsed ? t('uc_expand_sidebar') : t('uc_collapse_sidebar')}
          >
            {isCollapsed ? <PanelLeftOpen className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
          </button>
        </div>

        {isCollapsed ? (
          <IconRail
            groups={navGroups}
            pathname={pathname}
            onExpand={toggleCollapse}
            onNavigate={handleCollapsedNavigation}
          />
        ) : (
          <nav ref={navRef} className="relative flex-1 space-y-4 overflow-y-auto px-2.5 py-4">
            {sliderRect && (
              <span
                aria-hidden="true"
                className="tab-slider pointer-events-none absolute left-0 top-0 -z-[1] rounded-lg border backdrop-blur-md bg-white/80 border-black/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_3px_12px_-3px_rgba(35,64,110,0.22)] dark:bg-white/[0.08] dark:border-white/15 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_18px_-6px_rgba(0,0,0,0.4)]"
                style={{
                  transform: `translate(${sliderRect.x}px, ${sliderRect.y}px)`,
                  width: sliderRect.w,
                  height: sliderRect.h,
                }}
              />
            )}
            {navGroups.map((group, index) => (
              <SidebarGroup key={`${group.title}-${index}`} group={group} pathname={pathname} onNavigate={onClose} />
            ))}
          </nav>
        )}

        <div className="shrink-0 border-t border-foreground/8 py-3">
          {isCollapsed ? (
            <div className="flex flex-col items-center gap-1 px-0">
              <Link
                href="/"
                title={t('uc_back_home')}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors active:scale-[0.94] hover:bg-foreground/6 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
              >
                <House className="h-4 w-4" />
              </Link>
              {hasMediaAccess && (
                <a
                  href={mediaUrl}
                  title={`${t('uc_go_stream')} · ${t('uc_stream_hint')}`}
                  className={`${mediaBeamClass} flex h-10 w-10 items-center justify-center rounded-xl border border-primary/25 bg-primary/[0.06] text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] transition-colors active:scale-[0.94] hover:bg-primary/[0.12] dark:bg-primary/[0.1] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60`}
                >
                  <Tv className="h-4 w-4" />
                </a>
              )}
            </div>
          ) : (
            <div className="space-y-0.5 px-2.5">
              <Link
                href="/"
                className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-muted-foreground transition-colors active:scale-[0.985] hover:bg-foreground/6 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
              >
                <House className="h-3.5 w-3.5" />
                {t('uc_back_home')}
              </Link>
              {hasMediaAccess && (
                <a
                  href={mediaUrl}
                  className="group flex items-center gap-3 rounded-xl px-3 py-2 transition-colors active:scale-[0.985] hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                >
                  <span
                    aria-hidden="true"
                    className={`${mediaBeamClass} flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/[0.07] text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)]`}
                  >
                    <Tv className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground/90 transition-colors group-hover:text-foreground">
                      {t('uc_go_stream')}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">{t('uc_stream_hint')}</span>
                  </span>
                </a>
              )}
            </div>
          )}
        </div>

        <div className="border-t border-foreground/8 px-2.5 py-3">
          <button
            type="button"
            onClick={handleLogout}
            className={clsx(
              'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm transition-colors active:scale-[0.985] hover:bg-red-500/10 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60',
              isCollapsed ? 'justify-center px-0 text-muted-foreground' : 'text-muted-foreground'
            )}
          >
            <LogOut className="h-4 w-4" />
            {!isCollapsed && `${t('uc_logout')} (${userName})`}
          </button>
        </div>
      </aside>
    </>
  );
}
