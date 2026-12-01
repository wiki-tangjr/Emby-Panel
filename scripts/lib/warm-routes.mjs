/**
 * 跑测前统一预热：把所有路由编译完成，再开始任何断言。
 *
 * ## 为什么需要它（2026-09-20 定位的一族间歇性 500）
 *
 * dev 是**按路由惰性编译**的，而每次编译都会重写 `.next/dev/` 下的 manifest：
 *
 * - 写端 `setup-dev-bundler.js` 用 `writeFile(path, JSON.stringify(...))`，
 *   **非原子**——写入前先把文件截成 0 字节。
 * - 读端 `load-manifest.external.js` 是 `JSON.parse(readFileSync(path))`。
 *
 * 两者撞上就抛 `SyntaxError: Unexpected end of JSON input`，请求返回 500。
 * 实测证据（/tmp/panel-dev.log）：18 次该 SyntaxError，每一次紧随的 500 都满足
 * `total ≈ compile`（4.7s/4.6s、5.5s/5.5s、2.9s/2.9s）而 render 只有 9-25ms；
 * `app-paths-manifest.json` 的 mtime 正落在跑测窗口内。同一竞态还有另一面：
 * 并发探针复现出路由**瞬态 404**（/api/auth/me、/api/public/config 各命中一次）。
 *
 * 它有两个独立的触发源，必须都关掉：
 *
 * 1. **闲置淘汰**：Next 默认 `maxInactiveAge: 60s`，路由闲置一分钟即被丢弃，
 *    下次命中重编译。`/api/auth/login` 因此被重编译 **7 次**——每个脚本都要先
 *    登录，而脚本间隔远超 60s。已由 `next.config.ts` 的 `onDemandEntries`
 *    （30 分钟 / buffer 40）从源头消除，实测闲置 75s 后二次命中
 *    `compile: 10ms`、零重编译。
 * 2. **首访编译并发**：脚本第一次打某条路由时，编译与请求同时在飞。本模块负责
 *    把它变成**串行、断言前完成**，于是断言期间不再有编译，竞态窗口消失。
 *
 * ## 为什么必须串行
 *
 * webpack 是单飞（single-flight）构建：并发请求会一起阻塞在同一次编译上，等于
 * 主动把更多请求推进那个窗口。串行预热每条路由最多一次编译，且都发生在断言前。
 *
 * ## 为什么无 cookie 是安全的
 *
 * 预热的目的是**触发编译**，不是执行 handler。所有需要鉴权的路由都先
 * `getSession()` / `requireAdmin()` 再读 body、再调上游，因此无 cookie 一律
 * 401/403 短路：不写库、不写盘、不触达上游（实测 `GET /api/admin/backup/config`
 * → 403 且 `compile: 138ms`）。已逐条核对「GET handler 里含写操作」的 4 个路由：
 * `auth/me`、`user/invites`、`admin/users/[id]` 均在鉴权处短路；
 * `public/tutorials` 的自增计数只在带 `?id=` 时发生，预热不传该参数。
 *
 * 动态段一律用占位值，只为编译到路由模板；handler 会在校验处提前返回。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { discoverAppRoutes } from './app-routes.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const API_DIR = path.join(ROOT, 'app', 'api');

/** 动态段占位值：足够让路由匹配成功，又不会被当成真实资源 id。 */
const PARAM_PLACEHOLDER = 'warm-probe-0';

/** 动态段 `[param]` → 占位值，用于把路由模板变成可请求的 path。 */
function instantiate(template) {
  return template.replace(/\[[^\]]+\]/g, PARAM_PLACEHOLDER);
}

/** 枚举全部 API 路由模板（`app/api/**\/route.ts`）。 */
function discoverApiRoutes() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name === 'route.ts') {
        const rel = path.relative(path.join(ROOT, 'app'), abs).replace(/\\/g, '/');
        out.push('/' + rel.replace(/\/route\.ts$/, ''));
      }
    }
  };
  if (fs.existsSync(API_DIR)) walk(API_DIR);
  return out.sort();
}

/**
 * 单条路由的预热请求。**永不抛错**：预热关心的是「路由被编译了」，不是响应码。
 * 404/401/403/400 都是预期结果（占位参数与无 cookie 的正常短路）。
 */
async function warmOne(base, p, { timeoutMs = 120000, headers } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(base + p, {
      method: 'GET',
      cache: 'no-store',
      headers,
      signal: controller.signal,
    });
    return res.status;
  } catch {
    return null; // 连接层错误：交给 waitForDevServer 处理，预热本身不失败
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 串行预热页面路由与 API 路由。
 *
 * @param {string} base 例如 http://127.0.0.1:5001
 * @param {object} [opts]
 * @param {(p:string,status:number|null)=>void} [opts.onRoute] 每条路由的进度回调
 * @param {boolean} [opts.skipPages] 只预热 API（用于已经自己导航过页面的脚本）
 * @param {boolean} [opts.skipApis] 只预热页面
 * @returns {Promise<{pages:number, apis:number, errors:number}>}
 */
export async function warmAllRoutes(base, { onRoute, skipPages = false, skipApis = false } = {}) {
  const root = base.replace(/\/$/, '');
  let pages = 0;
  let apis = 0;
  let errors = 0;

  if (!skipPages) {
    // `SWEEP_EXEMPT` 里的路由是 redirect 壳或 re-export，同样值得编译：它们
    // 仍在 manifest 里，跳过等于把窗口留给跑测期间的真实导航。
    for (const template of discoverAppRoutes()) {
      // `SWEEP_EXEMPT` 里的 redirect 壳与 re-export 同样要预热：它们仍在 manifest
      // 里，跳过就等于把竞态窗口留给跑测期间对它们的真实导航。
      const status = await warmOne(root, instantiate(template));
      pages += 1;
      if (status === null) errors += 1;
      if (onRoute) onRoute(instantiate(template), status);
    }
  }

  if (!skipApis) {
    for (const template of discoverApiRoutes()) {
      const status = await warmOne(root, instantiate(template));
      apis += 1;
      if (status === null) errors += 1;
      if (onRoute) onRoute(instantiate(template), status);
    }
  }

  return { pages, apis, errors };
}

/** 只预热脚本即将用到的少数路由（比全量预热便宜，适合小脚本）。 */
export async function warmPaths(base, paths, { onRoute, headers } = {}) {
  const root = base.replace(/\/$/, '');
  for (const p of paths) {
    const status = await warmOne(root, p, { headers });
    if (onRoute) onRoute(p, status);
  }
}

export { discoverApiRoutes, instantiate };
