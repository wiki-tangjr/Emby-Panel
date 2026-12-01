/**
 * Browser check for the member-centre 订阅记录 page.
 *
 * The endpoint used to filter on `plan_purchase` only, so every `plan_switch`
 * row was invisible even though the page rendered one. The page also read just
 * `details.planName`, which meant renewals, plan changes and switches were all
 * printed as if they were new purchases with no before/after plan, no credit
 * and no balance refund.
 *
 * This script seeds throwaway orders of each real shape, then proves end to
 * end that:
 *
 *   1. `GET /api/shop/orders` returns purchase and switch rows, newest first,
 *      and never leaks unrelated wallet movements such as recharges;
 *   2. the rendered page names each action, plan pair, credit and refund;
 *   3. all five locales still render the record labels;
 *   4. light and dark themes keep every visible text run above the readable
 *      floor and genuinely flip the page background;
 *   5. mobile, tablet and desktop widths have no horizontal overflow;
 *   6. a 500 from the endpoint shows the honest failure state instead of the
 *      empty state, then recovers after retry.
 *
 * One headless Chromium, strictly serial, throwaway rows only. The upstream
 * block is acquired before any request because the user shell mounts probes
 * that can reach the Node-side upstream client.
 *
 * Requires a dev server on 127.0.0.1:5001.
 * Run: nice -n 15 node scripts/subscription-records-ui-check.mjs
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium, resolveChromiumExecutable, workspaceRoot } from './lib/browser-runtime.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio } from './lib/color.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = workspaceRoot(import.meta.url);
const EXE = resolveChromiumExecutable();
const SHOTS = process.env.SHOTS_DIR || '/tmp/subscription-records-shots';
const RECORDS_URL = `${BASE}/user/subscription/records`;

const USERNAME = 'zz-sub-records';
const PASSWORD = 'SubRecords2026!';
const PLAN_OLD = '基础套餐ZZSUB';
const PLAN_NEW = '高级套餐ZZSUB';
const TEXT_FLOOR = 2.0;

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
let activeBrowser = null;
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function cleanup() {
  const row = db.prepare('select id from User where username = ?').get(USERNAME);
  if (row) {
    for (const table of ['Session', 'SecurityFlow', 'NotifyLog', 'WithdrawRequest']) {
      try { db.prepare(`delete from ${table} where userId = ?`).run(row.id); } catch { /* table may not apply */ }
    }
    db.prepare('delete from "Order" where userId = ?').run(row.id);
    db.prepare('delete from User where id = ?').run(row.id);
  }
  db.prepare('delete from AuthThrottle where id like ?').run('login:zz-sub-records%');
  db.prepare('delete from AuthThrottle where id like ?').run('login-ip:%zz-sub-records%');
}

function seed() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `insert into User (username, email, password, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
  ).run(USERNAME, `${USERNAME}@t.local`, bcrypt.hashSync(PASSWORD, 8), now, now);
  const userId = Number(db.prepare('select id from User where username = ?').get(USERNAME).id);

  const insertOrder = (type, status, amount, createdAt, details) => db.prepare(
    'insert into "Order" (userId, amount, type, status, createdAt, details) values (?, ?, ?, ?, ?, ?)',
  ).run(userId, amount, type, status, createdAt, JSON.stringify(details));

  // Newest first is the contract, so each stamp is deliberately distinct.
  insertOrder('plan_purchase', 'completed', 9.9, now - 5 * 86400000, {
    action: 'auto_renew', planName: PLAN_NEW, months: 6, days: 180, traffic: 500,
  });
  insertOrder('plan_switch', 'completed', 3.5, now - 4 * 86400000, {
    fromPlanName: PLAN_OLD, toPlanName: PLAN_NEW, switchType: 'upgrade',
    credit: 12.5, refundToBalance: 0, months: 3, days: 90,
  });
  insertOrder('plan_switch', 'success', 2.25, now - 3 * 86400000, {
    fromPlanName: PLAN_NEW, toPlanName: PLAN_OLD, switchType: 'downgrade',
    credit: 0, refundToBalance: 8.75, months: 2, days: 60,
  });
  insertOrder('plan_switch', 'pending', 1.5, now - 2 * 86400000, {
    fromPlanName: PLAN_OLD, toPlanName: PLAN_NEW, switchType: 'lateral',
    credit: 4.25, refundToBalance: 1.25, months: 1, days: 30,
  });
  insertOrder('plan_purchase', 'paid', 4.0, now - 86400000, {
    action: 'renew', planName: PLAN_OLD, months: 1, days: 30, traffic: 200,
  });
  insertOrder('plan_purchase', 'failed', 1.2, now, {
    action: 'new', planName: PLAN_OLD, months: 1, days: 30, traffic: 100,
  });
  // Must be excluded by the subscription-records endpoint.
  insertOrder('recharge', 'completed', 99, now + 60000, { gateway: 'epay', amountCny: 99 });
  return userId;
}

async function main() {
  const releaseUpstreamBlock = acquireUpstreamBlock('subscription-records-ui-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();
  fs.mkdirSync(SHOTS, { recursive: true });

  const userId = seed();
  console.log('seeded subscription records user', userId);

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  activeBrowser = browser;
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

  async function login() {
    const res = await page.request.post(`${BASE}/api/auth/login`, {
      data: { username: USERNAME, password: PASSWORD, rememberMe: true },
    });
    return res.status();
  }

  async function gotoRecords() {
    await page.goto(RECORDS_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(700);
  }

  async function setTheme(theme) {
    await page.evaluate((value) => {
      const root = document.documentElement;
      root.classList.remove('dark', 'light');
      root.classList.add(value);
      root.style.colorScheme = value;
      try { localStorage.setItem('theme', value); } catch { /* opaque origin */ }
    }, theme);
    await page.waitForTimeout(350);
  }

  /* --- endpoint contract --- */
  const anonymous = await page.request.get(`${BASE}/api/shop/orders`);
  check('未登录访问订阅记录接口返回 401', anonymous.status() === 401, `status=${anonymous.status()}`);

  check('订阅记录测试账号登录成功', (await login()) === 200);
  const apiRes = await page.request.get(`${BASE}/api/shop/orders`);
  check('订阅记录接口返回 200', apiRes.status() === 200, `status=${apiRes.status()}`);
  const orders = await apiRes.json();
  check('接口只返回购买与切换订单', Array.isArray(orders) && orders.every((o) => ['plan_purchase', 'plan_switch'].includes(o.type)),
    JSON.stringify((orders || []).map((o) => o.type)));
  check('接口不返回充值等无关流水', Array.isArray(orders) && !orders.some((o) => o.type === 'recharge'));
  check('接口按时间倒序返回 6 条记录', Array.isArray(orders) && orders.length === 6,
    `count=${Array.isArray(orders) ? orders.length : 'not-array'}`);
  check('接口时间倒序正确', Array.isArray(orders) && orders.every((o, i) => i === 0 || Date.parse(orders[i - 1].createdAt) >= Date.parse(o.createdAt)));
  check('接口保留切换记录的套餐明细', Array.isArray(orders) && orders.some((o) =>
    o.type === 'plan_switch' && JSON.parse(o.details || '{}').fromPlanName === PLAN_OLD));

  /* --- rendered records --- */
  await gotoRecords();
  await page.waitForSelector('h1', { timeout: 30000 });
  let body = await page.locator('body').innerText();
  check('订阅记录页标题渲染', body.includes('订阅记录'));
  check('新购记录渲染', body.includes('新购') && body.includes(PLAN_OLD));
  check('续费记录渲染', body.includes('续费'));
  check('自动续费记录渲染', body.includes('自动续费'));
  check('套餐切换记录渲染', body.includes('套餐切换'));
  check('升级、降级与同级切换标签渲染', body.includes('升级套餐') && body.includes('降级套餐') && body.includes('同级切换'));
  check('切换前后套餐均渲染', body.includes(PLAN_OLD) && body.includes(PLAN_NEW));
  check('折抵金额渲染', body.includes('折抵金额') && body.includes('¥12.50'));
  check('退回余额渲染', body.includes('退回余额') && body.includes('¥8.75') && body.includes('¥1.25'));
  check('月份与天数渲染', body.includes('6') && body.includes('个月') && body.includes('180') && body.includes('天'));
  check('流量渲染', body.includes('500 GB') && body.includes('200 GB'));
  check('状态标签渲染', body.includes('已完成') && body.includes('已支付') && body.includes('待支付') && body.includes('失败'));
  check('金额使用钱包符号', body.includes('¥9.90') && body.includes('¥3.50') && body.includes('¥1.20'));
  check('订阅记录卡片数量为 6', (await page.locator('div.rounded-2xl.border').filter({ hasText: '#' }).count()) === 6,
    `count=${await page.locator('div.rounded-2xl.border').filter({ hasText: '#' }).count()}`);
  await page.screenshot({ path: `${SHOTS}/01-records-dark.png`, fullPage: true });

  /* --- five locales --- */
  const localeCopy = [
    ['zh', '订阅记录', '新购', '套餐切换'],
    ['zh-TW', '訂閱記錄', '新購', '套餐切換'],
    ['en', 'Subscription Records', 'New purchase', 'Plan change'],
    ['ko', '구독 기록', '신규 구매', '요금제 변경'],
    ['ja', '購読履歴', '新規購入', 'プラン変更'],
  ];
  for (const [locale, title, action, switchLabel] of localeCopy) {
    await page.evaluate((value) => localStorage.setItem('site_locale', value), locale);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(500);
    const text = await page.locator('body').innerText();
    check(`${locale} 语言切换后标题正确`, text.includes(title), title);
    check(`${locale} 语言切换后记录标签正确`, text.includes(action) && text.includes(switchLabel));
  }
  await page.evaluate(() => localStorage.setItem('site_locale', 'zh'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForSelector('h1', { timeout: 30000 });

  /* --- theme parity --- */
  const runs = {};
  const panelLum = {};
  for (const theme of ['dark', 'light']) {
    await setTheme(theme);
    runs[theme] = await page.evaluate(collectRuns);
    panelLum[theme] = await page.evaluate(() => {
      const el = document.querySelector('.user-content > div > div.rounded-\\[30px\\]') || document.querySelector('.user-content');
      if (!el) return -1;
      let node = el;
      const layers = [];
      while (node && node !== document.documentElement) {
        const bg = window.__px.rgba(getComputedStyle(node).backgroundColor);
        if (bg && bg[3] > 0.01) layers.push(bg);
        if (bg && bg[3] > 0.98) break;
        node = node.parentElement;
      }
      let acc = window.__px.rgba(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        const fg = layers[i];
        acc = [0, 1, 2].map((j) => fg[j] * fg[3] + acc[j] * (1 - fg[3])).concat(1);
      }
      return (acc[0] + acc[1] + acc[2]) / (3 * 255);
    });
    const bad = runs[theme]
      .filter((run) => run.crgba && run.bgrgba)
      .map((run) => ({
        text: run.text.slice(0, 24),
        ratio: contrastRatio(composite(run.crgba, run.bgrgba), run.bgrgba),
      }))
      .filter((item) => item.ratio < TEXT_FLOOR)
      .sort((a, b) => a.ratio - b.ratio);
    check(`${theme} 主题文字对比度可读`, bad.length === 0,
      bad.slice(0, 3).map((item) => `${item.text}(${item.ratio.toFixed(2)})`).join(' | '));
    await page.screenshot({ path: `${SHOTS}/02-${theme}.png`, fullPage: true });
  }
  check('页面底色随明暗主题翻转', panelLum.dark > 0 && panelLum.light - panelLum.dark > 0.2,
    JSON.stringify(panelLum));
  const darkByText = new Map(runs.dark.map((run) => [run.text, run]));
  const stuck = runs.light.filter((lightRun) => {
    const darkRun = darkByText.get(lightRun.text);
    return darkRun && darkRun.color === lightRun.color && darkRun.bg !== lightRun.bg;
  }).map((run) => run.text);
  check('黑白模式下无文字颜色未跟随问题', stuck.length === 0, stuck.slice(0, 6).join(' | '));

  /* --- responsive --- */
  for (const [width, height, label] of [[390, 844, 'mobile'], [834, 1112, 'tablet'], [1440, 950, 'desktop']]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(500);
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      shell: (document.querySelector('.user-shell')?.scrollWidth || 0) - window.innerWidth,
      main: (document.querySelector('.user-main')?.scrollWidth || 0) - window.innerWidth,
    }));
    check(`${label} 视口无横向溢出`, overflow.doc <= 1 && overflow.shell <= 1 && overflow.main <= 1,
      JSON.stringify(overflow));
    await page.screenshot({ path: `${SHOTS}/03-${label}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 950 });

  /* --- honest failure state and retry --- */
  await page.route('**/api/shop/orders**', (route) => route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'boom' }),
  }));
  await gotoRecords();
  body = await page.locator('body').innerText();
  check('接口 500 时显示失败态而非空态', body.includes('加载失败') && !body.includes('暂无订阅记录'),
    body.slice(0, 200));
  check('接口 500 时页面结构未崩溃', await page.locator('h1').first().isVisible());
  await page.unroute('**/api/shop/orders**');
  await page.locator('button:has-text("刷新"), button:has-text("重新加载")').first().click().catch(() => undefined);
  await page.waitForTimeout(1200);
  body = await page.locator('body').innerText();
  check('恢复接口后重试可重新加载记录', body.includes(PLAN_NEW) && !body.includes('加载失败'));

  /* --- isolation and cleanup --- */
  check('整个流程未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits.slice(0, 4)));
  const noise = consoleErrors.filter((line) => !/favicon|Download the React DevTools|500|Failed to load records|AxiosError/.test(line));
  check('无意外控制台报错', noise.length === 0, noise.slice(0, 3).join(' | '));

  await browser.close();
  activeBrowser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
  console.log(`\n${checks - failures}/${checks} passed  shots: ${SHOTS}`);
  return failures === 0 ? 0 : 1;
}

async function finish(code) {
  try { if (activeBrowser) await activeBrowser.close(); } catch { /* already closed */ }
  cleanup();
  process.exit(code);
}

main()
  .then((code) => finish(code))
  .catch((error) => { console.error('crashed:', error); finish(1); });
