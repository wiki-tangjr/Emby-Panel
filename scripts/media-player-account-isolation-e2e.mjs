/**
 * Real WebPlayer storage/report isolation; one serial Chromium context.
 * Run: nice -n 15 node scripts/media-player-account-isolation-e2e.mjs
 * The bundled 10-second clip is required; no media/config rows are replaced.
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
const OUT = path.join(ROOT, 'output/playwright/media-player-account-isolation');
const RUN = `${Date.now()}-${randomBytes(4).toString('hex')}`;
const MOVIE = 'm-0001';
const POS_PREFIX = 'shiyu_player_pos:';
const accounts = ['a', 'b'].map((label) => ({ label: label.toUpperCase(), username: `zz-player-isolation-${RUN}-${label}`, password: randomBytes(24).toString('base64url'), id: null }));
const rows = [];
const errors = { console: [], page: [], http: [], upstream: [] };
const playbackRequests = [];
let browser;
let db;
let planId;
let release = () => {};
const startedAt = new Date().toISOString();

function check(name, pass, detail = null) {
  rows.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'ok' : 'FAIL'} ${name}${detail === null ? '' : ` :: ${JSON.stringify(detail)}`}`);
}
function states(userId) {
  return db.prepare('SELECT itemId, mediaId, played, positionTicks, progressPct, cleared, updatedAt FROM MediaPlaybackState WHERE userId = ? ORDER BY itemId').all(userId);
}

/**
 * Chromium reports a sendBeacon upload as a `ping` request.  Once the
 * document navigates, Playwright can emit `net::ERR_ABORTED` for that request
 * even though the browser handed it to the network service and the server
 * committed it.  Treat that transport event as success only when the row
 * changed to the exact payload; a genuinely canceled request still fails the
 * check below.
 */
function beaconPersisted(entry, row, previous) {
  // `sendBeacon` is deliberately one-way: Chromium exposes a `ping` request
  // with no response/finished event even after the server has committed it.
  // The server row is the authoritative acknowledgement for that transport.
  return entry.resourceType === 'ping'
    && row?.itemId === entry.payload?.item_id
    && Number(row.positionTicks) === Number(entry.payload?.position_ticks)
    && Number(row.updatedAt) > Number(previous?.updatedAt ?? 0);
}

function terminalRequestPersisted(entry, row, previous) {
  return (entry.failed === null && entry.finishedAt !== null) || beaconPersisted(entry, row, previous);
}

function terminalRequestSucceeded(entry, row, previous) {
  return (entry.responseStatus === 200 && entry.responseBody?.ok === true) || beaconPersisted(entry, row, previous);
}

function createFixtures() {
  db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 10000');
  const now = Date.now();
  planId = Number(db.prepare('INSERT INTO Plan (name, price, cycle, duration, traffic, features, createdAt, updatedAt) VALUES (?, 0, ?, 30, 100, ?, ?, ?)').run(`player-isolation-${RUN}`, 'monthly', '[]', now, now).lastInsertRowid);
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
    if (planId !== undefined) db.prepare('DELETE FROM Plan WHERE id = ? AND name = ?').run(planId, `player-isolation-${RUN}`);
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
  release = acquireUpstreamBlock(`media-player-account-isolation-${RUN}`);
  assertUpstreamBlocked();
  createFixtures();
  browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  // Keep network evidence on the context, which survives router.back() to a
  // previous document. A missing response alone must not conceal a canceled
  // final write, or count as proof that it reached the server.
  const requestRecords = new Map();
  context.on('request', (request) => {
    const endpoint = new URL(request.url()).pathname;
    if (request.method() !== 'POST' || !endpoint.startsWith('/api/stream/playback/')) return;
    const record = { endpoint, resourceType: request.resourceType(), startedAt: Date.now(), payload: request.postDataJSON(), responseStatus: null, responseBody: null, finishedAt: null, failed: null };
    playbackRequests.push(record);
    requestRecords.set(request, record);
  });
  context.on('response', async (response) => {
    const record = requestRecords.get(response.request());
    if (!record) return;
    record.responseStatus = response.status();
    try { record.responseBody = await response.json(); } catch (error) { record.responseReadError = error.message; }
  });
  context.on('requestfinished', (request) => {
    const record = requestRecords.get(request);
    if (record) record.finishedAt = Date.now();
  });
  context.on('requestfailed', (request) => {
    const record = requestRecords.get(request);
    if (record) record.failed = { at: Date.now(), message: request.failure()?.errorText || 'unknown request failure' };
  });
  await context.addInitScript(() => {
    localStorage.setItem('site_locale', 'zh');
    // Capture native decode/play events before the automation can race past
    // initial currentTime. This does not seek, mute, pause or fake playback.
    window.__playerObservations = [];
    window.__playerEnded = [];
    document.addEventListener('playing', (event) => {
      if (event.target instanceof HTMLVideoElement) {
        const video = event.target;
        window.__playerObservations.push({ currentTime: video.currentTime, duration: video.duration, width: video.videoWidth, source: video.currentSrc });
      }
    }, true);
    document.addEventListener('ended', (event) => {
      if (event.target instanceof HTMLVideoElement) {
        const video = event.target;
        window.__playerEnded.push({ currentTime: video.currentTime, duration: video.duration, ended: video.ended });
      }
    }, true);
  });
  await context.route('**/*', (route) => {
    if (/uhdnow\.com|\/owner\/member/.test(route.request().url())) {
      errors.upstream.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('console', (message) => { if (message.type() === 'error') errors.console.push(message.text()); });
  page.on('pageerror', (error) => errors.page.push(error.message));
  page.on('response', (response) => { if (response.status() >= 400) errors.http.push({ status: response.status(), path: response.url().replace(BASE, '') }); });
  const api = (method, endpoint, data) => requestJsonResilient(context.request, `${BASE}${endpoint}`, { method, ...(data === undefined ? {} : { data }) }, { base: BASE });
  async function login(account, previous = null) {
    if (previous) {
      const result = await api('POST', '/api/auth/logout');
      check(`${previous.label} 退出登录成功`, result.status === 200 && result.body?.success === true);
    }
    const result = await api('POST', '/api/auth/login', { username: account.username, password: account.password, rememberMe: true });
    check(`${account.label} 本地账号登录成功`, result.status === 200);
    if (result.status !== 200) throw new Error(`Fixture ${account.label} login HTTP ${result.status}`);
    const me = await api('GET', '/api/auth/me');
    check(`${account.label} 当前会话身份正确`, me.status === 200 && me.body?.user?.id === account.id);
  }
  const [a, b] = accounts;
  const legacyKey = `${POS_PREFIX}${MOVIE}`;
  const aKey = `${POS_PREFIX}${a.id}:${MOVIE}`;
  const bKey = `${POS_PREFIX}${b.id}:${MOVIE}`;
  await login(a);
  const movieResponse = await api('GET', `/api/stream/movies/${MOVIE}`);
  const movie = movieResponse.body?.data;
  if (movieResponse.status !== 200 || !movieResponse.body?.ok || !(movie?.duration > 0)) throw new Error('Fixture movie unavailable');
  const aProgress = await api('POST', '/api/stream/playback/progress', { item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: Math.round(movie.duration * 0.4) * 1e7 });
  check('A 拥有独立服务端进度', aProgress.status === 200 && aProgress.body?.ok === true && states(a.id).some((row) => row.positionTicks > 0));
  const aBaseline = JSON.stringify(states(a.id));
  await gotoResilient(page, `${BASE}/api/ping`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ legacyKey, aKey, bKey }) => {
    localStorage.setItem(legacyKey, '6');
    localStorage.setItem(aKey, '7');
    localStorage.removeItem(bKey);
  }, { legacyKey, aKey, bKey });
  await login(b, a);
  db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ?').run(b.id);
  check('B 初始无服务端播放记录', states(b.id).length === 0);

  async function settledPlaybackState(offset, label, previousRow = null) {
    // Wait for every tail report, then observe a quiet window with unchanged
    // DB and transport state. Two DB reads bracket GET so a concurrent write
    // cannot be mistaken for an inconsistent API timestamp. A keepalive
    // sendBeacon has no response event, so its matching server row is the
    // terminal transport acknowledgement.
    const deadline = Date.now() + 30000;
    let stableSince = Date.now();
    let previous = '';
    while (Date.now() < deadline) {
      const pending = playbackRequests.slice(offset);
      const current = states(b.id).find((row) => row.itemId === MOVIE) ?? null;
      const fingerprint = JSON.stringify({ current, pending });
      if (fingerprint !== previous) {
        previous = fingerprint;
        stableSince = Date.now();
      }
      const complete = pending.every((entry) =>
        entry.failed
        || (entry.finishedAt !== null && (entry.responseBody !== null || entry.responseReadError))
        || beaconPersisted(entry, current, previousRow)
      );
      if (complete && Date.now() - stableSince >= 750) {
        const requestsBeforeRead = JSON.stringify(pending);
        const beforeRead = states(b.id).find((row) => row.itemId === MOVIE) ?? null;
        const roundTrip = await api('GET', '/api/stream/me/state');
        const afterRead = states(b.id).find((row) => row.itemId === MOVIE) ?? null;
        const persisted = roundTrip.body?.data?.states?.find((row) => row.item_id === MOVIE) ?? null;
        if (JSON.stringify(beforeRead) === JSON.stringify(afterRead) && JSON.stringify(playbackRequests.slice(offset)) === requestsBeforeRead) {
          check(`${label} 所有播放上报进入终态且数据库稳定`, true, { requests: pending.length, quietMs: Date.now() - stableSince });
          check(`${label} 稳定后API和数据库终态一致`, roundTrip.status === 200 && roundTrip.body?.ok === true && persisted?.position_ticks === afterRead?.positionTicks && persisted?.played === Boolean(afterRead?.played) && persisted?.progress_pct === afterRead?.progressPct && new Date(persisted?.updated_at).getTime() === Number(afterRead?.updatedAt), { database: afterRead, api: persisted });
          return { row: afterRead, persisted, requests: playbackRequests.slice(offset) };
        }
        stableSince = Date.now();
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    check(`${label} 所有播放上报进入终态且数据库稳定`, false, playbackRequests.slice(offset));
    throw new Error(`${label}: playback reports did not settle`);
  }

  async function playAndVerify(label) {
    const title = await api('GET', `/api/stream/movies/${MOVIE}`);
    check(`${label} 服务端明确返回零播放位置`, title.body?.ok === true && title.body.data.user_state.position_ticks === 0 && title.body.data.user_state.played === false, title.body?.data?.user_state);
    const bootstrap = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/stream/me/state', { timeout: 90000 });
    const [, bootResponse] = await Promise.all([
      gotoResilient(page, `${BASE}/stream/play?media=${MOVIE}`, { waitUntil: 'domcontentloaded', timeout: 90000 }), bootstrap,
    ]);
    check(`${label} 播放页读取本账号状态成功`, bootResponse.ok() && (await bootResponse.json()).ok === true);
    const start = page.locator('[data-preplay-action="start"]');
    await start.waitFor({ timeout: 60000 });
    check(`${label} 显示开始播放而非续播入口`, await page.locator('[data-preplay-action="resume"]').count() === 0 && (await start.innerText()).includes('开始播放'));
    await start.click();
    await page.waitForFunction(() => window.__playerObservations?.length > 0, undefined, { timeout: 45000 });
    const first = await page.evaluate(() => window.__playerObservations[0]);
    check(`${label} 真实视频已解码且使用本地10秒片源`, first.width > 0 && first.duration >= 9 && first.duration <= 11 && new URL(first.source).pathname === '/assets/demo/bbb-720-10s.mp4', first);
    check(`${label} 初始播放位置低于2秒`, first.currentTime >= 0 && first.currentTime < 2, { currentTime: first.currentTime });
    // savePosition intentionally ignores <=1 second, so let the native clock
    // advance before pausing through the real player's visible control.
    await page.waitForFunction(() => {
      const video = document.querySelector('video');
      return video && !video.paused && video.currentTime >= 1.3;
    }, undefined, { timeout: 20000 });
    await page.mouse.move(500, 900);
    const report = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/stream/playback/progress' && response.request().method() === 'POST', { timeout: 30000 });
    await page.getByRole('button', { name: '暂停 (空格)', exact: true }).click();
    const saved = await report;
    check(`${label} 暂停触发真实进度上报`, saved.ok() && (await saved.json()).ok === true);
    const video = await page.locator('video').evaluate((node) => ({ paused: node.paused, currentTime: node.currentTime, duration: node.duration }));
    check(`${label} 视频正常播放后暂停`, video.paused && video.currentTime > 1 && video.currentTime < 3, video);
    const storage = await page.evaluate(({ legacyKey, aKey, bKey }) => ({ legacy: localStorage.getItem(legacyKey), a: localStorage.getItem(aKey), b: localStorage.getItem(bKey) }), { legacyKey, aKey, bKey });
    check(`${label} 仅保存B账号的播放key`, Number(storage.b) >= 1 && Number(storage.b) <= 2 && storage.legacy === '6' && storage.a === '7', { keys: { legacyKey, aKey, bKey }, values: storage });
    const bState = states(b.id).find((row) => row.itemId === MOVIE);
    check(`${label} 上报归属B且保留有效进度`, !!bState && bState.positionTicks > 0 && bState.progressPct > 0 && bState.progressPct < 30 && bState.played === 0 && bState.cleared === 0, bState);
    check(`${label} A账号服务端进度完全不变`, JSON.stringify(states(a.id)) === aBaseline, states(a.id));
    await page.screenshot({ path: path.join(OUT, `${RUN}-${label}.png`), fullPage: false });
    const beforeExit = states(b.id).find((row) => row.itemId === MOVIE);
    const requestOffset = playbackRequests.length;
    const exitStartedAt = Date.now();
    await page.getByRole('button', { name: '退出播放', exact: true }).click();
    await page.waitForURL(`${BASE}/api/ping`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    check(`${label} 普通历史回退完成跨文档导航`, new URL(page.url()).pathname === '/api/ping');
    await page.locator('video').waitFor({ state: 'detached', timeout: 30000 });
    const settled = await settledPlaybackState(requestOffset, `${label} 退出后`, beforeExit);
    const stopped = settled.requests.filter((entry) => entry.endpoint === '/api/stream/playback/stopped');
    const afterExit = settled.row;
    check(`${label} 退出确实发出本影片stopped请求`, stopped.length > 0 && stopped.every((entry) => entry.payload?.item_id === MOVIE && entry.payload?.position_ticks > 0), stopped);
    check(`${label} 跨文档导航后stopped上报可靠落库`, stopped.length > 0 && stopped.every((entry) => terminalRequestPersisted(entry, afterExit, beforeExit)), stopped);
    check(`${label} 退出上报得到业务成功响应或Beacon落库确认`, stopped.some((entry) => terminalRequestSucceeded(entry, afterExit, beforeExit)), stopped);
    check(`${label} 显式退出只有一次终态上报`, stopped.length === 1, { stoppedCount: stopped.length });
    check(`${label} 退出后数据库确实发生新写入`, !!afterExit && Number(afterExit.updatedAt) > Number(beforeExit?.updatedAt) && Number(afterExit.updatedAt) >= exitStartedAt && stopped.some((entry) => entry.payload?.position_ticks === afterExit.positionTicks), { before: beforeExit, after: afterExit, exitStartedAt });
    check(`${label} 跨文档回退后仍为B的未完成播放记录`, settled.persisted?.item_id === MOVIE && settled.persisted?.played === false && settled.persisted?.position_ticks > 0 && afterExit?.cleared === 0, settled.persisted);
    check(`${label} 退出写入没有污染A账号`, JSON.stringify(states(a.id)) === aBaseline);
  }

  await playAndVerify('旧key和A进度隔离');
  const clear = await api('DELETE', `/api/stream/me/played/movie/${MOVIE}`);
  check('B 服务端清除已有进度成功', clear.status === 200 && clear.body?.ok === true && states(b.id).some((row) => row.itemId === MOVIE && row.cleared === 1));
  await page.evaluate(({ bKey }) => localStorage.setItem(bKey, '6'), { bKey });
  await playAndVerify('服务端零覆盖B旧缓存');

  const clearBeforeEnded = await api('DELETE', `/api/stream/me/played/movie/${MOVIE}`);
  check('完整播放前清除B进度成功', clearBeforeEnded.status === 200 && clearBeforeEnded.body?.ok === true);
  const endedOffset = playbackRequests.length;
  await gotoResilient(page, `${BASE}/stream/play?media=${MOVIE}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.locator('[data-preplay-action="start"]').waitFor({ timeout: 60000 });
  await page.locator('[data-preplay-action="start"]').click();
  await page.waitForFunction(() => window.__playerObservations?.length > 0, undefined, { timeout: 45000 });
  const completeStart = await page.evaluate(() => window.__playerObservations[0]);
  check('完整播放从本地10秒片源开头开始', completeStart.currentTime < 2 && completeStart.duration >= 9 && completeStart.duration <= 11 && completeStart.width > 0, completeStart);
  // Let the native decoder reach ended without changing currentTime/rate or
  // synthesizing media events. This verifies the real WebPlayer finish path.
  await page.waitForFunction(() => window.__playerEnded?.length > 0, undefined, { timeout: 30000 });
  const ended = await page.evaluate(() => window.__playerEnded[0]);
  check('真实视频自然播放到ended', ended.ended === true && Math.abs(ended.currentTime - ended.duration) < 0.05, ended);
  const finishedState = await settledPlaybackState(endedOffset, '完整播放结束');
  const finished = finishedState.requests.filter((entry) => entry.endpoint === '/api/stream/playback/finished');
  check('自然结束只发出一次成功finished上报', finished.length === 1 && finished[0].responseStatus === 200 && finished[0].responseBody?.ok === true && finished[0].failed === null, finished);
  check('结束后B数据库为已观看且进度100%', finishedState.row?.played === 1 && finishedState.row?.progressPct === 100 && finishedState.row?.positionTicks === movie.duration * 1e7 && finishedState.row?.cleared === 0, finishedState.row);
  check('自然结束清理B的本地续播位置', await page.evaluate((key) => localStorage.getItem(key), bKey) === null);
  const endedExitOffset = playbackRequests.length;
  const endedBeforeExit = states(b.id).find((row) => row.itemId === MOVIE);
  await page.mouse.move(500, 900);
  await page.getByRole('button', { name: '退出播放', exact: true }).click();
  await page.waitForURL(`${BASE}/api/ping`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const afterEndedExit = await settledPlaybackState(endedExitOffset, 'ended后退出', endedBeforeExit);
  check('ended后退出只发送一次成功finished且没有stopped', afterEndedExit.requests.length === 1 && afterEndedExit.requests[0].endpoint === '/api/stream/playback/finished' && terminalRequestSucceeded(afterEndedExit.requests[0], afterEndedExit.row, endedBeforeExit), afterEndedExit.requests);
  check('ended后跨文档退出仍保留B已观看终态', afterEndedExit.row?.played === 1 && afterEndedExit.row?.progressPct === 100 && afterEndedExit.row?.positionTicks === movie.duration * 1e7 && afterEndedExit.persisted?.played === true, afterEndedExit.row);
  const finalFeed = await api('GET', '/api/stream/me/playback-states?page_size=100');
  check('ended后退出不让已看电影回到继续观看', finalFeed.status === 200 && finalFeed.body?.ok === true && Array.isArray(finalFeed.body.data.resume) && !finalFeed.body.data.resume.some((entry) => entry.media_id === MOVIE), finalFeed.body?.data?.resume);
  check('最终A账号数据仍完全不变', JSON.stringify(states(a.id)) === aBaseline);
  assertUpstreamBlocked();
  check('服务端上游熔断全程有效', true);
}

try {
  await main();
} catch (error) {
  check('测试完整执行', false, String(error.stack || error));
} finally {
  await browser?.close().catch((error) => check('关闭测试浏览器', false, error.message));
  try { cleanup(); } catch (error) { check('清理测试数据', false, String(error.stack || error)); }
  try { db?.close(); } finally { release(); }
  check('浏览器无控制台错误', errors.console.length === 0, errors.console);
  check('浏览器无页面异常', errors.page.length === 0, errors.page);
  check('浏览器无HTTP错误', errors.http.length === 0, errors.http);
  check('浏览器没有上游请求', errors.upstream.length === 0, errors.upstream);
  const report = { run: RUN, base: BASE, startedAt, finishedAt: new Date().toISOString(), checks: rows.length, failures: rows.filter((row) => !row.pass).length, assertions: rows, errors, playbackRequests };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${RUN}.json`), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(OUT, 'latest.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`${report.checks} checks, ${report.failures} failures\nReport: ${path.join(OUT, `${RUN}.json`)}`);
  process.exitCode = report.failures ? 1 : 0;
}
