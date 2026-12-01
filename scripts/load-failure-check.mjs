/**
 * Browser check: a failing endpoint must never be presented as an empty one.
 *
 * Five member-centre pages used to wrap each loader in
 * `.catch(() => ({ data: [] }))`, so a 500 rendered the panel's 「暂无…」 state
 * and the only trace was a console line. They now run through `settleLoads`,
 * swap the empty state for a failure placeholder, and name the broken source in
 * a page banner. This script stubs each endpoint to 500 with `page.route`,
 * asserts the honest copy appears (and the misleading empty copy does not),
 * then un-stubs and clicks retry to prove the panel recovers.
 *
 * Two extra regressions on the dashboard are covered because they are the same
 * bug with worse consequences: an expired member must still read 「服务已过期」,
 * and only a genuine 401/403 may tell them to log in again.
 *
 * One headless browser, everything serial, throwaway accounts only, so no
 * request ever reaches the real upstream in config/uhd.json.
 *
 * Requires a dev server on 127.0.0.1:5001.
 * Run: nice -n 15 node scripts/load-failure-check.mjs
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = process.env.SHOTS_DIR || '/tmp/load-failure-shots';

const MAIN = 'zz-load-ui';
const MAIN_PASS = 'LoadUi2026!';
/** No expireDate and no orders: the "never subscribed" dashboard state. */
const FRESH = 'zz-load-new';
const FRESH_PASS = 'LoadNew2026!';
const REDEEM_CODE = 'ZZLOADCODE0001';
const TICKET_TITLE = '播放卡顿咨询ZZLOAD';
const TICKET_REPLY = '客服回复内容ZZLOAD';
const PLAN_NAME = '视屿影业 高级套餐';
/** Seeded into Notice for the recovery step; `ZZLOAD` keeps it ours to delete. */
const NOTICE_TITLE = '线路维护通知ZZLOAD';
const NOTICE_BODY = '今晚 02:00 至 03:00 进行线路维护ZZLOAD';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

/** Set once launched so `finish()` can close the browser after a mid-run crash. */
let activeBrowser = null;

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function dropUser(username) {
  const row = db.prepare('select id from User where username = ?').get(username);
  if (!row) return;
  const id = row.id;
  db.prepare('delete from Ticket where userId = ?').run(id);
  db.prepare('delete from RedeemCode where usedBy = ?').run(id);
  for (const code of db.prepare("select details from \"Order\" where userId = ? and type = 'redeem_generate'").all(id)) {
    try {
      const parsed = JSON.parse(code.details || '{}');
      if (parsed.code) db.prepare('delete from RedeemCode where code = ?').run(parsed.code);
    } catch { /* not ours */ }
  }
  db.prepare('delete from "Order" where userId = ?').run(id);
  db.prepare('delete from Session where userId = ?').run(id);
  db.prepare('delete from InviteCode where ownerId = ?').run(id);
  db.prepare('delete from CommissionLog where inviterId = ? or inviteeId = ?').run(id, id);
  db.prepare('delete from NotifyLog where userId = ?').run(id);
  db.prepare('delete from WithdrawRequest where userId = ?').run(id);
  db.prepare('delete from User where id = ?').run(id);
}

/** Notice's `updatedAt` has no SQL default, so both stamps are passed explicitly. */
function insertNotice(title, content, type, status, createdAt) {
  return Number(
    db
      .prepare(
        `insert into Notice (title, content, imgUrl, type, status, createdAt, updatedAt)
         values (?, ?, null, ?, ?, ?, ?)`,
      )
      .run(title, content, type, status, createdAt, createdAt).lastInsertRowid,
  );
}

function cleanup() {
  for (const name of [MAIN, FRESH]) dropUser(name);
  db.prepare('delete from RedeemCode where code = ?').run(REDEEM_CODE);
  db.prepare("delete from Notice where title like '%ZZLOAD%'").run();
}

function seed() {
  cleanup();
  const now = Date.now();
  const insertUser = (username, password, patch) => {
    db.prepare(
      `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
         autoRenew, allowDownload, createdAt, updatedAt) values (?, ?, ?, ?, 'user', 0, 0, 0, 0, ?, ?)`,
    ).run(username, `${username}@t.local`, bcrypt.hashSync(password, 8), password, now, now);
    const id = Number(db.prepare('select id from User where username = ?').get(username).id);
    const columns = Object.keys(patch || {});
    if (columns.length) {
      db.prepare(`update User set ${columns.map((k) => `${k} = ?`).join(', ')} where id = ?`)
        .run(...Object.values(patch), id);
    }
    return id;
  };

  // Live subscription: expireDate in the future plus a traffic quota, which is
  // what `hasActivePlan` on the dashboard keys off.
  const mainId = insertUser(MAIN, MAIN_PASS, {
    expireDate: now + 86400000 * 30,
    trafficLimit: 500,
    trafficUsed: 12,
    trafficResetDay: 1,
  });
  const freshId = insertUser(FRESH, FRESH_PASS, null);

  const insertOrder = (userId, amount, type, status, details, createdAt) =>
    Number(
      db
        .prepare('insert into "Order" (userId, amount, type, status, details, createdAt) values (?, ?, ?, ?, ?, ?)')
        .run(userId, amount, type, status, details ? JSON.stringify(details) : null, createdAt).lastInsertRowid,
    );

  insertOrder(mainId, 128, 'plan_purchase', 'success', { planName: PLAN_NAME }, now - 86400000 * 5);
  insertOrder(mainId, 50, 'recharge', 'success', null, now - 86400000 * 2);
  insertOrder(mainId, -50, 'redeem_generate', 'success',
    { code: REDEEM_CODE, type: 'balance', value: 50 }, now - 86400000);
  db.prepare(
    `insert into RedeemCode (code, type, value, isUsed, isDisabled, createdAt)
     values (?, 'balance', 50, 0, 0, ?)`,
  ).run(REDEEM_CODE, now - 86400000);

  db.prepare(
    `insert into Ticket (userId, title, content, status, reply, createdAt)
     values (?, ?, ?, 'open', ?, ?)`,
  ).run(mainId, TICKET_TITLE, '播放时经常缓冲，请帮忙看一下线路状态。', TICKET_REPLY, now - 3600000);

  return { mainId, freshId };
}

/** Composites every translucent ancestor so contrast is measured against ink's real backdrop. */
const readInk = (needle) => {
  /**
   * Tailwind v4 emits `oklch()` for the amber ramp and `oklab()` for
   * `foreground/5`, so all three colour forms must parse. The alpha lives in a
   * `/ 0.05)` suffix: splitting on '/' leaves the closing paren behind, which
   * used to read as NaN and get treated as a fully opaque near-black layer.
   */
  const parse = (value) => {
    const raw = value || '';
    const m = raw.match(/[\d.]+/g) || [];
    const nums = m.map(Number);
    const slash = raw.match(/\/\s*([\d.]+)\s*\)/);
    const alpha = slash ? Number(slash[1]) : (nums[3] === undefined ? 1 : nums[3]);
    if (!/^oklch/i.test(raw)) {
      const lab = /^oklab/i.test(raw);
      const triple = lab
        ? (() => {
            const [l, a, b2] = nums;
            const f = (n) => n ** 3;
            const lr = f(l + 0.3963377774 * a + 0.2158037573 * b2);
            const lg = f(l - 0.1055613458 * a - 0.0638541728 * b2);
            const lb3 = f(l - 0.0894841775 * a - 1.291485548 * b2);
            const toSrgb = (x) => {
              const g = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
              return Math.max(0, Math.min(255, Math.round(g * 255)));
            };
            return [
              toSrgb(4.0767416621 * lr - 3.3077115913 * lg + 0.2309699292 * lb3),
              toSrgb(-1.2684380046 * lr + 2.6097574011 * lg - 0.3413193965 * lb3),
              toSrgb(-0.0041960863 * lr - 0.7034186147 * lg + 1.707614701 * lb3),
            ];
          })()
        : [nums[0] || 0, nums[1] || 0, nums[2] || 0];
      return [triple[0], triple[1], triple[2], Number.isNaN(alpha) ? 1 : alpha];
    }
    const [l, c, h] = nums;
    const rad = ((h || 0) * Math.PI) / 180;
    const a = (c || 0) * Math.cos(rad);
    const b = (c || 0) * Math.sin(rad);
    const f = (n) => n ** 3;
    const lr = f(l + 0.3963377774 * a + 0.2158037573 * b);
    const lg = f(l - 0.1055613458 * a - 0.0638541728 * b);
    const lb2 = f(l - 0.0894841775 * a - 1.291485548 * b);
    const toSrgb = (x) => {
      const g = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
      return Math.max(0, Math.min(255, Math.round(g * 255)));
    };
    return [
      toSrgb(4.0767416621 * lr - 3.3077115913 * lg + 0.2309699292 * lb2),
      toSrgb(-1.2684380046 * lr + 2.6097574011 * lg - 0.3413193965 * lb2),
      toSrgb(-0.0041960863 * lr - 0.7034186147 * lg + 1.707614701 * lb2),
      Number.isNaN(alpha) ? 1 : alpha,
    ];
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let el = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue.includes(needle)) { el = node.parentElement; break; }
  }
  if (!el) return null;
  const lum = ([r, g, b]) => {
    const f = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const layers = [];
  for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
    const bg = parse(getComputedStyle(n).backgroundColor);
    if (bg[3] > 0) layers.push(bg);
  }
  let out = parse(getComputedStyle(document.body).backgroundColor);
  if (out[3] < 1) out = [240, 242, 245, 1];
  for (let i = layers.length - 1; i >= 0; i--) {
    const [r, g, b, a] = layers[i];
    out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a), 1];
  }
  const ink = parse(getComputedStyle(el).color);
  const li = lum(ink);
  const lb = lum(out);
  const ratio = (Math.max(li, lb) + 0.05) / (Math.min(li, lb) + 0.05);
  return { color: getComputedStyle(el).color, bg: out.map((v) => Math.round(v)).join(','), ratio: Number(ratio.toFixed(2)) };
};

const PANEL_FAILURE = '加载失败，无法确认这里是否为空';
const NOTICE_TAIL = '加载失败，其余内容已正常显示';

async function main() {
  const { mainId, freshId } = seed();
  console.log('seeded', MAIN, mainId, FRESH, freshId);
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

  /** Every stub this run installs, so the final ledger can tell a provoked 500 from a real one. */
  const stubbed = new Set();
  const serverErrors = [];
  page.on('response', (res) => {
    if (res.status() >= 500) serverErrors.push({ url: res.url().replace(BASE, ''), status: res.status() });
  });

  async function login(username, password) {
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username, password, rememberMe: true },
    });
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    if (setCookie.length) {
      await context.addCookies([
        {
          name: 'token',
          value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
          domain: new URL(BASE).hostname,
          path: '/',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ]);
    }
    return res.status();
  }

  async function goto(path, anchor) {
    await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForSelector(anchor, { timeout: 30000 });
    await page.waitForTimeout(500);
  }

  async function stub(pattern, status = 500) {
    stubbed.add(pattern);
    await page.route(pattern, (route) =>
      route.fulfill({ status, contentType: 'application/json', body: '{"error":"stubbed by load-failure-check"}' }),
    );
  }

  async function unstub(pattern) {
    stubbed.delete(pattern);
    await page.unroute(pattern);
  }

  const body = () => page.locator('body').innerText();
  /**
   * 轮询读 body 文本，直到 `needle` 出现（或超时），返回最后读到的文本。
   *
   * 面板的「重新加载」会把整块 DOM 换掉，固定 sleep 撞上重渲染窗口时 `body()`
   * 只能读到页眉的品牌名（实测失败详情就是「视屿影业」四个字），于是断言红在
   * **读取时机**上，而不是红在产品行为上 —— 这类假红最容易被当成真 bug 追查。
   */
  const bodyWith = async (needle, timeoutMs = 20000, target = page) => {
    const deadline = Date.now() + timeoutMs;
    let text = '';
    while (Date.now() < deadline) {
      text = await target.locator('body').innerText().catch(() => '');
      if (text.includes(needle)) return text;
      await target.waitForTimeout(250);
    }
    return text;
  };
  /**
   * `role=alert` is used by other UI too (login forms, toasts), so both
   * components are located by their own copy. Scoping the buttons to the
   * component also keeps the page header's plain 「刷新」 out of the way.
   */
  const notice = (p = page) => p.locator(`div[role=alert]:has-text("${NOTICE_TAIL}")`).first();
  const panel = (p = page) => p.locator(`div[role=alert]:has-text("${PANEL_FAILURE}")`).first();
  const noticeButton = (p = page) => notice(p).locator('button:has-text("刷新")').first();
  const panelButton = (p = page) => panel(p).locator('button:has-text("重新加载")').first();

  check(`${MAIN} 登录成功`, (await login(MAIN, MAIN_PASS)) === 200);

  /* --- 1. fund orders: ledger panel --- */
  await stub('**/api/shop/all-orders**');
  await goto('/user/fund-orders', 'h1:text-is("资金明细")');
  let text = await body();
  check('资金流水 500 时显示失败占位', text.includes(PANEL_FAILURE), text.slice(0, 200));
  check('资金流水 500 时不再谎称「暂无资金流水」', !text.includes('暂无资金流水'));
  check('资金流水 500 时横幅点名失败来源', text.includes('资金流水' + NOTICE_TAIL), text.slice(0, 240));
  check('资金流水 500 时支付方式仍独立渲染', text.includes('支付宝'));
  await page.screenshot({ path: SHOTS + '/01-fund-orders-500-dark.png', fullPage: true });

  await unstub('**/api/shop/all-orders**');
  await noticeButton().click();
  // 「重新加载」会把整块面板 DOM 换掉，固定 sleep 会撞上重渲染窗口只读到页眉
  // 品牌名（实测就是「视屿影业」四个字）—— 一律用 bodyWith 轮询等真实内容。
  text = await bodyWith('余额充值');
  check('恢复后流水面板渲染真实订单', text.includes('余额充值') && text.includes('¥50.00'), text.slice(0, 200));
  check('恢复后失败占位消失', !text.includes(PANEL_FAILURE) && !text.includes(NOTICE_TAIL));
  check('恢复后给出如实的成功提示', text.includes('数据已重新加载'), text.slice(0, 160));

  /* --- 2. fund orders: payment methods panel --- */
  await stub('**/api/shop/payment-methods**');
  await goto('/user/fund-orders', 'h1:text-is("资金明细")');
  text = await body();
  check('支付方式 500 时显示失败占位', text.includes(PANEL_FAILURE));
  check('支付方式 500 时不再谎称「暂无可用支付方式」', !text.includes('暂无可用支付方式'));
  check('支付方式 500 时横幅点名「支付方式」', text.includes('支付方式' + NOTICE_TAIL), text.slice(0, 240));
  check('支付方式 500 时流水面板不受影响', text.includes('余额充值'));
  await unstub('**/api/shop/payment-methods**');
  await goto('/user/fund-orders', 'h1:text-is("资金明细")');
  text = await body();
  check('恢复后支付方式重新渲染', text.includes('支付宝'), text.slice(0, 160));

  /* --- 3. tutorial page --- */
  await stub('**/api/public/tutorials**');
  await goto('/user/help/tutorial', 'h1:text-is("使用教程")');
  text = await body();
  check('教程列表 500 时显示失败占位', text.includes(PANEL_FAILURE));
  check('教程列表 500 时不再谎称「暂无教程」', !text.includes('暂无教程'));
  check('教程列表 500 时横幅点名「教程列表」', text.includes('教程列表' + NOTICE_TAIL), text.slice(0, 240));
  await page.screenshot({ path: SHOTS + '/02-tutorial-500.png', fullPage: true });

  await unstub('**/api/public/tutorials**');
  await stub('**/api/public/config**');
  await goto('/user/help/tutorial', 'h1:text-is("使用教程")');
  text = await body();
  check('配置 500 时教程卡片照常渲染', text.includes('客户端推荐列表'), text.slice(0, 200));
  check('配置 500 时横幅点名「帮助中心配置」而非教程列表',
    text.includes('帮助中心配置' + NOTICE_TAIL) && !text.includes('教程列表' + NOTICE_TAIL), text.slice(0, 240));
  await unstub('**/api/public/config**');

  /* --- 3b. announcements page: the 7th page under the same rule --- */
  await stub('**/api/public/notices**');
  await goto('/user/help/announcements', 'h1:text-is("公告中心")');
  text = await body();
  check('公告列表 500 时显示失败占位', text.includes(PANEL_FAILURE));
  check('公告列表 500 时不再谎称「暂无公告」', !text.includes('暂无公告'));
  check('公告列表 500 时横幅点名「公告列表」', text.includes('公告列表' + NOTICE_TAIL), text.slice(0, 240));
  await page.screenshot({ path: SHOTS + '/02b-announcements-500.png', fullPage: true });

  // The header's own 「刷新」 sits above the banner in DOM order, so `.first()`
  // picks it; the banner button is reached through `noticeButton()`.
  const headerRefresh = () => page.locator('button:has-text("刷新")').first();
  await headerRefresh().click();
  text = await bodyWith(PANEL_FAILURE);
  check('公告接口仍失败时刷新后如实保持失败态', text.includes(PANEL_FAILURE), text.slice(0, 200));
  check('公告接口仍失败时刷新后不谎称「暂无公告」', !text.includes('暂无公告'));

  await unstub('**/api/public/notices**');
  insertNotice(NOTICE_TITLE, NOTICE_BODY, 'system', 'active', Date.now());
  await headerRefresh().click();
  text = await bodyWith(NOTICE_TITLE);
  check('恢复后真实公告重新渲染', text.includes(NOTICE_TITLE) && text.includes(NOTICE_BODY), text.slice(0, 240));
  check('恢复后失败占位与横幅都消失',
    !text.includes(PANEL_FAILURE) && !text.includes(NOTICE_TAIL), text.slice(0, 200));
  await page.screenshot({ path: SHOTS + '/02c-announcements-recovered.png', fullPage: true });
  db.prepare("delete from Notice where title like '%ZZLOAD%'").run();

  // A genuinely empty ledger must still read as empty once the endpoint works.
  await goto('/user/help/announcements', 'h1:text-is("公告中心")');
  text = await body();
  check('真空态仍显示「暂无公告」', text.includes('暂无公告'), text.slice(0, 200));
  check('真空态不出现失败占位', !text.includes(PANEL_FAILURE));

  /* --- 4. support page --- */
  await stub('**/api/support/tickets**');
  await goto('/user/help/support', 'h1:text-is("客服中心")');
  text = await body();
  check('工单列表 500 时显示失败占位', text.includes(PANEL_FAILURE));
  check('工单列表 500 时不再谎称「暂无工单」', !text.includes('暂无工单'));
  check('工单列表 500 时横幅点名「工单列表」', text.includes('工单列表' + NOTICE_TAIL), text.slice(0, 240));
  await page.screenshot({ path: SHOTS + '/03-support-500.png', fullPage: true });
  await unstub('**/api/support/tickets**');
  await panelButton().click();
  text = await bodyWith(TICKET_TITLE);
  check('恢复后工单与客服回复重新渲染', text.includes(TICKET_TITLE) && text.includes(TICKET_REPLY), text.slice(0, 200));

  /* --- 5. redeem page: refresh must not claim success it did not achieve --- */
  await stub('**/api/redeem/my-codes**');
  await goto('/user/redeem', 'h1:text-is("兑换码")');
  text = await body();
  check('卡密列表 500 时显示失败占位', text.includes(PANEL_FAILURE));
  check('卡密列表 500 时不再谎称「暂无生成记录」', !text.includes('暂无生成记录'));
  check('卡密列表 500 时横幅点名「卡密列表」', text.includes('卡密列表' + NOTICE_TAIL), text.slice(0, 240));
  await page.locator('button:has-text("刷新列表")').first().click();
  text = await bodyWith('刷新失败，请稍后重试');
  check('接口仍失败时刷新按钮如实报错', text.includes('刷新失败，请稍后重试'), text.slice(0, 200));
  check('接口仍失败时不再谎报「卡密列表已刷新」', !text.includes('卡密列表已刷新'));
  await page.screenshot({ path: SHOTS + '/04-redeem-500.png', fullPage: true });
  await unstub('**/api/redeem/my-codes**');
  await page.locator('button:has-text("刷新列表")').first().click();
  text = await bodyWith(REDEEM_CODE);
  check('恢复后刷新提示成功', text.includes('卡密列表已刷新'), text.slice(0, 200));
  check('恢复后卡密重新渲染', text.includes(REDEEM_CODE), text.slice(0, 240));

  /* --- 6. dashboard: live subscription keeps rendering while orders fail --- */
  await stub('**/api/shop/orders**');
  await goto('/user', 'h1:text-is("仪表盘")');
  text = await body();
  check('订阅记录 500 时横幅点名「订阅记录」', text.includes('订阅记录' + NOTICE_TAIL), text.slice(0, 240));
  // The plan name comes from the order ledger, so it legitimately falls back to
  // the brand default here; what must survive is the card itself, which keys off
  // `/api/auth/me` (expireDate + trafficLimit) rather than the orders.
  check('订阅记录 500 时生效中的套餐卡仍渲染',
    text.includes('流量使用') && text.includes('生效中') && text.includes('剩余'), text.slice(0, 240));
  check('订阅记录 500 时流量数字仍来自用户档案', text.includes('共 500.00 GB'), text.slice(0, 240));
  await unstub('**/api/shop/orders**');

  /* --- 7. dashboard: the misread empty state this fix exists for --- */
  check(`${FRESH} 登录成功`, (await login(FRESH, FRESH_PASS)) === 200);
  await goto('/user', 'h1:text-is("仪表盘")');
  text = await body();
  check('真空态仍显示「暂无生效的订阅套餐」', text.includes('暂无生效的订阅套餐'), text.slice(0, 200));
  check('真空态引导「前往选购方案」', text.includes('前往选购方案'));

  await stub('**/api/shop/orders**');
  await goto('/user', 'h1:text-is("仪表盘")');
  text = await body();
  check('订阅记录 500 时不再伪装成「暂无生效的订阅套餐」', !text.includes('暂无生效的订阅套餐'), text.slice(0, 200));
  check('订阅记录 500 时不再误导去「前往选购方案」', !text.includes('前往选购方案'));
  check('订阅记录 500 时显示失败占位', text.includes(PANEL_FAILURE));
  await page.screenshot({ path: SHOTS + '/05-overview-orders-500.png', fullPage: true });
  await unstub('**/api/shop/orders**');
  await panelButton().click();
  text = await bodyWith('暂无生效的订阅套餐');
  check('恢复后回到真实的「暂无生效的订阅套餐」', text.includes('暂无生效的订阅套餐'), text.slice(0, 200));
  check('恢复后失败占位与横幅都消失',
    !text.includes(PANEL_FAILURE) && !text.includes(NOTICE_TAIL), text.slice(0, 200));

  /* --- 8. dashboard: media lines degrade to the documented fallback --- */
  await stub('**/api/public/media-lines**');
  await goto('/user', 'h1:text-is("仪表盘")');
  text = await body();
  check('媒体线路 500 时横幅点名「媒体线路」', text.includes('媒体线路' + NOTICE_TAIL), text.slice(0, 240));
  check('媒体线路 500 时降级为「暂未分配流媒体线路」', text.includes('暂未分配流媒体线路'), text.slice(0, 200));
  check('媒体线路 500 时页面其余部分未崩', text.includes('仪表盘'));
  await unstub('**/api/public/media-lines**');

  /* --- 9. dashboard: only a real auth failure may ask for re-login --- */
  check(`${MAIN} 重新登录成功（会话态测试）`, (await login(MAIN, MAIN_PASS)) === 200);
  const errCard = () => page.locator('h2:text-is("无法加载用户信息")').locator('xpath=..').first();
  /** Section 9's banner-free page still renders a toast host, so reuse the helpers. */

  await stub('**/api/auth/me**', 401);
  await goto('/user', 'h2:text-is("无法加载用户信息")');
  text = await body();
  check('401 时提示重新登录', text.includes('请重新登录后重试'), text.slice(0, 200));
  check('401 时不提供原地重试（重试无意义）', (await errCard().locator('button').count()) === 0);
  await page.screenshot({ path: SHOTS + '/06-overview-401.png', fullPage: true });

  await unstub('**/api/auth/me**');
  await stub('**/api/auth/me**', 500);
  await goto('/user', 'h2:text-is("无法加载用户信息")');
  text = await body();
  check('500 时不再误导用户去重新登录', !text.includes('请重新登录后重试'), text.slice(0, 200));
  check('500 时说明服务暂时不可用且无需重新登录', text.includes('服务暂时不可用') && text.includes('无需重新登录'), text.slice(0, 240));
  check('500 时提供原地重试按钮', (await errCard().locator('button:has-text("重新加载")').count()) === 1);
  await page.screenshot({ path: SHOTS + '/07-overview-500.png', fullPage: true });
  await unstub('**/api/auth/me**');
  await errCard().locator('button:has-text("重新加载")').click();
  await page.waitForTimeout(1800);
  text = await body();
  check('重试成功后仪表盘恢复渲染', text.includes('仪表盘') && !text.includes('无法加载用户信息'), text.slice(0, 200));
  check('重试成功后套餐卡重新渲染', text.includes(PLAN_NAME), text.slice(0, 240));

  /* --- 10. the failure copy must survive the theme switch --- */
  await page.evaluate(() => localStorage.setItem('theme', 'light'));
  await stub('**/api/shop/all-orders**');
  await goto('/user/fund-orders', 'h1:text-is("资金明细")');
  check('浅色主题已应用', (await page.evaluate(() => document.documentElement.className)).includes('light'));
  const lightInk = await page.evaluate(readInk, NOTICE_TAIL);
  check('浅色主题下横幅文案可测量', Boolean(lightInk), JSON.stringify(lightInk));
  check('浅色主题下横幅对比度达标 (>=4.5)', (lightInk?.ratio || 0) >= 4.5, JSON.stringify(lightInk));
  const lightPanel = await page.evaluate(readInk, PANEL_FAILURE);
  check('浅色主题下失败占位对比度达标 (>=4.5)', (lightPanel?.ratio || 0) >= 4.5, JSON.stringify(lightPanel));
  await page.screenshot({ path: SHOTS + '/08-fund-orders-500-light.png', fullPage: true });

  await page.evaluate(() => localStorage.setItem('theme', 'dark'));
  await goto('/user/fund-orders', 'h1:text-is("资金明细")');
  const darkInk = await page.evaluate(readInk, NOTICE_TAIL);
  check('深色主题下横幅对比度达标 (>=4.5)', (darkInk?.ratio || 0) >= 4.5, JSON.stringify(darkInk));
  check('横幅墨色随主题切换（不是硬编码）',
    Boolean(lightInk && darkInk && lightInk.color !== darkInk.color),
    `${lightInk?.color} vs ${darkInk?.color}`);
  await page.screenshot({ path: SHOTS + '/09-fund-orders-500-dark-final.png', fullPage: true });
  await unstub('**/api/shop/all-orders**');

  /* --- 11. mobile width keeps the banner readable --- */
  // `page.route` is per-page, so the mobile surface has to stub for itself.
  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.route('**/api/shop/all-orders**', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"stubbed by load-failure-check"}' }),
  );
  await mobile.goto(BASE + '/user/fund-orders', { waitUntil: 'domcontentloaded' });
  await mobile.waitForSelector('h1:text-is("资金明细")', { timeout: 30000 });
  const mobileText = await bodyWith(PANEL_FAILURE, 20000, mobile);
  check('移动端 390px 显示失败占位', mobileText.includes(PANEL_FAILURE));
  check('移动端 390px 不谎称空态', !mobileText.includes('暂无资金流水'));
  check('移动端 390px 横幅点名「资金流水」', mobileText.includes('资金流水' + NOTICE_TAIL), mobileText.slice(0, 200));
  const bannerBox = await notice(mobile).boundingBox();
  check('移动端横幅未溢出视口', Boolean(bannerBox) && bannerBox.x >= -1 && bannerBox.x + bannerBox.width <= 391,
    JSON.stringify(bannerBox));
  const panelBox = await panel(mobile).boundingBox();
  check('移动端失败占位未溢出视口', Boolean(panelBox) && panelBox.x + panelBox.width <= 391,
    JSON.stringify(panelBox));
  await mobile.screenshot({ path: SHOTS + '/10-fund-orders-500-mobile.png', fullPage: true });
  await mobile.unroute('**/api/shop/all-orders**');
  await mobile.close();

  /* --- 12. nothing escaped to the real upstream, nothing broke unexpectedly --- */
  check('整个流程未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits.slice(0, 4)));
  const STUBBED_PATHS = [
    '/api/shop/all-orders', '/api/shop/payment-methods', '/api/public/tutorials',
    '/api/public/config', '/api/support/tickets', '/api/redeem/my-codes', '/api/public/notices',
    '/api/shop/orders', '/api/public/media-lines', '/api/auth/me',
  ];
  const provoked = (url) => STUBBED_PATHS.some((path) => url.startsWith(path));
  const unexpected = serverErrors.filter((e) => !provoked(e.url));
  check('无未预期的服务端 5xx', unexpected.length === 0, JSON.stringify(unexpected.slice(0, 6)));
  // Deliberately provoked client noise: every stubbed 500 plus settleLoads' own
  // console.error, and the unauthenticated header probe.
  const noise = consoleErrors.filter(
    (e) => !/favicon|Download the React DevTools|Failed to load|status of (401|500)|Failed to fetch|Network Error|load-failure-check/.test(e),
  );
  check('无未预期的控制台报错', noise.length === 0, noise.slice(0, 4).join(' | '));

  await browser.close();
  console.log(`\n${checks - failures}/${checks} passed  shots: ${SHOTS}`);
  return failures === 0 ? 0 : 1;
}

/**
 * `process.exit()` skips pending `.finally()` callbacks, so the browser is closed
 * here first or a mid-run crash leaks a headless Chrome.
 */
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
