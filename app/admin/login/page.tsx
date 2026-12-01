
'use client';
import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import axios from 'axios';
import { useRouter } from 'next/navigation';
import HeaderControls from '@/components/HeaderControls';
import { useAdminBase } from '@/lib/use-admin-base';
import { localImageOrEmpty } from '@/lib/local-assets';

type PublicSiteConfig = {
  site_name?: string;
  site_logo?: string;
};

export default function AdminLogin() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [siteConfig, setSiteConfig] = useState<PublicSiteConfig>({});
  const router = useRouter();
  const adminBase = useAdminBase();

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : {}))
      .then((data: PublicSiteConfig) => setSiteConfig(data ?? {}))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const siteName = siteConfig.site_name?.trim() || '视屿影业';
  const logoSrc = localImageOrEmpty(siteConfig.site_logo) || '/logo.png';

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const res = await axios.post('/api/auth/login', { username, password, rememberMe });
      const user = res.data.user;

      if (user && user.role === 'admin') {
          router.push(adminBase);
      } else {
          // If not admin, logout immediately to clear cookie and show error
          await axios.post('/api/auth/logout');
          setError('该账号没有管理员权限，禁止访问后台');
      }
    } catch (err: unknown) {
      const message = axios.isAxiosError<{ error?: string }>(err) ? err.response?.data?.error : undefined;
      setError(message || '登录失败，请检查用户名和密码');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="admin-login relative flex min-h-screen flex-col overflow-hidden bg-page-glow text-white font-sans">
      <div className="glow-orb left-[-160px] top-[-120px] h-80 w-80 bg-orange-400/12" />
      <div className="glow-orb bottom-[-160px] right-[-120px] h-96 w-96 bg-blue-500/14" />
      <HeaderControls
        className="absolute right-4 top-4 z-20 sm:right-6 sm:top-6"
        compact
        hideLanguageSwitcher
      />
      <main className="relative flex flex-1 flex-col items-center justify-center p-4">
        <div className="w-full max-w-md">
            <div className="text-center mb-8 flex flex-col items-center">
                <div className="relative mb-6 h-16 w-16 rounded-2xl border border-white/10 bg-white/90 p-2 shadow-[0_18px_50px_rgba(245,146,76,0.25)]">
                    <Image src={logoSrc} alt={siteName} fill sizes="64px" className="object-contain p-2" priority />
                </div>
                <h1 className="text-3xl font-bold text-white mb-2">
                    {siteName} · 管理后台
                </h1>
                <p className="text-white/52">请使用管理员账号登录</p>
            </div>

            <div className="auth-glass-panel overflow-hidden rounded-[28px]">
                <div className="p-8">
                    <form onSubmit={handleLogin} className="space-y-5">
                        <div className="space-y-2">
                            <label htmlFor="admin-username" className="text-sm font-medium text-white/76">管理员账号</label>
                            <input 
                                id="admin-username"
                                type="text" 
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                placeholder="请输入管理员用户名"
                                className="w-full rounded-xl border border-white/10 bg-white/[0.045] px-4 py-3 text-white placeholder:text-white/28 transition-all focus:border-orange-400/60 focus:outline-none focus:ring-2 focus:ring-orange-400/20"
                                required
                            />
                        </div>
                        <div className="space-y-2">
                            <label htmlFor="admin-password" className="text-sm font-medium text-white/76">密码</label>
                            <input 
                                id="admin-password"
                                type="password" 
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="请输入密码"
                                className="w-full rounded-xl border border-white/10 bg-white/[0.045] px-4 py-3 text-white placeholder:text-white/28 transition-all focus:border-orange-400/60 focus:outline-none focus:ring-2 focus:ring-orange-400/20"
                                required
                            />
                        </div>

                        <div className="flex items-center justify-between">
                            <label className="flex items-center space-x-2 cursor-pointer">
                                <input 
                                    type="checkbox" 
                                    checked={rememberMe}
                                    onChange={(e) => setRememberMe(e.target.checked)}
                                    className="h-4 w-4 rounded border-white/15 bg-white/[0.045] text-orange-400 focus:ring-orange-400/30"
                                />
                                <span className="text-sm text-white/52">记住登录状态</span>
                            </label>
                        </div>

                        {error && (
                            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm text-center" role="alert">
                                {error}
                            </div>
                        )}

                        <button 
                            type="submit" 
                            disabled={loading}
                            className="button-primary w-full rounded-xl py-3.5 font-bold transition-all active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {loading ? '正在验证...' : '进入后台'}
                        </button>
                    </form>
                </div>
            </div>
            
            <div className="mt-8 text-center text-sm text-white/42">
                <Link href="/" className="transition-colors hover:text-white/70">← 返回前台首页</Link>
            </div>
        </div>
      </main>
    </div>
  );
}
