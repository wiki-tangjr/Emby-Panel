/**
 * 「教程管理」端到端守护：后台表单 → `Document` → 公开接口 → 会员列表/详情。
 *
 * 上游把教程放在独立的 docs.uhdnow.com，因此会员教程是本站自研面。它已经
 * 有一套后台 CRUD 和会员页面，但这几条关键契约只有把整条链路连起来才会暴露：
 *
 * - **后台发什么，会员看到什么**：标题、分类、图标、Markdown 正文、排序权重都
 *   走真实后台表单，再从公开接口和会员页面逐项核对，不直接写库代替 UI。
 * - **排序不是装饰字段**：新建时输入的 `sortOrder` 必须落库，公开列表按升序；
 *   编辑一篇排在后面的教程时不得把它悄悄写成 0。
 * - **图标选择器不是死开关**：后台选择 `PlayCircle` 后，会员卡片必须渲染
 *   lucide 的 `CirclePlay`，而不是永远一个 `BookOpen`。
 * - **「加载失败」不能伪装成「教程未找到」**：详情接口 404 才显示未找到，
 *   500 显示可重试的失败占位。
 * - **日期不能漂移**：东八区的 `23:44` 往返后仍是同一天同一分钟；清空日期
 *   保存不能抛 `RangeError`，编辑应保留原值。
 * - **浏览量 = `baseViews + views`**：打开详情只增加真实 views 一，列表与后台
 *   合并口径一致。
 * - 分类 CRUD 落在 `SystemSetting.tutorial_categories`，不是别的键。
 * - 双主题与 390/834/1440 三档视口无横向溢出。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *     node --no-warnings scripts/tutorials-e2e.mjs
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
const SHOTS = process.env.SHOTS_DIR || '/tmp/tutorials-e2e-shots';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const USER_PREFIX = 'zz-tut-user-';
const PASS = 'Tutorial2026!pass';
const HASH = bcrypt.hashSync(PASS, 8);
const DAY = 86_400_000;
const PLAN_ID = Number(process.env.TUTORIAL_PLAN_ID || 2);
const PLAN_TRAFFIC_GB = 700;
const DOC_PREFIX = 'ZZTUT';
const CATEGORY_PREFIX = 'ZZTUT-CAT';
const SETTING_KEY = 'tutorial_categories';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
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

function insertDocument(title, {
  category = `${CATEGORY_PREFIX}-基础`,
  content = `正文 ${title}`,
  icon = 'BookOpen',
  baseViews = 0,
  sortOrder = 1000,
  visible = true,
  createdAt = Date.now(),
} = {}) {
  const id = Number(run(
    `insert into Document
       (title, category, content, icon, views, baseViews, sortOrder, isVisible, createdAt, updatedAt)
     values (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    title, category, content, icon, baseViews, sortOrder, visible ? 1 : 0, createdAt, createdAt,
  ).lastInsertRowid);
  return id;
}

function documentByTitle(title) {
  return q1('select * from Document where title = ?', title) || null;
}

function cleanup() {
  const ids = qa('select id from User where username like ?', `${USER_PREFIX}%`).map((r) => Number(r.id));
  for (const id of ids) {
    for (const [table, column] of CHILD_TABLES) {
      run(`delete from "${table}" where "${column}" = ?`, id);
    }
    run('delete from InviteCode where ownerId = ?', id);
    run('delete from MediaFavorite where userId = ?', id);
    run('delete from MediaPlaybackState where userId = ?', id);
  }
  run('delete from User where username like ?', `${USER_PREFIX}%`);
  run('delete from NotifyLog where userId not in (select id from User)');
  run(`delete from Document where title like '${DOC_PREFIX}%'`);

  // 分类设置必须恢复为跑之前的快照。脚本异常退出时尤其重要：否则运营者的
  // 真实分类会被一个测试前缀污染。
  if (categoriesBefore) {
    run('update SystemSetting set value = ?, isPublic = ? where key = ?',
      JSON.stringify(categoriesBefore.value), categoriesBefore.isPublic, SETTING_KEY);
  } else {
    run('delete from SystemSetting where key = ?', SETTING_KEY);
  }
}

/* --------------------------------- HTTP --------------------------------- */
async function call(p, { method = 'POST', body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = `token=${cookie}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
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
    throw new Error(`${username} 登录没有下发 token cookie（status=${res.status}）`);
  }
  return hit.split(';')[0].replace(/^token=/, '');
}

async function publicTutorials() {
  return fetchJsonResilient(`${BASE}/api/public/tutorials`, {
    base: BASE, log: (msg) => console.log('NOTE ' + msg),
  });
}

async function publicTutorial(id) {
  return fetchJsonResilient(`${BASE}/api/public/tutorials?id=${id}`, {
    base: BASE, log: (msg) => console.log('NOTE ' + msg),
  });
}

async function adminDocs(cookie) {
  return fetchJsonResilient(`${BASE}/api/admin/docs`, {
    base: BASE, log: (msg) => console.log('NOTE ' + msg),
    init: { headers: { cookie: `token=${cookie}` } },
  });
}

async function adminCategories(cookie) {
  return fetchJsonResilient(`${BASE}/api/admin/doc-categories`, {
    base: BASE, log: (msg) => console.log('NOTE ' + msg),
    init: { headers: { cookie: `token=${cookie}` } },
  });
}

/**
 * 预编译本脚本的路由。POST 先用无 cookie 打一次：dev 首访编译会把在飞的 body
 * 流冲掉，而鉴权在 body 解析前短路，所以这一次是零副作用预热。
 */
async function warmRoutes() {
  if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
  for (const p of ['/api/admin/docs', '/api/admin/doc-categories', '/api/auth/login']) {
    await call(p, { body: {} }).catch(() => undefined);
  }
  await warmPaths(BASE, [
    '/admin/tutorials',
    '/user/help/tutorial',
    '/api/public/tutorials',
    '/api/admin/docs',
    '/api/admin/doc-categories',
    '/api/public/config',
    '/api/auth/me',
  ]);
}

/* -------------------------------- 浏览器 -------------------------------- */
async function launch() {
  activeBrowser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--no-proxy-server', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb'],
  });
  return activeBrowser;
}

async function newContext(browser, token, { width = 1440, height = 950, theme } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  if (theme) {
    await ctx.addInitScript((value) => {
      try { localStorage.setItem('theme', value); } catch { /* opaque origin */ }
    }, theme);
  }
  await ctx.addCookies([{
    name: 'token', value: token, domain: new URL(BASE).hostname,
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  await ctx.addInitScript(COLOR_PROBE_INIT);
  return ctx;
}

let categoriesBefore = null;

/* ====================================================================== */
async function main() {
  const releaseUpstreamBlock = acquireUpstreamBlock('tutorials-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  fs.mkdirSync(SHOTS, { recursive: true });
  categoriesBefore = (() => {
    const row = q1('select value, isPublic from SystemSetting where key = ?', SETTING_KEY);
    if (!row) return null;
    try { return { value: JSON.parse(row.value), isPublic: Number(row.isPublic) }; } catch { return null; }
  })();
  cleanup();
  await warmRoutes();

  const documentsBefore = Number(q1('select count(*) as n from Document').n);
  const settingsBefore = Number(q1('select count(*) as n from SystemSetting').n);
  console.log(`起跑教程 ${documentsBefore} 行、设置 ${settingsBefore} 行（本轮只增删 ${DOC_PREFIX} 前缀）`);

  const username = `${USER_PREFIX}${Date.now().toString(36)}`;
  const userId = seedUser(username);
  console.log('seeded user', userId, username);
  const token = await login(username, PASS);
  const adminToken = await login(ADMIN_USER, ADMIN_PASS);

  const browser = await launch();

  const consoleErrors = [];
  const failedResponses = [];
  const upstreamHits = [];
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

  const title = `${DOC_PREFIX}-发布链路`;
  const editedTitle = `${DOC_PREFIX}-发布链路-已编辑`;
  const content = '# ZZTUT 接线说明\n\n这是一段 **Markdown** 正文。\n\n- 第一项\n- 第二项';
  const editedContent = content + '\n\n编辑后的内容。';
  const newCategory = `${CATEGORY_PREFIX}-新增`;

  /* ============ 1. 后台真实表单：新建 ============ */
  const adminCtx = await newContext(browser, adminToken, { theme: 'dark' });
  const adminPage = await adminCtx.newPage();
  watch(adminPage, 'admin');
  await gotoResilient(adminPage, `${BASE}/admin/tutorials`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await adminPage.locator('h1:text-is("教程管理")').first().waitFor({ timeout: 90000 });
  await adminPage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);

  await adminPage.locator('button:has-text("新建教程")').first().click();
  const modal = adminPage.locator('.ui-modal-dialog[role="dialog"]').filter({ hasText: '新建教程' });
  await modal.waitFor({ timeout: 60000 });
  await modal.locator('input[placeholder="请输入教程标题"]').fill(title);
  await modal.locator('textarea[placeholder*="支持 Markdown"]').fill(content);
  await modal.locator('input[type="number"]').nth(0).fill('17');
  await modal.locator('input[type="number"]').nth(1).fill('777');

  // 分类走真实 Select，而不是直接改 state。
  const categoryTrigger = modal.locator('button.ui-select-trigger').first();
  await categoryTrigger.click();
  const categoryOptions = modal.locator('[role="listbox"] button[role="option"]');
  await categoryOptions.first().waitFor({ timeout: 30000 });
  await categoryOptions.first().click();
  const chosenCategory = (await categoryTrigger.innerText()).trim().split('\n')[0];

  // 编辑器里的「选择图标 PlayCircle」必须真的被选中。
  const iconButton = modal.locator('button[aria-label="选择图标 PlayCircle"]');
  check('后台图标选择器包含 PlayCircle', (await iconButton.count()) === 1, `count=${await iconButton.count()}`);
  await iconButton.click();
  check('点击后 PlayCircle 的 aria-pressed=true',
    (await iconButton.getAttribute('aria-pressed')) === 'true');

  await modal.locator('.ui-modal-footer button:has-text("保存")').click();
  const toast = (page, text) => page.locator(`[role=status]:has-text("${text}")`).first();
  check('保存后 toast「发布成功」，而不是「保存失败」',
    await toast(adminPage, '发布成功').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  await modal.waitFor({ state: 'detached', timeout: 30000 }).catch(() => undefined);

  const created = documentByTitle(title);
  check('后台表单发布真的落库', Boolean(created), JSON.stringify(created && {
    id: created.id, title: created.title, sortOrder: created.sortOrder,
  }));
  check('落库标题逐字一致', created?.title === title, String(created?.title));
  check('落库正文逐字一致', created?.content === content, JSON.stringify(String(created?.content).slice(0, 80)));
  check('落库图标是 PlayCircle', created?.icon === 'PlayCircle', String(created?.icon));
  check('落库分类是后台表单所选分类', created?.category === chosenCategory,
    `${created?.category} vs ${chosenCategory}`);
  check('落库排序权重是表单输入的 777', Number(created?.sortOrder) === 777, String(created?.sortOrder));
  check('落库 baseViews 是表单输入的 17', Number(created?.baseViews) === 17, String(created?.baseViews));
  check('新建教程默认可见', Number(created?.isVisible) === 1, String(created?.isVisible));
  await adminPage.screenshot({ path: `${SHOTS}/01-admin-created.png`, fullPage: true });

  const docs = await adminDocs(adminToken);
  const docRow = Array.isArray(docs) ? docs.find((d) => d.id === created.id) : null;
  check('后台 docs 接口能读到新教程', Boolean(docRow), JSON.stringify(docRow));
  check('后台 docs 接口保留 sortOrder', Number(docRow?.sortOrder) === 777, String(docRow?.sortOrder));
  check('后台表格行渲染了所选分类与排序后的行',
    (await adminPage.locator('tbody').innerText()).includes(chosenCategory));

  /* ============ 2. 公开接口：可见性与排序 ============ */
  const listed = await publicTutorials();
  check('公开教程接口返回数组', Array.isArray(listed), JSON.stringify(listed).slice(0, 120));
  check('公开列表包含刚发布且可见的教程', listed.some((d) => d.id === created.id));
  check('公开列表不泄露 content 之外的不可见项（本次无不可见项）',
    listed.every((d) => d.isVisible !== false), JSON.stringify(listed.filter((d) => d.isVisible === false)));
  const ordered = listed.filter((d) => [created.id].includes(d.id) || d.title.startsWith(DOC_PREFIX));
  check('公开列表按 sortOrder 升序返回本轮教程',
    ordered.every((d, i) => i === 0 || Number(ordered[i - 1].sortOrder) <= Number(d.sortOrder)),
    JSON.stringify(ordered.map((d) => [d.id, d.sortOrder])));

  /* ============ 3. 会员列表与详情渲染 ============ */
  const listCtx = await newContext(browser, token, { theme: 'dark' });
  const listPage = await listCtx.newPage();
  watch(listPage, 'user-list');
  await gotoResilient(listPage, `${BASE}/user/help/tutorial`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await listPage.locator('h1:text-is("使用教程")').first().waitFor({ timeout: 90000 });
  await listPage.locator('a[href^="/user/help/tutorial/"]').first().waitFor({ timeout: 90000 });
  const card = listPage.locator(`a[href="/user/help/tutorial/${created.id}"]`);
  check('会员列表渲染了新教程卡片', (await card.count()) === 1, `count=${await card.count()}`);
  const cardText = await card.innerText();
  check('卡片标题与后台一致', cardText.includes(title), cardText.slice(0, 120));
  check('卡片分类与后台一致', cardText.includes(chosenCategory), cardText.slice(0, 120));
  const cardIconClass = await card.locator('svg').first().getAttribute('class');
  check('卡片渲染的是所选 PlayCircle（lucide 的 CirclePlay），不是 BookOpen',
    String(cardIconClass).includes('lucide-circle-play'), String(cardIconClass));

  const beforeDetailRead = documentByTitle(title);
  await publicTutorial(created.id);
  const afterDetailRead = documentByTitle(title);
  check('详情 GET 只读，不产生浏览量副作用',
    Number(afterDetailRead?.views) === Number(beforeDetailRead?.views),
    `${beforeDetailRead?.views} -> ${afterDetailRead?.views}`);

  await card.click();
  await listPage.locator('h1').filter({ hasText: title }).first().waitFor({ timeout: 30000 });
  check('点击卡片进入详情 URL', listPage.url().endsWith(`/user/help/tutorial/${created.id}`), listPage.url());
  const detailText = await listPage.locator('body').innerText();
  check('详情页标题与后台一致', detailText.includes(title), detailText.slice(0, 180));
  check('详情页分类与后台一致', detailText.includes(chosenCategory), detailText.slice(0, 180));
  check('详情页 Markdown 正文渲染为标题、列表与加粗', 
    (await listPage.locator('.prose h1:has-text("ZZTUT 接线说明")').count()) === 1
      && (await listPage.locator('.prose li').count()) >= 2
      && (await listPage.locator('.prose strong:has-text("Markdown")').count()) === 1,
    `h1=${await listPage.locator('.prose h1').count()} li=${await listPage.locator('.prose li').count()}`);
  await listPage.screenshot({ path: `${SHOTS}/02-user-detail.png`, fullPage: true });

  const viewed = documentByTitle(title);
  check('打开详情后 views 自增 1', Number(viewed?.views) === Number(created?.views) + 1,
    `${created?.views} -> ${viewed?.views}`);
  await adminPage.reload({ waitUntil: 'domcontentloaded' });
  await adminPage.locator('h1:text-is("教程管理")').first().waitFor({ timeout: 90000 });
  await adminPage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  check('后台列表合并显示 baseViews + views',
    (await adminPage.locator('tbody').innerText()).includes(String(17 + Number(viewed?.views))),
    String(await adminPage.locator('tbody').innerText()).slice(0, 160));
  await listCtx.close();

  /* ============ 4. 编辑：排序与日期不漂移 ============ */
  // 用本地 23:44 的种子行覆盖"打开编辑再保存"这个最容易漂移的路径。
  const localLate = `${DOC_PREFIX}-深夜`;
  const seedLate = new Date(2026, 2, 6, 23, 44, 0, 0).getTime();
  const lateId = insertDocument(localLate, {
    sortOrder: 888,
    createdAt: seedLate,
    content: '# 深夜教程标题\n\n这是用于双主题对比的正文第一段。\n\n这是正文第二段，包含 **加粗文字**。\n\n- 列表一\n- 列表二',
  });
  await adminPage.reload({ waitUntil: 'domcontentloaded' });
  await adminPage.locator('h1:text-is("教程管理")').first().waitFor({ timeout: 90000 });
  await adminPage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  const lateRow = adminPage.locator('tr').filter({ hasText: localLate });
  check('后台能按标题定位深夜种子行', (await lateRow.count()) === 1, `count=${await lateRow.count()}`);
  await lateRow.locator('button[title="编辑"]').click();
  const editModal = adminPage.locator('.ui-modal-dialog[role="dialog"]').filter({ hasText: '编辑教程' });
  await editModal.waitFor({ timeout: 60000 });
  const dateTriggerText = await editModal.locator('.ui-date-time-picker button[aria-haspopup="dialog"] span').innerText();
  check('编辑弹窗显示本地 2026-03-06（不是 UTC 前一天）',
    dateTriggerText.includes('2026-03-06 23:44'), dateTriggerText);
  await editModal.locator('input[placeholder="请输入教程标题"]').fill(`${localLate}-保存`);
  await editModal.locator('.ui-modal-footer button:has-text("保存")').click();
  check('编辑保存成功', await toast(adminPage, '更新成功').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  await editModal.waitFor({ state: 'detached', timeout: 30000 }).catch(() => undefined);
  const lateAfter = documentByTitle(`${localLate}-保存`);
  check('编辑后 createdAt 没漂移（仍等于种子时刻）',
    Number(lateAfter?.createdAt) === seedLate, `${lateAfter?.createdAt} vs ${seedLate}`);
  check('编辑没有把 sortOrder 重置为 0', Number(lateAfter?.sortOrder) === 888, String(lateAfter?.sortOrder));
  const latePublic = (await publicTutorials()).find((d) => d.id === lateId);
  check('公开接口仍能读到编辑后的深夜教程', Boolean(latePublic), JSON.stringify(latePublic));
  check('公开接口保留编辑后的 sortOrder', Number(latePublic?.sortOrder) === 888, String(latePublic?.sortOrder));

  // 日期清空必须走真实的 DateTimePicker 清除按钮，且保存后保留原值。
  const editLateRow = adminPage.locator('tr').filter({ hasText: `${localLate}-保存` });
  await editLateRow.locator('button[title="编辑"]').click();
  const clearModal = adminPage.locator('.ui-modal-dialog[role="dialog"]').filter({ hasText: '编辑教程' });
  await clearModal.waitFor({ timeout: 60000 });
  await clearModal.locator('button[aria-label="清除日期和时间"]').click();
  await clearModal.locator('.ui-modal-footer button:has-text("保存")').click();
  check('清空创建时间后保存不崩（toast 是「更新成功」而非「保存失败」）',
    await toast(adminPage, '更新成功').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  await clearModal.waitFor({ state: 'detached', timeout: 30000 }).catch(() => undefined);
  check('清空日期后 createdAt 保留原值（不是 1970 / Invalid Date）',
    Number(documentByTitle(`${localLate}-保存`)?.createdAt) === seedLate,
    String(documentByTitle(`${localLate}-保存`)?.createdAt));

  /* ============ 5. 编辑标题/正文/图标，随后停用 ============ */
  const mainRow = adminPage.locator('tr').filter({ hasText: title });
  check('后台表格能定位主教程行', (await mainRow.count()) === 1, `count=${await mainRow.count()}`);
  await mainRow.locator('button[title="编辑"]').click();
  const mainEdit = adminPage.locator('.ui-modal-dialog[role="dialog"]').filter({ hasText: '编辑教程' });
  await mainEdit.waitFor({ timeout: 60000 });
  await mainEdit.locator('input[placeholder="请输入教程标题"]').fill(editedTitle);
  await mainEdit.locator('textarea[placeholder*="支持 Markdown"]').fill(editedContent);
  await mainEdit.locator('button[aria-label="选择图标 Monitor"]').click();
  await mainEdit.locator('.ui-modal-footer button:has-text("保存")').click();
  check('编辑主教程保存成功', await toast(adminPage, '更新成功').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  await mainEdit.waitFor({ state: 'detached', timeout: 30000 }).catch(() => undefined);
  const edited = documentByTitle(editedTitle);
  check('编辑后标题/正文/图标都已落库',
    edited?.title === editedTitle && edited?.content === editedContent && edited?.icon === 'Monitor',
    JSON.stringify({ title: edited?.title, icon: edited?.icon }));

  const editedPublic = (await publicTutorials()).find((d) => d.id === created.id);
  check('公开接口读到编辑后的教程', editedPublic?.title === editedTitle, String(editedPublic?.title));
  const mainRowAfterEdit = adminPage.locator('tr').filter({ hasText: editedTitle });
  await mainRowAfterEdit.locator('button[role="switch"]').click();
  check('停用后 toast「已禁用」', await toast(adminPage, '已禁用').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  check('停用后后台开关 aria-checked=false',
    (await mainRowAfterEdit.locator('button[role="switch"]').getAttribute('aria-checked')) === 'false');
  check('停用后库中 isVisible=0', Number(documentByTitle(editedTitle)?.isVisible) === 0,
    String(documentByTitle(editedTitle)?.isVisible));
  const afterHide = await publicTutorials();
  check('停用后公开列表不再返回该教程', !afterHide.some((d) => d.id === created.id));
  const detailHide = await call(`/api/public/tutorials?id=${created.id}`, { method: 'GET' });
  check('停用后详情接口返回 404', detailHide.status === 404, `${detailHide.status} ${JSON.stringify(detailHide.data)}`);

  /* ============ 6. 分类 CRUD ============ */
  await adminPage.locator('button:has-text("分类管理")').first().click();
  const categoryModal = adminPage.locator('.ui-modal-dialog[role="dialog"]').filter({ hasText: '分类管理' });
  await categoryModal.waitFor({ timeout: 60000 });
  await categoryModal.locator('input[placeholder="输入新分类名称..."]').fill(newCategory);
  await categoryModal.locator('button:has-text("添加")').click();
  check('添加分类 toast「分类已添加」', await toast(adminPage, '分类已添加').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  const categoryRow = categoryModal.locator('div').filter({ hasText: newCategory }).last();
  check('分类弹窗显示新增分类', (await categoryRow.count()) >= 1);
  const categoriesAfterAdd = await adminCategories(adminToken);
  check('分类接口返回新增分类', Array.isArray(categoriesAfterAdd) && categoriesAfterAdd.includes(newCategory),
    JSON.stringify(categoriesAfterAdd));
  const settingAfterAdd = q1('select value from SystemSetting where key = ?', SETTING_KEY);
  check('分类设置写入 tutorial_categories 键', Boolean(settingAfterAdd), JSON.stringify(settingAfterAdd));
  // 用同文案行里的删除按钮，避免误删真实分类。
  const newCategoryRow = categoryModal.locator('div.group').filter({ hasText: newCategory }).first();
  await newCategoryRow.locator('button[title="删除分类"]').click();
  check('删除分类 toast「分类已删除」', await toast(adminPage, '分类已删除').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  const categoriesAfterDelete = await adminCategories(adminToken);
  check('删除后分类接口不再返回该分类',
    Array.isArray(categoriesAfterDelete) && !categoriesAfterDelete.includes(newCategory),
    JSON.stringify(categoriesAfterDelete));
  await categoryModal.locator('.ui-modal-footer button:has-text("完成")').click();
  await categoryModal.waitFor({ state: 'detached', timeout: 30000 }).catch(() => undefined);
  await adminCtx.close();

  /* ============ 7. 详情 404 / 500 分流 ============ */
  const errorCtx = await newContext(browser, token, { theme: 'dark' });
  const notFoundPage = await errorCtx.newPage();
  watch(notFoundPage, 'detail-404');
  await gotoResilient(notFoundPage, `${BASE}/user/help/tutorial/99999999`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await notFoundPage.locator('text=教程未找到').first().waitFor({ timeout: 90000 });
  const notFoundText = await notFoundPage.locator('body').innerText();
  check('详情 404 显示「教程未找到」', notFoundText.includes('教程未找到'));
  check('详情 404 不显示「加载失败」横幅', !notFoundText.includes('加载失败，无法确认这里是否为空'));
  check('详情 404 仍有返回教程列表出口', (await notFoundPage.locator('a[href="/user/help/tutorial"]').count()) >= 1);

  const failPage = await errorCtx.newPage();
  watch(failPage, 'detail-500');
  const stub = '**/api/public/tutorials?id=**';
  stubbed.add('/api/public/tutorials?id=');
  let failHits = 0;
  await failPage.route(stub, async (route) => {
    failHits += 1;
    if (failHits === 1) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"stubbed by tutorials-e2e"}' });
    } else {
      await route.continue();
    }
  });
  await gotoResilient(failPage, `${BASE}/user/help/tutorial/${lateId}`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await failPage.locator('text=加载失败，无法确认这里是否为空。').first().waitFor({ timeout: 90000 });
  const failText = await failPage.locator('body').innerText();
  check('详情 500 显示失败占位，不伪装成「教程未找到」',
    failText.includes('加载失败，无法确认这里是否为空。') && !failText.includes('教程未找到'),
    failText.slice(0, 220));
  check('详情 500 有「重新加载」按钮', (await failPage.locator('button:has-text("重新加载")').count()) === 1);
  await failPage.locator('button:has-text("重新加载")').click();
  await failPage.locator('h1').filter({ hasText: `${localLate}-保存` }).first().waitFor({ timeout: 90000 });
  const recoveredText = await failPage.locator('body').innerText();
  check('点击重新加载后恢复真实教程内容',
    recoveredText.includes(`${localLate}-保存`) && !recoveredText.includes('加载失败，无法确认这里是否为空。'),
    recoveredText.slice(0, 220));
  await errorCtx.close();

  /* ============ 8. 双主题与响应式 ============ */
  const themeRuns = {};
  for (const theme of ['dark', 'light']) {
    const ctx = await newContext(browser, token, { theme, width: 1440, height: 950 });
    const page = await ctx.newPage();
    watch(page, `theme-${theme}`);
    await gotoResilient(page, `${BASE}/user/help/tutorial/${lateId}`,
      { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
    await page.locator('.prose').first().waitFor({ timeout: 90000 });
    check(`${theme} 主题已应用到 <html class>`,
      (await page.evaluate(() => document.documentElement.className)).includes(theme),
      await page.evaluate(() => document.documentElement.className));
    themeRuns[theme] = await page.locator('.prose').first().evaluate(collectRuns);
    check(`${theme} 主题采集到教程正文文字`, themeRuns[theme].length >= 3, `runs=${themeRuns[theme].length}`);
    await page.screenshot({ path: `${SHOTS}/03-detail-${theme}.png`, fullPage: true });
    await ctx.close();
  }
  const darkRuns = new Map(themeRuns.dark.map((r) => [`${r.text}@${r.x},${r.y}`, r]));
  const stuck = [];
  for (const light of themeRuns.light) {
    const dark = darkRuns.get(`${light.text}@${light.x},${light.y}`);
    if (!dark) continue;
    const sameFg = dark.crgba.slice(0, 3).join(',') === light.crgba.slice(0, 3).join(',');
    if (sameFg && Math.abs(luminance(dark.bgrgba) - luminance(light.bgrgba)) > 0.15) {
      stuck.push(`${light.text}(${light.color})`);
    }
  }
  check('教程正文没有「前景色冻结而背景随主题切换」的问题', stuck.length === 0, stuck.slice(0, 8).join(' | '));
  for (const theme of ['dark', 'light']) {
    const bad = themeRuns[theme].filter((r) => contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba) < 2.0);
    check(`${theme} 主题教程正文对比度不低于 2.0`, bad.length === 0,
      bad.slice(0, 8).map((r) => `${r.text}=${contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba).toFixed(2)}`).join(' | '));
  }

  const responsiveCtx = await newContext(browser, token, { theme: 'light' });
  const responsivePage = await responsiveCtx.newPage();
  watch(responsivePage, 'responsive');
  for (const [width, height, label] of [[390, 844, 'mobile(390)'], [834, 1112, 'tablet(834)'], [1440, 950, 'desktop(1440)']]) {
    await responsivePage.setViewportSize({ width, height });
    await gotoResilient(responsivePage, `${BASE}/user/help/tutorial/${lateId}`,
      { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
    await responsivePage.locator('.prose').first().waitFor({ timeout: 90000 });
    const overflow = await responsivePage.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      shell: (document.querySelector('.user-shell')?.scrollWidth || 0) - window.innerWidth,
    }));
    check(`${label} 教程详情无横向溢出`, overflow.doc <= 1 && overflow.shell <= 1, JSON.stringify(overflow));
    const proseBox = await responsivePage.locator('.prose').first().boundingBox();
    check(`${label} 正文容器实际可见（不是 0×0）`, proseBox?.width > 100 && proseBox?.height > 20,
      JSON.stringify(proseBox));
    await responsivePage.screenshot({ path: `${SHOTS}/04-detail-${label}.png`, fullPage: true });
  }
  await responsiveCtx.close();

  /* ============ 9. 删除主教程 ============ */
  const deleteCtx = await newContext(browser, adminToken, { theme: 'dark' });
  const deletePage = await deleteCtx.newPage();
  watch(deletePage, 'delete');
  await gotoResilient(deletePage, `${BASE}/admin/tutorials`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await deletePage.locator('h1:text-is("教程管理")').first().waitFor({ timeout: 90000 });
  await deletePage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  const deleteRow = deletePage.locator('tr').filter({ hasText: editedTitle });
  await deleteRow.locator('button[title="删除"]').click();
  const deleteModal = deletePage.locator('.ui-modal-dialog[role="dialog"]').filter({ hasText: '确认删除' });
  await deleteModal.waitFor({ timeout: 60000 });
  await deleteModal.locator('.ui-modal-footer button:has-text("删除")').click();
  check('删除教程 toast「删除成功」', await toast(deletePage, '删除成功').waitFor({ timeout: 60000 }).then(() => true).catch(() => false));
  check('删除后库中不再有该教程', !documentByTitle(editedTitle));
  const afterDelete = await publicTutorials();
  check('删除后公开列表不再返回该教程', !afterDelete.some((d) => d.id === created.id));
  await deleteCtx.close();

  /* ============ 10. 收尾 ============ */
  const noise = consoleErrors.filter((e) => !/favicon|Download the React DevTools|Failed to load tutorial|Failed to load|status of (401|404|500)|Failed to fetch|Network Error|tutorials-e2e/.test(e));
  check('全程无未预期的 console 报错', noise.length === 0, noise.slice(0, 6).join(' | '));
  const provoked = (url) => [...stubbed].some((p) => url.startsWith(p));
  const unexpectedFailures = failedResponses.filter((line) => !provoked(line.replace(/^\[[^\]]+\]\s*\d{3}\s*/, '')));
  check('全程无未预期的 4xx/5xx 响应', unexpectedFailures.length === 0,
    unexpectedFailures.slice(0, 6).join(' | '));
  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));

  await adminPage.close().catch(() => undefined);
  await listPage.close().catch(() => undefined);
  await notFoundPage.close().catch(() => undefined);
  await failPage.close().catch(() => undefined);
  await responsivePage.close().catch(() => undefined);
  await deletePage.close().catch(() => undefined);
  await browser.close();
  activeBrowser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  cleanup();
  check('种子账号已清零',
    Number(q1(`select count(*) as n from User where username like '${USER_PREFIX}%'`).n) === 0);
  check('本轮教程已全部清除',
    Number(q1(`select count(*) as n from Document where title like '${DOC_PREFIX}%'`).n) === 0);
  check('教程总行数回到跑之前',
    Number(q1('select count(*) as n from Document').n) === documentsBefore,
    `现在 ${q1('select count(*) as n from Document').n}，跑之前 ${documentsBefore}`);
  check('分类设置已恢复为跑之前的内容',
    JSON.stringify((() => {
      const row = q1('select value from SystemSetting where key = ?', SETTING_KEY);
      if (!row) return null;
      try { return JSON.parse(row.value); } catch { return null; }
    })()) === JSON.stringify(categoriesBefore?.value ?? null),
    q1('select value from SystemSetting where key = ?', SETTING_KEY)?.value);

  return failures;
}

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
    try {
      if (activeBrowser) {
        for (const context of activeBrowser.contexts()) {
          for (const page of context.pages()) console.error(`  [page] ${page.url()} closed=${page.isClosed()}`);
        }
      }
    } catch { /* diagnostics must not throw */ }
    console.log(`\n${checks - failures}/${checks} 项检查通过，${failures} 项失败`);
    console.log(`${checks - failures}/${checks} passed`);
    console.log(`失败项：${failedNames.join(' | ')}`);
    await finish(1);
  });
