/**
 * Two-line playback acceptance.
 *
 * This is a disposable local check for the real MediaAsset proxy path. The
 * same asset is served by two local line stubs; the browser selects each line
 * in the source dialog and the stubs prove that the server-side fetch target
 * changes. No upstream host is contacted.
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { acquireUpstreamBlock, assertUpstreamBlocked, logMark, checkUpstreamIsolation } from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const MEMBER_USER = process.env.PANEL_MEDIA_USER || 'zz-speed-ui';
const MEMBER_PASS = process.env.PANEL_MEDIA_PASS || 'SpeedUi2026!';
const STAMP = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const ASSET_ID = `line-switch-${STAMP}`;
const ASSET_NAME = `line-switch-e2e-${STAMP}`;
const LINE_A = `line-a-${STAMP}`;
const LINE_B = `line-b-${STAMP}`;
const VIDEO_PATH = `${ROOT}/public/assets/demo/bbb-720-10s.mp4`;

let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function cookieHeader(response) {
  return response
    .headersArray()
    .filter((header) => header.name.toLowerCase() === 'set-cookie')
    .map((header) => header.value.split(';')[0])
    .join('; ');
}

function startLineServer(label) {
  const body = readFileSync(VIDEO_PATH);
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ path: request.url || '', range: request.headers.range || '' });
    response.writeHead(200, {
      'content-type': 'video/mp4',
      'content-length': body.length,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-test-line': label,
    });
    response.end(body);
  });
  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  return { server, ready, requests };
}

async function login(request) {
  const response = await request.post(`${BASE}/api/auth/login`, {
    data: { username: MEMBER_USER, password: MEMBER_PASS, rememberMe: true },
  });
  return { response, cookie: cookieHeader(response) };
}

async function main() {
  const release = acquireUpstreamBlock('media-line-switch-e2e');
  process.on('exit', release);
  assertUpstreamBlocked();
  const logStart = logMark('/tmp/panel-dev.log');
  const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
  const lineA = startLineServer('line-a');
  const lineB = startLineServer('line-b');
  let browser = null;
  let movieId = null;
  const previousSetting = db.prepare('SELECT value, isPublic FROM SystemSetting WHERE key = ?').get('media_lines');
  const previousMember = db.prepare('SELECT id, uhdMemberId FROM User WHERE username = ?').get(MEMBER_USER);

  try {
    const [portA, portB] = await Promise.all([lineA.ready, lineB.ready]);
    const lines = JSON.stringify([
      { id: LINE_A, name: 'E2E 线路 A', domain: `http://127.0.0.1:${portA}`, description: 'two-line playback A', enabled: true },
      { id: LINE_B, name: 'E2E 线路 B', domain: `http://127.0.0.1:${portB}`, description: 'two-line playback B', enabled: true },
    ]);
    db.prepare('DELETE FROM MediaAsset WHERE id = ? OR name = ?').run(ASSET_ID, ASSET_NAME);
    const movie = db.prepare(
      `SELECT m.id FROM MediaItem m
       LEFT JOIN MediaAsset a ON a.itemId = m.id
       WHERE m.type = 'movie'
       GROUP BY m.id
       HAVING COUNT(a.id) = 0
       ORDER BY m.ord ASC, m.id ASC LIMIT 1`
    ).get();
    if (!movie) throw new Error('没有可用于线路切换测试的空资产影片');
    if (!previousMember) throw new Error(`测试账号不存在: ${MEMBER_USER}`);
    // The proxy deliberately requires an assigned upstream member for an
    // external playback line. Use a disposable local identity so this test
    // exercises the real authenticated route without contacting upstream.
    db.prepare('UPDATE User SET uhdMemberId = ? WHERE id = ?').run(`e2e-${STAMP}`, previousMember.id);
    movieId = movie.id;
    db.prepare(
      `INSERT INTO MediaAsset
        (id, itemId, name, displayName, duration, fileSize, bitRate, width, height,
         resolution, encoding, profile, videoBitRate, pixFmt, frameRate, colorSpace,
         colorTransfer, colorPrimaries, bitDepth, videoRange, audioTracks, subtitleTracks,
         playPath, downloadPath, enabled, ord, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, 10, 969201, 775361, 1280, 720, '720p', 'h264', 'High',
         775361, 'yuv420p', '25/1', 'bt709', 'bt709', 'bt709', 8, 'SDR', ?, ?,
         '/assets/demo/bbb-720-10s.mp4', '/assets/demo/bbb-720-10s.mp4', 1, 0,
         datetime('now'), datetime('now'))`
    ).run(ASSET_ID, movieId, ASSET_NAME, 'E2E 双线路版本', '[]', '[]');
    db.prepare(
      `INSERT INTO SystemSetting (key, value, isPublic)
       VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = excluded.isPublic`
    ).run('media_lines', lines);

    browser = await chromium.launch({
      executablePath: EXE,
      headless: true,
      args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
    const upstreamHits = [];
    context.on('request', (request) => {
      if (/uhdnow\.com|\/owner\/member/i.test(request.url())) upstreamHits.push(request.url());
    });
    await context.addInitScript(() => localStorage.setItem('site_locale', 'zh'));
    const request = context.request;
    const auth = await login(request);
    check('媒体账号登录成功', auth.response.status() === 200, `status=${auth.response.status()}`);
    check('登录响应建立本地会话', auth.cookie.includes('token='), auth.cookie ? 'token cookie present' : 'missing token cookie');

    const page = await context.newPage();
    const proxyRequests = [];
    page.on('request', (entry) => {
      if (entry.url().includes('/api/media/proxy?token=')) proxyRequests.push(entry.url());
    });

    async function openSource() {
      await page.goto(`${BASE}/stream/movies/${encodeURIComponent(movieId)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const choose = page.getByTitle('选择播放线路').first();
      await choose.waitFor({ state: 'visible', timeout: 30000 });
      await choose.click();
      const dialog = page.getByRole('dialog', { name: '立即播放' });
      await dialog.waitFor({ state: 'visible', timeout: 15000 });
      await dialog.getByText('E2E 双线路版本', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
      return dialog;
    }

    async function startFromSource(lineName) {
      const dialog = await openSource();
      const routeButton = dialog.getByRole('button', { name: /E2E 线路 [AB]/ }).first();
      await routeButton.click();
      await page.getByRole('listbox').getByRole('option', { name: lineName, exact: true }).click();
      check(`${lineName} 出现在线路选择器`, (await dialog.getByRole('button', { name: new RegExp(lineName) }).count()) === 1);
      await dialog.getByRole('button', { name: '开始播放' }).click();
      await page.waitForURL((url) => url.pathname === '/stream/play', { timeout: 15000 });
      const start = page.getByRole('button', { name: /^(开始播放|继续播放)$/ }).first();
      await start.waitFor({ state: 'visible', timeout: 30000 });
      await start.click();
      const video = page.locator('video');
      await video.waitFor({ state: 'attached', timeout: 15000 });
      await page.waitForFunction(() => {
        const video = document.querySelector('video');
        return Boolean(video && video.readyState >= 2 && video.videoWidth > 0);
      }, undefined, { timeout: 30000 });
      return page.url();
    }

    const firstUrl = await startFromSource('E2E 线路 A');
    check('线路 A 写入播放查询参数', new URL(firstUrl).searchParams.get('line') === LINE_A, firstUrl);
    check('线路 A 通过同源代理请求', proxyRequests.some((url) => new URL(url).searchParams.get('line') === LINE_A), JSON.stringify(proxyRequests));
    check('线路 A stub 收到媒体请求', lineA.requests.length > 0, JSON.stringify(lineA.requests.slice(0, 2)));

    const aBeforeB = lineA.requests.length;
    const secondUrl = await startFromSource('E2E 线路 B');
    check('线路 B 写入播放查询参数', new URL(secondUrl).searchParams.get('line') === LINE_B, secondUrl);
    check('线路 B 通过同源代理请求', proxyRequests.some((url) => new URL(url).searchParams.get('line') === LINE_B), JSON.stringify(proxyRequests));
    check('线路 B stub 收到媒体请求', lineB.requests.length > 0, JSON.stringify(lineB.requests.slice(0, 2)));
    check('切换线路后不再命中线路 A', lineA.requests.length === aBeforeB, `before=${aBeforeB} after=${lineA.requests.length}`);

    const assets = await request.get(`${BASE}/api/stream/movies/${encodeURIComponent(movieId)}/assets`);
    const payload = await assets.json();
    const playPath = payload?.data?.videos?.[0]?.play_path;
    const configuredBeforeTamper = lineA.requests.length;
    const tamperedDomain = await request.get(`${BASE}${playPath}&line=${LINE_A}&domain=http%3A%2F%2Fevil.invalid`);
    check('线路域名只能由服务端配置决定', tamperedDomain.status() === 200 && lineA.requests.length > configuredBeforeTamper, `status=${tamperedDomain.status()} hits=${lineA.requests.length}`);
    const invalid = await request.get(`${BASE}${playPath}&line=not-configured`);
    check('未配置线路 ID 被服务端拒绝', invalid.status() === 404, `status=${invalid.status()}`);
    check('浏览器未触达上游', upstreamHits.length === 0, JSON.stringify(upstreamHits));
    checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
  } finally {
    if (browser) await browser.close().catch(() => {});
    db.prepare('DELETE FROM MediaAsset WHERE id = ? OR name = ?').run(ASSET_ID, ASSET_NAME);
    if (previousMember) {
      db.prepare('UPDATE User SET uhdMemberId = ? WHERE id = ?').run(previousMember.uhdMemberId ?? null, previousMember.id);
    }
    if (previousSetting) {
      db.prepare('UPDATE SystemSetting SET value = ?, isPublic = ? WHERE key = ?').run(previousSetting.value, previousSetting.isPublic, 'media_lines');
    } else {
      db.prepare('DELETE FROM SystemSetting WHERE key = ?').run('media_lines');
    }
    db.close();
    await Promise.all([
      new Promise((resolve) => lineA.server.close(resolve)),
      new Promise((resolve) => lineB.server.close(resolve)),
    ]);
  }

  console.log(`${checks - failures}/${checks} passed`);
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
