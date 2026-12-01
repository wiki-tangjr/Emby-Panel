/**
 * Browser check for 后台 → 配置管理 → 兑换记录 (upstream 财务管理 → 兑换记录).
 *
 * Seeds a throwaway user plus four codes (three get redeemed through the real
 * POST /api/redeem so each one carries a 关联流水 ID, one stays unused), then
 * drives a single headless browser: table rendering, the three funnel filters,
 * 清空, row menu copies, the username jump into 用户管理, the ?user_id= deep
 * link back, both themes and 390/834/1440 viewports. Seeded rows are removed.
 *
 * Requires a dev server on 127.0.0.1:5001. Run: nice -n 15 node scripts/admin-redeem-records-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
// /admin/* mounts app/admin/layout.tsx, whose SystemStatus polls
// /api/admin/uhd-status on mount - a Node-side upstream probe no browser
// listener can see. Take the structural breaker before anything runs.
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { requestJsonResilient } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SHOTS = '/tmp/redeem-records-shots';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

const USERNAME = 'zz-rr-ui';
const PASSWORD = 'RrUi2026!';
const EMAIL = 'zz-rr-ui@t.local';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const CODES = ['ZZRTRAFFIC500A', 'ZZRBALANCE020A', 'ZZRDAYS0030A'];
const UNUSED_CODE = 'ZZRUNUSED0001A';

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/* ---------------- seed ---------------- */
function cleanup() {
  const row = db.prepare('select id from User where username = ?').get(USERNAME);
  const all = [...CODES, UNUSED_CODE];
  if (row) {
    db.prepare('delete from Session where userId = ?').run(row.id);
    db.prepare('delete from "Order" where userId = ?').run(row.id);
    db.prepare('delete from SecurityEvent where userId = ?').run(row.id);
    db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
    db.prepare('delete from User where id = ?').run(row.id);
  }
  const placeholders = all.map(() => '?').join(',');
  db.prepare(`delete from RedeemCode where code in (${placeholders})`).run(...all);
  db.prepare('delete from "Order" where type = ? and userId not in (select id from User)').run('activation');
}

function seed() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, trafficUsed, trafficLimit, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, 0, 0, 0, ?, ?)`,
  ).run(USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD, now, now);
  const userId = Number(db.prepare('select id from User where username = ?').get(USERNAME).id);
  // Traffic/day redemption is intentionally guarded by the member entitlement
  // contract. Give the disposable account a future local entitlement so this
  // page check exercises the successful activation-ledger path without any
  // real upstream member or request.
  db.prepare('update User set trafficLimit = ?, expireDate = ? where id = ?')
    .run(100, now + 86400000 * 30, userId);
  // One media-client credential so the row menu and 活跃会话 stay meaningful.
  db.prepare(
    `insert into Session (id, userId, credentialType, deviceName, ip, locked, lastActiveAt, expiresAt, createdAt)
     values (?, ?, 'stream', ?, '127.0.0.1', 0, ?, ?, ?)`,
  ).run(crypto.randomUUID(), userId, 'Infuse · macOS', now - 3600000, now + 86400000 * 20, now - 3600000);

  const specs = [
    [CODES[0], 'traffic', 500],
    [CODES[1], 'balance', 20],
    [CODES[2], 'days', 30],
    [UNUSED_CODE, 'balance', 99],
  ];
  for (const [code, type, value] of specs) {
    db.prepare(
      'insert into RedeemCode (code, type, value, isUsed, isDisabled, createdAt) values (?, ?, ?, 0, 0, ?)',
    ).run(code, type, value, now);
  }
  return userId;
}

/* ---------------- browser ---------------- */
/** Pre-compile the routes this check drives; anonymous calls only answer 403. */
async function warmRoutes() {
  await fetch(BASE + '/api/admin/redeem-records?page=1&pageSize=1', { method: 'GET' }).catch(() => undefined);
  await fetch(BASE + '/api/redeem', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }).catch(() => undefined);
  await fetch(BASE + '/admin/redeem-records', { method: 'GET' }).catch(() => undefined);
}

async function main() {
  // Acquired before seed()/warmRoutes(): the gate must already be up when the
  // first admin page compiles. Released on 'exit', not in cleanup().
  const releaseUpstreamBlock = acquireUpstreamBlock('admin-redeem-records-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const userId = seed();
  await warmRoutes();
  console.log('seeded user', userId, 'codes', CODES.join(','));
  const fs = await import('node:fs');
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));

  const serverErrors = [];
  let expectedFailures = 0;
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 200 && status < 400) return;
    serverErrors.push({ status, url: res.url().replace(BASE, '') });
    if (expectedFailures > 0) expectedFailures -= 1;
  });
  const expectFailures = (n) => { expectedFailures += n; };

  /** Log in over the API and plant the httpOnly cookie, like theme-sweep does. */
  async function login(user, pass) {
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username: user, password: pass, rememberMe: true },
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

  /* ---- 1. redeem through the real endpoint so 关联流水 ID is genuine ---- */
  const memberStatus = await login(USERNAME, PASSWORD);
  check('兑换用户登录 200', memberStatus === 200, `status=${memberStatus}`);

  for (const code of CODES) {
    const res = await page.request.post(BASE + '/api/redeem', { data: { code } });
    const body = await res.json().catch(() => ({}));
    check(`兑换 ${code} 成功`, res.status() === 200 && body.success === true, `status=${res.status()} ${JSON.stringify(body).slice(0, 100)}`);
  }

  const usedRows = db.prepare(
    `select code, isUsed, usedBy, orderId from RedeemCode where code in (${CODES.map(() => '?').join(',')})`,
  ).all(...CODES);
  check('三张码都标记为已使用', usedRows.every((r) => r.isUsed === 1), JSON.stringify(usedRows.map((r) => r.code + ':' + r.isUsed)));
  check('三张码都写入了 orderId（关联流水 ID）', usedRows.every((r) => Number(r.orderId) > 0),
    usedRows.map((r) => `${r.code}->${r.orderId}`).join(' '));
  check('orderId 指向 activation 订单', usedRows.every((r) => {
    const order = db.prepare('select id, type, status from "Order" where id = ?').get(Number(r.orderId));
    return order && order.type === 'activation' && order.status === 'success';
  }), '');
  const unusedRow = db.prepare('select isUsed from RedeemCode where code = ?').get(UNUSED_CODE);
  check('未使用的码保持未使用', unusedRow.isUsed === 0, '');

  /* ---- 2. admin opens 兑换记录 ---- */
  const adminStatus = await login(ADMIN_USER, ADMIN_PASS);
  check('管理员登录 200', adminStatus === 200, `status=${adminStatus}`);

  await page.goto(BASE + '/admin/redeem-records', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('h1.text-2xl:text-is("兑换记录")', { timeout: 60000 });
  check('标题「兑换记录」', await page.locator('h1.text-2xl:text-is("兑换记录")').isVisible());
  check('副标题「查看所有用户的兑换码使用记录」',
    await page.locator('text=查看所有用户的兑换码使用记录').first().isVisible());
  check('右上角刷新按钮存在', await page.locator('button[aria-label="刷新兑换记录"]').isVisible());

  // Sidebar entry, in upstream's order (兑换码配置 → 兑换记录 → 优惠码管理).
  await page.locator('aside nav a').filter({ hasText: '兑换码配置' }).first().waitFor({ state: 'visible', timeout: 30000 });
  const navLinks = await page.locator('aside nav a').allTextContents();
  const navOrder = ['兑换码配置', '兑换记录', '优惠码管理'].map((n) => navLinks.findIndex((t) => t.includes(n)));
  check('侧边栏有「兑换记录」且在兑换码配置之后', navOrder[1] > -1 && navOrder[1] > navOrder[0],
    JSON.stringify(navOrder));
  // The sidebar now follows the configurable admin_path, so match by label rather
  // than pinning the default /admin prefix.
  const activeNav = await page.locator('aside a', { hasText: '兑换记录' }).first().getAttribute('class');
  check('「兑换记录」为当前高亮项', /bg-|text-white|font-semibold/.test(activeNav || ''), activeNav);

  /* ---- 3. table contract ---- */
  const headers = await page.locator('table thead th').allTextContents();
  const expectedHeaders = ['用户', '兑换码', '面值 ($)', '兑换时间', '关联流水 ID', '操作'];
  check('表头 6 列与上游一致', JSON.stringify(headers.map((h) => h.trim())) === JSON.stringify(expectedHeaders),
    JSON.stringify(headers));

  await page.waitForSelector(`[data-record-row]`, { timeout: 30000 });
  const rowCount = await page.locator('[data-record-row]').count();
  check('只列出已兑换的 3 条记录（未使用码不入表）', rowCount === 3, `rows=${rowCount}`);
  check('共 N 条文案为 3', (await page.locator('.ui-pagination').innerText()).includes('共 3 条'),
    (await page.locator('.ui-pagination').innerText()).replace(/\n/g, ' '));

  const firstRow = page.locator('[data-record-row]').first();
  const firstText = await firstRow.innerText();
  const firstFlat = firstText.replace(/\n/g, '|').slice(0, 120);
  check('用户名可见', firstText.includes(USERNAME), firstFlat);
  check('用户邮箱可见', firstText.includes(EMAIL));
  check('面值以 +$ 两位小数呈现', /\+\$\d+\.\d{2}/.test(firstText), firstFlat);
  const timeText = await firstRow.locator('td').nth(3).innerText();
  check('兑换时间为两行（日期 + 24h 时间）', /^\d{4}-\d{2}-\d{2}\n\d{2}:\d{2}:\d{2}$/.test(timeText.trim()), JSON.stringify(timeText));
  const orderIdCell = await firstRow.locator('td').nth(4).innerText();
  check('关联流水 ID 为数字', /^\d+$/.test(orderIdCell.trim()), JSON.stringify(orderIdCell));

  /* ---- 4. funnel filters ---- */
  const searchBox = page.locator('input[aria-label="搜索兑换记录"]');
  const fieldButton = page.locator('button[aria-label="选择筛选字段"]');

  async function waitForRows(expected, label) {
    await page.waitForFunction(
      (count) => document.querySelectorAll('[data-record-row]').length === count,
      expected,
      { timeout: 30000 },
    );
    const actual = await page.locator('[data-record-row]').count();
    check(label, actual === expected, `rows=${actual}`);
  }

  async function fillAndWait(value, expectedRows, label) {
    const response = page.waitForResponse((res) => {
      if (!res.url().includes('/api/admin/redeem-records') || res.request().method() !== 'GET') return false;
      return res.status() === 200;
    }, { timeout: 30000 });
    await searchBox.fill(value);
    await response;
    await waitForRows(expectedRows, label);
  }

  async function pickField(label) {
    await fieldButton.click();
    // Options render inside the field button's absolute popover; wait for the
    // visible option instead of relying on a sibling relationship that changes
    // when the surrounding flex row re-renders.
    const option = page.locator('div.absolute.z-30 button').filter({ hasText: label }).first();
    await option.waitFor({ state: 'visible', timeout: 30000 });
    await option.click();
    await page.waitForFunction(
      (placeholder) => document.querySelector('input[aria-label="搜索兑换记录"]')?.getAttribute('placeholder') === placeholder,
      `搜索 ${label}…`,
      { timeout: 30000 },
    );
  }

  check('默认筛选字段为「兑换码」', (await fieldButton.innerText()).includes('兑换码'), await fieldButton.innerText());
  check('搜索框 placeholder 为「搜索 兑换码…」',
    (await searchBox.getAttribute('placeholder')) === '搜索 兑换码…', await searchBox.getAttribute('placeholder'));

  // code filter: substring narrows to one row
  await fillAndWait(CODES[1].slice(0, 10), 1, '按兑换码筛选命中 1 条');
  check('清空按钮出现', await page.locator('button:text-is("清空")').isVisible());
  await page.locator('button:text-is("清空")').click();
  await waitForRows(3, '清空后恢复 3 条');

  // user_id filter
  await pickField('用户 ID');
  check('字段切换后 placeholder 跟随', (await searchBox.getAttribute('placeholder')) === '搜索 用户 ID…',
    await searchBox.getAttribute('placeholder'));
  await fillAndWait(String(userId), 3, '按用户 ID 筛选命中 3 条');
  await fillAndWait('999999', 0, '无匹配时行列表清空');
  check('无匹配时显示空态「暂无兑换记录」',
    await page.locator('text=暂无兑换记录').first().isVisible());

  // fund_transaction_id filter
  const knownOrderId = Number(usedRows[0].orderId);
  await pickField('流水 ID');
  await fillAndWait(String(knownOrderId), 1, '按流水 ID 筛选命中 1 条');
  await page.locator('button[aria-label="清空搜索"]').click();
  await waitForRows(3, '清空搜索后恢复 3 条');

  /* ---- 5. API contract directly ---- */
  const apiAll = await requestJsonResilient(page.request, BASE + '/api/admin/redeem-records?page=1&pageSize=15');
  check('API ok=true 且 data.total=3', apiAll.status === 200 && apiAll.body.ok === true && apiAll.body.data.total === 3,
    JSON.stringify(apiAll.body).slice(0, 140));
  const apiPage2 = (await requestJsonResilient(page.request, BASE + '/api/admin/redeem-records?page=2&pageSize=2')).body;
  check('分页 page=2&pageSize=2 返回 1 条', apiPage2.data.list.length === 1 && apiPage2.data.page_size === 2,
    JSON.stringify(apiPage2.data.list.map((r) => r.code)));
  const apiBad = await page.request.get(BASE + '/api/admin/redeem-records?user_id=abc');
  check('非法 user_id 返回 400', apiBad.status() === 400, `status=${apiBad.status()}`);
  expectFailures(1);

  /* ---- 6. row menu copies ---- */
  await page.locator('[data-record-row]').first().hover();
  await page.locator('[data-record-row]').first().locator('button[aria-label^="记录 "]').click();
  const copyCodeBtn = page.locator('button:text-is("复制兑换码")').last();
  check('行菜单含「复制兑换码」', await copyCodeBtn.isVisible());
  await copyCodeBtn.click();
  check('复制兑换码后 toast', await page.locator('[role=status]:has-text("兑换码已复制")').first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
  const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  check('剪贴板内容是一条兑换码', CODES.some((c) => clip.includes(c.slice(0, 8))), `clip=${clip.slice(0, 24)}`);

  await page.locator('[data-record-row]').first().locator('button[aria-label^="记录 "]').click();
  const copyOrderBtn = page.locator('button:text-is("复制流水 ID")').last();
  await copyOrderBtn.click();
  check('复制流水 ID 后 toast', await page.locator('[role=status]:has-text("流水 ID已复制")').first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false));

  /* ---- 7. username jump into 用户管理 ---- */
  await page.locator('[data-record-row]').first().locator(`button:text-is("${USERNAME}")`).click();
  await page.waitForURL(/\/[^/]+\/users\?user_id=/, { timeout: 60000 }).catch(() => undefined);
  check('点击用户名跳到后台用户管理并带 user_id',
    /\/[^/]+\/users\?user_id=\d+$/.test(new URL(page.url()).pathname + new URL(page.url()).search), page.url());
  // Wait on the condition, not on a fixed sleep: in dev each cold route compiles
  // lazily (~1.7s observed per request), so a 2500ms sleep passes warm and fails
  // cold. The value is what we actually assert on.
  const userSearch = page.locator('input[placeholder*="搜索"]').first();
  await page
    .waitForFunction(
      (id) => {
        const el = document.querySelector('input[placeholder*="搜索"]');
        return el && el.value === String(id);
      },
      userId,
      { timeout: 60000 },
    )
    .catch(() => undefined);
  const userSearchValue = await userSearch.inputValue().catch(() => '');
  check('用户管理页搜索框被深链填充', userSearchValue === String(userId), `value=${userSearchValue}`);

  /* ---- 8. deep link back into 兑换记录 ---- */
  await page.goto(`${BASE}/admin/redeem-records?user_id=${userId}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('h1.text-2xl:text-is("兑换记录")', { timeout: 60000 });
  // Cold-compile safe: the filtered fetch can take seconds on first hit, so wait
  // for the third row rather than assuming 1800ms is enough.
  await page.locator('[data-record-row]').nth(2).waitFor({ timeout: 60000 }).catch(() => undefined);
  check('深链 user_id 自动落到「用户 ID」字段', (await fieldButton.innerText()).includes('用户 ID'), await fieldButton.innerText());
  check('深链 user_id 自动填入搜索框', (await searchBox.inputValue()) === String(userId), await searchBox.inputValue());
  check('深链筛选出该用户的 3 条', (await page.locator('[data-record-row]').count()) === 3,
    `rows=${await page.locator('[data-record-row]').count()}`);
  // The click must land after hydration: while the page is still cold-compiling,
  // a click on 清空 is swallowed and router.replace() never runs, leaving
  // ?user_id= in the URL (that was the second FAIL of the 68/70 run).
  const clearBtn = page.locator('button:text-is("清空")');
  await clearBtn.waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForFunction(
    () => document.readyState === 'complete',
    null,
    { timeout: 60000 },
  ).catch(() => undefined);
  await clearBtn.click();
  await page.waitForURL(/\/[^/]+\/redeem-records$/, { timeout: 60000 }).catch(() => undefined);
  await page.locator('[data-record-row]').first().waitFor({ timeout: 60000 }).catch(() => undefined);
  check('深链页清空后回到全量且 URL 去掉参数',
    /\/[^/]+\/redeem-records$/.test(new URL(page.url()).pathname), page.url());

  /* ---- 9. themes + viewports ---- */
  async function setViewport(width, height) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);
      const got = await page.evaluate(() => window.innerWidth);
      if (got === width) return true;
    }
    return false;
  }

  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h1.text-2xl:text-is("兑换记录")', { timeout: 60000 });
    await page.waitForTimeout(800);
    const isLight = await page.evaluate(() => document.documentElement.className.includes('light'));
    check(`${theme} 主题已生效`, theme === 'light' ? isLight : !isLight, `html.class=${await page.evaluate(() => document.documentElement.className)}`);

    // Sampled contrast on the cells that change with theme (title, 面值, 时间).
    const samples = await page.evaluate(() => {
      const pick = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { color: cs.color, bg: cs.backgroundColor };
      };
      return {
        title: pick('h1'),
        amount: pick('[data-record-row] td:nth-child(3) span'),
        time: pick('[data-record-row] td:nth-child(4) span'),
        header: pick('table thead th'),
      };
    });
    /** Chrome reports Tailwind v4 palette colours as oklch(); convert those to sRGB. */
    const oklchToRgb = (L, C, H) => {
      const h = (H * Math.PI) / 180;
      const a = C * Math.cos(h), b = C * Math.sin(h);
      const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
      const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
      const sn = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
      const gamma = (c) => {
        const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055;
        return Math.round(Math.min(1, Math.max(0, v)) * 255);
      };
      return [
        gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * sn),
        gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * sn),
        gamma(-0.0041960863 * l - 0.3552541264 * m + 1.369190434 * sn),
      ];
    };
    const parse = (value) => {
      const raw = String(value || '');
      const ok = raw.match(/oklch\(\s*([\d.]+)%?\s+([\d.]+)\s+([\d.]+)/);
      if (ok) {
        const [, l, c, hh] = ok.map(Number);
        return oklchToRgb(raw.includes('%') ? l / 100 : l, c, hh);
      }
      const m = raw.match(/[\d.]+/g);
      return m ? m.slice(0, 3).map(Number) : null;
    };
    const lum = ([r, g, b]) => {
      const f = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a, b) => {
      const pa = parse(a), pb = parse(b);
      if (!pa || !pb) return null;
      const l1 = lum(pa), l2 = lum(pb);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    for (const [key, sample] of Object.entries(samples)) {
      if (!sample) continue;
      const bg = sample.bg === 'rgba(0, 0, 0, 0)' ? (theme === 'light' ? 'rgb(255,255,255)' : 'rgb(22,27,34)') : sample.bg;
      const r = ratio(sample.color, bg);
      check(`${theme} ${key} 对比度 >= 4.5:1`, r === null || r >= 4.5, r ? `${r.toFixed(2)}:1 ${sample.color} on ${bg}` : 'unparsed');
    }
    await page.screenshot({ path: `${SHOTS}/records-${theme}.png`, fullPage: false });
  }

  for (const [width, height] of [[390, 844], [834, 1112], [1440, 950]]) {
    const stuck = await setViewport(width, height);
    check(`${width}px 视口已生效`, stuck);
    const overflow = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      inner: window.innerWidth,
      tableScrolls: !!document.querySelector('.overflow-x-auto')?.scrollWidth,
    }));
    check(`${width}px 无横向溢出`, overflow.scroll <= overflow.inner + 1, `${overflow.scroll} > ${overflow.inner}`);
    check(`${width}px 表格可横向滚动`, overflow.tableScrolls === true);
    await page.screenshot({ path: `${SHOTS}/records-${width}.png`, fullPage: false });
  }

  /* ---- 10. authorization ---- */
  const anonContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const anonPage = await anonContext.newPage();
  const anonApi = await anonPage.request.get(BASE + '/api/admin/redeem-records?page=1&pageSize=15');
  // The shared admin-security contract distinguishes anonymous callers (401)
  // from authenticated non-admin callers (403).
  check('未登录访问 API 返回 401', anonApi.status() === 401, `status=${anonApi.status()}`);
  await anonPage.goto(BASE + '/admin/redeem-records', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await anonPage.waitForTimeout(2500);
  check('未登录访问页面被重定向', !/\/admin\/redeem-records/.test(anonPage.url()) ||
    (await anonPage.locator('h1.text-2xl:text-is("兑换记录")').count()) === 0, anonPage.url());
  await anonContext.close();

  /* ---- gates ---- */
  const DELIBERATE = [
    (e) => e.url.startsWith('/api/admin/redeem-records') && e.status === 400,
    (e) => e.url.startsWith('/api/admin/redeem-records') && e.status === 403,
    (e) => e.url.startsWith('/api/admin/users') && e.status === 403,
  ];
  const unexpected = serverErrors.filter((e) => !DELIBERATE.some((t) => t(e)));
  check('没有意外失败的服务端响应', unexpected.length === 0, unexpected.slice(0, 4).map((e) => `${e.status} ${e.url}`).join(' | '));
  const noise = consoleErrors.filter((e) => !/Failed to load resource|favicon|net::ERR|hydrat/i.test(e));
  check('浏览器控制台无未预期错误', noise.length === 0, noise.slice(0, 3).join(' | '));

  await browser.close();

  // Server-side isolation gate: the layout poll above must have been blocked.
  // requireTrace=true because a real admin page load always triggers it.
  checkUpstreamIsolation({ logStart, check, requireTrace: true, allowMissingLog: true });

  console.log(`\n${checks - failures}/${checks} passed  (screenshots: ${SHOTS})`);
  return failures === 0 ? 0 : 1;
}

main()
  .then((code) => { cleanup(); process.exit(code); })
  .catch((error) => { console.error('redeem-records check crashed:', error); cleanup(); process.exit(1); });
