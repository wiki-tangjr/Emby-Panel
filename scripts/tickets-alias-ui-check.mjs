/**
 * Browser coverage for the navigable `/user/help/tickets` ticket entry point.
 *
 * `/user/help/support` and `/user/help/tickets` intentionally share the same
 * component, but the latter has its own route and shell title.  The existing
 * support UI suite only visited the former, so this check proves the alias is
 * a real, local route instead of relying on the shared-component assumption.
 *
 * One serial Chromium session.  The fixture is local-only and all upstream
 * egress is stopped by the structural circuit breaker.
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const USERNAME = 'zz-tickets-alias-ui';
const PASSWORD = 'TicketsAlias2026!';
const EMAIL = `${USERNAME}@t.local`;
const PREFIX = 'zz-tickets-alias-';
const ALIAS = '/user/help/tickets';
const LOCALES = ['zh', 'zh-TW', 'en', 'ko', 'ja'];
const WIDTHS = [390, 834, 1440];
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );

let checks = 0;
let failures = 0;
let browser = null;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function cleanup() {
  const user = db.prepare('SELECT id FROM User WHERE username = ?').get(USERNAME);
  if (!user) return;
  const tickets = db.prepare('SELECT id FROM Ticket WHERE userId = ?').all(user.id);
  for (const ticket of tickets) {
    db.prepare('DELETE FROM TicketMessage WHERE ticketId = ?').run(ticket.id);
  }
  db.prepare('DELETE FROM Ticket WHERE userId = ?').run(user.id);
  for (const table of ['Session', 'SecurityFlow', 'NotifyLog', 'MediaFavorite']) {
    db.prepare(`DELETE FROM ${table} WHERE userId = ?`).run(user.id);
  }
  db.prepare('DELETE FROM User WHERE id = ?').run(user.id);
  db.prepare('DELETE FROM VerificationCode WHERE email = ?').run(EMAIL);
}

function seed() {
  cleanup();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO User (username, email, password, plainPassword, role, balance, commissionBalance,
       createdAt, updatedAt) VALUES (?, ?, ?, ?, 'user', 0, 0, ?, ?)`,
  ).run(USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD, now, now);
  const userId = Number(db.prepare('SELECT id FROM User WHERE username = ?').get(USERNAME).id);
  db.prepare(
    `INSERT INTO Ticket (userId, title, content, status, reply, createdAt, updatedAt, lastMessageAt,
       userUnread, adminUnread) VALUES (?, ?, ?, 'open', NULL, ?, ?, ?, 0, 0)`,
  ).run(userId, `${PREFIX}seed`, '预置工单正文，用于 alias 入口回归。', now, now, now);
  const ticketId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  db.prepare(
    `INSERT INTO TicketMessage (ticketId, authorRole, authorName, content, createdAt)
       VALUES (?, 'user', ?, ?, ?)`,
  ).run(ticketId, USERNAME, '预置工单正文，用于 alias 入口回归。', now);
  return { userId, ticketId };
}

async function login(page) {
  const response = await page.request.post(`${BASE}/api/auth/login`, {
    data: { username: USERNAME, password: PASSWORD, rememberMe: true },
  });
  const cookies = (await response.headersArray())
    .filter((header) => header.name.toLowerCase() === 'set-cookie');
  if (cookies.length) {
    await page.context().addCookies([{
      name: 'token',
      value: cookies[0].value.split(';')[0].replace(/^token=/, ''),
      domain: new URL(BASE).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    }]);
  }
  return response.status();
}

async function visit(page, locale = 'zh') {
  await page.goto(`${BASE}${ALIAS}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1', { state: 'visible', timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(350);
  if (locale !== 'zh') {
    await page.evaluate((next) => {
      localStorage.setItem('site_locale', next);
      document.documentElement.lang = next === 'zh' ? 'zh-CN' : next;
    }, locale);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h1', { state: 'visible', timeout: 30000 });
    await page.waitForTimeout(450);
  }
}

async function navigateAlias(page, locale, relogin) {
  await page.evaluate((next) => {
    localStorage.setItem('site_locale', next);
    document.documentElement.lang = next === 'zh' ? 'zh-CN' : next;
  }, locale);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.goto(`${BASE}${ALIAS}`, { waitUntil: 'domcontentloaded' });
    if (new URL(page.url()).pathname !== ALIAS) {
      await relogin();
      continue;
    }
    try {
      await page.waitForSelector('h1', { state: 'visible', timeout: 30000 });
      await page.waitForTimeout(350);
      return;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
  throw new Error(`could not navigate to ${ALIAS}`);
}

async function setTheme(page, theme) {
  await page.evaluate((next) => {
    localStorage.setItem('theme', next);
    document.documentElement.classList.toggle('dark', next === 'dark');
    document.documentElement.classList.toggle('light', next === 'light');
    document.documentElement.style.colorScheme = next;
  }, theme);
  await page.waitForTimeout(180);
}

async function waitForTicketStatus(title, status, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = db.prepare('SELECT status FROM Ticket WHERE title = ?').get(title);
    if (row?.status === status) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function main() {
  const release = acquireUpstreamBlock('tickets alias UI check');
  const logStart = logMark();
  process.on('exit', release);
  assertUpstreamBlocked();
  const { ticketId } = seed();
  const upstreamHits = [];
  const consoleErrors = [];

  try {
    browser = await chromium.launch({
      executablePath: EXE,
      headless: true,
      args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const page = await context.newPage();
    page.on('request', (request) => {
      if (/uhdnow\.com|\/owner\/member/.test(request.url())) upstreamHits.push(request.url());
    });
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => consoleErrors.push(String(error)));

    check('alias 账号登录成功', (await login(page)) === 200);

    // The route must stay on the alias and paint the shared ticket surface.
    await visit(page);
    check('访问 /user/help/tickets 不发生重定向', new URL(page.url()).pathname === ALIAS, page.url());
    check('alias 页面标题显示客服中心', (await page.locator('h1').first().innerText()) === '客服中心');
    check('alias 顶部路由标题显示工单系统', await page.locator('span').filter({ hasText: /^工单系统$/ }).first().isVisible());
    check('alias 预置工单可见', await page.getByText(`${PREFIX}seed`, { exact: false }).first().isVisible());

    // Exercise the real write path while the browser is on the alias route.
    const createdTitle = `${PREFIX}created-${Date.now()}`;
    await page.locator('input[data-slot="input"]').first().fill(createdTitle);
    await page.locator('textarea').first().fill('alias 路由创建工单，检查提交、追问和状态流转。');
    const createRequest = page.waitForResponse(
      (response) => response.url().endsWith('/api/support/tickets') && response.request().method() === 'POST',
      { timeout: 15000 },
    ).catch(() => null);
    await page.locator('button[type="submit"]').first().click();
    const createResponse = await createRequest;
    check('alias 创建工单请求成功', createResponse?.status() === 200, `status=${createResponse?.status() ?? 'none'}`);
    const createdRow = page.getByText(createdTitle, { exact: false }).first();
    await createdRow.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    check('alias 新工单回到列表', await createdRow.isVisible().catch(() => false));

    await createdRow.click();
    const dialog = page.locator('#user-dialog-root [role="dialog"]').first();
    await dialog.waitFor({ state: 'visible', timeout: 10000 });
    check('alias 工单详情弹窗可打开', await dialog.getByText(createdTitle, { exact: true }).isVisible().catch(() => false));

    // Ticket messages are intentionally throttled to one per second.  Creation
    // writes the first message, so wait for that product-level boundary before
    // exercising the follow-up action.
    await page.waitForTimeout(1200);
    const followUp = dialog.locator('textarea').last();
    await followUp.fill('alias 追问内容，确认详情弹窗仍可写入。');
    const sendButton = dialog.getByRole('button', { name: '发送追问', exact: true });
    const followRequest = page.waitForResponse(
      (response) => response.url().includes('/api/support/tickets/') && response.request().method() === 'POST',
      { timeout: 15000 },
    ).catch(() => null);
    await sendButton.click();
    const followResponse = await followRequest;
    check('alias 追问请求成功', followResponse?.status() === 200, `status=${followResponse?.status() ?? 'none'}`);

    const closeButton = dialog.getByRole('button', { name: '关闭工单', exact: true });
    const closeRequest = page.waitForResponse(
      (response) => response.url().includes('/api/support/tickets/') && response.request().method() === 'PUT',
      { timeout: 15000 },
    ).catch(() => null);
    await closeButton.click();
    const closeResponse = await closeRequest;
    const reopenButton = dialog.getByRole('button', { name: '重新开启', exact: true });
    await reopenButton.waitFor({ state: 'visible', timeout: 10000 });
    check('alias 关闭请求成功', closeResponse?.status() === 200, `status=${closeResponse?.status() ?? 'none'}`);
    check('alias 关闭状态落库', await waitForTicketStatus(createdTitle, 'closed'));
    await reopenButton.waitFor({ state: 'visible', timeout: 10000 });
    for (let attempt = 0; attempt < 20 && !(await reopenButton.isEnabled().catch(() => false)); attempt += 1) {
      await page.waitForTimeout(250);
    }
    const reopenRequest = page.waitForResponse(
      (response) => response.url().includes('/api/support/tickets/') && response.request().method() === 'PUT',
      { timeout: 15000 },
    ).catch(() => null);
    await reopenButton.click();
    const reopenResponse = await reopenRequest;
    check('alias 重开请求成功', reopenResponse?.status() === 200, `status=${reopenResponse?.status() ?? 'none'}`);
    const statusOpen = await waitForTicketStatus(createdTitle, 'open');
    const row = db.prepare('SELECT status FROM Ticket WHERE title = ?').get(createdTitle);
    check('alias 状态流转落库为 open', statusOpen && row?.status === 'open', JSON.stringify(row));
    await dialog.locator('[data-slot="dialog-close"]').first().click();
    await dialog.waitFor({ state: 'detached', timeout: 10000 });

    // Five-language shell title and shared content are both reachable on the alias.
    const localeExpectations = {
      zh: { h1: '客服中心', shell: '工单系统' },
      'zh-TW': { h1: '客服中心', shell: '工單系統' },
      en: { h1: 'Support center', shell: 'Tickets' },
      ko: { h1: '지원 센터', shell: '티켓' },
      ja: { h1: 'サポートセンター', shell: 'チケット' },
    };
    for (const locale of LOCALES) {
      await navigateAlias(page, locale, () => login(page));
      const expected = localeExpectations[locale];
      check(`${locale} alias 正文标题本地化`, (await page.locator('h1').first().innerText()) === expected.h1);
      check(`${locale} alias 顶部标题本地化`, await page.locator('span').filter({ hasText: new RegExp(`^${expected.shell}$`) }).first().isVisible());
      check(`${locale} alias 列表仍显示`, await page.getByText(createdTitle, { exact: false }).first().isVisible().catch(() => false));
    }

    // Theme and responsive checks are performed on the alias itself, not only on
    // the shared component's support URL.
    await page.evaluate(() => localStorage.setItem('site_locale', 'zh'));
    const themeColors = {};
    for (const theme of ['dark', 'light']) {
      await setTheme(page, theme);
      await navigateAlias(page, 'zh', () => login(page));
      themeColors[theme] = await page.locator('h1').first().evaluate((el) => getComputedStyle(el).color);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(`${theme} alias 无横向溢出`, overflow <= 1, `overflow=${overflow}`);
      check(`${theme} alias 预置内容已渲染`, await page.getByText(createdTitle, { exact: false }).first().isVisible().catch(() => false));
    }
    check('alias 标题颜色随主题切换', themeColors.dark !== themeColors.light, `${themeColors.dark} -> ${themeColors.light}`);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : width === 834 ? 1112 : 950 });
      await setTheme(page, 'light');
      await navigateAlias(page, 'zh', () => login(page));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(`${width}px alias 无横向溢出`, overflow <= 1, `overflow=${overflow}`);
      await page.getByText(createdTitle, { exact: false }).first().click();
      const widthDialog = page.locator('#user-dialog-root [role="dialog"]').first();
      await widthDialog.waitFor({ state: 'visible', timeout: 10000 });
      const box = await widthDialog.boundingBox();
      check(`${width}px alias 详情弹窗在视口内`, Boolean(box) && box.x >= 0 && box.x + box.width <= width + 1,
        box ? `x=${box.x} width=${box.width}` : 'no dialog');
      await widthDialog.locator('[data-slot="dialog-close"]').first().click();
      await widthDialog.waitFor({ state: 'detached', timeout: 10000 });
    }

    check('浏览器未触达上游', upstreamHits.length === 0, JSON.stringify(upstreamHits.slice(0, 3)));
    const noise = consoleErrors.filter((entry) => !/favicon|Download the React DevTools/.test(entry));
    check('alias 浏览器无控制台错误', noise.length === 0, noise.slice(0, 3).join(' | '));
    await browser.close();
    browser = null;
    checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
    console.log(`\n${checks - failures}/${checks} passed  ticket=${ticketId}`);
    return failures === 0 ? 0 : 1;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    cleanup();
  }
}

main().then((code) => process.exit(code)).catch((error) => {
  console.error('crashed:', error);
  cleanup();
  process.exit(1);
});
