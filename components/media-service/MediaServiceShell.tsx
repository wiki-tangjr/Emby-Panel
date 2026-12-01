'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import clsx from 'clsx';
import {
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Heart,
  House,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Tv,
} from 'lucide-react';
import HeaderControls from '@/components/HeaderControls';
import Footer from '@/components/Footer';
import SegmentedTabs from '@/components/ui/SegmentedTabs';
import { useLanguage } from '@/context/LanguageContext';
import { localImageOrEmpty } from '@/lib/local-assets';
import { bindMediaStateAccount, hydrateMediaState, resetMediaState } from '@/lib/media-state-client';
import { UNAUTHORIZED_EVENT } from '@/lib/media/catalog-store';
import { usePopover } from '@/lib/use-popover';
import { mediaCopy } from './media-copy';
import StreamSearch from './StreamSearch';

export type MediaLine = {
  id: string;
  name: string;
  description?: string;
  enabled?: boolean;
};

type MediaUser = {
  id: number;
  username: string;
  role?: string;
  trafficLimit?: number;
  expireDate?: string | null;
  expireTime?: string | null;
};

type MediaServiceState = {
  config: Record<string, string>;
  hasAccess: boolean;
  lines: MediaLine[];
  loading: boolean;
  user: MediaUser | null;
  /** Re-pull config/session/lines without a full reload (used by /speed login). */
  refresh: () => Promise<void>;
};

const MediaServiceContext = createContext<MediaServiceState | null>(null);

/* Header nav is text-only upstream; the icon map only feeds the mobile bar,
   where upstream uses House / Clapperboard / Tv / Heart at 22px. */
const NAV_ITEMS = [
  { to: '/stream', key: 'home', end: true, icon: House },
  { to: '/stream/movies', key: 'movies', end: false, icon: Clapperboard },
  { to: '/stream/series', key: 'series', end: false, icon: Tv },
  { to: '/stream/favorites', key: 'favorites', end: false, icon: Heart },
] as const;
/**
 * Upstream's route matcher: detail routes fold back into their list tab, and
 * `/stream` is an exact match so it never swallows the other entries.
 */
function activeNavKey(pathname: string) {
  if (pathname.startsWith('/stream/tv/')) return '/stream/series';
  if (pathname.startsWith('/stream/movies/')) return '/stream/movies';
  for (const item of NAV_ITEMS) {
    if (item.end) {
      if (pathname === item.to) return item.to;
    } else if (pathname === item.to || pathname.startsWith(`${item.to}/`)) {
      return item.to;
    }
  }
  return null;
}

/**
 * Upstream paints its wordmark in two tones (`UHD` + gold `Stream`). Our brand
 * name comes from site config, so split it in half instead of hardcoding the
 * seam: CJK names break at the midpoint, short names keep the last glyph gold.
 */
function splitBrand(name: string): [string, string] {
  const chars = Array.from(name.trim());
  if (chars.length >= 4) {
    const cut = Math.ceil(chars.length / 2);
    return [chars.slice(0, cut).join(''), chars.slice(cut).join('')];
  }
  if (chars.length >= 2) {
    return [chars.slice(0, -1).join(''), chars.slice(-1).join('')];
  }
  return [name.trim(), ''];
}

export function useMediaService() {
  const value = useContext(MediaServiceContext);
  if (!value) {
    throw new Error('useMediaService must be used inside MediaServiceShell');
  }
  return value;
}

/**
 * Data layer shared by every media surface. Split out of the chrome so /speed
 * can render its own `pg-chrome` header (upstream does not reuse the stream
 * shell there) while still reading the same access state.
 */
export function MediaServiceProvider({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<Record<string, string>>({});
  const [user, setUser] = useState<MediaUser | null>(null);
  const [lines, setLines] = useState<MediaLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [accessCheckedAt, setAccessCheckedAt] = useState<number | null>(null);

  const aliveRef = useRef(true);
  const loadSequence = useRef(0);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      loadSequence.current += 1;
    };
  }, []);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    const [configData, userData, lineData] = await Promise.all([
      fetch('/api/public/config', { cache: 'no-store' }).then((response) => response.json()).catch(() => ({})),
      fetch('/api/auth/me', { cache: 'no-store' }).then((response) => response.json()).catch(() => ({})),
      fetch('/api/public/media-lines', { cache: 'no-store' }).then((response) => response.json()).catch(() => []),
    ]);
    if (!aliveRef.current || sequence !== loadSequence.current) return;
    // Bind before rendering children: their effects may issue catalogue reads
    // in the same commit, and those reads must use the new account's cache.
    bindMediaStateAccount(userData?.user?.id ?? null);
    setConfig(configData || {});
    setUser(userData?.user || null);
    setLines(Array.isArray(lineData) ? lineData : []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load);
    const expired = () => {
      loadSequence.current += 1;
      resetMediaState();
      setUser(null);
      setLoading(false);
    };
    const refreshOnFocus = () => { void load(); };
    window.addEventListener(UNAUTHORIZED_EVENT, expired);
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      window.removeEventListener(UNAUTHORIZED_EVENT, expired);
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [load]);

  useEffect(() => {
    const updateAccessTime = () => setAccessCheckedAt(Date.now());
    updateAccessTime();
    const timer = window.setInterval(updateAccessTime, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  /**
   * Pulls the account's media rows (favourites, watch state, removals) into
   * the in-memory mirror once per session, so every page can keep reading them
   * synchronously. The store broadcasts the same events the pages already
   * listen to, so the rows repaint as soon as they land.
   *
   * Logging out clears the mirror: the next account must never inherit the
   * previous one's history.
   */
  useEffect(() => {
    if (loading) return;
    if (!user) {
      resetMediaState();
      return;
    }
    void hydrateMediaState();
  }, [loading, user]);

  const hasAccess = useMemo(() => {
    if (user?.role === 'agent') return true;
    const expiresAt = user?.expireDate || user?.expireTime;
    if (!expiresAt || Number(user?.trafficLimit || 0) <= 0) return false;
    return accessCheckedAt === null || new Date(expiresAt).getTime() > accessCheckedAt;
  }, [accessCheckedAt, user]);

  const state = useMemo(
    () => ({ config, hasAccess, lines, loading, user, refresh: load }),
    [config, hasAccess, lines, loading, user, load]
  );

  return <MediaServiceContext.Provider value={state}>{children}</MediaServiceContext.Provider>;
}

export function MediaAccessGate() {
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].access;
  return (
    <div className="media-legacy-frame">
    <section className="media-access-gate">
      <div className="media-access-gate-icon">
        <LockKeyhole className="h-6 w-6" />
      </div>
      <p className="media-eyebrow">{copy.eyebrow}</p>
      <h1>{copy.title}</h1>
      <p>{copy.description}</p>
      <div className="mt-7 flex flex-wrap justify-center gap-3">
        <Link href="/user/subscription/plans" className="media-action-primary">
          {copy.plans}
        </Link>
        <Link href="/user" className="media-action-secondary">
          {copy.back}
        </Link>
      </div>
    </section>
    </div>
  );
}

function initialOf(name?: string | null) {
  const first = Array.from((name ?? '').trim())[0];
  return first ? first.toUpperCase() : 'U';
}

/** Upstream menu row: icon, label, optional trailing chevron, danger tone. */
function AccountMenuItem({
  href,
  icon,
  label,
  tone,
  onSelect,
}: {
  href?: string;
  icon: React.ReactNode;
  label: string;
  tone?: 'danger';
  onSelect?: () => void;
}) {
  const className = clsx(
    'group/menu w-full flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg text-[14px] font-medium cursor-pointer',
    'transition-colors',
    tone === 'danger' ? 'stream-menu-danger' : 'stream-menu-item'
  );
  const iconClass = clsx(
    'shrink-0 transition-colors',
    tone === 'danger' ? 'stream-menu-icon-danger' : 'stream-menu-icon'
  );
  const inner = (
    <>
      <span className={iconClass}>{icon}</span>
      <span className="flex-1 text-left">{label}</span>
      {href && (
        <ChevronRight
          className="w-3.5 h-3.5 shrink-0 stream-menu-chevron transition-transform duration-150 group-hover/menu:translate-x-0.5"
          strokeWidth={2}
        />
      )}
    </>
  );

  if (href) {
    return (
      <Link href={href} onClick={onSelect} className={className}>
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" className={className} onClick={onSelect}>
      {inner}
    </button>
  );
}

function AccountMenu() {
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const { locale } = useLanguage();
  const { user } = useMediaService();
  const router = useRouter();
  const copy = mediaCopy[locale].account;
  const name = user?.username || 'User';
  const initial = initialOf(user?.username);

  async function logout() {
    resetMediaState();
    await axios.post('/api/auth/logout').catch(() => {});
    router.push('/login');
    router.refresh();
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={copy.trigger}
        aria-expanded={open}
        aria-haspopup="menu"
        className={clsx(
          'flex items-center gap-1.5 rounded-md px-2 py-1.5 cursor-pointer',
          'transition-colors stream-acct-trigger',
          open && 'stream-acct-trigger-open'
        )}
      >
        {/* Upstream paints the avatar `from-gold-400 to-gold-600`; gold-600 is
            not a defined token upstream, so their second stop fades to
            transparent and the dark initial drops to ~2.3:1. We end the ramp at
            gold-500 instead: same warm look, initial stays above 4.5:1. */}
        <span className="w-7 h-7 rounded-md bg-gradient-to-br from-gold-400 to-gold-500 flex items-center justify-center text-ink-950 text-xs font-bold">
          {initial}
        </span>
        <ChevronDown
          className={clsx(
            'w-3.5 h-3.5 stream-acct-chevron transition-transform duration-200',
            open && 'rotate-180'
          )}
        />
      </button>

      {open && (
        <div
          role="menu"
          className={clsx(
            'absolute right-0 top-[calc(100%+10px)] z-[60]',
            'w-[min(calc(100vw-1rem),16rem)]',
            'rounded-xl pg-panel',
            'origin-top-right animate-pg-pop p-2.5'
          )}
        >
          <div className="flex items-center gap-3 px-2 py-2">
            <span className="w-11 h-11 rounded-full bg-gradient-to-br from-gold-300 to-gold-500 grid place-items-center text-ink-950 text-base font-bold">
              {initial}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold stream-acct-name truncate">{name}</span>
            </span>
          </div>
          <div className="my-1.5 h-px stream-acct-divider" />
          <ul className="space-y-0.5">
            <li>
              <AccountMenuItem
                href="/user"
                icon={<LayoutDashboard className="w-[16px] h-[16px]" strokeWidth={1.85} />}
                label={copy.backend}
                onSelect={() => setOpen(false)}
              />
            </li>
            <li>
              <AccountMenuItem
                icon={<LogOut className="w-[16px] h-[16px]" strokeWidth={1.85} />}
                label={copy.logout}
                tone="danger"
                onSelect={logout}
              />
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}

function StreamHeader() {
  const pathname = usePathname();
  const { locale } = useLanguage();
  const { config } = useMediaService();
  const copy = mediaCopy[locale];
  const [scrolled, setScrolled] = useState(false);
  const navKey = activeNavKey(pathname);

  const siteName = config.site_name || '视屿影业';
  const logo = localImageOrEmpty(config.site_logo) || '/logo.png';
  const [brandHead, brandTail] = splitBrand(siteName);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={clsx(
        'fixed top-0 inset-x-0 z-50 select-none transition-[background-color,backdrop-filter] duration-300',
        scrolled ? 'stream-chrome-surface' : 'stream-chrome-gradient'
      )}
      style={{ height: 'var(--header-h)' }}
    >
      <div className="mx-auto max-w-[1800px] h-full px-4 sm:px-6 lg:px-10 flex items-center gap-4 md:gap-8">
        <Link
          href="/stream"
          className="flex items-center gap-2.5 group shrink-0 select-none"
          aria-label={`${siteName} ${copy.mediaService}`}
        >
          <span
            className="grid h-[34px] w-[34px] place-items-center drop-shadow-[0_4px_10px_rgba(95,188,247,0.25)]"
            aria-hidden="true"
          >
            <img src={logo} alt="" className="h-[34px] w-[34px] object-contain" />
          </span>
          <span className="font-display font-bold tracking-tight text-[16px] hidden sm:inline stream-brand-head">
            {brandHead}
            {brandTail && <span className="stream-brand-tail">{brandTail}</span>}
          </span>
        </Link>

        <nav className="hidden md:flex items-center" aria-label={copy.mediaService}>
          <SegmentedTabs
            variant="pill"
            size="md"
            activeKey={navKey}
            items={NAV_ITEMS.map((item) => ({
              key: item.to,
              label: copy.nav[item.key],
              href: item.to,
            }))}
          />
        </nav>

        <div className="flex-1" />

        <div className="flex items-center gap-1">
          {/* Our own addition: upstream forces dark here, we keep the switchers. */}
          <HeaderControls className="stream-controls hidden md:flex" />
          <HeaderControls compact className="stream-controls-compact md:hidden" />
          <StreamSearch />
          <div className="ml-1">
            <AccountMenu />
          </div>
        </div>
      </div>
    </header>
  );
}

function StreamTabBar() {
  const pathname = usePathname();
  const { locale } = useLanguage();
  const copy = mediaCopy[locale].nav;
  const navKey = activeNavKey(pathname);

  return (
    <nav
      aria-label={copy.mobile}
      className={clsx(
        'fixed inset-x-0 bottom-0 z-40 md:hidden',
        'stream-tabbar',
        'pb-[env(safe-area-inset-bottom)]'
      )}
    >
      <div className="flex items-stretch">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = navKey === item.to;
          return (
            <Link
              key={item.to}
              href={item.to}
              aria-current={active ? 'page' : undefined}
              className={clsx(
                'flex flex-1 flex-col items-center justify-center gap-1 pb-1.5 pt-2',
                'text-[11px] font-medium transition-colors select-none',
                active ? 'stream-tab-active' : 'stream-tab'
              )}
            >
              <Icon className="h-[22px] w-[22px]" strokeWidth={active ? 2.2 : 1.8} />
              {copy[item.key]}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/**
 * Port of upstream's stream shell (assets/layout-C6y64YYL.js).
 *
 * Upstream hardcodes `data-force-dark`; we keep the identical chrome but drive
 * colours from semantic classes so the user's light/dark switcher still works.
 * `--header-h` is set on the root exactly like upstream so every page can
 * offset its content with `pt-[calc(var(--header-h)+Npx)]`.
 */
export default function MediaServiceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isPlayRoute = pathname === '/stream/play';

  return (
    <MediaServiceProvider>
      <div
        data-stream-shell={isPlayRoute ? 'play' : 'page'}
        className={clsx(
          'media-service-shell app-scrollbars min-h-dvh',
          !isPlayRoute && 'stream-shell-padded'
        )}
        style={{ '--header-h': '72px', '--stream-header-h': '72px' } as React.CSSProperties}
      >
        <StreamHeader />
        <main className="media-service-main">{children}</main>
        <Footer />
        {!isPlayRoute && <StreamTabBar />}
      </div>
    </MediaServiceProvider>
  );
}

/**
 * Upstream's /speed is a separate shell: sticky `pg-chrome` header with only a
 * theme control, over a `spd-bg` gradient. It never renders the stream nav.
 */
export function SpeedShell({ children }: { children: React.ReactNode }) {
  const { locale } = useLanguage();
  const { config } = useMediaService();
  const copy = mediaCopy[locale];
  const siteName = config.site_name || '视屿影业';
  const logo = localImageOrEmpty(config.site_logo) || '/logo.png';
  const [brandHead, brandTail] = splitBrand(siteName);

  return (
    <div className="media-service-shell app-scrollbars spd-bg min-h-dvh text-foreground">
      <header className="pg-chrome sticky top-0 z-30 border-b">
        <div className="mx-auto flex w-full max-w-7xl items-center gap-3 px-3 py-3.5 sm:px-6 lg:px-8">
          <Link href="/stream" className="flex items-center gap-2.5 shrink-0" aria-label={siteName}>
            <span className="grid h-[34px] w-[34px] place-items-center" aria-hidden="true">
              <img src={logo} alt="" className="h-[34px] w-[34px] object-contain" />
            </span>
            <span className="font-display text-[16px] font-bold tracking-tight stream-brand-head sm:text-[17px]">
              {brandHead}
              {brandTail && <span className="stream-brand-tail">{brandTail}</span>}
            </span>
          </Link>
          <div className="flex-1" />
          <HeaderControls className="stream-controls" />
        </div>
      </header>
      <div className="mx-auto w-full max-w-7xl px-3 pb-6 sm:px-6 sm:pb-8 lg:px-8 lg:pb-10">
        <div className="pt-3 lg:pt-4">{children}</div>
      </div>
      <Footer />
    </div>
  );
}
