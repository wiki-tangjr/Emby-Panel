#!/usr/bin/env node
/**
 * Browser-backed acceptance test for white-label Telegram release broadcasts.
 *
 * The test copies the current migrated SQLite database into a disposable folder,
 * starts a production server against that copy, configures a loopback Telegram
 * API, then uses Chromium to:
 *   1. sign into the admin console;
 *   2. save broadcast settings through the real settings UI;
 *   3. import a movie, series and episode through /api/admin/media-ingest;
 *   4. verify poster/photo delivery, forum topic routing, retry/partial failure,
 *      idempotency, file_path imports and delivery-audit requeue.
 *
 * No upstream request or real Bot token is used.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import bcrypt from 'bcryptjs';
import { chromium, resolveChromiumExecutable } from './lib/browser-runtime.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const SERVER_ROOT = resolve(process.env.BROADCAST_E2E_PROJECT_ROOT || process.env.PANEL_PROJECT_ROOT || ROOT);
const PORT = Number(process.env.BROADCAST_E2E_PORT || 5017);
const RUN = `broadcast-e2e-${Date.now()}`;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'BroadcastAdmin2026!';
const ADMIN = `zz-${RUN}`;
const FAKE_TOKEN = `999999:${RUN}`;
const temp = mkdtempSync(join(tmpdir(), 'emby-telegram-broadcast-e2e-'));
const tempDb = join(temp, 'dev.db');
const ingestRoot = join(temp, 'ingest');
mkdirSync(ingestRoot, { recursive: true });
copyFileSync(process.env.PANEL_DB_PATH || join(ROOT, 'prisma', 'dev.db'), tempDb);
writeFileSync(join(temp, '.upstream-blocked'), 'telegram-broadcast-e2e\n', { mode: 0o600 });

const db = new DatabaseSync(tempDb);
db.exec('PRAGMA busy_timeout = 15000');
const hash = bcrypt.hashSync(PASSWORD, 4);
const adminRow = db.prepare(`INSERT INTO User
  (username, email, role, isDisabled, password, createdAt, updatedAt)
  VALUES (?, ?, 'admin', 0, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  RETURNING id`).get(ADMIN, `${ADMIN}@example.test`, hash);
const adminId = Number(adminRow.id);
const setting = db.prepare(`INSERT INTO SystemSetting (key, value, isPublic)
  VALUES (?, ?, 0)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = excluded.isPublic`);
function putSetting(key, value, isPublic = 0) {
  db.prepare(`INSERT INTO SystemSetting (key, value, isPublic)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = excluded.isPublic`).run(key, String(value), isPublic);
}
putSetting('site_name', '白标测试站', 1);
putSetting('site_url', 'https://panel.example.test', 1);
putSetting('tg_bot_token', FAKE_TOKEN);
putSetting('tg_api_base', 'PLACEHOLDER');
putSetting('tg_broadcast_enabled', 'false');
putSetting('tg_broadcast_targets', '');
putSetting('tg_broadcast_max_attempts', '1');
putSetting('tg_broadcast_retry_seconds', '0');
putSetting('tg_broadcast_template', 'old');

const calls = [];
const retryFailuresLeft = new Map();
let alwaysFail = true;
const telegram = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* keep empty body */ }
  const method = String(req.url || '').split('/').at(-1) || '';
  const chatId = String(body.chat_id ?? '');
  calls.push({ method, body: { ...body } });
  const deliveryKey = String(body.caption ?? body.text ?? body.photo ?? '');
  const retryRemaining = retryFailuresLeft.get(deliveryKey) ?? 2;
  const shouldFail = chatId === '-always-fail' && alwaysFail
    || chatId === '-retry' && retryRemaining > 0;
  if (chatId === '-retry' && shouldFail) retryFailuresLeft.set(deliveryKey, retryRemaining - 1);
  res.statusCode = shouldFail ? 502 : 200;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(shouldFail ? { ok: false, description: 'fake outage' } : { ok: true, result: { message_id: calls.length } }));
});

let app;
let browser;
let page;
let checks = 0;
let failures = 0;
function check(label, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}
function assertCheck(label, pass, detail = '') {
  check(label, pass, detail);
  assert.equal(pass, true, detail || label);
}
async function waitForUrl(url, timeoutMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (response.status < 500) return true;
    } catch { /* retry while Next starts */ }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  }
  return false;
}
async function browserJson(path, options = {}) {
  return page.evaluate(async ({ path, options }) => {
    const response = await fetch(path, options);
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: response.status, body };
  }, { path, options });
}
async function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolvePromise) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolvePromise(); }, 5000);
    child.once('exit', () => { clearTimeout(timer); resolvePromise(); });
  });
}

const poster = '/uploads/broadcast-e2e-poster.webp';
const fanart = '/uploads/broadcast-e2e-fanart.webp';
const template = '标题={title}|类型={type}|年份={year}|评分={rating}|上映={release_date}|简介={description}|播放={play_url}|站点={site_url}';
const targets = JSON.stringify([
  { chatId: '-good', label: '播报组' },
  { chatId: '-thread', threadId: 42, label: '上线主题', disableNotification: true },
  { chatId: '-retry', label: '重试组' },
  { chatId: '-always-fail', label: '失败组' },
]);
const snapshot = {
  complete: true,
  items: [
    {
      remoteId: `movie-${RUN}`,
      type: 'movie',
      title: '白标测试电影',
      releaseDate: '2026-10-04',
      releaseYear: 2026,
      rating: 87,
      description: '仅用于本地播报验收的简介',
      posterPath: poster,
      fanartPath: fanart,
      assets: [{ remoteId: 'movie-asset', name: 'movie.mp4', playPath: '/media/movie.mp4' }],
    },
    {
      remoteId: `series-${RUN}`,
      type: 'tv',
      title: '白标测试剧集',
      releaseYear: 2026,
      posterPath: poster,
      fanartPath: fanart,
    },
  ],
  episodes: [{
    remoteId: `episode-${RUN}`,
    parentRemoteId: `series-${RUN}`,
    seasonNumber: 1,
    episodeNumber: 2,
    title: '第二集',
    airDate: '2026-10-04',
    description: '单集简介',
    assets: [{ remoteId: 'episode-asset', name: 'episode.mp4', playPath: '/media/episode.mp4' }],
  }],
};

try {
  await new Promise((resolvePromise, reject) => telegram.listen(0, '127.0.0.1', () => resolvePromise()) .on?.('error', reject));
} catch {
  // The chained `.on` is not available on the listen return value in all Node
  // versions; the server's error event is still handled by the outer catch below.
  await new Promise((resolvePromise, reject) => {
    telegram.once('error', reject);
    telegram.listen(0, '127.0.0.1', resolvePromise);
  });
}
const telegramPort = telegram.address().port;
putSetting('tg_api_base', `http://127.0.0.1:${telegramPort}`);
writeFileSync(join(ingestRoot, 'file-snapshot.json'), JSON.stringify({
  complete: true,
  items: [{
    remoteId: `file-movie-${RUN}`,
    type: 'movie',
    title: '文件导入测试片',
    releaseYear: 2026,
    posterPath: poster,
    assets: [{ remoteId: 'file-asset', name: 'file.mp4', playPath: '/media/file.mp4' }],
  }],
}));

try {
  const nextBin = join(SERVER_ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
  assertCheck('隔离构建与 Next 启动入口存在', existsSync(join(SERVER_ROOT, '.next', 'BUILD_ID')) && existsSync(nextBin));
  app = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(PORT)], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DATABASE_URL: `file:${tempDb}`,
      PANEL_DB_PATH: tempDb,
      PANEL_CONFIG_DIR: temp,
      PANEL_PROJECT_ROOT: SERVER_ROOT,
      UPSTREAM_BLOCK_FLAG_PATH: join(temp, '.upstream-blocked'),
      PANEL_BASE_URL: BASE,
      MEDIA_INGEST_ROOT: ingestRoot,
      JWT_SECRET: `broadcast-e2e-${RUN}`,
      UPSTREAM_ALLOW: '0',
      TELEGRAM_BROADCAST_RETRY_BASE_MS: '9',
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout.on('data', (data) => process.env.BROADCAST_E2E_VERBOSE && process.stdout.write(`[next] ${data}`));
  app.stderr.on('data', (data) => process.env.BROADCAST_E2E_VERBOSE && process.stderr.write(`[next] ${data}`));
  assertCheck('隔离生产服务已启动', await waitForUrl(`${BASE}/api/ping`));

  browser = await chromium.launch({ executablePath: resolveChromiumExecutable(), headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  page = await context.newPage();
  const upstreamRequests = [];
  page.on('request', (request) => {
    if (/uhdnow\.com|owner\/member|api\.uhd/i.test(request.url())) upstreamRequests.push(request.url());
  });

  const adminPathRow = db.prepare('SELECT value FROM SystemSetting WHERE key = ?').get('admin_path');
  const adminBase = String(adminPathRow?.value || 'admin').replace(/^\/+|\/+$/g, '') || 'admin';
  await page.goto(`${BASE}/${adminBase}/login`, { waitUntil: 'networkidle', timeout: 90000 });
  await page.locator('#admin-username').fill(ADMIN);
  await page.locator('#admin-password').fill(PASSWORD);
  await page.getByRole('button', { name: '进入后台' }).click();
  await page.waitForURL(`${BASE}/${adminBase}`, { timeout: 90000 });
  assertCheck('浏览器登录管理员后台', page.url().endsWith(`/${adminBase}`));

  // Real settings UI interaction. The page auto-saves, so we wait until the
  // API readback carries the values typed into the browser.
  await page.goto(`${BASE}/${adminBase}/settings?tab=telegram`, { waitUntil: 'networkidle', timeout: 90000 });
  const targetBox = page.locator('textarea[placeholder*="Chat ID"]').first();
  await targetBox.fill(targets);
  const maxAttempts = page.locator('#setting-tg_broadcast_max_attempts');
  await maxAttempts.fill('3');
  const retrySeconds = page.locator('#setting-tg_broadcast_retry_seconds');
  await retrySeconds.fill('0');
  const templateBox = page.locator('label').filter({ hasText: '片源播报模板' }).locator('..').locator('textarea');
  await templateBox.fill(template);
  const broadcastSwitch = page.getByText('新片源群组自动播报', { exact: true }).locator('xpath=../..').getByRole('switch');
  if ((await broadcastSwitch.getAttribute('aria-checked')) !== 'true') await broadcastSwitch.click();
  await page.waitForTimeout(1800);
  const savedSettings = await browserJson('/api/admin/settings');
  assertCheck('后台设置 UI 保存播报目标', savedSettings.status === 200 && savedSettings.body.tg_broadcast_targets === targets);
  assertCheck('后台设置 UI 保存重试参数', savedSettings.body.tg_broadcast_max_attempts === '3' && savedSettings.body.tg_broadcast_retry_seconds === '0');
  assertCheck('后台设置 UI 保存播报模板与开关', savedSettings.body.tg_broadcast_template === template && savedSettings.body.tg_broadcast_enabled === 'true');

  const importBody = {
    provider: 'snapshot',
    source_key: `broadcast-${RUN}`,
    payload: snapshot,
    reconcile_assets: true,
  };
  const first = await browserJson('/api/admin/media-ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(importBody),
  });
  assertCheck('新电影/剧集/单集导入成功', first.status === 200 && first.body?.success === true, JSON.stringify(first.body));
  assertCheck('首次播报存在部分失败且成功目标已发送', first.body?.broadcast?.sent === 9 && first.body?.broadcast?.failed === 3, JSON.stringify(first.body?.broadcast));

  const successfulCalls = calls.filter((call) => call.body.chat_id !== '-always-fail' && call.body.chat_id !== '-retry' || call.method === 'sendPhoto');
  const threadCall = calls.find((call) => call.body.chat_id === '-thread');
  const photoCall = calls.find((call) => call.method === 'sendPhoto');
  assertCheck('播报使用 sendPhoto 发送白标海报', Boolean(photoCall) && photoCall.body.photo === 'https://panel.example.test/uploads/broadcast-e2e-poster.webp');
  assertCheck('论坛主题播报携带 thread_id 与免打扰', threadCall?.body?.message_thread_id === 42 && threadCall?.body?.disable_notification === true, JSON.stringify(threadCall?.body || null));
  const firstText = photoCall?.body?.caption || calls.find((call) => call.method === 'sendPhoto')?.body?.text || '';
  assertCheck('播报模板渲染本站播放地址且不泄露上游', String(firstText).includes('https://panel.example.test/stream/') && !/uhdnow|上游|api\.uhd/i.test(String(firstText)), String(firstText));
  assertCheck('重试目标两次失败后最终成功', calls.filter((call) => call.body.chat_id === '-retry').length === 9, `calls=${calls.filter((call) => call.body.chat_id === '-retry').length}`);
  assertCheck('永久失败目标达到最大尝试次数', calls.filter((call) => call.body.chat_id === '-always-fail').length === 9, `calls=${calls.filter((call) => call.body.chat_id === '-always-fail').length}`);

  const afterFirstCalls = calls.length;
  const second = await browserJson('/api/admin/media-ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(importBody),
  });
  assertCheck('重复快照导入成功', second.status === 200 && second.body?.success === true);
  assertCheck('重复快照不再次播报', second.body?.broadcast?.sent === 0 && second.body?.broadcast?.failed === 0 && calls.length === afterFirstCalls, JSON.stringify(second.body?.broadcast));

  const fileImport = await browserJson('/api/admin/media-ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'filesystem', source_key: `file-${RUN}`, file_path: 'file-snapshot.json', reconcile_assets: true }),
  });
  assertCheck('file_path 白名单文件导入成功', fileImport.status === 200 && fileImport.body?.success === true, JSON.stringify(fileImport.body));
  assertCheck('file_path 导入触发播报', fileImport.body?.broadcast?.sent === 3 && fileImport.body?.broadcast?.failed === 1, JSON.stringify(fileImport.body?.broadcast));

  const failedAudit = await browserJson('/api/admin/telegram-broadcasts?status=failed&limit=100');
  assertCheck('后台可查询失败投递审计', failedAudit.status === 200 && Array.isArray(failedAudit.body?.deliveries) && failedAudit.body.deliveries.length === 4, JSON.stringify(failedAudit.body));
  const failedIds = failedAudit.body.deliveries.map((row) => row.id);
  alwaysFail = false;
  const requeue = await browserJson('/api/admin/telegram-broadcasts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: failedIds }),
  });
  assertCheck('后台可重新排队失败投递', requeue.status === 200 && requeue.body?.requeued === failedIds.length, JSON.stringify(requeue.body));
  const pendingAudit = await browserJson('/api/admin/telegram-broadcasts?limit=100');
  assertCheck('重新排队后审计状态为 pending', pendingAudit.status === 200 && pendingAudit.body.deliveries.filter((row) => failedIds.includes(row.id)).every((row) => row.status === 'pending'), JSON.stringify(pendingAudit.body));

  assertCheck('浏览器请求全程未触达上游', upstreamRequests.length === 0, upstreamRequests.join(' | '));
} finally {
  await browser?.close().catch(() => undefined);
  await stopProcess(app);
  telegram.close();
  db.close();
  rmSync(temp, { recursive: true, force: true });
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
process.exitCode = failures === 0 ? 0 : 1;
