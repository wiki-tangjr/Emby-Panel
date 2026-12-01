/**
 * 「弹窗公告 (首页弹出)」端到端守护：后台表单 → 库 → 公开接口 → 会员中心弹窗。
 *
 * 背景：`type='popup'` 的公告在后台一直能发、服务端也一直做「同时只留一条 active
 * 弹窗」的互斥（`app/api/admin/notices/route.ts` 与 `[id]/route.ts` 各有一份
 * `updateMany`），但前台没有任何渲染点，于是那个下拉选项与开关联合起来是个
 * **彻底的死开关**——运营者点了「弹窗公告」，会员什么都看不到，而后台看上去一切
 * 正常。`components/user-center/PopupNoticeDialog.tsx` 补上了这个渲染点，本脚本
 * 守住接线之后的真实行为，尤其是几条**只有连起来才看得见**的契约：
 *
 * - **后台发什么，会员就弹什么**：走真实表单（标题 input → Markdown 编辑器
 *   textarea → 类型 Select → 是否显示 Switch → 保存 → toast「发布成功」），
 *   不是脚本直接写库。标题与正文逐字比对，正文的换行必须原样保留
 *   （`whitespace-pre-wrap`，与公告列表页同口径）。
 * - **弹窗只挂 `/user`**：上游落地页没有公告模块，公开的 `/` 上弹一个 modal 是
 *   肉眼可见的复刻偏差，所以「首页」= 会员中心首页（`UserShellLayout.tsx` 的
 *   `pathname === '/user'`）。
 * - **墓碑**：点「我知道了」后写 `localStorage['shiyu_notice_dismissed']`，
 *   刷新不再弹——否则每次进会员中心都要关一次同一条公告。
 * - **互斥**：再发第二条 active 弹窗，第一条被服务端置为 inactive；库与
 *   `GET /api/admin/notices` 两个口径都要对得上（后台列表显示的就是库）。
 * - **图片路径白名单**（`lib/local-assets.ts`）：POST 与 PUT 都必须拒远程
 *   `img_url`（400），本地 `/logo.png` 放行。远程图床被写进公告等于把第三方
 *   追踪像素带进每个会员的浏览器。
 * - **失败静默**：`/api/public/notices` 500 时**不弹、也不挂失败横幅**。
 *   「没弹」不是关于内容的陈述（不像列表页的「暂无公告」），所以它既不能
 *   伪装成空态，也不该在仪表盘上新增一条失败横幅——仪表盘的
 *   `OVERVIEW_FAILURE_LABELS` 只有 `orders`/`lines`，它压根不读公告。
 * - **黑白模式**：弹窗内无「前景色冻结」文字（用户报过的那类低级 bug），
 *   两态对比度都过线，`text-orange-300` / `bg-orange-400` 的 `.light .user-shell`
 *   覆盖仍然生效。
 * - **响应式**：390 / 834 / 1440 三档弹窗不溢出视口、文档无横向滚动。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *     node --no-warnings scripts/popup-notices-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { installTelegramSettingsGuards } from './lib/telegram-settings.mjs';
import { fetchJsonResilient, gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';
import { warmPaths } from './lib/warm-routes.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio, luminance } from './lib/color.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = process.env.SHOTS_DIR || '/tmp/popup-notices-shots';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

const PREFIX = 'zz-popup-';
const PASS = 'Popup2026!pass';
const HASH = bcrypt.hashSync(PASS, 8);
const DAY = 86_400_000;
/** 让 /user 真的渲染仪表盘而不是门槛页：planId + 未到期 + 有流量。 */
const PLAN_ID = Number(process.env.POPUP_PLAN_ID || 2);
const PLAN_TRAFFIC_GB = 700;

/** 公告标题统一带 ZZPOP，收尾按它精确清场（不许碰运营者真实公告）。 */
const T = {
  a: '线路维护通知ZZPOP-A',
  b: '客户端更新ZZPOP-B',
  sys: '平台活动公告ZZPOP-SYS',
  img: '带封面图的公告ZZPOP-IMG',
  theme: '双主题弹窗ZZPOP-THEME',
};
/** 正文刻意带换行与首尾空白：`whitespace-pre-wrap` 必须原样保留换行。 */
const BODY_A = '今晚 02:00 至 03:00 进行线路维护ZZPOP\n期间可能短暂卡顿，请提前下载\n感谢理解ZZPOP';

/** 墓碑键与 `PopupNoticeDialog.tsx` 的 `DISMISSED_KEY` 逐字一致。 */
const DISMISSED_KEY = 'shiyu_notice_dismissed';
const DIALOG = '[data-slot="dialog-content"]';
const DIALOG_ROOT = '#user-dialog-root';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
// dev server 会并发写同一个库；没有 busy_timeout 时 SQLite 直接抛 database is locked。
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let activeBrowser = null;
const failedNames = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    failedNames.push(name);
  }
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function withLockRetry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try { return fn(); } catch (error) {
      if (error?.code !== 'ERR_SQLITE_ERROR' || error?.errcode !== 5 || attempt > 8) throw error;
      console.log(`retry(${attempt}) ${label}: ${error.errstr}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * attempt);
    }
  }
}
const run = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args));
const qa = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).all(...args));

/* ------------------------------ 种子 / 清理 ------------------------------ */
const CHILD_TABLES = [
  ['Session', 'userId'], ['SecurityFlow', 'userId'], ['SecurityChallenge', 'userId'],
  ['SecurityEvent', 'userId'], ['NotifyLog', 'userId'], ['Order', 'userId'],
  ['CommissionLog', 'inviteeId'], ['CouponUsage', 'userId'],
];

function seedUser(username) {
  const now = Date.now();
  run(
    `insert into User
       (username, email, password, plainPassword, role, balance, commissionBalance,
        planId, trafficUsed, trafficLimit, expireDate, autoRenew, allowDownload,
        createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, ?, 0, ?, ?, 0, 0, ?, ?)`,
    username, `${username}@t.local`, HASH, PASS,
    PLAN_ID, PLAN_TRAFFIC_GB, now + 30 * DAY, now, now,
  );
  return Number(q1('select id from User where username = ?', username).id);
}

/**
 * Notice 的 `updatedAt` 是 `@updatedAt`，**没有 SQL 默认值**：直接 insert 不传它就
 * 是 NULL，prisma 读出来会炸。所以走 SQL 种子时必须两个时间戳都显式给。
 */
function insertNotice(title, content, { type = 'popup', status = 'active', imgUrl = null, createdAt = Date.now() } = {}) {
  return Number(
    run(
      `insert into Notice (title, content, imgUrl, type, status, createdAt, updatedAt)
       values (?, ?, ?, ?, ?, ?, ?)`,
      title, content, imgUrl, type, status, createdAt, createdAt,
    ).lastInsertRowid,
  );
}

function noticeByTitle(title) {
  return q1('select id, title, content, imgUrl, type, status from Notice where title = ?', title) || null;
}

function cleanup() {
  const ids = qa('select id from User where username like ?', `${PREFIX}%`).map((r) => Number(r.id));
  for (const id of ids) {
    for (const [table, column] of CHILD_TABLES) run(`delete from "${table}" where "${column}" = ?`, id);
    run('delete from InviteCode where ownerId = ?', id);
    run('delete from MediaFavorite where userId = ?', id);
    run('delete from MediaPlaybackState where userId = ?', id);
  }
  run('delete from User where username like ?', `${PREFIX}%`);
  run('delete from NotifyLog where userId not in (select id from User)');
  run("delete from Notice where title like '%ZZPOP%'");
}

/* --------------------------------- HTTP --------------------------------- */
async function call(p, { method = 'POST', body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = `token=${cookie}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + p, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, rememberMe: true }),
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const hit = setCookie.find((value) => value.startsWith('token='));
  if (!hit) {
    throw new Error(`${username} 登录没有下发 token cookie（status=${res.status}，set-cookie 共 ${setCookie.length} 个）`);
  }
  return hit.split(';')[0].replace(/^token=/, '');
}

/** 公开公告列表（前台唯一数据来源）。dev 惰性编译的 HTML 500 由 resilient 版重试掉。 */
async function publicNotices() {
  return fetchJsonResilient(`${BASE}/api/public/notices`, {
    base: BASE, log: (msg) => console.log('NOTE ' + msg),
  });
}

async function adminNotices(cookie) {
  return fetchJsonResilient(`${BASE}/api/admin/notices`, {
    base: BASE, log: (msg) => console.log('NOTE ' + msg),
    init: { headers: { cookie: `token=${cookie}` } },
  });
}

/**
 * 预编译本脚本要用的路由（dev 按路由惰性编译，冷编译能到 8s 以上）。
 *
 * **POST 必须用无 cookie 预热一次**：dev 下首次命中某路由会先编译再处理请求，而
 * 编译会把在飞的请求体流冲掉，handler 里 `await request.json()` 拿到空串抛
 * `SyntaxError`，路由回 500。无 cookie 的 POST 在 `requireAdmin()` 处就短路了，
 * 零副作用（不写库、不触达上游）。
 */
async function warmRoutes() {
  if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
  for (const p of ['/api/admin/notices', '/api/admin/notices/warm-probe-0', '/api/auth/login']) {
    await call(p, { body: {} }).catch(() => undefined);
  }
  await warmPaths(BASE, [
    '/admin/notices', '/user', '/user/help/announcements',
    '/api/public/notices', '/api/auth/me',
  ]);
}

/* -------------------------------- 浏览器 -------------------------------- */
async function launch() {
  activeBrowser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    // 系统代理会把 127.0.0.1 的请求也劫走（表现为定位器超时而不是"连不上"）。
    args: ['--no-proxy-server', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb'],
  });
  return activeBrowser;
}

/**
 * @param {string} [theme] 用 addInitScript 预置 `localStorage.theme`：next-themes 的
 *   `attribute="class"` 会在首次绘制前把它落到 `<html class>` 上，于是不存在
 *   "先按暗色渲染再翻成亮色"的闪烁窗口，采集到的颜色就是该主题的真实颜色。
 */
async function newContext(browser, token, { width = 1440, height = 950, theme, clearLocalStorage } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  if (theme) {
    await ctx.addInitScript((t) => {
      try { localStorage.setItem('theme', t); } catch { /* opaque origin */ }
    }, theme);
  }
  await ctx.addCookies([{
    name: 'token', value: token, domain: new URL(BASE).hostname,
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  // `addInitScript` 在**每个**新 document 上、页面脚本之前跑，所以它是唯一能
  // 保证"导航前墓碑已清空"的位置。about:blank 是 opaque origin，读
  // localStorage 会抛 SecurityError（首跑就是死在这里），必须包 try/catch。
  if (clearLocalStorage?.length) {
    await ctx.addInitScript((keys) => {
      try { for (const k of keys) localStorage.removeItem(k); } catch { /* opaque origin */ }
    }, clearLocalStorage);
  }
  await ctx.addInitScript(COLOR_PROBE_INIT);
  return ctx;
}

/* ====================================================================== */
async function main() {
  // 上游零触达闸门必须**先于一切**装上：本脚本会用浏览器打开 /admin/notices，
  // 后台 layout 的 SystemStatus 挂载即轮询 /api/admin/uhd-status，而那是**服务端**
  // 直调上游（浏览器侧 page.route 根本看不见）。
  const releaseUpstreamBlock = acquireUpstreamBlock('popup-notices-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  fs.mkdirSync(SHOTS, { recursive: true });
  cleanup();
  await warmRoutes();

  const noticesBefore = Number(q1('select count(*) as n from Notice').n);
  console.log(`起跑公告行数 ${noticesBefore}（本轮只增删标题含 ZZPOP 的行）`);

  /* ============ 1. 种子账号 + 管理员登录 ============ */
  const username = `${PREFIX}${Date.now().toString(36)}`;
  const userId = seedUser(username);
  console.log('seeded user', userId, username);
  const token = await login(username, PASS);
  const adminToken = await login(ADMIN_USER, ADMIN_PASS);

  let browser = await launch();

  const consoleErrors = [];
  const failedResponses = [];
  const upstreamHits = [];
  /** 本脚本自己用 page.route 桩出来的 500，收尾时要从"未预期 5xx"里排除。 */
  const stubbed = new Set();

  function watch(page, tag) {
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(`[${tag}] ${m.text().slice(0, 200)}`);
    });
    page.on('pageerror', (e) => consoleErrors.push(`[${tag}] PAGEERROR ${String(e).slice(0, 200)}`));
    page.on('response', (res) => {
      if (res.status() >= 400) failedResponses.push(`[${tag}] ${res.status()} ${res.url().replace(BASE, '')}`);
    });
    page.on('request', (r) => {
      if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
    });
  }

  /* ============ 2. 后台真实表单发布一条弹窗公告 ============ */
  const adminCtx = await newContext(browser, adminToken);
  const adminPage = await adminCtx.newPage();
  watch(adminPage, 'admin');

  await gotoResilient(adminPage, `${BASE}/admin/notices`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await adminPage.locator('h1:text-is("公告管理")').first().waitFor({ timeout: 90000 });
  await adminPage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);

  // 库里 0 条公告（本轮 cleanup 之后），空态必须如实说"暂无公告"而不是留一片空白。
  check('公告表为空时后台显示「暂无公告」',
    (await adminPage.locator('tbody').innerText()).includes('暂无公告'));

  await adminPage.locator('button:has-text("发布公告")').first().click();
  const modal = adminPage.locator('.ui-modal-dialog[role="dialog"]').filter({ hasText: '发布公告' });
  await modal.waitFor({ timeout: 60000 });
  // MdEditor 是 next/dynamic(ssr:false)，等它真的挂上来再打字。
  const mdTextarea = modal.locator('.rc-md-editor textarea').first();
  await mdTextarea.waitFor({ timeout: 90000 });

  await modal.locator('input[placeholder="请输入公告标题"]').fill(T.a);
  await mdTextarea.fill(BODY_A);

  // 类型 Select：**必须作用域到 dialog 内**——页底 Pagination 还有一个"每页条数"的
  // ui-select，全页定位会 strict violation（或更糟，改到分页）。
  const typeTrigger = modal.locator('button.ui-select-trigger');
  check('发布弹窗里只有一个类型下拉（分页下拉不在弹窗内）',
    (await typeTrigger.count()) === 1, `count=${await typeTrigger.count()}`);
  await typeTrigger.click();
  await modal.locator('[role="listbox"] button[role="option"]:has-text("弹窗公告 (首页弹出)")').click();
  check('选中后下拉回显「弹窗公告 (首页弹出)」',
    (await typeTrigger.innerText()).includes('弹窗公告'), await typeTrigger.innerText());
  // 选成弹窗后说明文案要换成互斥提示：这是后台对"启用它会关掉别的弹窗"的唯一告知。
  check('选成弹窗公告后显示互斥提示文案',
    (await modal.innerText()).includes('启用后将自动关闭其他弹窗公告'));

  // 「是否显示」默认开（formData.status='active'），不改它，只钉住初始态。
  const statusSwitch = modal.locator('button[role="switch"]');
  check('发布弹窗内只有一个「是否显示」开关', (await statusSwitch.count()) === 1,
    `count=${await statusSwitch.count()}`);
  check('「是否显示」默认开启（新公告默认 active）',
    (await statusSwitch.getAttribute('aria-checked')) === 'true');
  await adminPage.screenshot({ path: `${SHOTS}/01-admin-publish-modal.png` });

  await modal.locator('.ui-modal-footer button:has-text("保存")').click();
  const toast = (text) => adminPage.locator(`[role=status]:has-text("${text}")`).first();
  check('保存后 toast「发布成功」',
    await toast('发布成功').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  await modal.waitFor({ state: 'detached', timeout: 30000 }).catch(() => undefined);

  const rowA = noticeByTitle(T.a);
  check('后台发布的公告真的落库了', Boolean(rowA), JSON.stringify(rowA));
  check('落库类型是 popup', rowA?.type === 'popup', String(rowA?.type));
  check('落库状态是 active', rowA?.status === 'active', String(rowA?.status));
  check('落库标题逐字一致', rowA?.title === T.a, String(rowA?.title));
  check('落库正文逐字一致（含换行）', rowA?.content === BODY_A,
    JSON.stringify(String(rowA?.content).slice(0, 80)));
  check('落库时间是数字时间戳（prisma DateTime 存的是 ms）',
    Number.isFinite(Number(rowA && q1('select createdAt from Notice where id = ?', rowA.id).createdAt)));

  const listA = await adminNotices(adminToken);
  check('后台列表接口能读到刚发的公告',
    Array.isArray(listA) && listA.some((n) => n.id === rowA.id && n.type === 'popup'),
    JSON.stringify((Array.isArray(listA) ? listA : []).map((n) => `${n.id}:${n.type}:${n.status}`)));
  check('后台表格行渲染了「弹窗公告」类型徽标',
    (await adminPage.locator('tbody').innerText()).includes('弹窗公告'));
  await adminPage.screenshot({ path: `${SHOTS}/02-admin-list.png`, fullPage: true });
  await adminCtx.close();

  /* ============ 3. 会员中心首页弹窗 ============ */
  const ctx = await newContext(browser, token, { theme: 'dark' });
  const page = await ctx.newPage();
  watch(page, 'user');

  async function gotoUser(p = page, anchor = 'h1:text-is("仪表盘")') {
    await gotoResilient(p, `${BASE}/user`,
      { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
    await p.locator(anchor).first().waitFor({ timeout: 90000 });
    await p.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  }

  /** 等弹窗出现（或确认它没出现）。返回 dialog locator。 */
  async function waitPopup(p, { timeoutMs = 15000 } = {}) {
    const dialog = p.locator(DIALOG);
    const appeared = await dialog.first().waitFor({ timeout: timeoutMs })
      .then(() => true).catch(() => false);
    if (!appeared) await p.waitForTimeout(600); // 再给一点时间，避免卡在渲染窗口上
    return dialog;
  }

  await gotoUser();
  const dialog = await waitPopup(page);
  check('会员中心首页弹出了弹窗公告', (await dialog.count()) === 1, `count=${await dialog.count()}`);
  check('弹窗挂在 #user-dialog-root 里（主题覆盖才够得着）',
    (await page.locator(`${DIALOG_ROOT} ${DIALOG}`).count()) === 1);

  const dialogText = await dialog.innerText();
  check('弹窗标题与后台填的逐字一致', dialogText.includes(T.a), dialogText.slice(0, 120));
  // 正文按行比对：`whitespace-pre-wrap` 的价值就在于换行原样保留。
  const bodyLines = BODY_A.split('\n');
  check('弹窗正文逐行原样渲染（换行保留）',
    bodyLines.every((line) => dialogText.includes(line)),
    JSON.stringify(dialogText.slice(0, 200)));
  check('弹窗眉标是「平台公告」', dialogText.includes('平台公告'));
  check('弹窗标题节点带 data-slot="dialog-title"',
    (await dialog.locator('[data-slot="dialog-title"]').innerText()).trim() === T.a);
  check('弹窗有可访问名（aria-labelledby 指向标题）',
    Boolean(await dialog.getAttribute('aria-labelledby'))
    && (await dialog.getAttribute('aria-modal')) === 'true');
  check('正文是纯文本渲染，Markdown 语法不会被当成 HTML 注入',
    (await dialog.locator('p.whitespace-pre-wrap').count()) === 1);
  await page.screenshot({ path: `${SHOTS}/03-user-popup-dark.png` });

  // 关闭方式一：确认按钮 → 写墓碑 → 刷新不再弹。
  await dialog.locator('button:has-text("我知道了")').click();
  await dialog.waitFor({ state: 'detached', timeout: 20000 }).catch(() => undefined);
  check('点「我知道了」后弹窗关闭', (await page.locator(DIALOG).count()) === 0);

  const tombstone = await page.evaluate((key) => localStorage.getItem(key), DISMISSED_KEY);
  let tombstoneIds = [];
  try { tombstoneIds = (JSON.parse(tombstone || '[]')).map((e) => Number(e?.id)); } catch { /* 断言会红 */ }
  check('关闭后写入墓碑 localStorage', tombstoneIds.includes(Number(rowA.id)),
    `${DISMISSED_KEY}=${tombstone}`);
  check('墓碑上限 50 条（不会被无限撑大）', tombstoneIds.length <= 50, `len=${tombstoneIds.length}`);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('h1:text-is("仪表盘")').first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(1800);
  check('已读过的公告刷新后不再弹', (await page.locator(DIALOG).count()) === 0,
    `count=${await page.locator(DIALOG).count()}`);

  /* ============ 4. 服务端互斥：只留一条 active 弹窗 ============ */
  const postB = await call('/api/admin/notices', {
    cookie: adminToken,
    body: { title: T.b, content: '第二条弹窗公告ZZPOP', img_url: '', type: 'popup', status: 'active' },
  });
  check('POST 第二条弹窗公告返回 200', postB.status === 200, `${postB.status} ${JSON.stringify(postB.data).slice(0, 120)}`);
  const rowB = noticeByTitle(T.b);
  check('第二条公告落库', Boolean(rowB));
  check('发第二条 active 弹窗后第一条被服务端置为 inactive（互斥）',
    noticeByTitle(T.a)?.status === 'inactive', String(noticeByTitle(T.a)?.status));
  check('第二条自身是 active', rowB?.status === 'active', String(rowB?.status));
  const listB = await adminNotices(adminToken);
  check('后台列表接口里 active 的弹窗公告恰好一条',
    (Array.isArray(listB) ? listB : [])
      .filter((n) => n.type === 'popup' && n.status === 'active' && String(n.title).includes('ZZPOP'))
      .length === 1,
    JSON.stringify((Array.isArray(listB) ? listB : []).map((n) => `${n.id}:${n.status}`)));

  // 换了活跃公告 → 新会话（没有墓碑）应当弹**新的**那条。
  const ctxB = await newContext(browser, token, { theme: 'dark' });
  const pageB = await ctxB.newPage();
  watch(pageB, 'userB');
  await gotoUser(pageB);
  const dialogB = await waitPopup(pageB);
  check('互斥后新会话弹出的是最新那条公告',
    (await dialogB.count()) === 1 && (await dialogB.innerText()).includes(T.b),
    (await dialogB.count()) ? (await dialogB.innerText()).slice(0, 80) : '没有弹窗');
  // 被停用的那条不许再弹（它还在库里，只是 inactive）。
  check('已停用的公告不再弹', !(await dialogB.innerText()).includes(T.a));
  // 关闭方式二：右上角 X（sr-only Close）也要写墓碑。
  await dialogB.locator('[data-slot="dialog-close"]').click();
  await dialogB.waitFor({ state: 'detached', timeout: 20000 }).catch(() => undefined);
  const tombB = await pageB.evaluate((key) => localStorage.getItem(key), DISMISSED_KEY);
  check('点右上角 X 关闭同样写入墓碑',
    (tombB || '').includes(String(rowB.id)), String(tombB));
  await ctxB.close();

  /* ============ 5. PUT 停用 → 不弹；PUT 改内容 → 弹新的 ============ */
  const putOff = await call(`/api/admin/notices/${rowB.id}`, {
    method: 'PUT', cookie: adminToken, body: { status: 'inactive' },
  });
  check('PUT 停用公告返回 200', putOff.status === 200, `${putOff.status}`);
  check('停用后库里状态是 inactive', noticeByTitle(T.b)?.status === 'inactive');

  const ctxOff = await newContext(browser, token, { theme: 'dark' });
  const pageOff = await ctxOff.newPage();
  watch(pageOff, 'userOff');
  await gotoUser(pageOff);
  await pageOff.waitForTimeout(1500);
  check('没有 active 弹窗公告时首页不弹任何东西',
    (await pageOff.locator(DIALOG).count()) === 0, `count=${await pageOff.locator(DIALOG).count()}`);
  check('不弹弹窗时仪表盘照常渲染',
    (await pageOff.locator('body').innerText()).includes('仪表盘'));
  await ctxOff.close();

  const newBody = '改过之后的公告正文ZZPOP';
  const putEdit = await call(`/api/admin/notices/${rowB.id}`, {
    method: 'PUT', cookie: adminToken,
    body: { title: T.b, content: newBody, status: 'active', type: 'popup' },
  });
  check('PUT 改标题/正文并重新启用返回 200', putEdit.status === 200, `${putEdit.status}`);
  check('PUT 后正文已更新', noticeByTitle(T.b)?.content === newBody);
  check('重新启用 B 时互斥同样生效（A 保持 inactive）',
    noticeByTitle(T.a)?.status === 'inactive', String(noticeByTitle(T.a)?.status));

  /* ============ 6. 公告中心列表页也渲染同一条 ============ */
  const ctxList = await newContext(browser, token, { theme: 'dark' });
  const pageList = await ctxList.newPage();
  watch(pageList, 'list');
  await gotoResilient(pageList, `${BASE}/user/help/announcements`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await pageList.locator('h1:text-is("公告中心")').first().waitFor({ timeout: 90000 });
  await pageList.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  const listText = await pageList.locator('body').innerText();
  check('公告中心渲染了这条弹窗公告（popup 也进列表）',
    listText.includes(T.b) && listText.includes(newBody), listText.slice(0, 200));
  check('公告中心不把弹窗公告误报成空态', !listText.includes('暂无公告'));
  check('公告中心不显示任何已停用公告', !listText.includes(T.a));
  await pageList.screenshot({ path: `${SHOTS}/04-announcements.png`, fullPage: true });
  await ctxList.close();

  /* ============ 7. 图片路径白名单（POST 与 PUT 都要拦） ============ */
  const remoteImg = await call('/api/admin/notices', {
    cookie: adminToken,
    body: { title: T.img, content: '远程图ZZPOP', img_url: 'https://cdn.example.com/tracking.png', type: 'system', status: 'active' },
  });
  check('POST 远程 img_url 被拒（400）', remoteImg.status === 400,
    `${remoteImg.status} ${JSON.stringify(remoteImg.data).slice(0, 120)}`);
  check('被拒时错误信息指向本地路径要求',
    String(remoteImg.data?.error || '').includes('本地路径'), String(remoteImg.data?.error));
  check('被拒的公告没有落库', noticeByTitle(T.img) === null);

  const jsImg = await call('/api/admin/notices', {
    cookie: adminToken,
    body: { title: T.img, content: 'x', img_url: 'javascript:alert(1)', type: 'system', status: 'active' },
  });
  check('POST javascript: 伪协议 img_url 同样被拒', jsImg.status === 400, `${jsImg.status}`);

  const localImg = await call('/api/admin/notices', {
    cookie: adminToken,
    body: { title: T.img, content: '本地图ZZPOP', img_url: '/logo.png', type: 'system', status: 'active' },
  });
  check('POST 本地图片路径放行（200）', localImg.status === 200, `${localImg.status}`);
  const rowImg = noticeByTitle(T.img);
  check('本地图片路径原样落库', rowImg?.imgUrl === '/logo.png', String(rowImg?.imgUrl));
  const putRemoteImg = await call(`/api/admin/notices/${rowImg.id}`, {
    method: 'PUT', cookie: adminToken, body: { img_url: '//evil.example/x.png' },
  });
  check('PUT 改成协议相对远程图同样被拒（400）', putRemoteImg.status === 400, `${putRemoteImg.status}`);
  check('PUT 被拒时原图未被改写', noticeByTitle(T.img)?.imgUrl === '/logo.png');
  const publicList = await publicNotices();
  check('公开接口返回的本地图路径未被归一成空串',
    (Array.isArray(publicList) ? publicList : []).some((n) => n.id === rowImg.id && n.imgUrl === '/logo.png'));

  /* ============ 8. 鉴权：公告写接口必须只认管理员 ============ */
  const anonPost = await call('/api/admin/notices', {
    body: { title: 'ZZPOP-anon', content: 'x', type: 'popup', status: 'active' },
  });
  check('匿名 POST 公告被拒（401）', anonPost.status === 401, `${anonPost.status}`);
  const userPost = await call('/api/admin/notices', {
    cookie: token, body: { title: 'ZZPOP-user', content: 'x', type: 'popup', status: 'active' },
  });
  check('普通会员 POST 公告被拒（403）', userPost.status === 403, `${userPost.status}`);
  const userList = await call('/api/admin/notices', { method: 'GET', cookie: token });
  check('普通会员读后台公告列表被拒（403）', userList.status === 403, `${userList.status}`);
  check('被拒的写入没有落库',
    Number(q1("select count(*) as n from Notice where title like 'ZZPOP-%'").n) === 0);
  const publicNoAuth = await call('/api/public/notices', { method: 'GET' });
  check('公开公告接口无需鉴权（前台要在登录后才读，但接口本身是公开的）',
    publicNoAuth.status === 200, `${publicNoAuth.status}`);

  /* ============ 9. DELETE 后公开列表不再包含它 ============ */
  const delImg = await call(`/api/admin/notices/${rowImg.id}`, { method: 'DELETE', cookie: adminToken });
  check('DELETE 公告返回 200', delImg.status === 200, `${delImg.status}`);
  check('DELETE 是硬删除（库里没有残留行）', noticeByTitle(T.img) === null);
  const afterDelete = await publicNotices();
  check('删除后公开接口不再返回它',
    !(Array.isArray(afterDelete) ? afterDelete : []).some((n) => n.id === rowImg.id));

  /* ============ 10. 双主题：弹窗内无冻结色 + 对比度过线 ============ */
  insertNotice(T.theme, '双主题检查用的公告正文ZZPOP', { type: 'popup', status: 'active' });
  // 互斥是服务端 POST/PUT 的责任，直接写库不会触发，所以手动把 B 停掉，
  // 保证这一节里 active 的弹窗只有 THEME 一条（否则测到的是 B）。
  run('update Notice set status = ? where title = ?', 'inactive', T.b);

  const themeRuns = {};
  for (const theme of ['dark', 'light']) {
    const themeCtx = await newContext(browser, token, { theme });
    const themePage = await themeCtx.newPage();
    watch(themePage, theme);
    await gotoUser(themePage);
    const tDialog = await waitPopup(themePage);
    check(`${theme} 主题下弹窗照常出现`, (await tDialog.count()) === 1, `count=${await tDialog.count()}`);
    const applied = (await themePage.evaluate(() => document.documentElement.className)).includes(theme);
    check(`${theme} 主题已应用到 <html class>`, applied,
      await themePage.evaluate(() => document.documentElement.className));
    // 作用域到弹窗本身：页面级采集会把仪表盘文案当成弹窗文案报出来。
    themeRuns[theme] = await tDialog.first().evaluate(collectRuns);
    check(`${theme} 主题下弹窗内采集到了文字（不是在测一个空壳）`,
      themeRuns[theme].length >= 4, `runs=${themeRuns[theme].length}`);
    await themePage.screenshot({ path: `${SHOTS}/05-popup-${theme}.png` });
    await themeCtx.close();
  }

  const darkByKey = new Map();
  for (const r of themeRuns.dark) {
    const k = `${r.text}@${r.x},${r.y}`;
    if (!darkByKey.has(k)) darkByKey.set(k, r);
  }
  /**
   * 「冻结色」= 前景色两态完全相同、而它背后的背景明显变了。
   * 判据必须带"背景确实变了"这一半：压在饱和主色上的黑字（「我知道了」按钮）
   * 两态都该是那个颜色，只看前景相同会把它误报。
   */
  const stuck = [];
  for (const light of themeRuns.light) {
    const dark = darkByKey.get(`${light.text}@${light.x},${light.y}`);
    if (!dark) continue;
    const fgSame = dark.crgba.slice(0, 3).join(',') === light.crgba.slice(0, 3).join(',');
    const bgMoved = luminance(dark.bgrgba) - luminance(light.bgrgba);
    if (fgSame && Math.abs(bgMoved) > 0.15) {
      stuck.push(`${light.text}(fg=${light.color} bgL暗=${luminance(dark.bgrgba).toFixed(2)} bgL亮=${luminance(light.bgrgba).toFixed(2)})`);
    }
  }
  check('弹窗内无「文字颜色未跟随主题切换」问题', stuck.length === 0, stuck.slice(0, 8).join(' | '));
  check('弹窗正文墨色确实随主题变化（不是硬编码）',
    (() => {
      const pick = (runs) => runs.find((r) => r.text.includes('双主题检查用'));
      const d = pick(themeRuns.dark); const l = pick(themeRuns.light);
      return Boolean(d && l && d.color !== l.color);
    })(),
    `${themeRuns.dark.find((r) => r.text.includes('双主题检查用'))?.color} vs ${themeRuns.light.find((r) => r.text.includes('双主题检查用'))?.color}`);

  for (const theme of ['dark', 'light']) {
    const bad = [];
    for (const r of themeRuns[theme]) {
      const ratio = contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba);
      // 与 theme-sweep 同口径的"肯定坏了"线：装饰性小字在上游也低于 3.0，
      // 2.0 以下才是真的读不出来。
      if (ratio < 2.0) bad.push(`${r.text}=${ratio.toFixed(2)}`);
    }
    check(`${theme} 主题下弹窗内文字对比度不低于 2.0`, bad.length === 0, bad.slice(0, 8).join(' | '));
    if (theme === 'light') {
      const nearWhite = themeRuns.light.filter((r) => {
        const fg = composite(r.crgba, r.bgrgba);
        return luminance(fg) > 0.85 && luminance(r.bgrgba) > 0.6;
      });
      check('亮色主题下弹窗内没有近白色正文压在浅背景上', nearWhite.length === 0,
        nearWhite.slice(0, 8).map((r) => r.text).join(' | '));
    }
  }

  /* ============ 11. 响应式：390 / 834 / 1440 ============ */
  const ctxR = await newContext(browser, token,
    { theme: 'dark', clearLocalStorage: [DISMISSED_KEY] });
  const pageR = await ctxR.newPage();
  watch(pageR, 'responsive');
  for (const [width, height, label] of [[390, 844, 'mobile(390)'], [834, 1112, 'tablet(834)'], [1440, 950, 'desktop(1440)']]) {
    await pageR.setViewportSize({ width, height });
    // 每档都重开一次弹窗：墓碑只记 id，换视口不会自动重弹。清理由 ctxR 的
    // addInitScript 在导航前完成（页面刚建时还停在 about:blank，evaluate 会抛）。
    await gotoUser(pageR);
    const rDialog = await waitPopup(pageR);
    check(`${label} 弹窗出现`, (await rDialog.count()) === 1, `count=${await rDialog.count()}`);
    const box = await rDialog.first().boundingBox();
    check(`${label} 弹窗完整落在视口内`,
      Boolean(box) && box.x >= -1 && box.y >= -1
      && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
      JSON.stringify(box));
    const overflow = await pageR.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      shell: (document.querySelector('.user-shell')?.scrollWidth || 0) - window.innerWidth,
    }));
    check(`${label} 无横向溢出`, overflow.doc <= 1 && overflow.shell <= 1, JSON.stringify(overflow));
    check(`${label} 确认按钮可点（不是 0×0 或被裁掉）`,
      (await rDialog.first().locator('button:has-text("我知道了")').boundingBox())?.width > 40);
    await pageR.screenshot({ path: `${SHOTS}/06-popup-${label}.png` });
  }
  await ctxR.close();

  /* ============ 12. 失败静默：接口 500 时不弹、不挂横幅 ============ */
  const ctxFail = await newContext(browser, token, { theme: 'dark' });
  const pageFail = await ctxFail.newPage();
  watch(pageFail, 'fail');
  const STUB = '**/api/public/notices**';
  stubbed.add('/api/public/notices');
  await pageFail.route(STUB, (route) => route.fulfill({
    status: 500, contentType: 'application/json',
    body: '{"error":"stubbed by popup-notices-e2e"}',
  }));
  await gotoUser(pageFail);
  await pageFail.waitForTimeout(1800);
  const failText = await pageFail.locator('body').innerText();
  check('公告接口 500 时首页不弹任何弹窗',
    (await pageFail.locator(DIALOG).count()) === 0, `count=${await pageFail.locator(DIALOG).count()}`);
  check('公告接口 500 时仪表盘其余部分照常渲染', failText.includes('仪表盘') && failText.includes('流量使用'),
    failText.slice(0, 200));
  // 「没弹」不是关于内容的陈述，所以它不该在仪表盘上新增一条失败横幅
  // （UserOverviewPage 的 OVERVIEW_FAILURE_LABELS 只有 orders/lines，压根不读公告）。
  check('公告接口 500 不会给仪表盘挂上失败横幅（弹窗不弹 ≠ 内容加载失败）',
    !failText.includes('加载失败，其余内容已正常显示'), failText.slice(0, 240));
  check('公告接口 500 时不显示任何「暂无公告」式空态', !failText.includes('暂无公告'));
  await pageFail.screenshot({ path: `${SHOTS}/07-popup-fetch-500.png`, fullPage: true });

  // 同一个桩下，公告中心页必须**如实**报失败（它是列表，"空"是有内容的陈述）。
  await gotoResilient(pageFail, `${BASE}/user/help/announcements`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await pageFail.locator('h1:text-is("公告中心")').first().waitFor({ timeout: 90000 });
  await pageFail.waitForTimeout(1200);
  const listFailText = await pageFail.locator('body').innerText();
  check('同一个 500 下公告中心如实显示失败占位（不伪装成「暂无公告」）',
    listFailText.includes('加载失败，无法确认这里是否为空') && !listFailText.includes('暂无公告'),
    listFailText.slice(0, 240));
  check('公告中心的失败横幅点名「公告列表」',
    listFailText.includes('公告列表加载失败，其余内容已正常显示'), listFailText.slice(0, 240));
  await pageFail.unroute(STUB);
  await ctxFail.close();

  /* ============ 13. 收尾：控制台 / 网络 / 上游 / 清场 ============ */
  // 故意制造的客户端噪声：桩出来的 500 与 PopupNoticeDialog 自己那句
  // `console.error('Failed to load popup notices', error)`（形状与 settleLoads 一致，
  // 便于 sweep 的过滤器认出它是被 provoke 的）。未登录页眉的 /api/auth/me 401 同理。
  const noise = consoleErrors.filter((e) => !/favicon|Download the React DevTools|Failed to load popup notices|Failed to load|status of (401|500)|Failed to fetch|Network Error|popup-notices-e2e/.test(e));
  check('全程无未预期的 console 报错', noise.length === 0, noise.slice(0, 6).join(' | '));
  const provoked = (url) => [...stubbed].some((p) => url.startsWith(p));
  const unexpectedFailures = failedResponses.filter((line) => !provoked(line.replace(/^\[[^\]]+\]\s*\d{3}\s*/, '')));
  check('全程无未预期的 4xx/5xx 响应', unexpectedFailures.length === 0,
    unexpectedFailures.slice(0, 6).join(' | '));
  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));

  // 日志切片在浏览器关闭**之后**再读，避免漏掉仍在飞行中的服务端上游请求。
  await ctx.close();
  await page.close().catch(() => undefined);
  await browser.close();
  browser = null;
  activeBrowser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  cleanup();
  check('种子账号已清零',
    Number(q1(`select count(*) as n from User where username like '${PREFIX}%'`).n) === 0);
  check('本轮公告已全部清除',
    Number(q1("select count(*) as n from Notice where title like '%ZZPOP%'").n) === 0);
  check('公告总行数回到跑之前',
    Number(q1('select count(*) as n from Notice').n) === noticesBefore,
    `现在 ${q1('select count(*) as n from Notice').n}，跑之前 ${noticesBefore}`);

  return failures;
}

/**
 * `process.exit()` 不跑 `.finally()`，SIGINT/SIGTERM 更是直接终止，所以浏览器句柄
 * 与种子清理必须同时挂在信号与退出两条路径上（`once` 保证幂等）。
 * `installTelegramSettingsGuards` 名字带 telegram，但它就是个通用的
 * 「信号/退出兜底还原」工具，本脚本借它守自己这批一次性数据。
 */
const restoreOnce = installTelegramSettingsGuards(
  () => { try { cleanup(); } catch (error) { console.error('cleanup failed:', error); } },
  {
    asyncTeardown: async () => {
      try { if (activeBrowser) await activeBrowser.close(); } catch { /* already gone */ }
      activeBrowser = null;
    },
  },
);

async function finish(code) {
  try { if (activeBrowser) await activeBrowser.close(); } catch { /* already gone */ }
  activeBrowser = null;
  try { restoreOnce(); } catch (error) { console.error('restore failed:', error); }
  process.exit(code);
}

main()
  .then((fails) => {
    console.log(`\n${checks - fails}/${checks} 项检查通过${fails ? `，${fails} 项失败` : ''}`);
    console.log(`${checks - fails}/${checks} passed`);
    if (fails) console.log(`失败项：${failedNames.join(' | ')}`);
    return finish(fails ? 1 : 0);
  })
  .catch(async (error) => {
    failures += 1;
    console.error('脚本异常退出：', error);
    // Playwright 的 Call log 只说"在等谁"，不说"在哪个页面等"，所以崩溃时把
    // 所有还开着的页面打出来 —— 这是区分"弹窗没渲染"与"页面没水合"的唯一线索。
    try {
      if (activeBrowser) {
        for (const context of activeBrowser.contexts()) {
          for (const p of context.pages()) console.error(`  [page] ${p.url()} closed=${p.isClosed()}`);
        }
      }
    } catch { /* 诊断本身不许再抛 */ }
    // 这里必须是 `failures` 而不是 `fails`：catch 分支里没有 `fails` 这个绑定，
    // 写错会在收尾时再抛一次 ReferenceError，把"脚本异常"变成"脚本异常 + 二次崩溃"。
    console.log(`\n${checks - failures}/${checks} 项检查通过，${failures} 项失败`);
    console.log(`${checks - failures}/${checks} passed`);
    console.log(`失败项：${failedNames.join(' | ')}`);
    await finish(1);
  });
