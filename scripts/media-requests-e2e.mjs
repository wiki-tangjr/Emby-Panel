/**
 * 求片模块全链路 E2E。
 *
 * 覆盖：
 *  - 搜索 -> 提交对话框（空说明校验）-> 创建 -> toast
 *  - /mine 与 /plaza 立即回显
 *  - 无套餐门槛（页面 + API）
 *  - 重复提交保护
 *  - 广场与个人请求的 URL 筛选
 *  - 议题详情与返回
 *  - 影片限制 CRUD 后阻止求片
 *  - 用户限制 CRUD 后阻止提交
 *  - 管理状态更新写入处理记录
 *  - 删除最后一项后议题消失
 *  - 浅色 / 深色主题，桌面 / 平板 / 移动端
 *
 * 约束：只启动一个无头 Chromium，所有操作串行；零真实上游请求。
 * 运行：nice -n 15 node --no-warnings scripts/media-requests-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';

import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';
import { waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const USER = 'zz-speed-ui';
const PASS = 'SpeedUi2026!';
const ADMIN = 'zz-admin-ui';
const ADMIN_PASS = 'AdminUi2026!';
const NOPLAN = 'zz-speed-noplan';
const NOPLAN_PASS = 'NoPlan2026!';

/** 本轮所有合成媒体名都带这个前缀，teardown 用它兜底清库。 */
const PREFIX = `zz-mre2e-${Date.now().toString(36)}`;
const TITLE_1 = `${PREFIX}-缺片`;
const TITLE_2 = `${PREFIX}-第二轮`;

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/** 本轮创建的议题 / TMDB id，只用来收尾，不用于断言。 */
const created = { topics: new Set(), tmdbIds: new Set() };

/** 与 lib/media-requests.ts 的 syntheticId 保持一致。 */
function syntheticId(mediaType, keyword, index) {
  let hash = 2166136261;
  const raw = `${mediaType}|${keyword}`.toLowerCase();
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `x-${(hash >>> 0).toString(36)}-${index}`;
}

function topicByTitle(title) {
  return db.prepare('SELECT * FROM MediaRequestTopic WHERE title = ?').get(title);
}

function itemForTopic(topicId) {
  return db.prepare('SELECT * FROM MediaRequestItem WHERE topicId = ? ORDER BY createdAt DESC').get(topicId);
}

function countHandlingRecords(itemId) {
  return db.prepare('SELECT COUNT(*) AS count FROM MediaRequestHandlingRecord WHERE itemId = ?').get(itemId).count;
}

/** 只清理本轮前缀命中的夹具，绝不触碰用户已有数据。 */
function cleanupFixtures() {
  const topicIds = new Set(created.topics);
  for (const row of db.prepare('SELECT id FROM MediaRequestTopic WHERE title LIKE ?').all(`${PREFIX}%`)) {
    topicIds.add(row.id);
  }

  const ids = [...topicIds];
  if (ids.length) {
    const placeholders = ids.map(() => '?').join(',');
    db.prepare(
      `DELETE FROM MediaRequestHandlingRecord WHERE itemId IN (SELECT id FROM MediaRequestItem WHERE topicId IN (${placeholders}))`,
    ).run(...ids);
    db.prepare(`DELETE FROM MediaRequestItem WHERE topicId IN (${placeholders})`).run(...ids);
    db.prepare(`DELETE FROM MediaRequestTopic WHERE id IN (${placeholders})`).run(...ids);
  }

  const tmdbIds = [...created.tmdbIds];
  if (tmdbIds.length) {
    const placeholders = tmdbIds.map(() => '?').join(',');
    db.prepare(`DELETE FROM MediaRequestRestriction WHERE kind = 'title' AND tmdbId IN (${placeholders})`).run(...tmdbIds);
  }
  db.prepare("DELETE FROM MediaRequestRestriction WHERE kind = 'title' AND title LIKE ?").run(`${PREFIX}%`);
  db.prepare("DELETE FROM MediaRequestRestriction WHERE kind = 'user' AND userName = ?").run(USER);
}

/* ------------------------------- HTTP ------------------------------- */

async function api(path, { method = 'POST', body, token } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

function pickTokenCookie(headers) {
  const values = headers.getSetCookie?.() ?? [];
  const hit = values.find((value) => value.startsWith('token='));
  return hit ? hit.split(';')[0].replace(/^token=/, '') : null;
}

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, rememberMe: true }),
  });
  const token = pickTokenCookie(res.headers);
  if (!token) throw new Error(`${username} 登录没有下发 token cookie（status=${res.status}）`);
  return token;
}

/** dev 冷编译会把在飞的 POST body 冲掉；先用匿名请求把路由编译出来。 */
async function warmRoutes() {
  const paths = [
    '/api/auth/login',
    '/api/media-requests',
    '/api/media-requests/search',
    '/api/media-requests/topics/list',
    '/api/media-requests/mine/list',
    '/api/admin/media-requests/title-blocks',
    '/api/admin/media-requests/title-blocks/list',
    '/api/admin/media-requests/user-restrictions/list',
    '/api/admin/media-requests/items/__warm__/status',
    '/api/admin/media-requests/items/__warm__',
    '/api/admin/media-requests/topics/__warm__',
  ];
  for (const path of paths) {
    await fetch(BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => undefined);
  }
  await fetch(`${BASE}/api/media-requests/topics/__warm__`).catch(() => undefined);
}

/* ------------------------------ browser ------------------------------ */

async function goto(page, path) {
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => undefined);
}

async function expectToast(page, text, timeout = 10000) {
  const toast = page.getByText(text, { exact: true }).last();
  await toast.waitFor({ state: 'visible', timeout });
  return toast;
}

async function checkToast(name, page, text) {
  try {
    await expectToast(page, text);
    check(name, true);
  } catch (error) {
    check(name, false, String(error && error.message ? error.message : error).slice(0, 180));
  }
}

async function searchRow(page, title) {
  const row = page
    .locator('article')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    .first();
  await row.waitFor({ state: 'visible', timeout: 25000 });
  return row;
}

function mediaPayload(title) {
  return {
    request_type: 'missing',
    media_type: 'movie',
    tmdb_id: syntheticId('movie', title, 0),
    title,
    original_title: title,
    year: 2026,
    poster_path: '/assets/posters/p1a.jpg',
  };
}

async function main() {
  const releaseBlock = acquireUpstreamBlock('media-requests-e2e');
  assertUpstreamBlocked();
  const logStart = logMark();

  if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) {
    throw new Error(`dev server 未就绪：${BASE}`);
  }
  await warmRoutes();

  const userToken = await login(USER, PASS);
  const adminToken = await login(ADMIN, ADMIN_PASS);
  const noPlanToken = await login(NOPLAN, NOPLAN_PASS);

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });

  const userContext = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const adminContext = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const noPlanContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await userContext.addCookies([{ name: 'token', value: userToken, url: BASE }]);
  await adminContext.addCookies([{ name: 'token', value: adminToken, url: BASE }]);
  await noPlanContext.addCookies([{ name: 'token', value: noPlanToken, url: BASE }]);

  const userPage = await userContext.newPage();
  const adminPage = await adminContext.newPage();
  const noPlanPage = await noPlanContext.newPage();

  const consoleErrors = [];
  for (const [label, page] of [
    ['user', userPage],
    ['admin', adminPage],
    ['noplan', noPlanPage],
  ]) {
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`${label}: ${message.text().slice(0, 160)}`);
    });
    page.on('pageerror', (error) => consoleErrors.push(`${label}: PAGEERROR ${String(error).slice(0, 160)}`));
  }

  let topic1;
  let topic2;

  try {
    /* ---------------------- 1. 提交页：搜索 + 对话框 ---------------------- */
    await goto(userPage, '/user/help/media-requests');
    await userPage.getByRole('heading', { name: '求片反馈', exact: true }).waitFor({ timeout: 20000 });
    check('提交页渲染标题', true);

    await userPage.getByLabel('影片名称').fill(TITLE_1);
    await userPage.getByRole('button', { name: '搜索', exact: true }).click();
    const row1 = await searchRow(userPage, TITLE_1);
    check('提交页能搜到库外候选', true);

    await row1.getByRole('button', { name: '提交求片', exact: true }).click();
    const submitDialog = userPage.getByRole('dialog');
    await submitDialog.waitFor({ state: 'visible', timeout: 10000 });
    const textarea = submitDialog.locator('textarea').first();
    await textarea.fill('');
    await submitDialog.getByRole('button', { name: '确认提交', exact: true }).click();
    await checkToast('空说明被前端拦截', userPage, '请填写具体说明');

    await textarea.fill('E2E 第一轮求片说明');
    await submitDialog.getByRole('button', { name: '确认提交', exact: true }).click();
    await checkToast('求片提交成功 toast', userPage, '求片已提交');

    topic1 = topicByTitle(TITLE_1);
    if (!topic1) throw new Error(`提交后数据库没有议题：${TITLE_1}`);
    created.topics.add(topic1.id);
    created.tmdbIds.add(topic1.tmdbId);
    const item1 = itemForTopic(topic1.id);
    check(
      '创建结果落库',
      Boolean(item1) && item1.userId === 925 && item1.requestType === 'missing' && item1.status === 'pending',
      item1 ? `status=${item1.status}` : 'item missing',
    );

    /* ------------------------- 2. 无套餐门槛 ------------------------- */
    await goto(noPlanPage, '/user/help/media-requests');
    await noPlanPage.getByText('有效套餐用户可参与', { exact: true }).waitFor({ timeout: 20000 });
    check('无套餐页面显示订阅门槛', true);

    const noPlanApi = await api('/api/media-requests', {
      token: noPlanToken,
      body: { request_type: 'missing', content: '无套餐请求' },
    });
    check(
      '无套餐 API 返回业务失败',
      noPlanApi.status === 200 && noPlanApi.data?.ok === false && noPlanApi.data?.msg === '订阅已过期，请先续订套餐',
      JSON.stringify(noPlanApi.data).slice(0, 160),
    );

    /* --------------------- 3. 个人请求 / 广场回显 --------------------- */
    await goto(userPage, '/user/help/media-requests/mine');
    await userPage.getByRole('heading', { name: '个人请求', exact: true }).waitFor({ timeout: 20000 });
    await userPage.getByText(TITLE_1, { exact: true }).waitFor({ timeout: 20000 });
    check('个人请求页立即显示新请求', true);

    await goto(userPage, '/user/help/media-requests/plaza');
    await userPage.getByRole('heading', { name: '请求广场', exact: true }).waitFor({ timeout: 20000 });
    await userPage.getByText(TITLE_1, { exact: true }).waitFor({ timeout: 20000 });
    check('请求广场立即显示新议题', true);

    /* ----------------------- 4. 重复提交保护 ----------------------- */
    const duplicate = await api('/api/media-requests', {
      token: userToken,
      body: { ...mediaPayload(TITLE_1), content: '重复请求' },
    });
    check(
      '重复提交 API 返回保护提示',
      duplicate.data?.ok === false && duplicate.data?.msg === '已有未完成的同类请求，请先查看处理进度',
      JSON.stringify(duplicate.data).slice(0, 160),
    );

    await goto(userPage, '/user/help/media-requests');
    const duplicateSearch = await api('/api/media-requests/search', {
      token: userToken,
      body: { keyword: TITLE_1, request_type: 'missing', page: 1, page_size: 12 },
    });
    const duplicateCandidate = duplicateSearch.data?.data?.find((item) => item.title === TITLE_1);
    check(
      '搜索 API 返回未完成保护状态',
      duplicateCandidate?.existing_item?.status === 'pending' && duplicateCandidate?.blocked_reason === 'request_exists' && duplicateCandidate?.allowed_to_create === false,
      JSON.stringify(duplicateCandidate || duplicateSearch.data).slice(0, 200),
    );

    await userPage.getByLabel('影片名称').fill(TITLE_1);
    await userPage.getByRole('button', { name: '搜索', exact: true }).click();
    const duplicateRow = await searchRow(userPage, TITLE_1);
    await duplicateRow.getByText('待处理', { exact: true }).waitFor({ timeout: 10000 });
    await duplicateRow.getByRole('button', { name: '查看议题', exact: true }).waitFor({ timeout: 10000 });
    check('搜索结果阻止重复提交并提供议题入口', true);

    /* -------------------- 5. 广场 / 我的 URL 筛选 -------------------- */
    await goto(userPage, '/user/help/media-requests/plaza');
    await userPage.getByLabel('搜索媒体议题').fill(PREFIX);
    await userPage.getByRole('button', { name: '搜索', exact: true }).click();
    await userPage.waitForURL((url) => url.searchParams.get('q') === PREFIX, { timeout: 10000 });
    await userPage.getByRole('button', { name: '待处理', exact: true }).first().click();
    await userPage.waitForURL((url) => url.searchParams.get('status') === 'pending', { timeout: 10000 });
    await userPage.getByRole('combobox', { name: '全部类型' }).click();
    await userPage.getByRole('option', { name: '求片', exact: true }).click();
    await userPage.waitForURL((url) => url.searchParams.get('type') === 'missing', { timeout: 10000 });
    const plazaParams = new URL(userPage.url()).searchParams;
    check(
      '广场筛选写入 URL',
      plazaParams.get('q') === PREFIX && plazaParams.get('status') === 'pending' && plazaParams.get('type') === 'missing',
      userPage.url(),
    );

    await goto(userPage, '/user/help/media-requests/mine');
    await userPage.getByRole('button', { name: '待处理', exact: true }).first().click();
    await userPage.waitForURL((url) => url.searchParams.get('status') === 'pending', { timeout: 10000 });
    await userPage.getByRole('combobox', { name: '全部类型' }).click();
    await userPage.getByRole('option', { name: '求片', exact: true }).click();
    await userPage.waitForURL((url) => url.searchParams.get('type') === 'missing', { timeout: 10000 });
    const mineParams = new URL(userPage.url()).searchParams;
    check('个人请求筛选写入 URL', mineParams.get('status') === 'pending' && mineParams.get('type') === 'missing', userPage.url());

    /* ----------------------- 6. 议题详情与返回 ----------------------- */
    await goto(userPage, `/user/help/media-requests/topics/${topic1.id}`);
    await userPage.getByText(TITLE_1, { exact: true }).first().waitFor({ timeout: 20000 });
    await userPage.getByRole('button', { name: '返回请求列表' }).click();
    await userPage.waitForURL((url) => url.pathname.endsWith('/user/help/media-requests/plaza'), { timeout: 10000 });
    check('议题详情返回广场', true);

    /* --------------------- 7. 影片限制 CRUD + 阻止 --------------------- */
    await goto(adminPage, `/user/help/media-requests/topics/${topic1.id}`);
    await adminPage.getByRole('button', { name: '议题管理' }).waitFor({ timeout: 20000 });
    await adminPage.getByRole('button', { name: '议题管理' }).click();
    await adminPage.getByText('限制求片', { exact: true }).click();
    const titleBlockDialog = adminPage.getByRole('dialog');
    await titleBlockDialog.getByText('限制影片求片', { exact: true }).waitFor({ timeout: 10000 });
    await titleBlockDialog.getByRole('button', { name: '保存限制', exact: true }).click();
    await checkToast('影片限制创建成功 toast', adminPage, '影片求片限制已保存');
    const titleBlock = db.prepare("SELECT * FROM MediaRequestRestriction WHERE kind = 'title' AND tmdbId = ?").get(topic1.tmdbId);
    check('影片限制落库', Boolean(titleBlock), titleBlock ? titleBlock.reason : 'missing row');

    const blocked = await api('/api/media-requests', {
      token: userToken,
      body: { ...mediaPayload(TITLE_1), content: '被影片限制拦截' },
    });
    check(
      '影片限制阻止求片',
      blocked.data?.ok === false && blocked.data?.msg === '影片暂不符合入库条件',
      JSON.stringify(blocked.data).slice(0, 160),
    );

    await goto(adminPage, '/user/help/media-requests/title-blocks');
    await adminPage.getByRole('heading', { name: '求片限制', exact: true }).waitFor({ timeout: 20000 });
    const titleBlockRow = adminPage.locator('article').filter({ hasText: TITLE_1 }).first();
    await titleBlockRow.waitFor({ state: 'visible', timeout: 20000 });
    await titleBlockRow.getByRole('button', { name: '修改限制' }).click();
    const editTitleDialog = adminPage.getByRole('dialog');
    await editTitleDialog.locator('input').first().fill('E2E 修改后的影片限制原因');
    await editTitleDialog.getByRole('button', { name: '保存修改', exact: true }).click();
    await checkToast('影片限制修改成功 toast', adminPage, '求片限制已更新');
    const editedTitleBlock = db.prepare("SELECT * FROM MediaRequestRestriction WHERE kind = 'title' AND tmdbId = ?").get(topic1.tmdbId);
    check('影片限制修改落库', editedTitleBlock?.reason === 'E2E 修改后的影片限制原因', editedTitleBlock?.reason ?? 'missing');

    const blockedEdited = await api('/api/media-requests', {
      token: userToken,
      body: { ...mediaPayload(TITLE_1), content: '被修改后的影片限制拦截' },
    });
    check('修改后的影片限制仍然生效', blockedEdited.data?.msg === 'E2E 修改后的影片限制原因', JSON.stringify(blockedEdited.data).slice(0, 160));

    await titleBlockRow.getByRole('button', { name: '删除限制' }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: '确认删除', exact: true }).click();
    await checkToast('影片限制删除成功 toast', adminPage, '求片限制已删除');
    const deletedTitleBlock = db.prepare("SELECT * FROM MediaRequestRestriction WHERE kind = 'title' AND tmdbId = ?").get(topic1.tmdbId);
    check('影片限制删除落库', !deletedTitleBlock);

    const afterUnblock = await api('/api/media-requests', {
      token: userToken,
      body: { ...mediaPayload(TITLE_1), content: '限制解除后只应命中重复保护' },
    });
    check(
      '解除影片限制后回落到重复保护',
      afterUnblock.data?.msg === '已有未完成的同类请求，请先查看处理进度',
      JSON.stringify(afterUnblock.data).slice(0, 160),
    );

    /* --------------------- 8. 用户限制 CRUD + 阻止 --------------------- */
    await goto(adminPage, `/user/help/media-requests/topics/${topic1.id}`);
    await adminPage.getByRole('button', { name: '更多请求操作' }).click();
    await adminPage.getByText('限制用户', { exact: true }).click();
    const userBlockDialog = adminPage.getByRole('dialog');
    await userBlockDialog.getByText('限制用户提交', { exact: true }).waitFor({ timeout: 10000 });
    await userBlockDialog.locator('input').first().fill('E2E 用户限制原因');
    await userBlockDialog.getByRole('button', { name: '保存限制', exact: true }).click();
    await checkToast('用户限制创建成功 toast', adminPage, '已限制该用户 30 天');
    const userBlock = db.prepare("SELECT * FROM MediaRequestRestriction WHERE kind = 'user' AND userName = ?").get(USER);
    check('用户限制落库', Boolean(userBlock), userBlock ? userBlock.reason : 'missing row');

    const userBlocked = await api('/api/media-requests', {
      token: userToken,
      body: { request_type: 'missing', content: '被用户限制拦截' },
    });
    check(
      '用户限制阻止任何提交',
      userBlocked.data?.ok === false && userBlocked.data?.msg === 'E2E 用户限制原因',
      JSON.stringify(userBlocked.data).slice(0, 160),
    );

    await goto(adminPage, '/user/help/media-requests/user-restrictions');
    await adminPage.getByRole('heading', { name: '用户限制', exact: true }).waitFor({ timeout: 20000 });
    const userBlockRow = adminPage.locator('article').filter({ hasText: USER }).first();
    await userBlockRow.waitFor({ state: 'visible', timeout: 20000 });
    await userBlockRow.getByRole('button', { name: '修改限制' }).click();
    const editUserDialog = adminPage.getByRole('dialog');
    await editUserDialog.locator('input').first().fill('E2E 修改后的用户限制原因');
    await editUserDialog.getByRole('button', { name: '保存修改', exact: true }).click();
    await checkToast('用户限制修改成功 toast', adminPage, '用户限制已更新');
    const editedUserBlock = db.prepare("SELECT * FROM MediaRequestRestriction WHERE kind = 'user' AND userName = ?").get(USER);
    check('用户限制修改落库', editedUserBlock?.reason === 'E2E 修改后的用户限制原因', editedUserBlock?.reason ?? 'missing');

    await userBlockRow.getByRole('button', { name: '删除限制' }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: '确认删除', exact: true }).click();
    await checkToast('用户限制删除成功 toast', adminPage, '用户限制已删除');
    check('用户限制删除落库', !db.prepare("SELECT * FROM MediaRequestRestriction WHERE kind = 'user' AND userName = ?").get(USER));

    const createSecond = await api('/api/media-requests', {
      token: userToken,
      body: { ...mediaPayload(TITLE_2), content: 'E2E 第二轮请求说明' },
    });
    check('解除用户限制后可以重新提交', createSecond.data?.ok === true, JSON.stringify(createSecond.data).slice(0, 160));
    topic2 = topicByTitle(TITLE_2);
    if (topic2) {
      created.topics.add(topic2.id);
      created.tmdbIds.add(topic2.tmdbId);
    }

    /* ------------- 9. 管理状态更新 + 处理记录 + 删除最后一项 ------------- */
    await goto(adminPage, `/user/help/media-requests/topics/${topic1.id}`);
    const processCard = adminPage.getByRole('button', { name: '处理这条请求' }).first();
    await processCard.waitFor({ state: 'visible', timeout: 20000 });
    await processCard.click();
    const processDialog = adminPage.getByRole('dialog');
    await processDialog.getByText('处理请求', { exact: true }).waitFor({ timeout: 10000 });
    await processDialog.getByRole('group', { name: '目标状态' }).getByRole('button', { name: '处理中', exact: true }).click();
    await processDialog.getByRole('button', { name: '更新状态', exact: true }).click();
    await checkToast('管理端状态更新 toast', adminPage, '状态已更新');

    const updatedItem = itemForTopic(topic1.id);
    const recordCount = updatedItem ? countHandlingRecords(updatedItem.id) : 0;
    const latestRecord = updatedItem
      ? db.prepare('SELECT * FROM MediaRequestHandlingRecord WHERE itemId = ? ORDER BY createdAt DESC').get(updatedItem.id)
      : null;
    check(
      '状态更新与处理记录同事务落库',
      updatedItem?.status === 'processing' && recordCount === 1 && latestRecord?.toStatus === 'processing' && Boolean(latestRecord?.reason),
      `status=${updatedItem?.status ?? 'missing'} records=${recordCount}`,
    );

    await adminPage.getByRole('button', { name: '更多请求操作' }).click();
    await adminPage.getByText('删除请求项', { exact: true }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: '确认删除', exact: true }).click();
    await checkToast('删除最后一项 toast', adminPage, '请求项已删除');
    check('删除最后一项后议题消失', !db.prepare('SELECT id FROM MediaRequestTopic WHERE id = ?').get(topic1.id));

    const plazaAfterDelete = await api('/api/media-requests/topics/list', {
      token: userToken,
      body: { page: 1, page_size: 20, keyword: TITLE_1, sort_direction: 'desc' },
    });
    check('议题消失后广场不再返回', plazaAfterDelete.data?.ok === true && plazaAfterDelete.data?.data?.total === 0, JSON.stringify(plazaAfterDelete.data).slice(0, 160));

    /* ------------------- 10. 浅色 / 深色主题与响应式 ------------------- */
    await goto(userPage, '/user/help/media-requests/plaza');
    await userPage.evaluate(() => localStorage.setItem('theme', 'dark'));
    await userPage.reload({ waitUntil: 'domcontentloaded' });
    await userPage.waitForTimeout(500);
    const darkStyle = await userPage.evaluate(() => {
      const heading = document.querySelector('h1');
      return {
        dark: document.documentElement.classList.contains('dark'),
        color: heading ? getComputedStyle(heading).color : '',
        background: getComputedStyle(document.body).backgroundImage,
      };
    });
    await userPage.evaluate(() => localStorage.setItem('theme', 'light'));
    await userPage.reload({ waitUntil: 'domcontentloaded' });
    await userPage.waitForTimeout(500);
    const lightStyle = await userPage.evaluate(() => {
      const heading = document.querySelector('h1');
      return {
        dark: document.documentElement.classList.contains('dark'),
        color: heading ? getComputedStyle(heading).color : '',
        background: getComputedStyle(document.body).backgroundImage,
      };
    });
    check('深色主题生效', darkStyle.dark === true, JSON.stringify(darkStyle));
    check('浅色主题生效', lightStyle.dark === false, JSON.stringify(lightStyle));
    check(
      '主题切换改变文字与背景颜色',
      darkStyle.color !== lightStyle.color && darkStyle.background !== lightStyle.background,
      `dark=${darkStyle.color}/${darkStyle.background} light=${lightStyle.color}/${lightStyle.background}`,
    );

    for (const [label, width, height] of [
      ['桌面端', 1440, 950],
      ['平板端', 834, 1112],
      ['移动端', 390, 844],
    ]) {
      await userPage.setViewportSize({ width, height });
      await goto(userPage, '/user/help/media-requests/plaza');
      const overflow = await userPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const headingVisible = await userPage.getByRole('heading', { name: '请求广场', exact: true }).isVisible();
      check(`${label}广场无横向溢出且标题可见`, overflow <= 1 && headingVisible, `overflow=${overflow}`);
    }

    await userPage.setViewportSize({ width: 390, height: 844 });
    await goto(userPage, `/user/help/media-requests/topics/${topic2.id}`);
    const mobileTitleVisible = await userPage.getByText(TITLE_2, { exact: true }).first().isVisible();
    const mobileBackVisible = await userPage.getByRole('button', { name: '返回请求列表' }).isVisible();
    check('移动端议题详情可用', mobileTitleVisible && mobileBackVisible);

    /* --------------------------- 11. 收尾断言 --------------------------- */
    check(
      '浏览器控制台无错误',
      consoleErrors.length === 0,
      consoleErrors.slice(0, 3).join(' | '),
    );
  } finally {
    await userContext.close().catch(() => undefined);
    await adminContext.close().catch(() => undefined);
    await noPlanContext.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    cleanupFixtures();
    checkUpstreamIsolation({ logStart, check, requireTrace: false });
    releaseBlock();
  }
}

main()
  .catch((error) => {
    check('E2E 主流程未抛出异常', false, String(error && error.stack ? error.stack : error).slice(0, 400));
  })
  .finally(() => {
    cleanupFixtures();
    console.log(`${checks - failures}/${checks} passed`);
    process.exitCode = failures ? 1 : 0;
  });
