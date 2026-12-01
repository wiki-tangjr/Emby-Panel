/**
 * 「后台路径」(`admin_path`) 定向 E2E。
 *
 * 产品口径来自设置页那句「修改后将会改变原有的admin路径」。实现是 proxy.ts
 * 把自定义前缀 rewrite 到内部 `/admin/*`，同时旧 `/admin` 做 308，登录保护与
 * 后台内链都必须跟着自定义前缀走。这里覆盖的正是这三件浏览器可见的事：
 *
 * 1. 保存后**立即**生效（不等 safe-mode 的 5s 缓存 TTL）；
 * 2. 自定义前缀未登录 -> 跳到自定义登录页；旧前缀 -> 308 到新前缀；
 * 3. 登录后能打开自定义控制台，布局标题是「仪表盘」，侧栏链接是自定义前缀；
 *
 * 严格低负载：一个 headless Chromium、串行、不触达上游；结束时无论成败都把
 * admin_path 还原为跑前值。
 *
 * 跑法：nice -n 15 node scripts/admin-path-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { requestJsonResilient } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const TMP_PATH = process.env.PANEL_TMP_ADMIN_PATH || 'zz-admin-path-e2e';

let checks = 0;
let failures = 0;
let browser = null;
let releaseUpstreamBlock = () => {};
let original = '';

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

async function saveSettings(request, data) {
  const res = await request.post(`${BASE}/api/admin/site-config`, { data });
  if (!res.ok()) throw new Error(`site-config save failed: ${res.status()} ${await res.text()}`);
  return res;
}

async function restore(request) {
  await saveSettings(request, { admin_path: original }).catch((error) => {
    console.error('failed to restore admin_path:', error);
  });
}

/** 直接读响应，不经浏览器跟随重定向。 */
async function probePath(request, path) {
  return request.get(`${BASE}${path}`, { maxRedirects: 0 });
}

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('admin-path-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark('/tmp/panel-dev.log');

  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const request = context.request;

  const login = await request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  check('管理员登录 200', login.status() === 200, `status=${login.status()}`);

  const current = await request.get(`${BASE}/api/admin/site-config`);
  check('读取后台设置 200', current.ok(), `status=${current.status()}`);
  const body = await current.json();
  original = String(body.admin_path ?? '');
  console.log(`original admin_path=${JSON.stringify(original)}`);

  // 跑测期间清掉可能残留的旧 cookie 只保留管理员会话；后续直接复用 request。
  try {
    await saveSettings(request, { admin_path: TMP_PATH });

    // 1. 保存后立即生效：旧路径 308，必须带正确 query/hash 语义（query 由 Next 拼）。
    const legacyRoot = await probePath(request, '/admin');
    check('旧 /admin 308', legacyRoot.status() === 308, `status=${legacyRoot.status()}`);
    check('旧 /admin 跳到新前缀',
      legacyRoot.headers()['location'] === `/${TMP_PATH}`,
      legacyRoot.headers()['location']);

    const legacyNested = await probePath(request, '/admin/users?tab=invite');
    check('旧子路径 308 保留后缀',
      legacyNested.status() === 308 && legacyNested.headers()['location'] === `/${TMP_PATH}/users?tab=invite`,
      `status=${legacyNested.status()} location=${legacyNested.headers()['location']}`);

    // 2. API 不受后台路径影响（仍是既有契约）。
    const api = await probePath(request, '/api/admin/site-config');
    check('/api/admin/* 不跟随自定义前缀', api.status() === 200, `status=${api.status()}`);

    // 3. 自定义登录页公开；登录会跳到自定义根路径。两条必须在各自的会话里
    // 验证：/admin/login 对已登录用户本来就是 307，拿管理员会话测「公开性」
    // 会把正确的保护行为误报成页面坏了。
    const noAuth = await browser.newContext();
    const noAuthRequest = noAuth.request;
    const customLogin = await probePath(noAuthRequest, `/${TMP_PATH}/login`);
    check('未登录自定义登录页 200', customLogin.status() === 200, `status=${customLogin.status()}`);

    const guarded = await probePath(noAuthRequest, `/${TMP_PATH}`);
    check('未登录自定义根路径 307',
      guarded.status() === 307,
      `status=${guarded.status()}`);
    check('未登录跳到自定义登录页',
      guarded.headers()['location'] === `/${TMP_PATH}/login`,
      guarded.headers()['location']);
    await noAuth.close();

    const loggedInLogin = await probePath(request, `/${TMP_PATH}/login`);
    check('已登录访问登录页 307 回控制台',
      loggedInLogin.status() === 307 && loggedInLogin.headers()['location'] === `/${TMP_PATH}`,
      `status=${loggedInLogin.status()} location=${loggedInLogin.headers()['location']}`);

    // 4. 登录后的浏览器可见结果：标题、侧栏链接都不得回到旧 /admin。
    const page = await context.newPage();
    await page.goto(`${BASE}/${TMP_PATH}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h1');
    check('自定义根路径渲染仪表盘标题',
      (await page.locator('h1').first().innerText()).trim() === '概览仪表盘',
      await page.locator('h1').first().innerText());

    const hrefs = await page.locator('a[href]').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('href')).filter(Boolean));
    check('后台内链使用自定义前缀',
      hrefs.some((href) => href.startsWith(`/${TMP_PATH}/`)) && !hrefs.some((href) => href === '/admin' || href.startsWith('/admin/')),
      JSON.stringify(hrefs.slice(0, 12)));

    await page.close();
  } finally {
    await restore(request);
    const restored = (await requestJsonResilient(request, `${BASE}/api/admin/site-config`)).body;
    check('admin_path 已还原', restored?.admin_path === original,
      JSON.stringify(restored && { admin_path: restored.admin_path }));
  }

  checkUpstreamIsolation({ logStart, check, allowMissingLog: true });
}

main()
  .catch((error) => {
    failures += 1;
    console.error('admin-path e2e crashed:', error);
  })
  .finally(async () => {
    await browser?.close().catch(() => undefined);
    releaseUpstreamBlock();
    console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
