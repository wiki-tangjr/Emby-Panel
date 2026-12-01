/**
 * Full UI check for `/user/help/support` (the ticket page shares this component).
 *
 * One headless Chromium, everything serial. The script seeds a throwaway member
 * and ticket, drives the real page through create -> detail -> follow-up ->
 * close -> reopen, and then audits five locales, both themes and three widths.
 * All upstream egress is stopped by `acquireUpstreamBlock()`.
 *
 * Run: nice -n 15 node scripts/support-ui-check.mjs
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio } from './lib/color.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = process.env.SHOTS_DIR || '/tmp/support-ui-shots';
const USERNAME = 'zz-support-ui';
const PASSWORD = 'SupportUi2026!';
const PREFIX = 'zz-support-ui-';
const LOCALES = ['zh', 'zh-TW', 'en', 'ko', 'ja'];
const WIDTHS = [390, 834, 1440];

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
let activeBrowser = null;
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function cleanup() {
  const user = db.prepare('select id from User where username = ?').get(USERNAME);
  if (!user) return;
  const tickets = db.prepare('select id from Ticket where userId = ?').all(user.id);
  for (const ticket of tickets) {
    db.prepare('delete from TicketMessage where ticketId = ?').run(ticket.id);
  }
  db.prepare('delete from Ticket where userId = ?').run(user.id);
  for (const table of ['Session', 'SecurityFlow', 'NotifyLog', 'MediaFavorite']) {
    db.prepare(`delete from ${table} where userId = ?`).run(user.id);
  }
  db.prepare('delete from User where id = ?').run(user.id);
}

function seed() {
  cleanup();
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       createdAt, updatedAt) values (?, ?, ?, ?, 'user', 0, 0, datetime('now'), datetime('now'))`,
  ).run(USERNAME, `${USERNAME}@t.local`, bcrypt.hashSync(PASSWORD, 8), PASSWORD);
  const userId = Number(db.prepare('select id from User where username = ?').get(USERNAME).id);
  db.prepare(
    `insert into Ticket (userId, title, content, status, reply, createdAt, updatedAt, lastMessageAt,
       userUnread, adminUnread) values (?, ?, ?, 'open', ?, ?, ?, ?, 0, 0)`,
  ).run(
    userId,
    `${PREFIX}seed`,
    '预置工单正文，用于检查详情时间线与主题对比。',
    null,
    new Date().toISOString(),
    new Date().toISOString(),
    new Date().toISOString(),
  );
  const ticketId = Number(db.prepare('select last_insert_rowid() as id').get().id);
  db.prepare(
    `insert into TicketMessage (ticketId, authorRole, authorName, content, createdAt)
     values (?, 'user', ?, ?, ?)`,
  ).run(ticketId, USERNAME, '预置工单正文，用于检查详情时间线与主题对比。', new Date().toISOString());
  return { userId, ticketId };
}

function rgbList(list) {
  return list.map(([r, g, b]) => `rgb(${r}, ${g}, ${b})`).join(', ');
}

async function readThemeColors(page, selector) {
  return page.locator(selector).first().evaluate((el) => {
    const style = getComputedStyle(el);
    return { color: style.color, backgroundColor: style.backgroundColor, borderColor: style.borderColor };
  });
}

async function setTheme(page, theme) {
  await page.evaluate((next) => {
    localStorage.setItem('theme', next);
    document.documentElement.classList.toggle('dark', next === 'dark');
    document.documentElement.style.colorScheme = next;
  }, theme);
  await page.waitForTimeout(180);
}

async function setLocale(page, locale) {
  await page.evaluate((next) => {
    localStorage.setItem('site_locale', next);
    document.documentElement.lang = next === 'zh' ? 'zh-CN' : next;
  }, locale);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(450);
}

async function gotoSupport(page) {
  await page.goto(BASE + '/user/help/support', { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(550);
}

async function login(page) {
  const response = await page.request.post(BASE + '/api/auth/login', {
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

async function waitForDialog(page) {
  const dialog = page.locator('#user-dialog-root [role=dialog]').first();
  await dialog.waitFor({ state: 'visible', timeout: 5000 });
  return dialog;
}

async function dialogCopy(page) {
  const dialog = await waitForDialog(page);
  await dialog.getByText('预置工单正文', { exact: false }).first()
    .waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  return dialog.evaluate((el) => ({
    text: el.textContent || '',
    closeLabel: el.querySelector('[data-slot=dialog-close] .sr-only')?.textContent || '',
    closeCount: el.querySelectorAll('[data-slot=dialog-close]').length,
    buttons: [...el.querySelectorAll('button')].map((button) => ({
      text: button.textContent?.trim() || '',
      disabled: button.disabled,
      ariaLabel: button.getAttribute('aria-label'),
    })),
  }));
}

async function textColorOnBackdrop(page, selector, theme) {
  const colors = await readThemeColors(page, selector);
  const fg = await page.evaluate((css) => window.__px.rgba(css), colors.color);
  const bg = await page.locator(selector).first().evaluate((el) => {
    const parse = (value) => window.__px && window.__px.rgba(value);
    const over = (front, back) => {
      const a = front[3];
      return [0, 1, 2].map((i) => front[i] * a + back[i] * (1 - a)).concat(1);
    };
    let base = parse(getComputedStyle(document.body).backgroundColor) || [0, 0, 0, 1];
    if (base[3] < 1) base = over(base, [0, 0, 0, 1]);
    const layers = [];
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const layer = parse(getComputedStyle(node).backgroundColor);
      if (layer && layer[3] > 0.01) layers.push(layer);
    }
    let acc = base;
    for (let index = layers.length - 1; index >= 0; index -= 1) acc = over(layers[index], acc);
    return acc;
  });
  if (!fg || !bg) return { ratio: null, fg, bg, theme };
  return { ratio: contrastRatio(composite(fg, bg), bg), fg, bg, theme, color: colors.color };
}

async function main() {
  const releaseGate = acquireUpstreamBlock('support UI check');
  const logStart = logMark();
  process.on('exit', releaseGate);
  assertUpstreamBlocked();

  const { ticketId } = seed();
  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  activeBrowser = browser;
  fs.mkdirSync(SHOTS, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    deviceScaleFactor: 1,
  });
  await context.addInitScript(COLOR_PROBE_INIT);
  await context.addInitScript(() => {
    const style = document.createElement('style');
    style.textContent = '*,*::before,*::after{transition-duration:0s!important;animation-duration:0s!important}';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const upstreamHits = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200));
  });
  page.on('pageerror', (error) => consoleErrors.push(`PAGEERROR ${String(error).slice(0, 200)}`));
  page.on('request', (request) => {
    if (/uhdnow\.com|\/owner\/member/.test(request.url())) upstreamHits.push(request.url());
  });

  check('登录成功', (await login(page)) === 200);
  // Local storage is origin-bound; land on the app origin before seeding it.
  await gotoSupport(page);

  /* 1. Five locales render the page and the localized close label. */
  const localeExpectations = {
    zh: { title: '客服中心', close: '关闭对话框' },
    'zh-TW': { title: '客服中心', close: '關閉對話框' },
    en: { title: 'Support center', close: 'Close dialog' },
    ko: { title: '\u{c9c0}\u{c6d0} \u{c13c}\u{d130}', close: '\u{b300}\u{d654} \u{c0c1}\u{c790} \u{b2eb}\u{ae30}' },
    ja: { title: 'サポートセンター', close: 'ダイアログを閉じる' },
  };
  for (const locale of LOCALES) {
    await setLocale(page, locale);
    const heading = await page.locator('h1').first().textContent();
    check(`${locale} 标题本地化`, heading?.trim() === localeExpectations[locale].title, heading || '');
    await page.locator('li button').first().click();
    const copy = await dialogCopy(page);
    check(`${locale} 弹窗详情已加载`, copy.text.includes('预置工单正文'));
    check(`${locale} 关闭按钮本地化`, copy.closeLabel === localeExpectations[locale].close, copy.closeLabel);
    await page.locator('#user-dialog-root [role=dialog] [data-slot=dialog-close]').first().click();
    await page.waitForSelector('#user-dialog-root [role=dialog]', { state: 'detached' });
  }

  /* 2. Theme checks on the dialog, input and status button. */
  await setLocale(page, 'zh');
  const themeRatios = {};
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme);
    await gotoSupport(page);
    await page.locator('li button').first().click();
    await waitForDialog(page);
    const title = await textColorOnBackdrop(page, '#user-dialog-root [role=dialog] h2', theme);
    const textarea = await textColorOnBackdrop(page, '#user-dialog-root textarea', theme);
    const statusButton = await textColorOnBackdrop(page, '#user-dialog-root [data-slot=dialog-footer] button', theme);
    themeRatios[theme] = { title, textarea, statusButton };
    check(`${theme} 弹窗标题对比度`, title.ratio !== null && title.ratio >= 3, `ratio=${title.ratio?.toFixed(2)}`);
    check(`${theme} 输入框文字对比度`, textarea.ratio !== null && textarea.ratio >= 3, `ratio=${textarea.ratio?.toFixed(2)}`);
    check(`${theme} 状态按钮文字对比度`, statusButton.ratio !== null && statusButton.ratio >= 3, `ratio=${statusButton.ratio?.toFixed(2)}`);
    await page.locator('#user-dialog-root [role=dialog] [data-slot=dialog-close]').first().click();
    await page.waitForSelector('#user-dialog-root [role=dialog]', { state: 'detached' });
  }
  check('黑白主题弹窗标题墨色确实切换', themeRatios.light.title.color !== themeRatios.dark.title.color,
    `${themeRatios.light.title.color} -> ${themeRatios.dark.title.color}`);

  /* 3. Responsive layout at phone, iPad and desktop widths. */
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : width === 834 ? 1112 : 950 });
    await setTheme(page, 'light');
    await gotoSupport(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${width}px 页面无横向溢出`, overflow <= 1, `overflow=${overflow}`);
    await page.locator('li button').first().click();
    const dialog = await waitForDialog(page);
    const box = await dialog.boundingBox();
    check(`${width}px 弹窗在视口内`, Boolean(box) && box.x >= 0 && box.x + box.width <= width + 1,
      box ? `x=${box.x} w=${box.width}` : 'no box');
    const closeVisible = await page.locator('#user-dialog-root [data-slot=dialog-close]').first().isVisible();
    check(`${width}px 关闭按钮可见`, closeVisible);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#user-dialog-root [role=dialog]', { state: 'detached' });
  }

  /* 4. Real create ticket flow and toast. */
  await page.setViewportSize({ width: 1440, height: 950 });
  await gotoSupport(page);
  await setLocale(page, 'zh');
  const titleValue = `${PREFIX}created-${Date.now()}`;
  await page.locator('input').first().fill(titleValue);
  await page.locator('textarea').first().fill('创建流程检查正文，长度足够通过校验。');
  const submit = page.locator('button[type=submit]').first();
  await submit.click();
  await page.waitForTimeout(700);
  check('新建工单 Toast 出现', await page.getByText('工单已提交，客服回复后会显示在列表中。', { exact: false }).first().isVisible().catch(() => false));
  check('新建工单出现在列表', await page.getByText(titleValue, { exact: false }).first().isVisible().catch(() => false));

  /* 5. Detail, follow-up loading/disabled state and toast. */
  await page.getByText(titleValue, { exact: false }).first().click();
  await waitForDialog(page);
  const followUp = page.locator('#user-dialog-root textarea').last();
  await followUp.fill('追问内容：加载时按钮应当禁用。');
  const send = page.locator('#user-dialog-root [data-slot=dialog-footer] button').filter({ hasText: '发送追问' }).first();
  await send.click();
  const loadingDisabled = await send.isDisabled().catch(() => false);
  check('发送追问期间按钮禁用', loadingDisabled);
  await page.waitForTimeout(1200);
  check('追问 Toast 出现', await page.getByText('追问已发送', { exact: false }).first().isVisible().catch(() => false));

  /* 6. Close / reopen status flow, toasts and loading state. */
  let delayNextStatus = false;
  await page.route('**/api/support/tickets/*', async (route) => {
    if (delayNextStatus && route.request().method() === 'PUT') {
      delayNextStatus = false;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    await route.continue();
  });
  const closeButton = page.locator('#user-dialog-root [data-slot=dialog-footer] button').filter({ hasText: '关闭工单' }).first();
  delayNextStatus = true;
  await closeButton.click();
  const closeDisabled = await closeButton.isDisabled().catch(() => false);
  check('关单期间按钮禁用', closeDisabled);
  await page.waitForTimeout(1000);
  check('关单 Toast 出现', await page.getByText('工单已关闭', { exact: false }).first().isVisible().catch(() => false));
  check('关单后显示重新开启', await page.getByRole('button', { name: '重新开启', exact: false }).first().isVisible().catch(() => false));
  const reopen = page.getByRole('button', { name: '重新开启', exact: false }).first();
  delayNextStatus = true;
  await reopen.click();
  const reopenDisabled = await reopen.isDisabled().catch(() => false);
  check('重开期间按钮禁用', reopenDisabled);
  const reopenToast = page.getByText('工单已重新开启', { exact: false }).first();
  check('重开 Toast 出现', await reopenToast.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false));

  /* 7. Visual text runs remain meaningful and no upstream request escaped. */
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  const runs = await page.evaluate(collectRuns);
  const lowContrast = runs.filter((run) => run.crgba && run.bgrgba && contrastRatio(run.crgba, run.bgrgba) < 2);
  check('页面文字没有低于 2:1 的对比度', lowContrast.length === 0, lowContrast.slice(0, 3).map((run) => run.text).join(' | '));
  check('整个流程未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits.slice(0, 4)));
  const noise = consoleErrors.filter((entry) => !/favicon|Download the React DevTools/.test(entry));
  check('无控制台报错', noise.length === 0, noise.slice(0, 4).join(' | '));
  await page.screenshot({ path: `${SHOTS}/support-final.png`, fullPage: true });

  await browser.close();
  activeBrowser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
  console.log(`\n${checks - failures}/${checks} passed  ticket=${ticketId}  shots: ${SHOTS}`);
  return failures === 0 ? 0 : 1;
}

async function finish(code) {
  try {
    if (activeBrowser) await activeBrowser.close();
  } catch { /* already gone */ }
  cleanup();
  process.exit(code);
}

main()
  .then((code) => finish(code))
  .catch((error) => {
    console.error('crashed:', error);
    finish(1);
  });
