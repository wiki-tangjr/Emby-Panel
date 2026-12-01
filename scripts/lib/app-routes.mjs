/**
 * 扫描清单的反逃逸闸门。
 *
 * `theme-sweep` 与 `responsive-sweep` 原先各自硬编码页面清单，`app/` 里新增页面
 * 不会自动进扫描，于是「切到白天模式有些文字颜色没跟着变」这类问题可以长期藏在
 * 漏扫页里。2026-09-18 实测：全站 63 个 `page.tsx`，主题扫描只覆盖 49 条 path，
 * 下面 7 个**有自己 UI 的真实页面**从未被扫过——
 *   /admin/redeem-records（19 KB 真页面，有专属功能检查却没有主题检查）
 *   /stream/movies、/stream/series、/stream/favorites、/stream/play
 *   /stream/movies/[movieID]、/stream/tv/[tvID]
 *
 * 这个模块从文件系统发现路由，要求每条路由**要么被扫描覆盖、要么显式豁免并写明
 * 理由**。新增页面而忘记接入扫描时，两个 sweep 会在启动阶段直接失败，而不是
 * 静默少扫一页。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const APP_DIR = path.join(ROOT, 'app');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, out);
    else if (entry.name === 'page.tsx') out.push(abs);
  }
  return out;
}

/** 全部 app 路由模板（动态段保留 `[param]` 形式），首页为 `/`。 */
export function discoverAppRoutes() {
  return walk(APP_DIR)
    .map((file) => {
      const rel = path
        .relative(APP_DIR, file)
        .replace(/\\/g, '/')
        // `page.tsx` 本身是路由文件名的固定后缀，去掉后剩下的才是路由；
        // `app/page.tsx` 去掉后为空串，对应首页 `/`（不是 `/page.tsx`）。
        .replace(/(^|\/)page\.tsx$/, '');
      return rel === '' ? '/' : `/${rel}`;
    })
    .sort();
}

/**
 * 显式豁免：没有自己的 UI、因此不需要主题/响应式扫描的路由。
 * 逐条写理由是刻意的——豁免清单一旦腐化成「懒得扫就丢进来」，闸门就失效了。
 * 新增豁免前请先确认它真的不渲染任何独有文案。
 */
export const SWEEP_EXEMPT = new Map([
  // 纯 redirect 壳：文件 ≤6 行、只有 `redirect(...)`，服务端 307 直接走人，
  // 浏览器永远看不到它的 DOM。旧链接可用性由 legacy-dashboard-redirect-check 覆盖。
  ['/register', '纯 redirect 壳 → /signup'],
  ['/pub/landing', '纯 redirect 壳 → /pub'],
  ['/pub/login', '纯 redirect 壳 → /login'],
  ['/pub/pricing', '纯 redirect 壳 → /pricing'],
  ['/pub/signup', '纯 redirect 壳 → /signup'],
  ['/pub/forgot-password', '纯 redirect 壳 → /forgot-password'],
  // 53 字节的 re-export：`export { default } from '@/app/page'`，与首页同一个
  // 组件且 `app/pub/` 下没有自己的 layout，扫 `/` 已覆盖同一份 UI。
  ['/pub', 're-export 首页组件，无独立 layout'],
  // 代理后台 requires an authenticated agent fixture with a permission grant;
  // the shared member/admin visual sweeps intentionally do not impersonate one.
  // It is covered by the dedicated native Chrome acceptance flow.
  ['/agent', '代理专属会话页面，由原生 Chrome 代理验收覆盖'],
]);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 路由模板 → 匹配具体 path 的正则（`[param]` 段匹配任意非斜杠片段）。 */
function templateToRegExp(template) {
  const pattern = escapeRegExp(template).replace(/\\\[([A-Za-z0-9_]+)\\\]/g, '[^/]+');
  return new RegExp(`^${pattern}$`);
}

/** 去掉 query 与结尾斜杠，便于把 `/stream/play?media=x` 归回路由模板。 */
export function normalizeSweepPath(rawPath) {
  const bare = String(rawPath).split('?')[0].replace(/\/+$/, '');
  return bare === '' ? '/' : bare;
}

/** 既没被覆盖、也不在豁免清单里的路由（就是"漏扫"）。 */
export function uncoveredAppRoutes(coveredPaths) {
  const covered = [...new Set(coveredPaths.map(normalizeSweepPath))];
  return discoverAppRoutes().filter((template) => {
    if (SWEEP_EXEMPT.has(template)) return false;
    const matcher = templateToRegExp(template);
    return !covered.some((item) => matcher.test(item));
  });
}

/** 豁免清单里已经不存在的路由（防止豁免项随重构腐化成死条目）。 */
export function staleExemptions() {
  const routes = new Set(discoverAppRoutes());
  return [...SWEEP_EXEMPT.keys()].filter((template) => !routes.has(template));
}

/**
 * 启动阶段闸门。任一条件不满足就抛错，让 sweep 直接红而不是少扫几页。
 *
 * @param {string[]} coveredPaths 本次扫描实际会访问的 path（可含 query）
 * @param {string} who 调用方名字，出现在错误信息里
 */
export function assertSweepCoverage(coveredPaths, who) {
  const stale = staleExemptions();
  if (stale.length) {
    throw new Error(
      `${who}: SWEEP_EXEMPT 里有 ${stale.length} 条路由已不存在，请清理：\n` +
        stale.map((item) => `  - ${item}`).join('\n'),
    );
  }
  const uncovered = uncoveredAppRoutes(coveredPaths);
  if (uncovered.length) {
    throw new Error(
      `${who}: ${uncovered.length} 条 app 路由未被扫描覆盖，也没有显式豁免：\n` +
        uncovered.map((item) => `  - ${item}`).join('\n') +
        `\n请把样本加进 ${who} 的页面清单（动态段要给真实 id，否则量到的是 404 壳），` +
        `或在本文件 SWEEP_EXEMPT 里写明豁免理由。`,
    );
  }
  return {
    routes: discoverAppRoutes().length,
    exempt: SWEEP_EXEMPT.size,
    covered: new Set(coveredPaths.map(normalizeSweepPath)).size,
  };
}
