/**
 * Browser + API check for the subscription family:
 * `/user/subscription/plans`, the two-step checkout dialog and the recharge
 * dialog. Everything the upstream site exposes on those surfaces is asserted
 * locally: five-locale copy, the plan grid, the settlement preview (which must
 * never move money), both recharge channels, the payment-config gate, theme
 * parity and the 390 / 834 / 1440 layouts.
 *
 * Upstream is a reference only. `acquireUpstreamBlock()` is installed before
 * seeding or any HTTP call, and the run asserts afterwards that nothing escaped
 * to `uhdnow.com` and that the gate really fired.
 *
 * One headless browser, everything serial. Throwaway account and settings are
 * rolled back in `cleanup()`.
 *
 * Requires a dev server on 127.0.0.1:5001.
 * Run: nice -n 15 node scripts/subscription-ui-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio } from './lib/color.mjs';
import { subscriptionDictionary } from '../locales/subscription.ts';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = process.env.SHOTS_DIR || '/tmp/subscription-shots';

const USER = 'zz-sub-ui';
const PASS = 'SubUi2026!';
const EMAIL = 'zz-sub-ui@t.local';
const PLAN_ID = 2;

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
let activeBrowser = null;

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
const q1 = (sql, ...args) => db.prepare(sql).get(...args);

/** Settings this script temporarily rewrites; restored verbatim at the end. */
const SETTING_KEYS = [
  'payment_types_config',
  'recharge_crypto_chains',
  'recharge_pay_types',
  'recharge_usd2cny',
];
const savedSettings = new Map();

function saveSetting(key) {
  if (savedSettings.has(key)) return;
  const row = q1('SELECT value FROM SystemSetting WHERE key = ?', key);
  savedSettings.set(key, row ? row.value : undefined);
}
function setSetting(key, value) {
  saveSetting(key);
  const row = q1('SELECT key FROM SystemSetting WHERE key = ?', key);
  if (row) db.prepare('UPDATE SystemSetting SET value = ? WHERE key = ?').run(value, key);
  else db.prepare('INSERT INTO SystemSetting (key, value, isPublic) VALUES (?, ?, 0)').run(key, value);
}
function restoreSettings() {
  for (const [key, prev] of savedSettings) {
    if (prev === undefined) db.prepare('DELETE FROM SystemSetting WHERE key = ?').run(key);
    else db.prepare('UPDATE SystemSetting SET value = ? WHERE key = ?').run(prev, key);
  }
  savedSettings.clear();
}

function cleanupOrders() {
  const uid = q1('SELECT id FROM User WHERE username = ?', USER)?.id;
  if (uid == null) return;
  db.prepare('DELETE FROM PaymentLog WHERE orderId IN (SELECT id FROM "Order" WHERE userId = ?)').run(uid);
  db.prepare('DELETE FROM "Order" WHERE userId = ?').run(uid);
}
function restorePayMethod() {
  if (!payMethod) return;
  if (payMethod.seeded) {
    db.prepare('DELETE FROM PaymentMethod WHERE id = ?').run(payMethod.id);
  } else if (payMethod.prevStatus !== 'active') {
    db.prepare('UPDATE PaymentMethod SET status = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ?')
      .run(payMethod.prevStatus, payMethod.id);
  }
}
function cleanup() {
  restoreSettings();
  const uid = q1('SELECT id FROM User WHERE username = ?', USER)?.id;
  if (uid != null) {
    for (const table of ['Session', 'SecurityFlow', 'NotifyLog']) {
      db.prepare(`DELETE FROM ${table} WHERE userId = ?`).run(uid);
    }
  }
  cleanupOrders();
  db.prepare('DELETE FROM User WHERE username = ?').run(USER);
  restorePayMethod();
}

function seedUser() {
  cleanup();
  const hash = bcrypt.hashSync(PASS, 8);
  const now = Date.now();
  db.prepare(
    `INSERT INTO User (username, email, password, role, balance, commissionBalance, createdAt, updatedAt)
     VALUES (?, ?, ?, 'user', 0, 0, ?, ?)`,
  ).run(USER, EMAIL, hash, now, now);
  return Number(q1('SELECT id FROM User WHERE username = ?', USER).id);
}

/** Make sure a real, active ePay method exists so `/api/shop/pay-info` advertises fiat. */
function ensurePayMethod() {
  const existing = q1("SELECT id, feePercent, status FROM PaymentMethod WHERE gateway = 'epay' ORDER BY sortOrder ASC LIMIT 1");
  if (existing) {
    if (existing.status !== 'active') {
      db.prepare("UPDATE PaymentMethod SET status = 'active', updatedAt = CURRENT_TIMESTAMP WHERE id = ?").run(existing.id);
    }
    return { id: existing.id, seeded: false, prevStatus: existing.status, prevFee: existing.feePercent };
  }
  const result = db.prepare(
    `INSERT INTO PaymentMethod (name, gateway, config, status, sortOrder, feePercent, feeFixed, updatedAt)
     VALUES ('e2e-epay', 'epay', '{}', 'active', 0, 3, 0, CURRENT_TIMESTAMP)`,
  ).run();
  return { id: Number(result.lastInsertRowid), seeded: true };
}
let payMethod = null;

async function main() {
  const releaseUpstreamBlock = acquireUpstreamBlock('subscription-ui-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  cleanup();
  const userId = seedUser();
  payMethod = ensurePayMethod();
  setSetting('recharge_usd2cny', '7.2');
  setSetting('recharge_pay_types', JSON.stringify(['alipay', 'wxpay']));
  setSetting('payment_types_config', JSON.stringify({ enableRmb: true, enableCrypto: true }));
  setSetting('recharge_crypto_chains', JSON.stringify([
    { chain: 'TRC20', tokens: [{ token: 'USDT', address: 'TQzSubscriptionUiTrc20Address' }] },
    { chain: 'ERC20', tokens: [{ token: 'USDT', address: '0xSubscriptionUiErc20Address' }] },
  ]));
  console.log('seeded user', userId, 'payMethod', payMethod.id, payMethod.seeded ? '(created)' : '(existing)');

  const fs = await import('node:fs');
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  activeBrowser = browser;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    deviceScaleFactor: 1,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await context.addInitScript(COLOR_PROBE_INIT);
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

  async function login(username, password) {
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

  async function gotoPlans() {
    await page.goto(BASE + '/user/subscription/plans', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(900);
  }

  const dialog = () => page.locator('#user-dialog-root [role=dialog]').first();
  const dialogTitle = () => page.locator('#user-dialog-root [data-slot="dialog-title"]').first();
  const card = () => page.locator(`#plan-card-${PLAN_ID}`);

  async function setLocale(locale) {
    await page.evaluate((next) => {
      try { localStorage.setItem('site_locale', next); } catch { /* ignore */ }
    }, locale);
  }
  async function setTheme(theme) {
    await page.evaluate((next) => {
      const root = document.documentElement;
      root.classList.remove('light', 'dark');
      root.classList.add(next);
      root.style.colorScheme = next;
      try { localStorage.setItem('theme', next); } catch { /* ignore */ }
    }, theme);
    await page.waitForTimeout(350);
  }
  async function choosePlanAndOpen() {
    await card().hover();
    await page.waitForTimeout(250);
    await page.locator(`#btn-subscribe-${PLAN_ID}`).click();
    await dialog().waitFor({ timeout: 15000 });
    await dialogTitle().waitFor({ timeout: 10000 });
  }

  check('测试账号登录成功', (await login(USER, PASS)) === 200);
  await gotoPlans();
  await page.waitForSelector(`#plan-card-${PLAN_ID}`, { timeout: 30000 });

  /* --- 1. five locales on the first screen --- */
  for (const locale of Object.keys(subscriptionDictionary)) {
    await setLocale(locale);
    await gotoPlans();
    await page.waitForSelector(`#plan-card-${PLAN_ID}`, { timeout: 30000 });
    const copy = subscriptionDictionary[locale];
    const text = await page.locator('.user-main').innerText();
    check(`${locale} 标题本地化`, text.includes(copy.sub_title), text.slice(0, 120));
    check(`${locale} 副标题本地化`, text.includes(copy.sub_desc));
    check(`${locale} 余额卡片本地化`, text.includes(copy.sub_balance));
    check(`${locale} 充值按钮本地化`, text.includes(copy.sub_recharge));
    check(`${locale} 推荐徽章本地化`, text.includes(copy.sub_recommended));
    check(`${locale} 五个功能点本地化`,
      [copy.sub_feature_ad_free, copy.sub_feature_quality, copy.sub_feature_sync,
        copy.sub_feature_devices, copy.sub_feature_community].every((line) => text.includes(line)));
    if (locale === 'zh') {
      await page.screenshot({ path: SHOTS + '/01-zh-first-screen.png', fullPage: true });
    }
  }
  await setLocale('zh');

  /* --- 2. checkout: configure step and a real, non-committing preview --- */
  await gotoPlans();
  await page.waitForSelector(`#plan-card-${PLAN_ID}`, { timeout: 30000 });
  await card().hover();
  await page.waitForTimeout(300);
  check('套餐卡悬停后仍可见', await card().isVisible());
  await choosePlanAndOpen();
  const checkoutHeading = (await dialogTitle().innerText()).trim();
  check('结算弹窗标题为套餐订阅标题',
    checkoutHeading.startsWith(subscriptionDictionary.zh.sub_dialog_subscribe) && checkoutHeading.includes('China'),
    checkoutHeading);
  const configureText = await dialog().innerText();
  check('结算配置态显示订阅时长', configureText.includes(subscriptionDictionary.zh.sub_duration));
  check('结算配置态显示当前余额', configureText.includes(subscriptionDictionary.zh.sub_current_balance));
  check('结算配置态显示优惠码输入', configureText.includes(subscriptionDictionary.zh.sub_coupon_optional));
  await page.screenshot({ path: SHOTS + '/02-checkout-configure.png', fullPage: true });

  const purchaseRequests = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/shop/purchase')) {
      purchaseRequests.push({ url: r.url(), body: r.postData() });
    }
  });
  const beforeBalance = q1('SELECT balance FROM User WHERE id = ?', userId).balance;
  await page.locator(`#user-dialog-root [role=dialog] button`).filter({ hasText: subscriptionDictionary.zh.sub_preview_checkout }).first().click();
  // The first POST can cold-compile the shop route in Next dev. A fixed 1.2s
  // sleep occasionally sampled the loading skeleton and falsely reported that
  // the settlement labels/recharge CTA were missing. Wait for a terminal
  // preview state instead of tying the assertion to compilation latency.
  await page.waitForFunction(
    (labels) => {
      const text = document.querySelector('#user-dialog-root [role="dialog"]')?.textContent || '';
      return labels.some((label) => text.includes(label));
    },
    [subscriptionDictionary.zh.sub_due_now, subscriptionDictionary.zh.sub_go_recharge, subscriptionDictionary.zh.sub_preview_failed],
    { timeout: 30000 },
  );
  const previewText = await dialog().innerText();
  check('预览态出现操作类型', previewText.includes(subscriptionDictionary.zh.sub_switch_type)
    || previewText.includes(subscriptionDictionary.zh.sub_operation_type));
  check('预览态出现本次需支付', previewText.includes(subscriptionDictionary.zh.sub_due_now));
  check('预览请求显式 commit:false',
    purchaseRequests.length > 0 && /"commit":false/.test(purchaseRequests.at(-1).body || ''),
    JSON.stringify(purchaseRequests.slice(-2)));
  const afterBalance = q1('SELECT balance FROM User WHERE id = ?', userId).balance;
  check('预览结算未改动余额', afterBalance === beforeBalance, `${beforeBalance} -> ${afterBalance}`);
  check('余额为 0 时预览给出前往充值',
    (await page.locator('#user-dialog-root [role=dialog] button').filter({ hasText: subscriptionDictionary.zh.sub_go_recharge }).count()) > 0,
    previewText.slice(0, 200));
  await page.screenshot({ path: SHOTS + '/03-checkout-preview.png', fullPage: true });

  /* --- 3. recharge dialog: both channels and the second step --- */
  await page.locator('#user-dialog-root [role=dialog] button').filter({ hasText: subscriptionDictionary.zh.sub_back_edit }).first().click();
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.locator('#btn-recharge').click();
  await dialog().waitFor({ timeout: 15000 });
  await dialogTitle().waitFor({ timeout: 10000 });
  const rechargeText = await dialog().innerText();
  check('充值弹窗标题正确', (await dialogTitle().innerText()).trim() === subscriptionDictionary.zh.sub_recharge_title);
  check('充值弹窗说明正确', rechargeText.includes(subscriptionDictionary.zh.sub_recharge_desc));
  check('金额预设四档齐全', ['¥10', '¥30', '¥50', '¥70'].every((v) => rechargeText.includes(v)));
  check('法币支付卡可点', (await dialog().locator('button').filter({ hasText: subscriptionDictionary.zh.sub_fiat_pay }).count()) > 0);
  check('数字货币卡可点', (await dialog().locator('button').filter({ hasText: subscriptionDictionary.zh.sub_crypto_pay }).count()) > 0);
  check('法币第一步显示网络选择', rechargeText.includes(subscriptionDictionary.zh.sub_select_network));
  const feeLine = rechargeText.split('\n').find((line) => line.includes('手续费')) || '';
  check('法币第一步显示人民币手续费说明',
    feeLine.includes('手续费') && feeLine.includes('0%') && feeLine.includes('¥10.00'),
    feeLine || rechargeText.slice(0, 240));
  await page.screenshot({ path: SHOTS + '/04-recharge-fiat.png', fullPage: true });

  await dialog().locator('button').filter({ hasText: subscriptionDictionary.zh.sub_crypto_pay }).first().click();
  await page.waitForTimeout(500);
  const cryptoText = await dialog().innerText();
  check('数字货币第一步显示选链', cryptoText.includes(subscriptionDictionary.zh.sub_select_chain));
  check('数字货币第一步显示选币', cryptoText.includes(subscriptionDictionary.zh.sub_select_token));
  check('数字货币链上出现 TRC20 与 ERC20', cryptoText.includes('TRC20') && cryptoText.includes('ERC20'));
  check('数字货币币种出现 USDT', cryptoText.includes('USDT'));
  await dialog().locator('button').filter({ hasText: 'ERC20' }).first().click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: SHOTS + '/05-recharge-crypto.png', fullPage: true });

  const cryptoOrderCount = () => Number(q1(
    'SELECT COUNT(*) AS n FROM "Order" WHERE userId = ? AND type = ?', userId, 'recharge',
  ).n);
  check('充值前没有遗留订单', cryptoOrderCount() === 0);
  await dialog().locator('button').filter({ hasText: subscriptionDictionary.zh.sub_confirm_recharge }).first().click();
  await page.locator('#user-dialog-root [role=dialog]').filter({ hasText: subscriptionDictionary.zh.sub_pay_before_countdown })
    .first().waitFor({ timeout: 20000 });
  const step2Text = await dialog().innerText();
  check('数字货币第二步显示倒计时文案', step2Text.includes(subscriptionDictionary.zh.sub_pay_before_countdown));
  check('数字货币第二步显示充值地址', step2Text.includes(subscriptionDictionary.zh.sub_recharge_address));
  check('数字货币第二步显示已复制的提示位', step2Text.includes(subscriptionDictionary.zh.sub_click_to_copy));
  check('数字货币下单落库',
    cryptoOrderCount() === 1,
    JSON.stringify(q1('SELECT id, status, amount, type FROM "Order" WHERE userId = ?', userId)));
  await page.screenshot({ path: SHOTS + '/06-recharge-crypto-step2.png', fullPage: true });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  /* --- 4. fiat second step via a mocked gateway response --- */
  await page.route('**/api/recharge', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          order_id: 999999,
          pay_url: 'https://pay.example.test/checkout/e2e',
          qr_code: null,
          amount_cny: 74.16,
        },
      }),
    });
  });
  await page.locator('#btn-recharge').click();
  await dialog().waitFor({ timeout: 15000 });
  await dialog().locator('button').filter({ hasText: subscriptionDictionary.zh.sub_fiat_pay }).first().click();
  await page.waitForTimeout(300);
  await dialog().locator('button').filter({ hasText: subscriptionDictionary.zh.sub_confirm_recharge }).first().click();
  await dialog().locator('button, a').filter({ hasText: subscriptionDictionary.zh.sub_go_pay }).first().waitFor({ timeout: 20000 });
  const fiatStep2 = await dialog().innerText();
  check('法币第二步显示新窗口付款说明', fiatStep2.includes(subscriptionDictionary.zh.sub_complete_in_new_window));
  check('法币第二步显示十分钟时限', fiatStep2.includes(subscriptionDictionary.zh.sub_pay_within_10min));
  check('法币第二步提供前往支付', fiatStep2.includes(subscriptionDictionary.zh.sub_go_pay));
  await page.screenshot({ path: SHOTS + '/07-recharge-fiat-step2.png', fullPage: true });
  await page.unroute('**/api/recharge');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  /* --- 5. payment-config gate: disabled channels disappear --- */
  setSetting('payment_types_config', JSON.stringify({ enableRmb: false, enableCrypto: false }));
  await gotoPlans();
  await page.waitForSelector('#btn-recharge', { timeout: 30000 });
  await page.locator('#btn-recharge').click();
  await dialog().waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  const gated = await dialog().innerText();
  check('关闭法币后不再显示网络选择', !gated.includes(subscriptionDictionary.zh.sub_select_network));
  await dialog().locator('button').filter({ hasText: subscriptionDictionary.zh.sub_crypto_pay }).first().click();
  await page.waitForTimeout(400);
  check('关闭数字货币后提示通道未开通',
    (await dialog().innerText()).includes(subscriptionDictionary.zh.sub_crypto_unavailable));
  setSetting('payment_types_config', JSON.stringify({ enableRmb: true, enableCrypto: true }));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  /* --- 6. light/dark parity on the checkout and recharge dialogs --- */
  const dialogLum = {};
  for (const theme of ['light', 'dark']) {
    await setTheme(theme);
    await gotoPlans();
    await page.waitForSelector(`#plan-card-${PLAN_ID}`, { timeout: 30000 });
    await choosePlanAndOpen();
    const panel = await page.evaluate(() => {
      const node = document.querySelector('#user-dialog-root [role=dialog]');
      if (!node) return null;
      const bg = window.__px.rgba(getComputedStyle(node).backgroundColor);
      return bg ? (0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2]) / 255 : null;
    });
    dialogLum[theme] = panel;
    const runs = await page.locator('#user-dialog-root [role=dialog]').evaluate(collectRuns);
    const bad = runs
      .filter((run) => run.crgba && run.bgrgba)
      .map((run) => ({
        text: run.text.slice(0, 18),
        ratio: contrastRatio(composite(run.crgba, run.bgrgba), run.bgrgba),
      }))
      .filter((item) => item.ratio < 2.0)
      .sort((a, b) => a.ratio - b.ratio);
    check(`${theme} 结算弹窗文字可读`, bad.length === 0, bad.slice(0, 3).map((i) => `${i.text}(${i.ratio.toFixed(2)})`).join(' | '));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    await page.locator('#btn-recharge').click();
    await dialog().waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    const rechargeRuns = await page.locator('#user-dialog-root [role=dialog]').evaluate(collectRuns);
    const rechargeBad = rechargeRuns
      .filter((run) => run.crgba && run.bgrgba)
      .map((run) => ({
        text: run.text.slice(0, 18),
        ratio: contrastRatio(composite(run.crgba, run.bgrgba), run.bgrgba),
      }))
      .filter((item) => item.ratio < 2.0)
      .sort((a, b) => a.ratio - b.ratio);
    check(`${theme} 充值弹窗文字可读`, rechargeBad.length === 0,
      rechargeBad.slice(0, 3).map((i) => `${i.text}(${i.ratio.toFixed(2)})`).join(' | '));
    await page.screenshot({ path: SHOTS + `/08-recharge-${theme}.png`, fullPage: true });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
  check('明暗模式下弹窗底色随主题翻转',
    dialogLum.dark != null && dialogLum.light != null && dialogLum.light - dialogLum.dark > 0.2,
    JSON.stringify(dialogLum));

  /* --- 7. three viewports stay inside the shell --- */
  await page.evaluate(() => {
    const root = document.documentElement;
    root.classList.remove('light');
    root.classList.add('dark');
    root.style.colorScheme = 'dark';
  });
  for (const [width, height, label] of [[390, 844, 'mobile'], [834, 1112, 'tablet'], [1440, 950, 'desktop']]) {
    await page.setViewportSize({ width, height });
    await gotoPlans();
    await page.waitForSelector(`#plan-card-${PLAN_ID}`, { timeout: 30000 });
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      shell: (document.querySelector('.user-shell')?.scrollWidth || 0) - window.innerWidth,
    }));
    check(`${label} 视口无横向溢出`, overflow.doc <= 1 && overflow.shell <= 1, JSON.stringify(overflow));
    check(`${label} 视口套餐卡可见`, await card().isVisible());
    await page.screenshot({ path: SHOTS + `/09-${label}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 950 });

  /* --- 8. nothing escaped and no unexpected client noise --- */
  check('整个流程未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits.slice(0, 4)));
  const noise = consoleErrors.filter(
    (e) => !/favicon|Download the React DevTools|404|Failed to load resource/i.test(e),
  );
  check('无控制台报错', noise.length === 0, noise.slice(0, 4).join(' | '));

  await browser.close();
  activeBrowser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });

  /* --- 9. every row this run touched is gone --- */
  const settingSnapshot = new Map(savedSettings);
  cleanup();
  check('测试账号已清理', q1('SELECT id FROM User WHERE username = ?', USER) == null);
  check('测试订单已清理', Number(q1('SELECT COUNT(*) AS n FROM "Order" WHERE userId = ?', userId).n) === 0);
  for (const key of SETTING_KEYS) {
    const prev = settingSnapshot.get(key);
    const now = q1('SELECT value FROM SystemSetting WHERE key = ?', key);
    check(`设置 ${key} 已恢复`, (prev === undefined && now == null) || (now != null && now.value === prev),
      `prev=${prev} now=${now?.value}`);
  }
  check('支付方式状态已恢复',
    q1('SELECT status FROM PaymentMethod WHERE id = ?', payMethod.id)?.status === payMethod.prevStatus,
    `want=${payMethod.prevStatus} got=${q1('SELECT status FROM PaymentMethod WHERE id = ?', payMethod.id)?.status}`);
  if (payMethod?.seeded) {
    check('临时支付方式已清理', q1('SELECT id FROM PaymentMethod WHERE id = ?', payMethod.id) == null);
  }

  console.log(`\n${checks - failures}/${checks} passed  shots: ${SHOTS}`);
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
  .catch((error) => { console.error('crashed:', error); finish(1); });
