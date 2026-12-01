/**
 * 「安全模式」的请求入口判定。
 *
 * 后台设置页承诺：「开启后除了站点URL以外的绑定本站点的域名访问都将会被403」。
 * 这句话必须由代理层执行，页面/接口层各自去判会漏掉静态资源、API 与未来新增的
 * 路由；这里因此只负责一件事：判断当前请求的 Host 是否等于 `site_url` 的 Host。
 *
 * 三条不让步的语义：
 * - 只有显式开启（`safe_mode === 'true'`）且 `site_url` 能解析出 Host 才启用；
 *   没配 `site_url` 时放行，避免一个空配置把整个站锁死。
 * - 只比较 Host，不比较协议或路径：上游把同一域名下的 http/https、带/不带端口
 *   都视为同一个站点；反代常见的 `x-forwarded-host` 也按同一口径处理。
 * - 数据库读失败一律放行并记录一次警告。安全模式是加固，不是让一次 SQLite
 *   抖动演变成全站 403 的故障放大器。
 *
 * 读取带短 TTL 缓存：每次请求都查 SQLite 会让静态资源也背上一次 I/O，而运营者
 * 保存后几秒内生效完全够用。缓存只缓存成功读到的一组值；失败不缓存，下一次请求
 * 会立刻重试，避免数据库恢复后还要等一整个 TTL。
 */
import { prisma } from '@/lib/prisma';
import { normalizeAdminPath } from '@/lib/admin-path';

const SAFE_MODE_CACHE_TTL_MS = 5_000;

type SafeModeConfig = {
  enabled: boolean;
  siteHost: string | null;
  /** 后台对外路径段，已归一化；默认 `admin`。 */
  adminPath: string;
};

type SafeModeStore = {
  cached: { expiresAt: number; value: SafeModeConfig } | null;
  inFlight: Promise<SafeModeConfig> | null;
  warned: boolean;
};

/**
 * 缓存必须挂在 `globalThis` 上，不能是模块级变量。
 *
 * Next 的 `proxy.ts` 与 route handler 是两个独立 webpack 编译层：dev 下它们各自
 * 持有一份模块实例，模块级 `cached` 会有两份。后台保存 `safe_mode` 时只清掉了
 * route handler 那份，代理层那份脏缓存仍会存活到 TTL 结束 —— E2E 实测开启后
 * 第一次外域请求仍返回 200。挂到 globalThis 后同进程内两条编译层共享同一个 store，
 * `invalidateSafeModeCache()` 才能让设置立即生效。
 */
const globalForSafeMode = globalThis as unknown as { __shSafeModeStore?: SafeModeStore };
const store: SafeModeStore = globalForSafeMode.__shSafeModeStore ??= {
  cached: null,
  inFlight: null,
  warned: false,
};

/** 后台保存 `safe_mode` / `site_url` 后立即作废旧缓存，不必等 TTL 到期。 */
export function invalidateSafeModeCache() {
  store.cached = null;
}

function normalizeHost(raw: string | null | undefined): string | null {
  const first = String(raw || '').split(',')[0]?.trim().toLowerCase();
  if (!first) return null;

  // IPv6 用方括号包住端口，例如 `[::1]:5001`；裸 IPv6 没有可剥离的端口。
  if (first.startsWith('[')) {
    const end = first.indexOf(']');
    return end > 0 ? first.slice(1, end) : first.slice(1);
  }

  const colon = first.lastIndexOf(':');
  const host = colon > 0 && first.indexOf(':') === colon ? first.slice(0, colon) : first;
  return host || null;
}

function hostFromSiteUrl(raw: string): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;

  try {
    return normalizeHost(new URL(value).host);
  } catch {
    try {
      return normalizeHost(new URL(`https://${value}`).host);
    } catch {
      return null;
    }
  }
}

/** 当前请求的 Host；优先反代传来的 `x-forwarded-host`。 */
export function requestHost(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-host');
  const host = forwarded || request.headers.get('host');
  if (host) return normalizeHost(host);

  try {
    return normalizeHost(new URL(request.url).host);
  } catch {
    return null;
  }
}

async function loadSafeModeConfig(): Promise<SafeModeConfig> {
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: ['safe_mode', 'site_url', 'admin_path'] } },
    select: { key: true, value: true },
  });
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const siteHost = hostFromSiteUrl(values.site_url || '');
  return {
    enabled: values.safe_mode === 'true' && Boolean(siteHost),
    siteHost,
    adminPath: normalizeAdminPath(values.admin_path),
  };
}

export async function getSafeModeConfig(): Promise<SafeModeConfig> {
  const now = Date.now();
  if (store.cached && store.cached.expiresAt > now) return store.cached.value;
  if (store.inFlight) return store.inFlight;

  store.inFlight = loadSafeModeConfig()
    .then((value) => {
      store.cached = { expiresAt: Date.now() + SAFE_MODE_CACHE_TTL_MS, value };
      store.warned = false;
      return value;
    })
    .catch((error) => {
      if (!store.warned) {
        store.warned = true;
        console.error('[safe-mode] failed to read settings; allowing request:', error);
      }
      return { enabled: false, siteHost: null, adminPath: 'admin' } satisfies SafeModeConfig;
    })
    .finally(() => {
      store.inFlight = null;
    });

  return store.inFlight;
}

/**
 * 返回 true 表示当前 Host 在安全模式下应被 403。
 *
 * `safe_mode` 显式关闭、`site_url` 无法解析、或数据库不可读时都返回 false。
 */
export async function isBlockedBySafeMode(request: Request): Promise<boolean> {
  const config = await getSafeModeConfig();
  if (!config.enabled || !config.siteHost) return false;

  const host = requestHost(request);
  return host !== config.siteHost;
}
