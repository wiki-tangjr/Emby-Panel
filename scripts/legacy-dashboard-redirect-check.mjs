/**
 * The legacy `/dashboard/*` route tree was deleted (18 unreachable files): every
 * path already 307'd to `/user/*` via `next.config.ts` redirects, which Next.js
 * runs *before* middleware, so `proxy.ts`'s `/dashboard` branch and the
 * `UserShellLayout` title aliases never executed.
 *
 * This check pins the contract that must survive the deletion: logged in, each
 * legacy link still lands on the right `/user/*` page and renders it (not a
 * login bounce, not a blank shell). It also re-checks the auth matcher after
 * `/dashboard/:path*` was dropped from `proxy.ts`.
 *
 * One headless browser, serial. Run: nice -n 15 node scripts/legacy-dashboard-redirect-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const USER = 'zz-legacy-redirect';
const PASS = 'LegacyUi2026!';

/** Keep this in sync with `lib/admin-path.ts`; invalid values fall back to `/admin`. */
const RESERVED_ADMIN_PATHS = new Set([
  'api', 'login', 'register', 'signup', 'forgot-password', 'user', 'stream',
  'pricing', 'speed', 'docs', 'pub', 'browser', 'unsubscribe', 'admin', '_next',
]);

/** Legacy path -> the page it must land on, plus a string proving it rendered. */
const REDIRECTS = [
  ['/dashboard', '/user', '仪表盘'],
  ['/dashboard/profile', '/user/security', '账号安全'],
  ['/dashboard/recharge', '/user/fund-orders', '资金明细'],
  ['/dashboard/service-subscription', '/user/subscription/plans', '订阅服务'],
  ['/dashboard/orders', '/user/subscription/records', '订阅记录'],
  ['/dashboard/redeem', '/user/redeem', '兑换补给'],
  ['/dashboard/invite', '/user/invite', '邀请返利'],
  ['/dashboard/requests', '/user/help/support', '客服中心'],
  ['/dashboard/payments', '/user/help/announcements', '公告中心'],
  ['/dashboard/tutorial', '/user/help/tutorial', '使用教程'],
  ['/dashboard/agent/data', '/user/agent', '代理中心暂不可用'],
  ['/dashboard/agent/traffic', '/user/agent', '代理中心暂不可用'],
  ['/dashboard/agent/users', '/user/agent', '代理中心暂不可用'],
];
/** Public destinations: the redirect target is not behind the auth matcher. */
const PUBLIC_REDIRECTS = [['/dashboard/about', '/pub']];
/** Must stay 404: legacy route trees and the old standalone browser demo are gone. */
const GONE = ['/dashboard/nonexistent', '/dashboard/no-such-page', '/browser'];

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
let activeBrowser = null;
let checks = 0;
let failures = 0;
const failedChecks = [];

/** Resolve the externally visible admin root instead of assuming it is `/admin`. */
function getAdminPath() {
  const raw = db.prepare("select value from SystemSetting where key = 'admin_path'").get()?.value;
  const value = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  if (!/^[a-z0-9_-]{1,64}$/i.test(value) || RESERVED_ADMIN_PATHS.has(value.toLowerCase())) {
    return 'admin';
  }
  return value;
}

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    // Collected so the run can repeat them at the end: a full pass prints several
    // hundred lines, and a FAIL scrolled off above a `tail`-truncated readout is
    // indistinguishable from a clean run.
    failedChecks.push(`${name}${detail ? ' :: ' + detail : ''}`);
  }
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function printFailureSummary() {
  if (failedChecks.length === 0) return;
  console.log(`\n--- ${failedChecks.length} 条失败 ---`);
  for (const f of failedChecks) console.log(`FAIL ${f}`);
}

function cleanup() {
  const row = db.prepare('select id from User where username = ?').get(USER);
  if (!row) return;
  for (const table of ['Session', 'SecurityFlow', 'NotifyLog', 'WithdrawRequest']) {
    db.prepare(`delete from ${table} where userId = ?`).run(row.id);
  }
  db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
  db.prepare('delete from User where id = ?').run(row.id);
}

function seed() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
  ).run(USER, `${USER}@t.local`, bcrypt.hashSync(PASS, 8), PASS, now, now);
  return Number(db.prepare('select id from User where username = ?').get(USER).id);
}

async function main() {
  // 本脚本会访问 /user/agent（旧路由重定向清单里的一条），其 GET 由服务端直调
  // 上游；闸门必须先于 seed 与 logStart，释放挂 'exit' 而不是 cleanup()。
  const releaseUpstreamBlock = acquireUpstreamBlock('legacy-dashboard-redirect-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const userId = seed();
  console.log('seeded user', userId);
  const adminPath = getAdminPath();
  console.log(`admin_path=${adminPath}`);

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--no-proxy-server'],
  });
  activeBrowser = browser;
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await context.newPage();

  const consoleErrors = [];
  const agentForbiddenResponses = [];
  const unexpectedForbiddenResponses = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));
  page.on('response', (response) => {
    if (response.status() !== 403) return;
    const pathname = new URL(response.url()).pathname;
    if (pathname === '/api/agent' || pathname.startsWith('/api/agent/')) {
      agentForbiddenResponses.push(response.url());
    } else {
      unexpectedForbiddenResponses.push(response.url());
    }
  });

  const res = await page.request.post(BASE + '/api/auth/login', {
    data: { username: USER, password: PASS, rememberMe: true },
  });
  const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  check('登录成功', res.status() === 200 && setCookie.length === 1, `status=${res.status()}`);
  if (setCookie.length) {
    await context.addCookies([{
      name: 'token',
      value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
      domain: new URL(BASE).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    }]);
  }

  /* --- 1. logged-in legacy links land on the real /user/* page --- */
  for (const [legacy, target, marker] of REDIRECTS) {
    await page.goto(BASE + legacy, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(500);
    const url = new URL(page.url());
    const landed = url.pathname === target || url.pathname.startsWith(target + '/');
    const body = await page.locator('body').innerText().catch(() => '');
    check(`${legacy} → ${target}`, landed && body.includes(marker) && !url.pathname.startsWith('/login'),
      `url=${url.pathname} marker=${body.includes(marker)}`);
  }

  /* --- 2. public destinations --- */
  for (const [legacy, target] of PUBLIC_REDIRECTS) {
    await page.goto(BASE + legacy, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    const url = new URL(page.url());
    check(`${legacy} → ${target}（公开页）`, url.pathname === target || url.pathname.startsWith(target + '/'),
      `url=${url.pathname}`);
  }

  /* --- 3. unmapped legacy paths are gone, not silently rendered --- */
  for (const path of GONE) {
    const r = await page.request.get(BASE + path, { maxRedirects: 0 });
    check(`${path} 返回 404`, r.status() === 404, `status=${r.status()}`);
  }

  /* --- 4. auth matcher still holds after dropping /dashboard/:path* --- */
  const loggedInNoise = consoleErrors.filter(
    (e) => !/favicon|Download the React DevTools|404|403/.test(e),
  );
  check('登录态阶段无控制台报错（代理商 API 的预期 403 除外）',
    loggedInNoise.length === 0
      && agentForbiddenResponses.length > 0
      && unexpectedForbiddenResponses.length === 0,
    `agent=${agentForbiddenResponses.length} unexpected=${unexpectedForbiddenResponses.join(' | ')}`
      + (loggedInNoise.length ? ` noise=${loggedInNoise.slice(0, 4).join(' | ')}` : ''));
  const noiseFloor = consoleErrors.length;
  await context.clearCookies();
  for (const path of ['/user', '/user/invite', '/user/team', '/stream']) {
    await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    check(`未登录 ${path} 跳登录页`, new URL(page.url()).pathname === '/login', new URL(page.url()).pathname);
  }
  await page.goto(`${BASE}/${adminPath}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(400);
  check(`未登录 /${adminPath} 跳后台登录页`, new URL(page.url()).pathname === `/${adminPath}/login`,
    new URL(page.url()).pathname);
  await page.goto(BASE + '/speed', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(400);
  check('/speed 仍为公开页', new URL(page.url()).pathname === '/speed', new URL(page.url()).pathname);

  // Only the 401s provoked by the logged-out visits may appear after the floor.
  const logoutNoise = consoleErrors
    .slice(noiseFloor)
    .filter((e) => !/status of 401|Failed to load resource|favicon|Download the React DevTools|404/.test(e));
  check('登出态阶段无意外控制台报错（仅允许 /api/auth/me 401）', logoutNoise.length === 0,
    logoutNoise.slice(0, 4).join(' | '));
  check('登出态 401 确实来自会话探测', consoleErrors.slice(noiseFloor).every((e) => /401|Failed to load resource/.test(e)),
    consoleErrors.slice(noiseFloor).slice(0, 3).join(' | '));

  await browser.close();
  // 日志切片在浏览器关闭之后再读，避免漏掉仍在飞行中的服务端上游请求。
  checkUpstreamIsolation({ logStart, check, requireTrace: false });
  printFailureSummary();
  console.log(`\n${checks - failures}/${checks} passed`);
  return failures === 0 ? 0 : 1;
}

/** `process.exit()` skips pending `.finally()`; close the browser here first. */
async function finish(code) {
  try { if (activeBrowser) await activeBrowser.close(); } catch { /* already gone */ }
  cleanup();
  process.exit(code);
}

main()
  .then((code) => finish(code))
  .catch((error) => { console.error('crashed:', error); finish(1); });
