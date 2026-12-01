/**
 * Serial browser regression for fresh-account and same-browser watch history.
 * Uses two disposable local users; never signs in to or writes to upstream.
 * Run: nice -n 15 node scripts/media-account-isolation-e2e.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { gotoResilient, requestJsonResilient } from './lib/dev-nav.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const OUT = path.join(ROOT, 'output/playwright/media-account-isolation');
const RUN = `${Date.now()}-${randomBytes(4).toString('hex')}`;
const MOVIE = 'm-0001';
const TV = 'm-0039';
const SEASON = `${TV}-s01`;
const EPISODE = `${TV}:${SEASON}-ep-001`;
const NEXT_EPISODE = `${TV}:${SEASON}-ep-002`;
const accounts = ['a', 'b'].map((label) => ({ label: label.toUpperCase(), username: `zz-media-isolation-${RUN}-${label}`, password: randomBytes(24).toString('base64url'), id: null }));
const rows = [];
const errors = { console: [], page: [], http: [], expectedHttp: [], upstream: [] };
const pendingPageRequests = new Set();
const retiredPageRequests = new WeakSet();
let browser;
let db;
let planId;
let release = () => {};
const startedAt = new Date().toISOString();

function check(name, pass, detail = null) {
  rows.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'ok' : 'FAIL'} ${name}${detail === null ? '' : ` :: ${JSON.stringify(detail)}`}`);
}
function isCollectionItemsPath(url) {
  return /^\/api\/stream\/library\/collections\/[^/]+\/items$/.test(new URL(url).pathname);
}
function retirePendingPageRequests() {
  for (const request of pendingPageRequests) retiredPageRequests.add(request);
}
function expectedLogoutUnauthorized(response) {
  return response.status() === 401
    && isCollectionItemsPath(response.url())
    && retiredPageRequests.has(response.request());
}
function consoleErrorsForCheck() {
  // Chromium reports an expected retired-request 401 as generic resource
  // console noise. Keep all console errors when any unexpected HTTP error is
  // present; otherwise consume only the matching expected 401 count.
  if (errors.http.length > 0) return errors.console;
  let expected401 = errors.expectedHttp.filter(({ status }) => status === 401).length;
  return errors.console.filter((message) => {
    if (expected401 > 0 && /status of 401 \(Unauthorized\)/.test(message)) {
      expected401 -= 1;
      return false;
    }
    return true;
  });
}
function neutral(state) {
  return state?.played === false && state?.progress_pct === 0 && state?.position_ticks === 0;
}
function states(userId) {
  return db.prepare('SELECT itemId, mediaId, played, positionTicks, progressPct, cleared FROM MediaPlaybackState WHERE userId = ? ORDER BY itemId').all(userId);
}
function createFixtures() {
  db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 10000');
  const now = Date.now();
  planId = Number(db.prepare('INSERT INTO Plan (name, price, cycle, duration, traffic, features, createdAt, updatedAt) VALUES (?, 0, ?, 30, 100, ?, ?, ?)').run(`media-isolation-${RUN}`, 'monthly', '[]', now, now).lastInsertRowid);
  const insert = db.prepare('INSERT INTO User (username, password, role, planId, trafficUsed, trafficLimit, expireDate, createdAt, updatedAt) VALUES (?, ?, ?, ?, 0, 100, ?, ?, ?)');
  for (const account of accounts) {
    account.id = Number(insert.run(account.username, bcrypt.hashSync(account.password, 10), 'user', planId, now + 30 * 86400000, now, now).lastInsertRowid);
  }
  check('创建两个独立有效套餐账号', accounts.every(({ id }) => Number.isInteger(id) && id > 0) && accounts[0].id !== accounts[1].id);
}
function cleanup() {
  if (!db) return;
  const ids = accounts.map(({ id }) => id).filter(Number.isInteger);
  // These fixtures only create session/history rows. Include all userId tables
  // for asynchronous local login audit/notification records, using exact ids.
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { name } of tables) {
      const quoted = `"${name.replaceAll('"', '""')}"`;
      if (!db.prepare(`PRAGMA table_info(${quoted})`).all().some(({ name: column }) => column === 'userId')) continue;
      for (const id of ids) db.prepare(`DELETE FROM ${quoted} WHERE userId = ?`).run(id);
    }
    for (const account of accounts) {
      db.prepare("DELETE FROM AuthThrottle WHERE id = ? OR (id LIKE 'login-ip:%' AND substr(id, -?) = ?)").run(`login:${account.username}`, account.username.length + 1, `:${account.username}`);
      if (account.id !== null) db.prepare('DELETE FROM User WHERE id = ? AND username = ?').run(account.id, account.username);
    }
    if (planId !== undefined) db.prepare('DELETE FROM Plan WHERE id = ? AND name = ?').run(planId, `media-isolation-${RUN}`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const remaining = ids.reduce((sum, id) => sum + db.prepare('SELECT count(*) AS n FROM User WHERE id = ?').get(id).n + db.prepare('SELECT count(*) AS n FROM Session WHERE userId = ?').get(id).n + db.prepare('SELECT count(*) AS n FROM MediaPlaybackState WHERE userId = ?').get(id).n, 0);
  check('精确清理临时账号、会话、观看记录和套餐', remaining === 0 && (!planId || db.prepare('SELECT count(*) AS n FROM Plan WHERE id = ?').get(planId).n === 0), { remaining });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  release = acquireUpstreamBlock(`media-account-isolation-${RUN}`);
  assertUpstreamBlocked();
  createFixtures();
  browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => localStorage.setItem('site_locale', 'zh'));
  await context.route('**/*', (route) => {
    if (/uhdnow\.com|\/owner\/member/.test(route.request().url())) {
      errors.upstream.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('request', (request) => pendingPageRequests.add(request));
  page.on('requestfinished', (request) => pendingPageRequests.delete(request));
  page.on('requestfailed', (request) => pendingPageRequests.delete(request));
  page.on('console', (message) => { if (message.type() === 'error') errors.console.push(message.text()); });
  page.on('pageerror', (error) => errors.page.push(error.message));
  page.on('response', (response) => {
    if (response.status() < 400) return;
    const record = { status: response.status(), path: response.url().replace(BASE, '') };
    if (expectedLogoutUnauthorized(response)) errors.expectedHttp.push(record);
    else errors.http.push(record);
  });
  const api = (method, endpoint, data) => requestJsonResilient(context.request, `${BASE}${endpoint}`, { method, ...(data === undefined ? {} : { data }) }, { base: BASE });
  async function data(endpoint) {
    const result = await api('GET', endpoint);
    if (result.status !== 200 || result.body?.ok !== true) throw new Error(`GET ${endpoint}: HTTP ${result.status}, ${JSON.stringify(result.body)}`);
    return result.body.data;
  }
  async function login(account, previous = null) {
    if (previous) {
      // The old document can still have collection requests in flight when
      // logout revokes its session. Snapshot those requests before revocation
      // so their resulting 401s remain observable but do not fail this check.
      retirePendingPageRequests();
      const logout = await api('POST', '/api/auth/logout');
      check(`${previous.label} 退出登录`, logout.status === 200 && logout.body?.success === true);
      check(`${previous.label} 原会话已撤销`, db.prepare('SELECT count(*) AS n FROM Session WHERE userId = ?').get(previous.id).n === 0);
    }
    const response = await api('POST', '/api/auth/login', { username: account.username, password: account.password, rememberMe: true });
    check(`${account.label} 登录成功`, response.status === 200);
    if (response.status !== 200) throw new Error(`Fixture ${account.label} login HTTP ${response.status}`);
    const me = await api('GET', '/api/auth/me');
    check(`${account.label} 当前登录身份正确`, me.status === 200 && (me.body?.user?.id ?? me.body?.id) === account.id);
  }
  async function visit(endpoint) {
    const bootstrap = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/stream/me/state', { timeout: 90000 });
    const feed = endpoint === '/stream' ? page.waitForResponse((response) => new URL(response.url()).pathname === '/api/stream/me/playback-states', { timeout: 90000 }) : null;
    const [, response, feedResponse] = await Promise.all([
      gotoResilient(page, `${BASE}${endpoint}`, { waitUntil: 'domcontentloaded', timeout: 90000 }),
      bootstrap,
      feed,
    ]);
    const body = await response.json();
    if (response.status() !== 200 || !body.ok) throw new Error(`UI bootstrap failed on ${endpoint}`);
    if (feedResponse) {
      if (feedResponse.status() !== 200 || !(await feedResponse.json()).ok) throw new Error(`UI feed failed on ${endpoint}`);
    }
    await page.locator(endpoint === '/stream' ? 'section h2' : `[id="ep-${EPISODE}"]`).first().waitFor({ timeout: 60000 });
    // Response completion precedes React's state commit; two painted frames
    // settle it without treating a fixed sleep as evidence of hydration.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  async function refreshSessionInPlace(label, expectedLabel) {
    // A session changed in another tab is discovered on focus. Keep this
    // document alive to exercise account-bound caches as well as localStorage.
    const profile = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/me', { timeout: 90000 });
    const bootstrap = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/stream/me/state', { timeout: 90000 });
    const [, profileResponse, stateResponse] = await Promise.all([
      page.evaluate(() => window.dispatchEvent(new Event('focus'))), profile, bootstrap,
    ]);
    check(`${label} 原页面刷新登录态与观看状态成功`, profileResponse.ok() && stateResponse.ok());
    await page.locator(`[id="ep-${EPISODE}"] button[aria-label="${expectedLabel}"]`).waitFor({ timeout: 30000 });
    check(`${label} 无整页刷新时分集状态正确`, await page.locator(`[id="ep-${EPISODE}"] button[aria-label="${expectedLabel}"]`).count() === 1);
  }
  async function homeRows() {
    return page.evaluate(() => Object.fromEntries(['继续观看', '下一集'].map((label) => {
      const section = [...document.querySelectorAll('section')].find((node) => node.querySelector('h2')?.textContent?.trim() === label);
      return [label, section ? [...section.querySelectorAll('a[href^="/stream/"]')].map((link) => link.getAttribute('href')) : []];
    })));
  }
  async function emptyFeed(label) {
    const feed = await data('/api/stream/me/playback-states?page_size=100');
    check(`${label} 继续观看为空`, Array.isArray(feed.resume) && feed.resume.length === 0, { count: feed.resume?.length });
    check(`${label} 下一集为空`, Array.isArray(feed.next_up) && feed.next_up.length === 0, { count: feed.next_up?.length });
  }
  async function fresh(account) {
    const catalog = [];
    let total = 0;
    for (let pageNumber = 1; ; pageNumber += 1) {
      const result = await data(`/api/stream/library/search?page=${pageNumber}&page_size=200`);
      if (!Array.isArray(result.items) || !Number.isInteger(result.total)) throw new Error('Catalogue pagination contract missing');
      catalog.push(...result.items);
      total = result.total;
      if (catalog.length >= total) break;
      if (result.items.length === 0 || pageNumber > 100) throw new Error('Catalogue pagination did not advance');
    }
    check(`${account.label} 新账号完整目录无预置观看状态`, total > 0 && catalog.length === total && catalog.every((item) => neutral(item.user_state)), { checked: catalog.length, total, nonNeutral: catalog.filter((item) => !neutral(item.user_state)).map((item) => ({ id: item.id, state: item.user_state })) });
    const episodes = await data(`/api/stream/tv/${TV}/seasons/${SEASON}/episodes?page_size=200`);
    check(`${account.label} 新账号分集无预置观看状态`, episodes.items?.length >= 2 && episodes.items.every((item) => neutral(item.user_state)), { checked: episodes.items?.length, nonNeutral: episodes.items?.filter((item) => !neutral(item.user_state)).map((item) => ({ id: item.id, state: item.user_state })) });
    await emptyFeed(`${account.label} 新账号`);
    await visit('/stream');
    const visible = await homeRows();
    check(`${account.label} 新账号页面无继续观看和下一集`, visible['继续观看'].length === 0 && visible['下一集'].length === 0, visible);
  }
  const [a, b] = accounts;
  await login(a);
  await fresh(a);
  await login(b, a);
  await fresh(b);
  await login(a, b);

  const movie = await data(`/api/stream/movies/${MOVIE}`);
  if (!(movie.duration > 0)) throw new Error('Fixture movie duration missing');
  const ticks = Math.round(movie.duration * 0.3) * 1e7;
  const progress = await api('POST', '/api/stream/playback/progress', { item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: ticks });
  check('A 上报电影进度成功', progress.status === 200 && progress.body?.ok === true);
  const watched = await api('POST', '/api/stream/me/played', { item_type: 'episode', item_id: EPISODE });
  check('A 标记第一集已看成功', watched.status === 200 && watched.body?.ok === true);
  check('A 观看记录真实落库', states(a.id).some((row) => row.itemId === MOVIE && row.positionTicks === ticks && !row.played) && states(a.id).some((row) => row.itemId === EPISODE && row.played === 1), states(a.id));
  let feed = await data('/api/stream/me/playback-states?page_size=100');
  check('A 继续观看仅包含已上报电影', feed.resume.length === 1 && feed.resume[0].resume?.item_id === MOVIE, feed.resume.map((entry) => entry.resume?.item_id));
  check('A 下一集仅包含本剧第二集', feed.next_up.length === 1 && feed.next_up[0].next_up?.episode_id === NEXT_EPISODE, feed.next_up.map((entry) => entry.next_up?.episode_id));
  await visit('/stream');
  let visible = await homeRows();
  check('A 刷新后继续观看与下一集显示正确', visible['继续观看'].length === 1 && visible['继续观看'][0] === `/stream/movies/${MOVIE}` && visible['下一集'].length === 1 && visible['下一集'][0]?.startsWith(`/stream/tv/${TV}`), visible);
  await page.screenshot({ path: path.join(OUT, `${RUN}-a-history.png`), fullPage: false });
  await visit(`/stream/tv/${TV}`);
  const episodeToggle = () => page.locator(`[id="ep-${EPISODE}"] button[aria-label="标记已观看"], [id="ep-${EPISODE}"] button[aria-label="移除观看记录"]`);
  check('A 刷新分集仍为已观看', await episodeToggle().getAttribute('aria-label') === '移除观看记录');

  await login(b, a);
  await refreshSessionInPlace('切换 B', '标记已观看');
  await emptyFeed('B 在 A 观看后');
  await visit('/stream');
  visible = await homeRows();
  check('同一浏览器切到 B 页面不继承 A 历史', visible['继续观看'].length === 0 && visible['下一集'].length === 0, visible);
  await visit(`/stream/tv/${TV}`);
  check('B 分集仍未观看', await episodeToggle().getAttribute('aria-label') === '标记已观看');
  // Create and remove B's state through real controls: this exercises the
  // browser tombstone path that an API-only clear would miss.
  let mutation = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/stream/me/played' && response.request().method() === 'POST');
  await episodeToggle().click();
  let mutationResponse = await mutation;
  check('B 页面标记已看成功', mutationResponse.ok() && (await mutationResponse.json()).ok === true);
  await page.locator(`[id="ep-${EPISODE}"] button[aria-label="移除观看记录"]`).waitFor();
  mutation = page.waitForResponse((response) => new URL(response.url()).pathname.startsWith('/api/stream/me/played/episode/') && response.request().method() === 'DELETE');
  await episodeToggle().click();
  mutationResponse = await mutation;
  check('B 页面移除观看记录成功', mutationResponse.ok() && (await mutationResponse.json()).ok === true);
  await page.locator(`[id="ep-${EPISODE}"] button[aria-label="标记已观看"]`).waitFor();
  check('B 清除留下本账号墓碑', states(b.id).some((row) => row.itemId === EPISODE && row.cleared === 1), states(b.id));
  check('B 清除没有改动 A 数据', states(a.id).some((row) => row.itemId === EPISODE && row.played === 1 && row.cleared === 0));
  await emptyFeed('B 清除后');
  await login(a, b);
  await refreshSessionInPlace('切回 A', '移除观看记录');
  await visit(`/stream/tv/${TV}`);
  check('同一浏览器切回 A 不受 B 墓碑影响', await episodeToggle().getAttribute('aria-label') === '移除观看记录');
  check('A 分集仍显示已观看角标', (await page.locator(`[id="ep-${EPISODE}"]`).innerText()).includes('已观看'));
  const preserved = await data(`/api/stream/tv/${TV}/seasons/${SEASON}/episodes?page_size=200`);
  check('A API 保留个人已看状态', preserved.items.find((item) => item.id === EPISODE)?.user_state?.played === true);

  for (const [type, id] of [['movie', MOVIE], ['tv', TV]]) {
    const result = await api('DELETE', `/api/stream/me/played/${type}/${encodeURIComponent(id)}`);
    check(`A 清除 ${type} 历史成功`, result.status === 200 && result.body?.ok === true);
  }
  await emptyFeed('A 清除并刷新前');
  await visit('/stream');
  visible = await homeRows();
  check('A 清除后刷新不恢复预置历史', visible['继续观看'].length === 0 && visible['下一集'].length === 0, visible);
  check('A 清除后电影 API 回到未观看零进度', neutral((await data(`/api/stream/movies/${MOVIE}`)).user_state));
  const clearedEpisodes = await data(`/api/stream/tv/${TV}/seasons/${SEASON}/episodes?page_size=200`);
  check('A 清除后全部分集回到未观看零进度', clearedEpisodes.items.length > 0 && clearedEpisodes.items.every((item) => neutral(item.user_state)));
  await visit(`/stream/tv/${TV}`);
  check('A 清除后刷新分集为未观看', await episodeToggle().getAttribute('aria-label') === '标记已观看');
  await page.screenshot({ path: path.join(OUT, `${RUN}-a-cleared.png`), fullPage: false });
  assertUpstreamBlocked();
  check('服务端上游熔断在测试结束时仍有效', true);
}

try {
  await main();
} catch (error) {
  check('测试完整执行', false, String(error.stack || error));
} finally {
  await browser?.close().catch((error) => check('关闭测试浏览器', false, error.message));
  try { cleanup(); } catch (error) { check('清理测试数据', false, String(error.stack || error)); }
  try { db?.close(); } finally { release(); }
  const visibleConsoleErrors = consoleErrorsForCheck();
  check('浏览器无控制台错误', visibleConsoleErrors.length === 0, visibleConsoleErrors);
  check('浏览器无页面异常', errors.page.length === 0, errors.page);
  check('浏览器无 HTTP 错误', errors.http.length === 0, errors.http);
  check('浏览器没有上游请求', errors.upstream.length === 0, errors.upstream);
  const report = { run: RUN, base: BASE, startedAt, finishedAt: new Date().toISOString(), checks: rows.length, failures: rows.filter((row) => !row.pass).length, assertions: rows, errors };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${RUN}.json`), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(OUT, 'latest.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`${report.checks} checks, ${report.failures} failures\nReport: ${path.join(OUT, `${RUN}.json`)}`);
  process.exitCode = report.failures ? 1 : 0;
}
