/**
 * Browser regression for the admin traffic analytics page.
 *
 * Covers local traffic aggregation, risk links, refresh, the upstream-agent
 * degradation banner, responsive-safe rendering, and upstream isolation.
 * One Chromium instance, serial requests, throwaway local users only.
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { requestJsonResilient } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const PREFIX = 'zz-traffic-ui';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
let browser = null;
let releaseBlock = () => {};
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function cleanup() {
  const rows = db.prepare('select id from User where username like ?').all(`${PREFIX}%`);
  for (const row of rows) {
    for (const table of ['Session', 'SecurityFlow', 'NotifyLog', 'WithdrawRequest']) {
      db.prepare(`delete from ${table} where userId = ?`).run(row.id);
    }
    db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
    db.prepare('delete from User where id = ?').run(row.id);
  }
}

function seed() {
  cleanup();
  const now = Date.now();
  const users = [
    [`${PREFIX}-high`, 900, 120 * 1024, now + 2 * 86_400_000],
    [`${PREFIX}-expiring`, 100, 10 * 1024, now + 3 * 86_400_000],
    [`${PREFIX}-normal`, 700, 12 * 1024, now + 60 * 86_400_000],
  ];
  for (const [username, trafficLimit, trafficUsed, expireDate] of users) {
    db.prepare(
      `insert into User (username, email, password, plainPassword, role, trafficLimit, trafficUsed,
       expireDate, createdAt, updatedAt) values (?, ?, ?, ?, 'user', ?, ?, ?, ?, ?)`,
    ).run(
      username,
      `${username}@t.local`,
      bcrypt.hashSync('TrafficUi2026!', 8),
      'TrafficUi2026!',
      trafficLimit,
      trafficUsed,
      expireDate,
      now,
      now,
    );
  }
}

async function login(context) {
  const response = await context.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  check('管理员登录成功', response.status() === 200, `status=${response.status()}`);
  const cookies = (await response.headersArray())
    .filter((header) => header.name.toLowerCase() === 'set-cookie');
  if (cookies.length) {
    await context.addCookies(cookies.map((header) => ({
      name: 'token',
      value: header.value.split(';')[0].replace(/^token=/, ''),
      domain: new URL(BASE).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    })));
  }
}

async function main() {
  releaseBlock = acquireUpstreamBlock('traffic-ui-check');
  process.on('exit', releaseBlock);
  assertUpstreamBlocked();
  const logStart = logMark('/tmp/panel-dev.log');
  seed();

  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  await login(context);
  const config = (await requestJsonResilient(context.request, `${BASE}/api/admin/site-config`)).body || {};
  const adminPath = String(config.admin_path || 'admin').replace(/^\/+|\/+$/g, '') || 'admin';
  const page = await context.newPage();
  const upstreamHits = [];
  const consoleErrors = [];
  page.on('request', (request) => {
    if (/uhdnow\.com|\/owner\/member/.test(request.url())) upstreamHits.push(request.url());
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  const trafficUrl = `${BASE}/${adminPath}/traffic`;
  await page.goto(trafficUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1:text-is("流量统计")', { timeout: 30000 });
  await page.waitForFunction(() => document.body.innerText.includes('zz-traffic-ui-high'), null, { timeout: 30000 });
  check('流量统计页面渲染', true);
  check('本地流量卡显示', (await page.locator('text=本地已用流量').count()) === 1);
  check('高流量账号进入排行', (await page.locator('text=zz-traffic-ui-high').count()) >= 1);
  check('低流量预警显示高流量账号', (await page.locator('text=低流量预警').count()) === 1 &&
    (await page.locator(`a[href*="query=zz-traffic-ui-high"]`).count()) >= 1);
  const riskHrefs = await page.locator('a[href*="query="]').evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute('href')),
  );
  check('到期预警显示临期账号', (await page.locator('text=到期预警').count()) === 1 &&
    riskHrefs.some((href) => href?.includes('zz-traffic-ui-expiring')), JSON.stringify(riskHrefs));
  check('上游代理流量失败显示未返回', (await page.locator('text=未返回').count()) >= 1);

  const refresh = page.getByRole('button', { name: '刷新数据' });
  await refresh.click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('button'))
    .some((button) => button.textContent?.includes('刷新数据') && !button.disabled), null, { timeout: 30000 });
  check('刷新数据按钮完成并恢复可用', await refresh.isEnabled());

  await page.route('**/api/admin/dashboard', async (route) => {
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'forced dashboard failure' }) });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1:text-is("流量统计")', { timeout: 30000 });
  await page.waitForFunction(() => document.body.innerText.includes('上游代理流量暂时未返回'), null, { timeout: 30000 });
  check('仪表盘失败显示降级提示且保留本地排行',
    (await page.locator('text=上游代理流量暂时未返回').count()) === 1 &&
    (await page.locator('text=zz-traffic-ui-high').count()) >= 1);
  await page.unroute('**/api/admin/dashboard');

  check('浏览器未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits));
  const expectedNoise = consoleErrors.filter((message) =>
    !/500|AxiosError: Request failed with status code 500|favicon/i.test(message),
  );
  check('浏览器无非预期控制台错误', expectedNoise.length === 0, expectedNoise.slice(0, 3).join(' | '));
  await browser.close();
  browser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
}

main()
  .catch((error) => {
    failures += 1;
    console.error('traffic-ui-check crashed:', error);
  })
  .finally(async () => {
    await browser?.close().catch(() => undefined);
    cleanup();
    releaseBlock();
    console.log(`\n${checks - failures}/${checks} passed`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
