'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { 
  LayoutDashboard, 
  Users, 
  Settings, 
  LogOut, 
  ShoppingBag, 
  MessageSquare, 
  Ticket, 
  Menu, 
  X, 
  ChevronRight,
  ChevronDown,
  ShieldCheck,
  Gift,
  Package,
  BarChart3,
  BookOpen,
  CreditCard,
  Server,
  Megaphone,
  Banknote,
  BadgePercent,
  Save,
  UsersRound,
  Receipt,
  MonitorPlay
} from 'lucide-react';
import clsx from 'clsx';
import HeaderControls from '@/components/HeaderControls';
import axios from 'axios';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { localImageOrEmpty } from '@/lib/local-assets';
import { AdminBaseProvider, useAdminBase, adminRelativePath } from '@/lib/use-admin-base';
import { isAdminPageAllowed, type AdminAccessRole } from '@/lib/admin-permissions';

function SystemStatus({ accessRole }: { accessRole: AdminAccessRole | null | undefined }) {
  const [status, setStatus] = useState<'loading' | 'normal' | 'api_error' | 'traffic_api_error' | 'traffic_error'>('loading');
  
  const checkStatus = async () => {
    try {
        const res = await axios.get('/api/admin/uhd-status');
        const { status: apiStatus, trafficStatus, traffic } = res.data;
        
        if (apiStatus !== 'online') {
            setStatus('api_error');
            return;
        }

        if (trafficStatus && trafficStatus !== 'online') {
            setStatus('traffic_api_error');
            return;
        }

        // Check traffic
        if (traffic) {
            const usedMB = parseFloat(traffic.traffic || 0);
            
            // Prefer the real per-member aggregate reported by upstream; the saved
            // team-size estimate (1 user = 100GB) is only a fallback.
            const aggregatedTotalMB = parseFloat(traffic.total || traffic.limit || 0);
            const savedSize = localStorage.getItem('team_size_setting');
            const totalMB = aggregatedTotalMB > 0
                ? aggregatedTotalMB
                : (savedSize ? parseInt(savedSize) * 100 * 1024 : 0);
            
            // Only consider traffic error if we have a valid total limit and usage exceeds it
            if (totalMB > 0 && usedMB >= totalMB) {
                setStatus('traffic_error');
                return;
            }
        }
        
        setStatus('normal');
    } catch {
        setStatus('api_error');
    }
  };

  useEffect(() => {
      if (accessRole !== 'super') return;
      const initialCheck = window.setTimeout(() => { void checkStatus(); }, 0);
      const timer = window.setInterval(() => { void checkStatus(); }, 60000);
      return () => {
        window.clearTimeout(initialCheck);
        window.clearInterval(timer);
      };
  }, [accessRole]);

  if (accessRole !== 'super') return null;

  if (status === 'loading') return (
     <div className="admin-status-pill-checking soft-pulse hidden xl:flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.045] px-3 py-1.5 text-xs font-medium shadow-sm motion-reduce:animate-none">
        <span className="w-2 h-2 rounded-full bg-white/35"></span>
        系统检测中...
     </div>
  );

  if (status === 'api_error') return (
     <div className="hidden xl:flex items-center gap-2 rounded-full border border-red-400/20 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-300 shadow-sm">
        <span className="relative flex h-2 w-2">
            <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
        </span>
        API 连接异常
     </div>
  );

  if (status === 'traffic_error') return (
     <div className="hidden xl:flex items-center gap-2 rounded-full border border-orange-300/24 bg-orange-400/10 px-3 py-1.5 text-xs font-medium text-orange-200 shadow-sm">
        <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-orange-400 opacity-75 motion-reduce:animate-none"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-orange-500"></span>
        </span>
        代理流量池耗尽
     </div>
  );

  if (status === 'traffic_api_error') return (
     <div className="hidden xl:flex items-center gap-2 rounded-full border border-orange-300/24 bg-orange-400/10 px-3 py-1.5 text-xs font-medium text-orange-200 shadow-sm">
        <span className="relative flex h-2 w-2">
            <span className="relative inline-flex rounded-full h-2 w-2 bg-orange-500"></span>
        </span>
        流量接口异常
     </div>
  );

  return (
    <div className="hidden xl:flex items-center gap-2 rounded-full border border-emerald-300/20 bg-emerald-400/10 px-3 py-1.5 text-xs font-medium text-emerald-200 shadow-sm">
        <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-reduce:animate-none"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
        </span>
        系统运行正常
    </div>
  );
}

function AdminLayoutContent({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const adminBase = useAdminBase();
  // 自定义 admin_path 时浏览器 pathname 是 `/studio-console/...`；页面内部判断
  // 统一换成相对路径，这样 `settings`/`login` 等既有逻辑不需要感知前缀。
  const relativePath = adminRelativePath(pathname);
  const reduceMotion = useReducedMotion();
  const isLoginPage = relativePath === '/login';
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const userMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const sidebarTriggerRef = useRef<HTMLButtonElement>(null);
  const [currentTab, setCurrentTab] = useState('');
  const [config, setConfig] = useState<Record<string, string>>({});
  const [user, setUser] = useState<{
    username: string;
    role?: string;
    adminRole?: 'super' | 'media' | null;
  } | null>(null);
  const adminAccessRole: AdminAccessRole | null | undefined = user
    ? (user.role === 'admin' ? (user.adminRole === 'media' ? 'media' : 'super') : null)
    : undefined;

  useEffect(() => {
    if (isLoginPage) return;

    // Fetch public config for logo
    fetch('/api/public/config')
      .then(res => res.json())
      .then(data => setConfig(data))
      .catch(err => console.error('Failed to load config', err));

     // Fetch user info
     axios.get('/api/auth/me')
       .then(res => {
           if (res.data.user) {
               setUser(res.data.user);
           }
       })
       .catch(err => console.error('Failed to load user', err));
  }, [isLoginPage]);

  useEffect(() => {
    if (!isUserMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setIsUserMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;

      event.preventDefault();
      setIsUserMenuOpen(false);
      userMenuTriggerRef.current?.focus();
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isUserMenuOpen]);

  // Close the mobile sidebar and return focus to its trigger (matches user-center behavior).
  const closeSidebar = useCallback(() => {
    setIsSidebarOpen((open) => {
      if (!open) return open;
      window.requestAnimationFrame(() => sidebarTriggerRef.current?.focus());
      return false;
    });
  }, [setIsSidebarOpen]);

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

  // The user center keeps its navigation in a drawer until xl. Keep the admin
  // breakpoint in sync, and never leave the document scroll-locked after a
  // mobile drawer is opened and the viewport grows to desktop size.
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1280px)');
    const onResize = () => { if (desktop.matches) closeSidebar(); };
    desktop.addEventListener('change', onResize);
    return () => desktop.removeEventListener('change', onResize);
  }, [closeSidebar]);

  useEffect(() => {
    const syncCurrentTab = () => {
      const params = new URLSearchParams(window.location.search);
      setCurrentTab(params.get('tab') || '');
    };

    const handleSettingsTabChange = (event: Event) => {
      const tab = (event as CustomEvent<string>).detail;
      setCurrentTab(tab || '');
    };

    syncCurrentTab();
    window.addEventListener('popstate', syncCurrentTab);
    window.addEventListener('admin-settings-tab-change', handleSettingsTabChange);

    return () => {
      window.removeEventListener('popstate', syncCurrentTab);
      window.removeEventListener('admin-settings-tab-change', handleSettingsTabChange);
    };
  }, [pathname]);

  const handleLogout = async () => {
    try {
      await axios.post('/api/auth/logout');
    } catch (e) {
      console.error('Logout failed', e);
    }
    
    localStorage.clear();
    sessionStorage.clear();
    window.location.href = `${adminBase}/login`;
  };

  const [expandedMenus, setExpandedMenus] = useState<string[]>(['users', 'configuration', 'system']);

  const toggleMenu = (key: string) => {
    setExpandedMenus(prev => 
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  };

  /** 后台内链统一拼当前前缀；`relative` 形如 `/users`，根为 ''。 */
  const adminHref = (relative: string) => `${adminBase}${relative}`;
  const isAdminPath = (relative: string) =>
    relativePath === relative || relativePath.startsWith(`${relative}/`);

  const menuGroups = [
    {
      title: '主菜单',
      items: [
        { name: '仪表盘', icon: LayoutDashboard, href: adminBase, isActive: relativePath === '' },
      ]
    },
    {
      title: '用户管理',
      key: 'users',
      icon: Users,
      items: [
        { name: '用户列表', icon: Users, href: adminHref('/users'), isActive: isAdminPath('/users') },
        { name: '代理商下级用户', icon: UsersRound, href: adminHref('/members'), isActive: isAdminPath('/members') },
        { name: '数据备份', icon: Save, href: adminHref('/backup'), isActive: isAdminPath('/backup') },
      ]
    },
    {
      items: [
        { name: '代理管理', icon: ShieldCheck, href: adminHref('/agents'), isActive: isAdminPath('/agents') },
        { name: '代理权限中心', icon: ShieldCheck, href: adminHref('/agent-permissions'), isActive: isAdminPath('/agent-permissions') },
        { name: '订单管理', icon: ShoppingBag, href: adminHref('/orders'), isActive: isAdminPath('/orders') },
        { name: '流量统计', icon: BarChart3, href: adminHref('/traffic'), isActive: isAdminPath('/traffic') },
        { name: '客服工单', icon: MessageSquare, href: adminHref('/requests'), isActive: isAdminPath('/requests') },
        { name: '邀请返利', icon: Gift, href: adminHref('/referrals'), isActive: isAdminPath('/referrals') },
      ]
    },
    {
      title: '配置管理',
      key: 'configuration',
      icon: Package,
      items: [
        { name: '订阅配置', icon: CreditCard, href: adminHref('/products'), isActive: isAdminPath('/products') },
        { name: '媒体资产', icon: MonitorPlay, href: adminHref('/media-assets'), isActive: isAdminPath('/media-assets') },
        { name: '兑换码配置', icon: Ticket, href: adminHref('/redeem-codes'), isActive: isAdminPath('/redeem-codes') },
        { name: '兑换记录', icon: Receipt, href: adminHref('/redeem-records'), isActive: isAdminPath('/redeem-records') },
        { name: '优惠码管理', icon: BadgePercent, href: adminHref('/coupons'), isActive: isAdminPath('/coupons') },
      ]
    },
    {
      title: '系统管理',
      key: 'system',
      icon: Server,
      items: [
        { name: '系统配置', icon: Settings, href: adminHref('/settings'), isActive: isAdminPath('/settings') },
        { name: '公告管理', icon: Megaphone, href: adminHref('/notices'), isActive: isAdminPath('/notices') },
        { name: '支付配置', icon: Banknote, href: adminHref('/payments'), isActive: isAdminPath('/payments') },
        { name: '教程管理', icon: BookOpen, href: adminHref('/tutorials'), isActive: isAdminPath('/tutorials') },
      ]
    }
  ];

  const visibleMenuGroups = adminAccessRole === 'super'
    ? menuGroups
    : adminAccessRole === 'media'
      ? menuGroups
          .map((group) => ({
            ...group,
            items: group.items.filter((item) => {
              const relativeItemPath = item.href.slice(adminBase.length);
              return isAdminPageAllowed('media', relativeItemPath ? `/admin${relativeItemPath}` : '/admin');
            }),
          }))
          .filter((group) => group.items.length > 0)
      : [];

  const getPageTitle = (path: string, tab: string) => {
    if (path.includes('settings')) {
      if (tab === 'uhd_api') return '上游 API';
      if (tab === 'email') return '邮箱配置';
      if (tab === 'telegram') return 'Telegram 配置';
      return '系统设置';
    }

    const segment = path.split('/').pop();
    switch(segment) {
      case 'admin': return '仪表盘';
      case 'users': return '用户管理';
      case 'members': return '代理商下级用户';
      case 'backup': return '数据备份';
      case 'agents': return '代理管理';
      case 'agent-permissions': return '代理权限中心';
      case 'orders': return '订单管理';
      case 'requests': return '客服工单';
      case 'referrals': return '邀请返利';
      case 'products': return '订阅配置';
      case 'media-assets': return '媒体资产';
      case 'redeem-codes': return '兑换码配置';
      case 'redeem-records': return '兑换记录';
      case 'coupons': return '优惠码管理';
      case 'traffic': return '流量统计';
      case 'tutorials': return '教程管理';
      case 'notices': return '公告管理';
      case 'payments': return '支付配置';
      case 'settings': return '系统配置';
      default: return '管理后台';
    }
  };

  if (isLoginPage) {
    return <>{children}</>;
  }

  // 内部根路径传 `/admin`，让既有的 `case 'admin'` 命中仪表盘；传 `/` 会落到
  // default 的「管理后台」，自定义前缀下标题因此会错一档。
  const pageTitle = getPageTitle(relativePath || '/admin', currentTab);
  const siteName = (config['site_name'] || '视屿影业').trim();
  const brandMark = Array.from(siteName)[0] || '视';

  return (
    <div className="admin-shell app-scrollbars relative isolate flex min-h-screen overflow-x-clip bg-page-glow text-gray-100 font-sans selection:bg-orange-400/30">
      <div className="glow-orb left-[-160px] top-10 h-[28rem] w-[28rem] bg-orange-400/12" />
      <div className="glow-orb bottom-[-120px] right-[-140px] h-[30rem] w-[30rem] bg-blue-500/14" />
      {/* Mobile Overlay */}
      {isSidebarOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 xl:hidden transition-opacity"
          onClick={closeSidebar}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside className={clsx(
        "admin-sidebar",
        "fixed top-0 left-0 z-50 h-full w-60 border-r border-white/8 bg-[rgba(18,23,32,0.94)] backdrop-blur-xl transition-transform duration-300 ease-out xl:translate-x-0 shadow-2xl xl:shadow-none",
        isSidebarOpen ? "translate-x-0" : "-translate-x-full"
      )} id="admin-sidebar" aria-label="后台导航">
        <div className="flex flex-col h-full">
          {/* Sidebar Header */}
          <div className="flex h-14 items-center border-b border-white/8 px-4">
            <div className="flex min-w-0 items-center gap-3">
              {localImageOrEmpty(config['site_logo']) ? (
                <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-[rgba(8,10,16,0.92)]">
                  <Image
                    src={localImageOrEmpty(config['site_logo'])} 
                    alt="站点 Logo"
                    fill
                    sizes="36px"
                    className="object-contain p-1"
                    unoptimized
                  />
                </div>
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-orange-300 via-orange-400 to-blue-500 text-sm font-bold text-slate-950">
                  {brandMark}
                </div>
              )}
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-white">
                  {siteName}
                </p>
                <p className="text-[10px] text-white/48">
                  运营管理
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={closeSidebar}
              aria-label="关闭导航菜单"
              className="ml-auto rounded-lg p-1.5 text-white/55 hover:bg-white/6 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 xl:hidden"
            >
              <X size={20} />
            </button>
          </div>

          {/* Navigation */}
          <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-2">
            {visibleMenuGroups.map((group, groupIndex) => (
              <div key={group.title || groupIndex} className="space-y-2">
                {group.key ? (
                  // Collapsible Group
                  <div className="space-y-1">
                    <button
                      type="button"
                      onClick={() => toggleMenu(group.key!)}
                      aria-expanded={expandedMenus.includes(group.key!)}
                      className="w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium text-white/56 hover:bg-white/6 hover:text-white transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
                    >
                      <div className="flex items-center gap-3">
                        {group.icon && <group.icon className="w-5 h-5" />}
                        <span>{group.title}</span>
                      </div>
                      <ChevronDown 
                        className={clsx(
                          "w-4 h-4 transition-transform duration-200 opacity-50",
                          expandedMenus.includes(group.key!) ? "" : "-rotate-90"
                        )} 
                      />
                    </button>
                    <AnimatePresence initial={false}>
                      {expandedMenus.includes(group.key!) && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={reduceMotion ? { duration: 0 } : { duration: 0.2, ease: "easeInOut" }}
                          className="overflow-hidden"
                        >
                          <div className="space-y-1 pt-1 relative">
                            {/* Tree line guide */}
                            <div className="absolute left-[26px] top-0 bottom-2 z-20 w-px bg-white/8" />
                            
                            {group.items.map((item) => {
                              const Icon = item.icon;
                              const isActive = item.isActive;
                              return (
                                <Link
                                  key={item.href}
                                  href={item.href}
                                  onClick={() => setIsSidebarOpen(false)}
                                  className={clsx(
                                    "group relative z-10 ml-[30px] mr-1 flex items-center justify-between rounded-lg py-2.5 pl-3 pr-3 text-sm transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
                                    isActive 
                                      ? "bg-white/8 text-white font-medium" 
                                      : "text-white/52 hover:bg-white/6 hover:text-white"
                                  )}
                                  aria-current={isActive ? 'page' : undefined}
                                >
                                  <div className="flex items-center gap-2.5">
                                    <Icon className={clsx("w-4 h-4 transition-colors", isActive ? "text-orange-300" : "text-white/36 group-hover:text-white/76")} />
                                    <span className="text-sm">{item.name}</span>
                                  </div>
                                </Link>
                              );
                            })}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                ) : (
                  // Flat Group (Main Menu)
                  <>
                    {group.title && (
                      <p className="mb-2 px-4 text-xs font-semibold uppercase tracking-[0.2em] text-white/40">
                        {group.title}
                      </p>
                    )}
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const isActive = item.isActive;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setIsSidebarOpen(false)}
                          className={clsx(
                            "group flex items-center justify-between rounded-lg px-3 py-2.5 text-sm transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
                            isActive 
                              ? "bg-white/8 text-white font-semibold" 
                              : "text-white/54 hover:bg-white/6 hover:text-white"
                          )}
                          aria-current={isActive ? 'page' : undefined}
                        >
                          <div className="flex items-center gap-3">
                            <Icon className={clsx("w-5 h-5 transition-colors", isActive ? "text-orange-300" : "text-white/34 group-hover:text-white/76")} />
                            <span>{item.name}</span>
                          </div>
                          {isActive && <ChevronRight className="w-4 h-4 opacity-50 text-white/60" />}
                        </Link>
                      );
                    })}
                  </>
                )}
              </div>
            ))}
          </nav>

          {/* User Profile & Logout */}
          <div className="border-t border-white/8 bg-black/18 p-3">
            <button 
              onClick={handleLogout}
              className="group flex w-full items-center gap-3 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-red-300 transition-colors hover:bg-red-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60"
            >
              <div className="rounded-xl bg-red-500/12 p-2 transition-colors group-hover:bg-red-500/18">
                <LogOut className="w-4 h-4" />
              </div>
              <span>退出登录</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex min-h-screen min-w-0 flex-1 flex-col overflow-x-clip transition-all duration-300 xl:ml-60">
        {/* Top Header */}
        <header className="admin-header sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-white/8 bg-[rgba(18,23,32,0.78)] px-4 backdrop-blur-xl md:px-6">
            <div className="flex min-w-0 flex-1 items-center gap-3 md:gap-4">
                <button
                    ref={sidebarTriggerRef}
                    type="button"
                    onClick={() => setIsSidebarOpen(true)}
                    aria-label="打开导航菜单"
                    aria-expanded={isSidebarOpen}
                    aria-controls="admin-sidebar"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/65 transition-colors hover:bg-white/6 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 xl:hidden"
                >
                    <Menu size={16} />
                </button>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="hidden truncate text-xs font-medium text-white/55 sm:inline">{siteName}后台</span>
                  <span className="block truncate text-sm font-semibold text-white">{pageTitle}</span>
                </div>
            </div>
            
            <div className="flex shrink-0 items-center gap-2 md:gap-3">
                 <SystemStatus accessRole={adminAccessRole} />
                 {/* `hideLanguageSwitcher`: the admin console is Chinese-only by
                     design (no `useLanguage` consumers under app/admin), so the
                     menu would switch its own labels and nothing else. */}
                 <HeaderControls hideLanguageSwitcher className="user-preferences-desktop" />
                 <HeaderControls compact hideLanguageSwitcher className="user-preferences-compact" />
                 <div className="relative hidden md:block" ref={userMenuRef}>
                    <button 
                        ref={userMenuTriggerRef}
                        type="button"
                        onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
                        aria-label="管理员菜单"
                        aria-expanded={isUserMenuOpen}
                        aria-haspopup="menu"
                        aria-controls="admin-account-menu"
                        className="flex h-8 items-center gap-2 rounded-xl border border-border/80 bg-card/80 px-3 text-sm shadow-sm transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                    >
                        <span className="max-w-[120px] truncate text-white">{user?.username || '管理员'}</span>
                        <ChevronDown className={clsx('h-3.5 w-3.5 text-white/50 transition-transform duration-200', isUserMenuOpen && 'rotate-180')} />
                    </button>
                    
                    {/* User Dropdown Menu */}
                    <div className={clsx(
                        "admin-user-menu",
                        "absolute top-[calc(100%+8px)] right-0 z-50 w-auto min-w-[180px] origin-top-right transition-[opacity,transform] duration-200",
                        isUserMenuOpen ? "opacity-100 scale-100 translate-y-0" : "opacity-0 scale-95 -translate-y-2 pointer-events-none"
                    )} id="admin-account-menu" role="menu" aria-hidden={!isUserMenuOpen}>
                        <div role="presentation" className="border-b border-border/60 px-4 py-2 text-xs font-medium text-muted-foreground">{siteName}运营后台</div>
                        <button
                            type="button"
                            onClick={handleLogout}
                            role="menuitem"
                            tabIndex={isUserMenuOpen ? 0 : -1}
                            className="pg-float flex min-w-[104px] items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium text-muted-foreground transition-colors hover:border-red-500/30 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                        >
                            <LogOut className="h-4 w-4" />
                            退出登录
                        </button>
                    </div>
                 </div>
            </div>
        </header>

        <div className="w-full space-y-8 p-4 md:px-6 md:py-8 animate-in fade-in duration-layout">
            {children}
        </div>
      </main>
    </div>
  );
}


export default function AdminLayoutClient({
  children,
  publicAdminPath,
}: {
  children: React.ReactNode;
  publicAdminPath: string;
}) {
  return (
    <AdminBaseProvider publicPath={publicAdminPath}>
      <AdminLayoutContent>{children}</AdminLayoutContent>
    </AdminBaseProvider>
  );
}
