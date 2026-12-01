/**
 * Browser regression for the admin payment-method console.
 * The seed is local-only and is removed in finally.
 */
import { DatabaseSync } from 'node:sqlite';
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
const PREFIX = 'zz-payment-ui';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
let browser = null;
let releaseBlock = () => {};
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function cleanup() {
  db.prepare('delete from PaymentMethod where name like ?').run(`${PREFIX}%`);
}

function seed() {
  cleanup();
  const now = Date.now();
  const insert = db.prepare(`
    insert into PaymentMethod
      (name, icon, notifyDomain, feePercent, feeFixed, gateway, config, status, sortOrder, createdAt, updatedAt)
    values (?, null, ?, 0, 0, 'epay', '{}', ?, ?, ?, ?)
  `);
  for (let i = 1; i <= 12; i += 1) {
    insert.run(`${PREFIX}-${String(i).padStart(2, '0')}`, 'http://127.0.0.1/notify', i === 1 ? 'active' : 'inactive', 500 + i, now, now);
  }
}

async function login(context) {
  const response = await context.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  check('管理员登录成功', response.status() === 200, `status=${response.status()}`);
}

async function main() {
  releaseBlock = acquireUpstreamBlock('admin-payments-ui-check');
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

  const url = `${BASE}/${adminPath}/payments`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  // The admin shell header and the page content intentionally share this
  // title. Scope the check to main so strict locator mode does not mistake
  // the shell heading for an ambiguous page assertion.
  const pageTitle = page.locator('main h1:text-is("支付配置")').first();
  await pageTitle.waitFor({ timeout: 60000 });
  await page.getByText(`${PREFIX}-01`, { exact: true }).waitFor({ timeout: 60000 });
  check('支付方式列表渲染临时数据', await page.getByText(`${PREFIX}-01`, { exact: true }).count() === 1);
  check('分页显示两页', await page.locator('input[type="number"][max="2"]').count() === 1);

  // Baseline regression: on page 2, filtering down to one match used to leave
  // the user on an empty page.
  await page.getByTitle('下一页').click();
  await page.locator('input[placeholder="搜索支付方式..."]').fill(`${PREFIX}-01`);
  await page.getByText(`${PREFIX}-01`, { exact: true }).waitFor({ timeout: 30000 });
  check('搜索结果自动回到有效页', (await page.getByText(`${PREFIX}-01`, { exact: true }).count()) === 1);
  check('搜索后页码回到第 1 页', await page.locator('input[type="number"]').last().inputValue() === '1');

  await page.locator('input[placeholder="搜索支付方式..."]').fill('does-not-exist');
  await page.getByText('暂无支付方式', { exact: true }).waitFor({ timeout: 30000 });
  check('无匹配搜索显示明确空态', await page.getByText('暂无支付方式', { exact: true }).count() === 1);
  await page.locator('input[placeholder="搜索支付方式..."]').fill('');
  await page.getByText(`${PREFIX}-01`, { exact: true }).waitFor({ timeout: 30000 });

  // Status toggle is optimistic in the UI but must persist server-side.
  const firstRow = page.locator('tbody tr').filter({ hasText: `${PREFIX}-01` });
  const switchButton = firstRow.getByRole('switch');
  check('启用支付方式开关初始为启用', await switchButton.getAttribute('aria-checked') === 'true');
  const statusResponse = page.waitForResponse((response) => (
    response.url().includes('/api/admin/payments')
    && response.request().method() === 'PUT'
    && response.status() === 200
  ), { timeout: 60000 });
  await switchButton.click();
  await statusResponse;
  const persisted = await requestJsonResilient(
    page.request,
    `${BASE}/api/admin/payments`,
    {},
    { base: BASE },
  );
  check('支付方式停用状态已持久化',
    persisted.body?.some((row) => row.name === `${PREFIX}-01` && row.status === 'inactive') === true);
  check('停用后开关呈关闭状态', (await switchButton.getAttribute('aria-checked')) === 'false');

  await page.getByRole('button', { name: '添加支付方式' }).click();
  const dialog = page.locator('.ui-modal-dialog').filter({ hasText: '添加支付方式' });
  await dialog.waitFor({ state: 'visible' });
  check('新增支付方式弹窗打开', await dialog.isVisible());
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  check('Escape 可关闭新增弹窗', await page.locator('.ui-modal-dialog').filter({ hasText: '添加支付方式' }).count() === 0);

  for (const [width, height] of [[390, 844], [834, 1112], [1440, 950]]) {
    await page.setViewportSize({ width, height });
    const metrics = await page.evaluate(() => ({
      innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      maxRight: Math.max(...[...document.querySelectorAll('body *')]
        .filter((node) => {
          const style = getComputedStyle(node);
          if (style.display === 'none' || style.pointerEvents === 'none') return false;
          // The payment table is intentionally wider than a phone viewport
          // inside an overflow-x-auto scroller. Its descendants may extend
          // past innerWidth without creating page-level overflow; the
          // document scrollWidth assertion above remains the real guard.
          for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            if (/auto|scroll/.test(getComputedStyle(parent).overflowX)) return false;
          }
          return true;
        })
        .map((node) => node.getBoundingClientRect().right)
        .filter(Number.isFinite)),
    }));
    check(`${width}px 页面无横向溢出`, metrics.scrollWidth <= metrics.innerWidth + 1, JSON.stringify(metrics));
    check(`${width}px 内容未越过视口`, metrics.maxRight <= metrics.innerWidth + 1, JSON.stringify(metrics));
  }

  await page.evaluate(() => document.documentElement.classList.add('light'));
  const lightBg = await pageTitle.evaluate((node) => getComputedStyle(node).color);
  await page.evaluate(() => document.documentElement.classList.remove('light'));
  const darkBg = await pageTitle.evaluate((node) => getComputedStyle(node).color);
  check('标题颜色跟随明暗主题', lightBg !== darkBg, `${lightBg} -> ${darkBg}`);
  check('浏览器未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits));
  check('浏览器无非预期控制台错误', consoleErrors.filter((message) => !/favicon/i.test(message)).length === 0, consoleErrors.slice(0, 3).join(' | '));
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
}

main()
  .catch((error) => {
    failures += 1;
    console.error('admin-payments-ui-check crashed:', error);
  })
  .finally(async () => {
    await browser?.close().catch(() => undefined);
    cleanup();
    releaseBlock();
    console.log(`\n${checks - failures}/${checks} passed`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
