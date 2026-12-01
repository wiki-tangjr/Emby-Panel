/**
 * Focused browser regression for the admin dashboard.
 *
 * Covers explicit initial-load failure, refresh recovery, stale-response
 * rejection, retained data after refresh failure, responsive rendering, theme
 * switching, and upstream isolation. One Chromium instance, serial execution.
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

let browser = null;
let releaseBlock = () => {};
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function dashboardPayload(totalUsers) {
  return {
    stats: {
      totalUsers,
      totalAgents: 2,
      totalIncome: 321.5,
      agentTodayIncome: 12,
      todayNewUsers: 3,
      todayAgentNewUsers: 1,
      todayOrders: 4,
      teamTraffic: { traffic: 1024, total: 10240, members: 6 },
    },
    recentUsers: [],
    recentOrders: [],
    alerts: { expiringIn3Days: [], expiringIn7Days: [], lowTrafficUsers: [] },
  };
}

async function login(context) {
  const response = await context.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  check('管理员登录成功', response.status() === 200, `status=${response.status()}`);
}

async function totalUsersValue(page) {
  return page.locator('[data-dashboard-stat="total-users"] [data-stat-value]').innerText();
}

async function main() {
  releaseBlock = acquireUpstreamBlock('admin-dashboard-ui-check');
  process.on('exit', releaseBlock);
  assertUpstreamBlocked();
  const logStart = logMark('/tmp/panel-dev.log');

  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  await login(context);
  const config = (await requestJsonResilient(context.request, `${BASE}/api/admin/site-config`)).body || {};
  const adminPath = String(config.admin_path || 'admin').replace(/^\/+|\/+$/g, '') || 'admin';
  const dashboardUrl = `${BASE}/${adminPath}`;
  const page = await context.newPage();
  const consoleErrors = [];
  const upstreamHits = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));
  page.on('request', (request) => {
    if (/uhdnow\.com|\/owner\/member/.test(request.url())) upstreamHits.push(request.url());
  });
  await page.route('**/api/admin/uhd-status', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'offline', endpoints: [] }),
  }));

  // Initial failure must not look like legitimate zero-valued business data.
  await page.route('**/api/admin/dashboard', (route) => route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'forced initial failure' }),
  }));
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('h1:text-is("概览仪表盘")').waitFor({ timeout: 30000 });
  await page.locator('[data-dashboard-error]').waitFor({ timeout: 30000 });
  check('首次加载失败显示明确错误状态', await page.getByRole('alert').filter({ hasText: '仪表盘数据加载失败' }).count() === 1);
  check('首次加载失败不显示伪造的零值卡片', await page.locator('[data-dashboard-stat]').count() === 0);

  // Retry recovers without a page reload.
  await page.unroute('**/api/admin/dashboard');
  await page.route('**/api/admin/dashboard', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(dashboardPayload(41)),
  }));
  await page.getByRole('button', { name: '重新加载' }).click();
  await page.locator('[data-dashboard-stat="total-users"] [data-stat-value]:text-is("41")').waitFor({ timeout: 30000 });
  check('失败后可原地重试恢复', (await totalUsersValue(page)).trim() === '41');
  check('恢复后错误状态消失', await page.getByRole('alert').filter({ hasText: '仪表盘数据加载失败' }).count() === 0);

  // Two overlapping refreshes: request 2 returns first and must remain final.
  await page.unroute('**/api/admin/dashboard');
  let requestNumber = 0;
  await page.route('**/api/admin/dashboard', async (route) => {
    requestNumber += 1;
    const current = requestNumber;
    await new Promise((resolve) => setTimeout(resolve, current === 1 ? 900 : 80));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(dashboardPayload(current === 1 ? 111 : 222)),
    });
  });
  const refresh = page.getByRole('button', { name: '刷新数据' });
  await refresh.click();
  await page.waitForTimeout(100);
  await refresh.click();
  await page.locator('[data-dashboard-stat="total-users"] [data-stat-value]:text-is("222")').waitFor({ timeout: 30000 });
  await page.waitForTimeout(1100);
  check('较旧刷新响应不会覆盖最新数据', (await totalUsersValue(page)).trim() === '222', await totalUsersValue(page));

  // Refresh failure retains the last good snapshot and exposes a retry message.
  await page.unroute('**/api/admin/dashboard');
  await page.route('**/api/admin/dashboard', (route) => route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'forced refresh failure' }),
  }));
  await refresh.click();
  await page.getByRole('alert').filter({ hasText: '已保留上次成功加载的数据' }).waitFor({ timeout: 30000 });
  check('刷新失败保留最近成功数据', (await totalUsersValue(page)).trim() === '222');
  check('刷新失败后按钮恢复可用', await refresh.isEnabled());

  // Theme and three target viewports keep the error banner/content in bounds.
  for (const [width, height] of [[390, 844], [834, 1112], [1440, 950]]) {
    await page.setViewportSize({ width, height });
    const metrics = await page.evaluate(() => ({
      innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      alertRight: document.querySelector('[role="alert"]')?.getBoundingClientRect().right ?? 0,
    }));
    check(`${width}px 无页面级横向溢出`, metrics.scrollWidth <= metrics.innerWidth + 1, JSON.stringify(metrics));
    check(`${width}px 错误提示位于视口内`, metrics.alertRight <= metrics.innerWidth + 1, JSON.stringify(metrics));
  }

  await page.evaluate(() => document.documentElement.classList.add('light'));
  const errorAlert = page.locator('[data-dashboard-error]');
  const lightBackground = await errorAlert.evaluate((node) => getComputedStyle(node).backgroundColor);
  await page.evaluate(() => document.documentElement.classList.remove('light'));
  const darkBackground = await errorAlert.evaluate((node) => getComputedStyle(node).backgroundColor);
  check('错误提示跟随明暗主题', lightBackground !== darkBackground, `${lightBackground} -> ${darkBackground}`);

  check('浏览器未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits));
  const unexpectedConsole = consoleErrors.filter((message) =>
    !/500|AxiosError: Request failed with status code 500|Failed to fetch dashboard data|favicon/i.test(message));
  check('浏览器无非预期控制台错误', unexpectedConsole.length === 0, unexpectedConsole.slice(0, 3).join(' | '));
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
}

main()
  .catch((error) => {
    failures += 1;
    console.error('admin-dashboard-ui-check crashed:', error);
  })
  .finally(async () => {
    await browser?.close().catch(() => undefined);
    releaseBlock();
    console.log(`\n${checks - failures}/${checks} passed`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
