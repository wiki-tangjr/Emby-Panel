/** Browser UI regression for the shared admin chrome (no writes to business records). */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const root = path.resolve(import.meta.dirname, '..');
const phase = process.argv[2] || 'baseline';
const out = path.join(root, 'artifacts', 'admin-shell-ui-20260930', phase);
const base = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const exe = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const username = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const password = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
fs.mkdirSync(out, { recursive: true });
let browser;
const releaseBlock = acquireUpstreamBlock(`admin-shell-ui-${phase}`);
try {
  assertUpstreamBlocked();
  browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server', '--disable-gpu'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', colorScheme: 'dark' });
  const auth = await context.request.post(`${base}/api/auth/login`, { data: { username, password } });
  if (!auth.ok()) throw Error(`UI 测试账号登录失败: HTTP ${auth.status()}，请检查本地测试账号`);
  const settings = await context.request.get(`${base}/api/admin/site-config`);
  if (!settings.ok()) throw Error(`站点配置 HTTP ${settings.status()}`);
  const config = await settings.json();
  const adminBase = `/${String(config.admin_path || 'admin').replace(/^\/+|\/+$/g, '')}`;
  const page = await context.newPage();
  const errors = [];
  const external = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => { if (/uhdnow\.com/.test(request.url())) external.push(request.url()); });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' && !['data:', 'blob:'].includes(url.protocol)) return route.abort();
    return route.continue();
  });
  const results = [];
  for (const theme of ['dark', 'light']) {
    await page.goto(`${base}/pub`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((v) => localStorage.setItem('theme', v), theme);
    for (const route of ['', '/agents', '/users', '/settings', '/orders', '/agent-permissions']) {
      for (const width of [1440, 820, 390]) {
        await page.setViewportSize({ width, height: 900 });
        const response = await page.goto(`${base}${adminBase}${route}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await page.locator('.admin-header').waitFor({ timeout: 25000 });
        await page.waitForTimeout(350);
        const metrics = await page.evaluate(() => {
          const rect = (selector) => {
            const element = document.querySelector(selector);
            if (!element) return null;
            const box = element.getBoundingClientRect();
            return { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) };
          };
          const shell = document.querySelector('.admin-shell');
          const offenders = Array.from(document.querySelectorAll('.admin-shell a, .admin-shell button'))
            .filter((el) => { const b = el.getBoundingClientRect(); return b.width && b.x < innerWidth && b.x + b.width > innerWidth + 2; })
            .slice(0, 4).map((el) => ({ text: (el.textContent || '').trim().slice(0, 22), className: String(el.className).slice(0, 90) }));
          return {
            theme: document.documentElement.classList.contains('light') ? 'light' : 'dark',
            shell: rect('.admin-shell'), header: rect('.admin-header'), sidebar: rect('.admin-sidebar'),
            scrollWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
            title: document.querySelector('.admin-header h1')?.textContent?.trim(),
            surface: shell ? getComputedStyle(shell).backgroundColor : '', offenders,
            saveBadge: document.querySelector('.admin-shell span') && Array.from(document.querySelectorAll('.admin-shell span'))
              .filter((el) => el.textContent?.trim() === '已保存')
              .map((el) => ({ text: el.textContent.trim(), width: Math.round(el.getBoundingClientRect().width), height: Math.round(el.getBoundingClientRect().height) }))[0] || null,
          };
        });
        results.push({ expectedTheme: theme, route: route || '/', width, status: response.status(), ...metrics });
        if (route === '/agents' && width === 1440) {
          const link = page.getByRole('link', { name: /权限模板与代理库存/ }).first();
          results.at(-1).permissionsHref = await link.getAttribute('href');
        }
        if ((route === '' || route === '/settings') && (width === 1440 || width === 390)) {
          await page.screenshot({ path: path.join(out, `${theme}-${route.slice(1) || 'dashboard'}-${width}.png`) });
        }
      }
    }
  }
  // Touch every other back-office route once at mobile/light and once at
  // desktop/dark. The six routes above retain the full viewport/theme matrix.
  const extraRoutes = ['/members', '/backup', '/payments', '/products', '/coupons', '/redeem-codes', '/redeem-records', '/referrals', '/requests', '/notices', '/tutorials', '/traffic', '/media-assets'];
  for (const [theme, width] of [['light', 390], ['dark', 1440]]) {
    await page.goto(`${base}/pub`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.setViewportSize({ width, height: 900 });
    for (const route of extraRoutes) {
      const response = await page.goto(`${base}${adminBase}${route}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.locator('.admin-header').waitFor({ timeout: 25000 });
      results.push({ expectedTheme: theme, route, width, status: response.status(), ...await page.evaluate(() => ({
        theme: document.documentElement.classList.contains('light') ? 'light' : 'dark',
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
        title: document.querySelector('.admin-header span.text-sm')?.textContent?.trim() || '',
      })) });
    }
  }
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`${base}${adminBase}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  const menu = page.getByRole('button', { name: '打开导航菜单' });
  await menu.click();
  const mobileOpen = await menu.getAttribute('aria-expanded');
  await page.screenshot({ path: path.join(out, 'mobile-drawer.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  const mobileClosed = await menu.getAttribute('aria-expanded');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(150);
  const account = page.getByRole('button', { name: '管理员菜单' });
  await account.click();
  const logoutPill = page.locator('.admin-user-menu [role="menuitem"]');
  const logoutRect = await logoutPill.boundingBox();
  const logoutText = await logoutPill.innerText();
  const logoutBackdrop = await logoutPill.evaluate((el) => getComputedStyle(el).backdropFilter);
  await page.screenshot({ path: path.join(out, 'account-menu.png') });
  await page.keyboard.press('Escape');
  const accountClosed = await account.getAttribute('aria-expanded');
  const toggle = page.locator('.admin-header [data-theme-toggle="true"]:visible');
  const beforeToggle = await page.evaluate(() => document.documentElement.classList.contains('light'));
  await toggle.first().click();
  await page.waitForTimeout(350);
  const afterToggle = await page.evaluate(() => document.documentElement.classList.contains('light'));
  await page.goto(`${base}${adminBase}/agents`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(400);
  const permissionsLink = page.getByRole('link', { name: /权限模板与代理库存/ }).first();
  await permissionsLink.click();
  await page.waitForURL(`${base}${adminBase}/agent-permissions`, { timeout: 15000 }).catch(() => undefined);
  const permissionsDestination = new URL(page.url()).pathname;
  const payload = { phase, adminBase, results, mobileOpen, mobileClosed, accountClosed, logoutText: logoutText.trim(), logoutRect, logoutBackdrop, themeToggleChanged: beforeToggle !== afterToggle, permissionsDestination, errors, external };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(payload, null, 2));
  const issues = results.filter((r) => r.status !== 200 || r.theme !== r.expectedTheme || r.scrollWidth > r.viewportWidth + 1)
    .map((r) => `${r.theme} ${r.route} ${r.width}px status=${r.status} scroll=${r.scrollWidth}`);
  if (phase === 'modified' && (issues.length || errors.length || external.length || mobileOpen !== 'true' || mobileClosed !== 'false'
    || accountClosed !== 'false' || !payload.themeToggleChanged || permissionsDestination !== `${adminBase}/agent-permissions`
    || !logoutBackdrop.includes('blur(') || (logoutRect?.height || 0) > 50)) process.exitCode = 1;
  console.log(JSON.stringify({ phase, pages: results.length, adminBase, mobileOpen, mobileClosed, accountClosed, logoutText: payload.logoutText, logoutRect, logoutBackdrop, themeToggleChanged: payload.themeToggleChanged, permissionsDestination, errors: errors.slice(0, 5), external, issues, headerHeights: [...new Set(results.map((r) => r.header?.h))], sidebarWidths: [...new Set(results.map((r) => r.sidebar?.w))], permissionsHref: results.find((r) => r.route === '/agents')?.permissionsHref, settingsBadge: results.find((r) => r.route === '/settings' && r.width === 390 && r.expectedTheme === 'light')?.saveBadge }, null, 2));
} finally {
  await browser?.close().catch(() => undefined);
  releaseBlock();
}
