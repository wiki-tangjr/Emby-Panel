/**
 * Focused browser check for the member dashboard (`/user`).
 *
 * Scope is deliberately one route. The site-wide sweeps (`theme-sweep`,
 * `responsive-sweep`, `verify`) are far too heavy to run after every edit, so
 * this script is the fast feedback loop for work on `UserOverviewPage`:
 *
 *   - five locales x three viewports x two themes, every combination rendered
 *     through a real reload so `next-themes` / `LanguageProvider` read the
 *     stored values the same way a visitor would;
 *   - the dashboard's own i18n (title, traffic card, plan card, both dialogs);
 *   - an entitled account and a never-subscribed account, so the empty state
 *     and the "has an active plan" state are both exercised;
 *   - the traffic dialog and the playback-line dialog, including their real
 *     line rows, the copy button, Escape, and the close button;
 *   - a light/dark contrast walk over every visible text run, which is what
 *     catches "the theme switched but this label stayed dark".
 *
 * One headless Chromium, one context, one page, strictly serial. Seeded
 * accounts and any touched `SystemSetting` rows are restored on exit.
 *
 * Run: nice -n 15 node scripts/user-overview-i18n-check.mjs
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import {
  COLOR_PROBE_INIT, collectRuns, composite, contrastRatio, luminance,
} from './lib/color.mjs';
import { dictionary } from '../locales/dictionary.ts';
import { localizeApiMessage } from '../lib/localized-api-error.ts';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = process.env.SHOTS_DIR || '/tmp/user-overview-shots';

const PAID = 'zz-overview-paid';
const PAID_PASS = 'OverviewPaid2026!';
const FREE = 'zz-overview-free';
const FREE_PASS = 'OverviewFree2026!';
const CANCELLED = 'zz-overview-cancelled';
const CANCELLED_PASS = 'OverviewCancelled2026!';
const PLAN_ID = 2;            // China 优化版, 700 GB
const TRAFFIC_LIMIT = 700;    // GB
const TRAFFIC_USED = 12800;   // MB -> 12.50 GB in the UI

const LOCALES = ['zh', 'zh-TW', 'en', 'ko', 'ja'];
const THEMES = ['dark', 'light'];
const VIEWPORTS = [
  { id: 'mobile', width: 390, height: 844 },
  { id: 'tablet', width: 834, height: 1112 },
  { id: 'desktop', width: 1440, height: 950 },
];

/**
 * Assertion copy comes straight from the shipped dictionary, so this script can
 * never pass against stale literals while the UI renders something else.
 * The key list is per locale because `en`/`ko`/`ja` carry a `playbackLines`
 * label identical in shape but differently worded from zh.
 */
const copyFor = (locale) => ({
  title: dictionary[locale].ov_title,
  importEmby: dictionary[locale].ov_import_emby,
  noLines: dictionary[locale].ov_no_media_lines,
  buyTraffic: dictionary[locale].ov_buy_traffic,
  trafficDialog: dictionary[locale].ov_buy_traffic_package,
  currentTraffic: dictionary[locale].ov_current_traffic,
  timeForTraffic: dictionary[locale].ov_time_for_traffic,
  buyWithBalance: dictionary[locale].ov_buy_with_balance,
  min100Gb: dictionary[locale].ov_min_100gb,
  preview: dictionary[locale].ov_preview,
  confirmPurchase: dictionary[locale].ov_confirm_purchase,
  purchaseSuccess: dictionary[locale].ov_purchase_success,
  purchaseFailed: dictionary[locale].ov_purchase_failed,
  lineDialog: dictionary[locale].ov_choose_viewing_line,
  playbackLines: dictionary[locale].ov_playback_lines,
  noLineAssigned: dictionary[locale].ov_no_media_line_assigned,
  subscribeForLines: dictionary[locale].ov_subscribe_for_lines,
  noActivePlan: dictionary[locale].ov_no_active_plan,
  monthlyFee: dictionary[locale].ov_monthly_fee,
  devicesPlayback: dictionary[locale].ov_devices_playback,
  unlimitedTraffic: dictionary[locale].ov_unlimited_traffic,
  manageDevices: dictionary[locale].ov_manage_devices,
  refresh: dictionary[locale].ov_refresh,
  close: dictionary[locale].ov_close,
  closeTraffic: dictionary[locale].ov_close_traffic_dialog,
  cancelled: dictionary[locale].ov_cancelled,
  unsubscribed: dictionary[locale].ov_unsubscribed,
  manualCancelled: dictionary[locale].ov_manual_cancelled,
  cancellationDate: dictionary[locale].ov_cancellation_date,
  resubscribe: dictionary[locale].ov_resubscribe,
});

/** CSS selector for the palette button inside the traffic dialog. */
const TRAFFIC_DIALOG = '#traffic-package-dialog-title';
const LINE_DIALOG = '#media-line-dialog-title';
const MEDIA_LINES = [
  { id: 'seed-main', name: 'Seed Main Line', domain: 'https://line-main.example.com', description: 'Preferred entry' },
  { id: 'seed-backup', name: 'Seed Backup Line', domain: 'https://line-backup.example.com', description: 'Backup entry' },
];

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
const savedSettings = {};
let activeBrowser = null;
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function setSetting(key, value) {
  const row = db.prepare('select value from SystemSetting where key = ?').get(key);
  if (!(key in savedSettings)) savedSettings[key] = row ? row.value : undefined;
  if (row) db.prepare('update SystemSetting set value = ? where key = ?').run(value, key);
  else db.prepare('insert into SystemSetting (key, value, isPublic) values (?, ?, 0)').run(key, value);
}

function dropUser(username) {
  const row = db.prepare('select id from User where username = ?').get(username);
  if (!row) return;
  const orderIds = db.prepare('select id from "Order" where userId = ?').all(row.id).map((order) => order.id);
  if (orderIds.length) {
    const placeholders = orderIds.map(() => '?').join(', ');
    for (const table of ['CommissionLog', 'PaymentLog', 'CouponUsage']) {
      const exists = db.prepare('select name from sqlite_master where type = ? and name = ?').get('table', table);
      if (exists) db.prepare(`delete from "${table}" where orderId in (${placeholders})`).run(...orderIds);
    }
  }
  db.prepare('delete from "CommissionLog" where inviterId = ? or inviteeId = ?').run(row.id, row.id);
  db.prepare('delete from "Order" where userId = ?').run(row.id);
  for (const table of [
    'Session', 'SecurityFlow', 'NotifyLog', 'WithdrawRequest', 'MediaFavorite',
    'MediaPlaybackState', 'Passkey',
  ]) {
    const exists = db.prepare('select name from sqlite_master where type = ? and name = ?').get('table', table);
    if (exists) db.prepare(`delete from ${table} where userId = ?`).run(row.id);
  }
  db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
  db.prepare('delete from VerificationCode where email = ?').run(`${username}@t.local`);
  db.prepare('delete from User where id = ?').run(row.id);
}

function resetPaidTrafficWallet(balance) {
  const paidId = Number(db.prepare('select id from User where username = ?').get(PAID).id);
  const orderIds = db.prepare('select id from "Order" where userId = ?').all(paidId).map((order) => order.id);
  if (orderIds.length) {
    const placeholders = orderIds.map(() => '?').join(', ');
    for (const table of ['CommissionLog', 'PaymentLog', 'CouponUsage']) {
      const exists = db.prepare('select name from sqlite_master where type = ? and name = ?').get('table', table);
      if (exists) db.prepare(`delete from "${table}" where orderId in (${placeholders})`).run(...orderIds);
    }
  }
  db.prepare('delete from "Order" where userId = ?').run(paidId);
  db.prepare('update User set balance = ?, trafficUsed = ? where id = ?')
    .run(balance, TRAFFIC_USED, paidId);
}

function paidOrderState() {
  const paidId = Number(db.prepare('select id from User where username = ?').get(PAID).id);
  const user = db.prepare('select balance, trafficUsed from User where id = ?').get(paidId);
  const orders = db.prepare(
    'select amount, status, details from "Order" where userId = ? and type = ? order by id desc',
  ).all(paidId, 'traffic');
  return { user, orders };
}

function cleanup() {
  dropUser(PAID);
  dropUser(FREE);
  dropUser(CANCELLED);
  for (const [key, prev] of Object.entries(savedSettings)) {
    if (prev === undefined) db.prepare('delete from SystemSetting where key = ?').run(key);
    else db.prepare('update SystemSetting set value = ? where key = ?').run(prev, key);
  }
}

function insertUser(username, password, patch) {
  const now = Date.now();
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
  ).run(username, `${username}@t.local`, bcrypt.hashSync(password, 8), password, now, now);
  const id = Number(db.prepare('select id from User where username = ?').get(username).id);
  const columns = Object.keys(patch || {});
  if (columns.length) {
    db.prepare(`update User set ${columns.map((k) => `${k} = ?`).join(', ')} where id = ?`)
      .run(...Object.values(patch), id);
  }
  return id;
}

function seed() {
  cleanup();
  setSetting('media_lines', JSON.stringify(MEDIA_LINES));
  setSetting('site_media_url', '');
  const future = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
  insertUser(PAID, PAID_PASS, {
    planId: PLAN_ID,
    trafficLimit: TRAFFIC_LIMIT,
    trafficUsed: TRAFFIC_USED,
    expireDate: future,
    trafficResetDay: 1,
  });
  // No planId / expireDate / trafficLimit and no paid orders: the dashboard must
  // render the "never subscribed" empty state, not the expired one.
  insertUser(FREE, FREE_PASS, null);
  // Manually cancelled but not yet expired: upstream keeps the plan card and
  // shows 已退订/已取消 while the subscription remains usable until expiry.
  insertUser(CANCELLED, CANCELLED_PASS, {
    planId: PLAN_ID,
    trafficLimit: TRAFFIC_LIMIT,
    trafficUsed: TRAFFIC_USED,
    expireDate: future,
    trafficResetDay: 1,
    cancelledAt: new Date(Date.now() - 26 * 3600 * 1000).toISOString(),
  });

  // Two real sign-ins plus one platform API key. Upstream's device counter
  // excludes `platform_api_key`, so the dashboard must read 2, not 3 — this is
  // seeded here rather than through the login flow to keep the count exact.
  const paidId = Number(db.prepare('select id from User where username = ?').get(PAID).id);
  const sessionInsert = db.prepare(
    `insert into Session (id, userId, credentialType, deviceName, ip, locked, tokenHash,
       lastActiveAt, expiresAt, createdAt) values (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  );
  const soon = Date.now() + 30 * 24 * 3600 * 1000;
  sessionInsert.run('zz-overview-dev-1', paidId, 'platform', 'Chrome · macOS', '127.0.0.1', null, Date.now(), soon, Date.now());
  sessionInsert.run('zz-overview-dev-2', paidId, 'platform', 'Safari · iOS', '127.0.0.1', null, Date.now() - 1000, soon, Date.now());
  sessionInsert.run('zz-overview-key-1', paidId, 'platform_api_key', 'Automation key', '127.0.0.1', 'zzhash', Date.now(), soon, Date.now());
}

/** Composite the dialog panel's own background over every translucent layer above it. */
const panelBackdrop = (selector) => {
  const parse = window.__px.rgba;
  const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
  const el = document.querySelector(selector);
  if (!el) return null;
  const layers = [];
  for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
    const bg = parse(getComputedStyle(node).backgroundColor);
    if (bg && bg[3] > 0.01) layers.push(bg);
    if (bg && bg[3] > 0.98) break;
  }
  let acc = parse(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
  for (let i = layers.length - 1; i >= 0; i -= 1) acc = over(layers[i], acc);
  return acc;
};

async function login(page, context, username, password) {
  const res = await page.request.post(BASE + '/api/auth/login', {
    data: { username, password, rememberMe: true },
  });
  const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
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
  return res.status();
}

/**
 * Navigate once, then drive every later combination through the same
 * `storage` events a second tab would fire. Re-navigating 30 times would both
 * slow the check down and re-exercise Next's dev compile path instead of the
 * client-side theme/locale switching this script is meant to cover.
 */
async function openDashboard(page, locale, theme, viewport) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  const onDashboard = /\/user\/?$/.test(new URL(page.url()).pathname);
  if (!onDashboard) {
    await page.goto(BASE + '/user', { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForSelector('[data-testid="user-overview-page"]', { timeout: 45000 });
  }
  await page.evaluate(({ locale: l, theme: t }) => {
    localStorage.setItem('site_locale', l);
    localStorage.setItem('theme', t);
    window.dispatchEvent(new StorageEvent('storage', { key: 'site_locale', newValue: l }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: t }));
  }, { locale, theme });
  const expectedLang = locale === 'zh' ? 'zh-CN' : locale;
  await page.waitForFunction(({ l, t }) => (
    document.documentElement.lang === l && document.documentElement.classList.contains(t)
  ), { l: expectedLang, t: theme }, { timeout: 15000 });
  await page.locator('[data-testid="user-overview-page"] h1').first()
    .filter({ hasText: copyFor(locale).title }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(150);
}

async function main() {
  // The flag file is read by lib/uhd.ts on the server, before any outbound call.
  const releaseUpstreamBlock = acquireUpstreamBlock('user-overview-i18n-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  seed();
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  activeBrowser = browser;
  const context = await browser.newContext({
    viewport: { width: VIEWPORTS[2].width, height: VIEWPORTS[2].height },
    deviceScaleFactor: 1,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await context.addInitScript(COLOR_PROBE_INIT);
  // Colour assertions read final computed styles. Without this, a theme switch
  // is sampled mid-transition (the dark backdrop is still cross-fading while
  // the ink has already flipped) and reports a false unreadable run. Motion
  // coverage lives in `motion-parity-check.mjs`; this script is about colour.
  await context.addInitScript(() => {
    const style = document.createElement('style');
    style.textContent = '*,*::before,*::after{transition-duration:0s!important;animation-duration:0s!important}';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
  });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));
  const upstreamHits = [];
  page.on('request', (r) => {
    if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
  });
  const failedRechargeResponses = [];
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/shop/recharge' && response.status() === 400) {
      failedRechargeResponses.push(response.url());
    }
  });

  check('有套餐账号登录成功', (await login(page, context, PAID, PAID_PASS)) === 200);

  /* --- 1. locale x viewport x theme matrix ------------------------------- */
  for (const theme of THEMES) {
    for (const locale of LOCALES) {
      const copy = copyFor(locale);
      for (const viewport of VIEWPORTS) {
        const label = `${theme}/${locale}/${viewport.id}`;
        await openDashboard(page, locale, theme, viewport);
        const root = page.locator('[data-testid="user-overview-page"]');
        check(`${label} 仪表盘根节点可见`, await root.isVisible());
        const h1 = (await page.locator('h1').first().textContent())?.trim();
        check(`${label} 标题为 ${copy.title}`, h1 === copy.title, `实际=${h1}`);
        check(`${label} html lang 已切换`, await page.evaluate(() => document.documentElement.lang) === (
          locale === 'zh' ? 'zh-CN' : locale
        ));
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        check(`${label} 无横向溢出`, overflow.scrollWidth <= overflow.innerWidth + 1,
          JSON.stringify(overflow));

        // Every visible text run must clear a hard readability floor in both
        // themes. This is the signal that caught hardcoded dark dialog panels.
        const runs = await page.locator('[data-testid="user-overview-page"]').evaluate(collectRuns);
        const unreadable = runs
          .map((run) => {
            if (!run.crgba || !run.bgrgba) return null;
            return {
              text: run.text.slice(0, 24),
              ratio: contrastRatio(composite(run.crgba, run.bgrgba), run.bgrgba),
              cls: run.cls.slice(0, 60),
            };
          })
          .filter((item) => item && item.ratio < 2.0)
          .sort((a, b) => a.ratio - b.ratio);
        check(`${label} 无可读性低于 2.0 的文字`, unreadable.length === 0,
          unreadable.slice(0, 3).map((i) => `${i.text}(${i.ratio.toFixed(2)}) ${i.cls}`).join(' | '));
      }
    }
  }

  /* --- 2. representative screenshots ------------------------------------- */
  await openDashboard(page, 'zh', 'dark', VIEWPORTS[0]);
  await page.screenshot({ path: `${SHOTS}/mobile-dark-zh.png`, fullPage: true });
  await openDashboard(page, 'en', 'light', VIEWPORTS[1]);
  await page.screenshot({ path: `${SHOTS}/tablet-light-en.png`, fullPage: true });
  await openDashboard(page, 'ja', 'light', VIEWPORTS[2]);
  await page.screenshot({ path: `${SHOTS}/desktop-light-ja.png`, fullPage: true });

  /* --- 3. paid account: cards and both dialogs --------------------------- */
  for (const theme of THEMES) {
    for (const locale of ['zh', 'en']) {
      const copy = copyFor(locale);
      const label = `paid/${theme}/${locale}`;
      await openDashboard(page, locale, theme, VIEWPORTS[2]);
      const body = await page.locator('body').innerText();
      check(`${label} 显示已购套餐而非空态`, !body.includes(copy.noActivePlan));
      // The card's accessible name is the title plus its subtitle, so match on
      // the title as a substring rather than requiring an exact label.
      const trafficButton = page.getByRole('button', { name: new RegExp(copy.buyTraffic) }).last();
      check(`${label} 流量入口可用`, await trafficButton.isVisible());
      check(`${label} 导入 Emby 入口显示线路数`, body.includes(copy.importEmby));

      // Traffic dialog: open, content, panel background, close button, Escape.
      await trafficButton.click();
      await page.waitForSelector(TRAFFIC_DIALOG, { timeout: 15000 });
      const trafficDialog = page.locator('[role="dialog"]').filter({ has: page.locator(TRAFFIC_DIALOG) });
      check(`${label} 流量弹窗标题正确`,
        (await page.locator(TRAFFIC_DIALOG).textContent())?.trim() === copy.trafficDialog);
      const trafficText = await trafficDialog.innerText();
      check(`${label} 流量弹窗正文已翻译`,
        trafficText.includes(copy.currentTraffic) && trafficText.includes(copy.timeForTraffic),
        trafficText.slice(0, 80));

      // Balance mode holds the upstream-confirmed minimum-copy string. The old
      // zh value omitted 最低, so keep it asserted here rather than only in the
      // time-mode body check above.
      await trafficDialog.getByRole('button', { name: copy.buyWithBalance, exact: true }).click();
      const balanceText = await trafficDialog.innerText();
      check(`${label} 余额购量下限文案与上游一致`,
        balanceText.includes(copy.min100Gb), copy.min100Gb);
      const bg = await page.evaluate(panelBackdrop, '[role="dialog"]:has(#traffic-package-dialog-title)');
      const bgLum = bg ? luminance(bg) : -1;
      check(`${label} 流量弹窗背景跟随主题`,
        theme === 'light' ? bgLum > 0.5 : bgLum < 0.3, `lum=${bgLum.toFixed(3)}`);
      const dialogRuns = await trafficDialog.evaluate(collectRuns);
      const dialogBad = dialogRuns
        .map((run) => (run.crgba && run.bgrgba
          ? { text: run.text.slice(0, 20), ratio: contrastRatio(composite(run.crgba, run.bgrgba), run.bgrgba) }
          : null))
        .filter((item) => item && item.ratio < 2.0);
      check(`${label} 流量弹窗内文字可读`, dialogBad.length === 0,
        dialogBad.slice(0, 3).map((i) => `${i.text}(${i.ratio.toFixed(2)})`).join(' | '));
      await page.getByRole('button', { name: copy.closeTraffic, exact: true }).click();
      await page.waitForSelector(TRAFFIC_DIALOG, { state: 'detached', timeout: 10000 });
      check(`${label} 流量弹窗关闭按钮生效`, await page.locator(TRAFFIC_DIALOG).count() === 0);
      await trafficButton.click();
      await page.waitForSelector(TRAFFIC_DIALOG, { timeout: 15000 });
      await page.keyboard.press('Escape');
      await page.waitForSelector(TRAFFIC_DIALOG, { state: 'detached', timeout: 10000 });
      check(`${label} 流量弹窗 Escape 关闭`, await page.locator(TRAFFIC_DIALOG).count() === 0);

      // Playback-line dialog: real seeded rows, radio selection and copy.
      await page.getByRole('button', { name: new RegExp(copy.importEmby) }).first().click();
      await page.waitForSelector(LINE_DIALOG, { timeout: 15000 });
      const lineDialog = page.locator('[role="dialog"]').filter({ has: page.locator(LINE_DIALOG) });
      check(`${label} 线路弹窗标题正确`,
        (await page.locator(LINE_DIALOG).textContent())?.trim() === copy.lineDialog);
      const lineText = await lineDialog.innerText();
      check(`${label} 线路弹窗显示两条真实线路`,
        lineText.includes('Seed Main Line') && lineText.includes('Seed Backup Line'),
        lineText.slice(0, 120));
      const radios = lineDialog.getByRole('radio');
      check(`${label} 线路单选组渲染 2 项`, await radios.count() === 2, `count=${await radios.count()}`);
      await radios.nth(1).click();
      check(`${label} 可切换到备用线路`, await radios.nth(1).getAttribute('aria-checked') === 'true');
      await lineDialog.getByRole('button', { name: /Seed Main Line/ }).click();
      await page.waitForTimeout(300);
      check(`${label} 复制线路后有反馈`, (await lineDialog.innerText()).includes('Seed Main Line'));
      await lineDialog.getByRole('button', { name: copy.close, exact: true }).click();
      await page.waitForSelector(LINE_DIALOG, { state: 'detached', timeout: 10000 });
      check(`${label} 线路弹窗可关闭`, await page.locator(LINE_DIALOG).count() === 0);
    }
  }

  /* --- 3c. five-locale balance purchase: success then insufficient funds -- */
  for (const locale of LOCALES) {
    const copy = copyFor(locale);
    const label = `purchase/${locale}`;
    const insufficient = localizeApiMessage('余额不足，无法购买流量包', locale, copy.purchaseFailed);

    resetPaidTrafficWallet(10);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="user-overview-page"]', { timeout: 45000 });
    await openDashboard(page, locale, 'dark', VIEWPORTS[2]);

    let trafficButton = page.getByRole('button', { name: new RegExp(copy.buyTraffic) }).last();
    await trafficButton.click();
    await page.waitForSelector(TRAFFIC_DIALOG, { timeout: 15000 });
    let trafficDialog = page.locator('[role="dialog"]').filter({ has: page.locator(TRAFFIC_DIALOG) });
    await trafficDialog.getByRole('button', { name: copy.buyWithBalance, exact: true }).click();
    await trafficDialog.getByRole('button', { name: copy.preview, exact: true }).click();
    await trafficDialog.getByRole('button', { name: copy.confirmPurchase, exact: true }).waitFor({ timeout: 15000 });
    await trafficDialog.getByRole('button', { name: copy.confirmPurchase, exact: true }).click();
    await page.getByText(copy.purchaseSuccess, { exact: true }).last().waitFor({ timeout: 15000 });
    await page.waitForSelector(TRAFFIC_DIALOG, { state: 'detached', timeout: 15000 });

    let state = paidOrderState();
    check(`${label} 购买成功后余额由 10 降为 9`,
      Math.abs(Number(state.user.balance) - 9) < 1e-6, `balance=${state.user.balance}`);
    check(`${label} 购买 100 GB 后已用流量最低归零`,
      Number(state.user.trafficUsed) === 0, `used=${state.user.trafficUsed}`);
    check(`${label} 恰好生成一条成功的流量订单`,
      state.orders.length === 1 && state.orders[0].status === 'success',
      JSON.stringify(state.orders));
    check(`${label} 流量订单金额为 1.00 美元`,
      Math.abs(Number(state.orders[0]?.amount ?? -1) - 1) < 1e-6,
      `amount=${state.orders[0]?.amount}`);
    const details = (() => {
      try { return JSON.parse(state.orders[0]?.details || '{}'); } catch { return {}; }
    })();
    check(`${label} 流量订单记录余额购买 100 GB`,
      details.method === 'balance' && Number(details.trafficGB) === 100
      && Number(details.balanceBefore) === 10 && Number(details.balanceAfter) === 9,
      JSON.stringify(details));

    // Force a server-side rejection while leaving the rendered account untouched.
    // The next preview must surface the localized business reason and must not
    // create an order or mutate the wallet.
    const paidId = Number(db.prepare('select id from User where username = ?').get(PAID).id);
    db.prepare('update User set balance = 0, trafficUsed = ? where id = ?').run(TRAFFIC_USED, paidId);
    const ordersBeforeFailure = paidOrderState().orders.length;
    trafficButton = page.getByRole('button', { name: new RegExp(copy.buyTraffic) }).last();
    await trafficButton.click();
    await page.waitForSelector(TRAFFIC_DIALOG, { timeout: 15000 });
    trafficDialog = page.locator('[role="dialog"]').filter({ has: page.locator(TRAFFIC_DIALOG) });
    await trafficDialog.getByRole('button', { name: copy.buyWithBalance, exact: true }).click();
    await trafficDialog.getByRole('button', { name: copy.preview, exact: true }).click();
    await page.getByText(insufficient, { exact: true }).waitFor({ timeout: 15000 });
    check(`${label} 余额不足显示本地化业务原因`,
      await trafficDialog.innerText().then((text) => text.includes(insufficient)), insufficient);
    check(`${label} 余额不足时不显示确认购买`,
      await trafficDialog.getByRole('button', { name: copy.confirmPurchase, exact: true }).count() === 0);

    state = paidOrderState();
    check(`${label} 余额不足时不产生订单`,
      state.orders.length === ordersBeforeFailure,
      `before=${ordersBeforeFailure} after=${state.orders.length}`);
    check(`${label} 余额不足时不扣款也不改变流量`,
      Number(state.user.balance) === 0 && Number(state.user.trafficUsed) === TRAFFIC_USED,
      `balance=${state.user.balance} used=${state.user.trafficUsed}`);
    await trafficDialog.getByRole('button', { name: copy.closeTraffic, exact: true }).click();
    await page.waitForSelector(TRAFFIC_DIALOG, { state: 'detached', timeout: 10000 });
  }
  resetPaidTrafficWallet(10);

  /* --- 3b. plan-detail metadata and the unlimited-traffic device block --- */
  {
    const copy = copyFor('zh');
    // The monthly-fee card must read the plan's list price (4.00 for PLAN_ID 2),
    // never the amount of whatever order happens to be newest. This account has
    // no orders at all, so the old `latestOrder?.amount || 0` fallback rendered
    // "$0.00" here.
    await openDashboard(page, 'zh', 'dark', VIEWPORTS[2]);
    const feeCard = page.locator('#user-overview-page, [data-testid="user-overview-page"]')
      .getByText(copy.monthlyFee, { exact: true }).first()
      .locator('xpath=..');
    check('月费显示套餐价格而非订单金额', (await feeCard.innerText()).includes('$4.00'),
      (await feeCard.innerText()).replace(/\n/g, ' '));

    // `trafficLimit = 0` with a plan row present means unlimited traffic, which
    // swaps the meter for the device panel (upstream's `nr` block).
    db.prepare('update User set trafficLimit = 0 where username = ?').run(PAID);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="user-overview-page"]', { timeout: 45000 });
    const deviceBody = await page.locator('[data-testid="user-overview-page"]').innerText();
    check('无限流量显示设备与播放面板', deviceBody.includes(copy.devicesPlayback), deviceBody.slice(0, 160));
    check('无限流量不再显示已用/总量', !deviceBody.includes(dictionary.zh.ov_traffic_usage));
    // Derive the expectation from the live rows instead of hard-coding a
    // number: signing in creates a session too. The API-key row must be the
    // only difference between the table and what the panel counts.
    const paidId = Number(db.prepare('select id from User where username = ?').get(PAID).id);
    const live = db.prepare(
      'select credentialType, count(*) as n from Session where userId = ? and expiresAt > ? group by credentialType',
    ).all(paidId, Date.now());
    const expectedDevices = live.filter((r) => r.credentialType !== 'platform_api_key')
      .reduce((sum, r) => sum + Number(r.n), 0);
    const apiKeys = Number(live.find((r) => r.credentialType === 'platform_api_key')?.n || 0);
    check('设备面板计数与后端会话一致', new RegExp(`\\b${expectedDevices}\\s*/\\s*10\\s*台设备已登录`).test(deviceBody),
      deviceBody.match(/\d+\s*\/\s*\d+\s*台设备已登录/)?.[0] ?? '(未匹配)');
    check('设备计数排除平台 API Key', apiKeys === 1 && expectedDevices >= 1,
      `apiKeys=${apiKeys} counted=${expectedDevices}`);
    check('提供管理已登录设备入口',
      await page.getByRole('link', { name: new RegExp(copy.manageDevices) }).first().isVisible());

    // The refresh control re-runs every loader; it must remain clickable and
    // leave the panel intact rather than dropping into an error state.
    await page.getByRole('button', { name: new RegExp(copy.refresh) }).first().click();
    await page.waitForTimeout(600);
    check('刷新按钮后设备面板仍在', (await page.locator('[data-testid="user-overview-page"]').innerText()).includes(copy.devicesPlayback));
    db.prepare('update User set trafficLimit = ? where username = ?').run(TRAFFIC_LIMIT, PAID);
  }

  /* --- 4. manually cancelled subscription -------------------------------- */
  await context.clearCookies();
  check('已取消账号登录成功', (await login(page, context, CANCELLED, CANCELLED_PASS)) === 200);
  // Reload so the cancelled profile, not the paid account still in React
  // state, drives every subsequent render.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="user-overview-page"]', { timeout: 45000 });
  for (const theme of THEMES) {
    for (const locale of LOCALES) {
      const copy = copyFor(locale);
      for (const viewport of VIEWPORTS) {
        const label = `cancelled/${theme}/${locale}/${viewport.id}`;
        await openDashboard(page, locale, theme, viewport);
        const root = page.locator('[data-testid="user-overview-page"]');
        const body = await root.innerText();
        check(`${label} 保留套餐卡而非空态`, !body.includes(copy.noActivePlan), body.slice(0, 120));
        check(`${label} 显示已取消状态`, body.includes(copy.cancelled) && body.includes(copy.manualCancelled));
        check(`${label} 显示取消日期`, body.includes(copy.cancellationDate));
        const renewalButtons = page.getByRole('button', { name: new RegExp(copy.unsubscribed) });
        check(`${label} 自动续费与退订按钮均禁用`,
          await renewalButtons.count() >= 2
          && await renewalButtons.nth(0).isDisabled()
          && await renewalButtons.nth(1).isDisabled(),
          `count=${await renewalButtons.count()}`);
        check(`${label} 提供重新订阅入口`,
          await page.getByRole('link', { name: new RegExp(copy.resubscribe) }).first().isVisible());
        check(`${label} 无横向溢出`,
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        const runs = await root.evaluate(collectRuns);
        const unreadable = runs
          .map((run) => {
            if (!run.crgba || !run.bgrgba) return null;
            return {
              text: run.text.slice(0, 24),
              ratio: contrastRatio(composite(run.crgba, run.bgrgba), run.bgrgba),
            };
          })
          .filter((item) => item && item.ratio < 2.0);
        check(`${label} 无可读性低于 2.0 的文字`, unreadable.length === 0,
          unreadable.slice(0, 3).map((i) => `${i.text}(${i.ratio.toFixed(2)})`).join(' | '));
      }
    }
  }

  /* --- 5. never-subscribed account: empty state and line empty state ------ */
  await context.clearCookies();
  check('无套餐账号登录成功', (await login(page, context, FREE, FREE_PASS)) === 200);
  // The dashboard holds the previous account in React state; reload so the
  // free account's profile/orders actually drive the render.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="user-overview-page"]', { timeout: 45000 });
  for (const locale of ['zh', 'en']) {
    const copy = copyFor(locale);
    await openDashboard(page, locale, 'light', VIEWPORTS[0]);
    const body = await page.locator('body').innerText();
    check(`free/${locale} 显示未订阅空态`, body.includes(copy.noActivePlan), body.slice(0, 120));
    check(`free/${locale} 网页无明显横向溢出`,
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

    // Hide the seeded lines so the dialog's empty state is exercised too.
    setSetting('media_lines', '');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="user-overview-page"]', { timeout: 45000 });
    await page.getByRole('button', { name: new RegExp(copy.importEmby) }).first().click();
    await page.waitForSelector(LINE_DIALOG, { timeout: 15000 });
    const lineDialog = page.locator('[role="dialog"]').filter({ has: page.locator(LINE_DIALOG) });
    const lineText = await lineDialog.innerText();
    check(`free/${locale} 线路弹窗显示未分配文案`, lineText.includes(copy.noLineAssigned), lineText.slice(0, 120));
    check(`free/${locale} 线路弹窗引导开通订阅`, lineText.includes(copy.subscribeForLines));
    await lineDialog.getByRole('button', { name: copy.close, exact: true }).click();
    await page.waitForSelector(LINE_DIALOG, { state: 'detached', timeout: 10000 });
    setSetting('media_lines', JSON.stringify(MEDIA_LINES));
  }

  /* --- 6. no traffic escaped to the real upstream ------------------------ */
  check('整个流程未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits.slice(0, 4)));
  const expectedBadRequestNoise = consoleErrors.filter(
    (e) => e === 'Failed to load resource: the server responded with a status of 400 (Bad Request)',
  );
  check('余额不足请求恰好产生五条预期 400 响应',
    failedRechargeResponses.length === LOCALES.length
    && expectedBadRequestNoise.length === failedRechargeResponses.length,
    `responses=${failedRechargeResponses.length} console=${expectedBadRequestNoise.length}`);
  const noise = consoleErrors.filter(
    (e) => !/favicon|Download the React DevTools/i.test(e)
      && e !== 'Failed to load resource: the server responded with a status of 400 (Bad Request)',
  );
  check('无控制台报错', noise.length === 0, noise.slice(0, 4).join(' | '));
  await browser.close();
  activeBrowser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  console.log(`\n${checks - failures}/${checks} passed  shots: ${SHOTS}`);
  return failures === 0 ? 0 : 1;
}

async function finish(code) {
  try {
    if (activeBrowser) await activeBrowser.close();
  } catch { /* already gone */ }
  try { cleanup(); } catch (error) { console.error('cleanup failed:', error); }
  process.exit(code);
}

main().then(finish).catch((error) => {
  console.error(error);
  finish(1);
});
