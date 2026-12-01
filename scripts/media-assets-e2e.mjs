/**
 * Real media-asset E2E: admin CRUD -> stream assets -> player -> playback report.
 *
 * One headless Chromium, strictly serial. The script proves the whole chain
 * with two temporary versions on a movie that currently has no real asset:
 *
 *   1. admin POST creates two versions and an external subtitle;
 *   2. the signed-in member's assets endpoint serves both exact versions;
 *   3. the detail dialog closes by Escape and backdrop, and expands details;
 *   4. selecting the second version carries its real id and route in the URL;
 *   5. the player requests only that version's custom play path;
 *   6. the playback heartbeat carries the selected real asset id, not the demo id;
 *   7. the admin media-assets screen lists both versions and works on mobile;
 *   8. both temporary rows are removed and the demo fallback returns.
 *
 * The script never replaces an existing asset: it picks the first movie whose
 * MediaAsset count is zero. Cleanup is always attempted in `finally`.
 *
 * Requires a dev server on 127.0.0.1:5001.
 * Run: nice -n 15 node scripts/media-assets-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const MEMBER_USER = process.env.PANEL_MEDIA_USER || 'zz-speed-ui';
const MEMBER_PASS = process.env.PANEL_MEDIA_PASS || 'SpeedUi2026!';

const DEMO_ASSET_ID = 'demo-bbb-720';
const DEMO_PLAY_PATH = '/assets/demo/bbb-720-10s.mp4';
const STAMP = Date.now().toString(36);
const PRIMARY_NAME = 'zz-media-asset-e2e-primary';
const SECONDARY_NAME = 'zz-media-asset-e2e-secondary';
const PRIMARY_DISPLAY = 'ZZ media asset E2E 720p primary';
const SECONDARY_DISPLAY = 'ZZ media asset E2E 720p secondary';
const PRIMARY_PLAY_PATH = `${DEMO_PLAY_PATH}?media-asset-e2e=primary-${STAMP}`;
const SECONDARY_PLAY_PATH = `${DEMO_PLAY_PATH}?media-asset-e2e=secondary-${STAMP}`;
const SUBTITLE_PATH = `/assets/demo/bbb-zh.vtt?media-asset-e2e=${STAMP}`;
const TEST_NAMES = [PRIMARY_NAME, SECONDARY_NAME];
const TEST_LINE_ID = 'e2e-local';

let checks = 0;
let failures = 0;
let browser = null;
let releaseUpstreamBlock = () => {};
let primaryAssetId = null;
let secondaryAssetId = null;
let previousMediaLines = null;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function cookieHeader(response) {
  const headers = typeof response.headersArray === 'function' ? response.headersArray() : [];
  return headers
    .filter((header) => header.name.toLowerCase() === 'set-cookie')
    .map((header) => header.value.split(';')[0])
    .join('; ');
}

async function login(request, username, password) {
  const response = await request.post(`${BASE}/api/auth/login`, {
    data: { username, password, rememberMe: true },
  });
  const cookie = cookieHeader(response);
  return { response, cookie };
}

async function api(request, path, options = {}) {
  const response = await request.fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  return { status: response.status(), body, text };
}

async function waitForAssets(request, movieId, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await api(request, `/api/stream/movies/${encodeURIComponent(movieId)}/assets`);
    if (predicate(last.body)) return last;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return last;
}

/** Match lib/admin-path.ts's externally safe normalization for test navigation. */
function normalizeAdminBase(raw) {
  const value = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  return /^[a-z0-9_-]{1,64}$/i.test(value) ? value : 'admin';
}

function cleanupAsset(db) {
  for (const id of [primaryAssetId, secondaryAssetId]) {
    if (id) db.prepare('DELETE FROM MediaAsset WHERE id = ?').run(id);
  }
  primaryAssetId = null;
  secondaryAssetId = null;
  for (const name of TEST_NAMES) {
    db.prepare('DELETE FROM MediaAsset WHERE name = ?').run(name);
  }
  if (previousMediaLines) {
    if (previousMediaLines.value === null) {
      db.prepare('DELETE FROM SystemSetting WHERE key = ?').run('media_lines');
    } else {
      db.prepare('UPDATE SystemSetting SET value = ?, isPublic = ? WHERE key = ?').run(
        previousMediaLines.value,
        previousMediaLines.isPublic,
        'media_lines',
      );
    }
    previousMediaLines = null;
  }
}

/** Shared ffprobe-shaped payload for both versions; only identity/path differs. */
function mediaAssetPayload(ownerId, name, displayName, playPath, ord) {
  return {
    owner_type: 'movie',
    owner_id: ownerId,
    name,
    display_name: displayName,
    container: 'mp4',
    duration: 10,
    file_size: 969201,
    bit_rate: 775361,
    width: 1280,
    height: 720,
    resolution: '720p',
    encoding: 'h264',
    profile: 'High',
    video_bit_rate: 775361,
    pix_fmt: 'yuv420p',
    frame_rate: '25/1',
    color_space: 'bt709',
    color_transfer: 'bt709',
    color_primaries: 'bt709',
    bit_depth: 8,
    video_range: 'SDR',
    audio_tracks: [{ index: 1, codec_name: 'aac', channels: 2, channel_layout: 'stereo', sample_rate: '44100', is_default: true }],
    subtitle_tracks: [],
    play_path: playPath,
    download_path: playPath,
    enabled: true,
    ord,
    subtitles: ord === 0
      ? [
        { url: SUBTITLE_PATH, language: 'zh', name: 'E2E 简体中文', format: 'vtt', ord: 0 },
        { url: 'https://www.uhdnow.com/leaked.vtt', language: 'en', name: 'E2E upstream', format: 'vtt', ord: 1 },
      ]
      : [],
  };
}

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('media-assets-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark('/tmp/panel-dev.log');

  const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
  previousMediaLines = db.prepare('SELECT value, isPublic FROM SystemSetting WHERE key = ?').get('media_lines') || { value: null, isPublic: 1 };
  db.prepare(
    `INSERT INTO SystemSetting (key, value, isPublic)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = excluded.isPublic`,
  ).run(
    'media_lines',
    JSON.stringify([{ id: TEST_LINE_ID, name: 'E2E 本地线路', target: '/', enabled: true }]),
    1,
  );
  for (const name of TEST_NAMES) db.prepare('DELETE FROM MediaAsset WHERE name = ?').run(name);

  const movie = db
    .prepare(
      `SELECT m.id, m.title
       FROM MediaItem m
       LEFT JOIN MediaAsset a ON a.itemId = m.id
       WHERE m.type = 'movie'
       GROUP BY m.id, m.title
       HAVING COUNT(a.id) = 0
       ORDER BY m.ord ASC, m.id ASC
       LIMIT 1`
    )
    .get();
  if (!movie) throw new Error('没有找到可用于测试的、尚未配置真实资产的电影');
  console.log(`test movie=${movie.id} title=${movie.title}`);

  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });

  const adminContext = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const memberContext = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await memberContext.route('**/api/public/media-lines', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{
        id: TEST_LINE_ID,
        name: 'E2E 本地线路',
        domain: '/',
        description: 'E2E isolated local route',
        enabled: true,
      }]),
    })
  );
  const adminRequest = adminContext.request;
  const memberRequest = memberContext.request;

  const adminLogin = await login(adminRequest, ADMIN_USER, ADMIN_PASS);
  check('管理员登录 200', adminLogin.response.status() === 200, `status=${adminLogin.response.status()}`);
  const memberLogin = await login(memberRequest, MEMBER_USER, MEMBER_PASS);
  check('媒体账号登录 200', memberLogin.response.status() === 200, `status=${memberLogin.response.status()}`);
  const siteConfig = await api(adminRequest, '/api/admin/site-config');
  const adminBase = normalizeAdminBase(siteConfig.body?.admin_path);
  check('后台路径配置可读取', siteConfig.status === 200, `admin_path=${adminBase}`);

  const before = await api(memberRequest, `/api/stream/movies/${encodeURIComponent(movie.id)}/assets`);
  check('无真实资产时返回演示回退', before.status === 200 && before.body?.ok === true && before.body?.data?.videos?.[0]?.asset_id === DEMO_ASSET_ID, JSON.stringify(before.body?.data?.videos?.[0]));

  const primary = await api(adminRequest, '/api/admin/media-assets', {
    method: 'POST',
    data: mediaAssetPayload(movie.id, PRIMARY_NAME, PRIMARY_DISPLAY, PRIMARY_PLAY_PATH, 0),
  });
  primaryAssetId = primary.body?.asset?.id || null;
  check('后台创建第一个临时版本成功', primary.status === 200 && primary.body?.success === true && Boolean(primaryAssetId), JSON.stringify(primary.body));
  if (!primaryAssetId) throw new Error('创建第一个媒体资产后没有返回资产 ID');

  const secondary = await api(adminRequest, '/api/admin/media-assets', {
    method: 'POST',
    data: mediaAssetPayload(movie.id, SECONDARY_NAME, SECONDARY_DISPLAY, SECONDARY_PLAY_PATH, 1),
  });
  secondaryAssetId = secondary.body?.asset?.id || null;
  check('后台创建第二个临时版本成功', secondary.status === 200 && secondary.body?.success === true && Boolean(secondaryAssetId), JSON.stringify(secondary.body));
  if (!secondaryAssetId) throw new Error('创建第二个媒体资产后没有返回资产 ID');
  check(
    '创建响应分别保留两个播放地址',
    primary.body?.asset?.play_path === PRIMARY_PLAY_PATH && secondary.body?.asset?.play_path === SECONDARY_PLAY_PATH,
    JSON.stringify([primary.body?.asset?.play_path, secondary.body?.asset?.play_path])
  );
  check('创建响应保留外挂字幕', primary.body?.asset?.subtitles?.[0]?.url === SUBTITLE_PATH, JSON.stringify(primary.body?.asset?.subtitles));

  const served = await waitForAssets(
    memberRequest,
    movie.id,
    (body) => body?.ok === true
      && body?.data?.videos?.some((video) => video.asset_id === primaryAssetId)
      && body?.data?.videos?.some((video) => video.asset_id === secondaryAssetId)
  );
  const primaryVideo = served.body?.data?.videos?.find((video) => video.asset_id === primaryAssetId);
  const secondaryVideo = served.body?.data?.videos?.find((video) => video.asset_id === secondaryAssetId);
  check('成员素材接口返回两个真实版本', Boolean(primaryVideo && secondaryVideo), JSON.stringify(served.body?.data?.videos));
  check(
    '成员素材接口返回不透明的本地播放代理',
    /^\/api\/media\/proxy\?token=/.test(primaryVideo?.play_path || '')
      && /^\/api\/media\/proxy\?token=/.test(secondaryVideo?.play_path || '')
      && !JSON.stringify([primaryVideo?.play_path, secondaryVideo?.play_path]).includes('media-asset-e2e='),
    JSON.stringify([primaryVideo?.play_path, secondaryVideo?.play_path])
  );
  check('成员素材接口返回本地字幕代理', served.body?.data?.subtitles?.some((subtitle) => /^\/api\/media\/proxy\?token=/.test(subtitle.url)), JSON.stringify(served.body?.data?.subtitles));
  check('有真实版本时不再混入演示版本', !served.body?.data?.videos?.some((video) => video.asset_id === DEMO_ASSET_ID), JSON.stringify(served.body?.data?.videos?.map((video) => video.asset_id)));

  let injectedAssetResponses = 0;
  await memberContext.route(`**/api/stream/movies/${encodeURIComponent(movie.id)}/assets`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body?.ok === true && Array.isArray(body?.data?.subtitles)) {
      body.data.subtitles.push({
        url: 'javascript:alert(1)',
        language: 'ja',
        name: 'E2E unsafe',
        format: 'vtt',
      });
      injectedAssetResponses += 1;
    }
    await route.fulfill({ response, json: body });
  });

  const detailPage = await memberContext.newPage();
  const requestedPlayPaths = [];
  const playbackReports = [];
  detailPage.on('request', (request) => {
    if (request.url().includes('/api/media/proxy?token=')) requestedPlayPaths.push(request.url());
  });
  detailPage.on('request', (request) => {
    if (request.url().includes('/api/stream/playback/')) {
      try {
        playbackReports.push({ url: request.url(), body: request.postDataJSON() });
      } catch {
        playbackReports.push({ url: request.url(), body: null });
      }
    }
  });

  await detailPage.goto(`${BASE}/stream/movies/${encodeURIComponent(movie.id)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const chooseSource = detailPage.getByTitle('选择播放线路').first();
  await chooseSource.waitFor({ state: 'visible', timeout: 30000 });
  await chooseSource.click();

  const sourceDialog = detailPage.getByRole('dialog', { name: '立即播放' });
  await sourceDialog.waitFor({ state: 'visible', timeout: 15000 });
  await sourceDialog.getByText(SECONDARY_DISPLAY, { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
  check('浏览器资产响应已注入危险协议夹具', injectedAssetResponses > 0, `responses=${injectedAssetResponses}`);
  check('影片详情可打开版本选择弹层', await sourceDialog.isVisible());
  check(
    '版本弹层同时展示两个真实版本',
    (await sourceDialog.getByText(PRIMARY_DISPLAY, { exact: true }).isVisible())
      && (await sourceDialog.getByText(SECONDARY_DISPLAY, { exact: true }).isVisible())
  );
  await sourceDialog.getByText(PRIMARY_DISPLAY, { exact: true }).click();
  const primaryDetails = sourceDialog.getByRole('button', { name: `展开${PRIMARY_DISPLAY}的详细信息` });
  await primaryDetails.click();
  const subtitleHrefs = await sourceDialog.locator('a[href]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));
  check('字幕下载使用本地代理地址', subtitleHrefs.some((href) => /\/api\/media\/proxy\?token=/.test(String(href))), JSON.stringify(subtitleHrefs));
  check('字幕下载不暴露源地址或危险协议', !subtitleHrefs.some((href) => /uhdnow\.com|javascript:|media-asset-e2e=/i.test(String(href))), JSON.stringify(subtitleHrefs));
  check(
    '版本弹层彻底隐藏被拒绝的字幕行',
    !(await sourceDialog.getByText('E2E upstream', { exact: true }).count())
      && !(await sourceDialog.getByText('E2E unsafe', { exact: true }).count())
  );
  await sourceDialog.getByRole('button', { name: `收起${PRIMARY_DISPLAY}的详细信息` }).click();

  await detailPage.keyboard.press('Escape');
  await sourceDialog.waitFor({ state: 'hidden', timeout: 10000 });
  check('版本弹层支持 Escape 关闭', true);

  await chooseSource.click();
  await sourceDialog.waitFor({ state: 'visible', timeout: 10000 });
  await sourceDialog.click({ position: { x: 5, y: 5 } });
  await sourceDialog.waitFor({ state: 'hidden', timeout: 10000 });
  check('版本弹层支持点击遮罩关闭', true);

  await chooseSource.click();
  await sourceDialog.waitFor({ state: 'visible', timeout: 10000 });
  await sourceDialog.getByText(SECONDARY_DISPLAY, { exact: true }).click();
  check('第二个版本可被选中', true);
  const detailsButton = sourceDialog.getByRole('button', { name: `展开${SECONDARY_DISPLAY}的详细信息` });
  await detailsButton.click();
  check('版本详情可展开', await sourceDialog.getByText('容器', { exact: true }).isVisible());
  await sourceDialog.getByRole('button', { name: `收起${SECONDARY_DISPLAY}的详细信息` }).click();

  await sourceDialog.getByRole('button', { name: '开始播放' }).click();
  await detailPage.waitForURL((url) => url.pathname === '/stream/play', { timeout: 15000 });
  const playUrl = new URL(detailPage.url());
  check('播放跳转携带第二个版本的真实资产 ID', playUrl.searchParams.get('asset') === secondaryAssetId, playUrl.search);
  check('播放跳转携带所选线路 ID', playUrl.searchParams.get('line') === TEST_LINE_ID, playUrl.search);

  const fromStartButton = detailPage.getByRole('button', { name: '从头播放' });
  const startButton = detailPage.getByRole('button', { name: /^(开始播放|继续播放)$/ });
  await Promise.race([
    fromStartButton.first().waitFor({ state: 'visible', timeout: 30000 }),
    startButton.first().waitFor({ state: 'visible', timeout: 30000 }),
  ]);
  if (await fromStartButton.first().isVisible().catch(() => false)) {
    await fromStartButton.first().click();
  } else {
    await startButton.first().click();
  }
  await detailPage.locator('video').waitFor({ state: 'attached', timeout: 15000 });
  const trackSources = await detailPage.locator('video track').evaluateAll((nodes) =>
    nodes.map((node) => ({ src: node.getAttribute('src'), label: node.getAttribute('label') }))
  );
  check(
    '播放器只挂载合法字幕代理轨',
    trackSources.some((track) => /\/api\/media\/proxy\?token=/.test(String(track.src)))
      && !trackSources.some((track) => String(track.src).includes(SUBTITLE_PATH)),
    JSON.stringify(trackSources),
  );
  check('播放器字幕轨不暴露上游或危险协议', !trackSources.some((track) => /uhdnow\.com|javascript:|E2E (?:upstream|unsafe)/i.test(JSON.stringify(track))), JSON.stringify(trackSources));
  await detailPage.waitForTimeout(4500);

  check('播放器只请求本地签名播放代理', requestedPlayPaths.length > 0 && requestedPlayPaths.every((url) => !/uhdnow\.com|media-asset-e2e=/i.test(url)), JSON.stringify(requestedPlayPaths.slice(0, 5)));

  const video = detailPage.locator('video');
  const videoReady = await video.evaluate((node) => ({
    readyState: node.readyState,
    duration: node.duration,
    width: node.videoWidth,
    height: node.videoHeight,
  }));
  check('所选真实版本可被原生播放器解码', videoReady.readyState >= 2 && videoReady.duration > 0, JSON.stringify(videoReady));

  let report = playbackReports.find((entry) => entry.body?.asset_id === secondaryAssetId);
  if (!report) {
    await video.evaluate((node) => {
      node.pause();
      node.currentTime = 2;
      void node.play();
    }).catch(() => undefined);
    await detailPage.waitForTimeout(4000);
    report = playbackReports.find((entry) => entry.body?.asset_id === secondaryAssetId);
  }
  check('播放上报携带所选第二个版本的资产 ID', Boolean(report), JSON.stringify(playbackReports.slice(0, 4)));
  check('播放上报使用临时影片 ID', report?.body?.item_id === movie.id && report?.body?.item_type === 'movie', JSON.stringify(report?.body));
  check(
    '播放上报不携带错误版本或演示资产 ID',
    !playbackReports.some((entry) => entry.body?.asset_id === primaryAssetId || entry.body?.asset_id === DEMO_ASSET_ID),
    JSON.stringify(playbackReports.map((entry) => entry.body?.asset_id))
  );

  await detailPage.setViewportSize({ width: 390, height: 844 });
  await detailPage.goto(`${BASE}/stream/movies/${encodeURIComponent(movie.id)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await detailPage.getByTitle('选择播放线路').first().click();
  await sourceDialog.waitFor({ state: 'visible', timeout: 10000 });
  const dialogOverflow = await detailPage.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    dialog: document.querySelector('[role="dialog"]')?.getBoundingClientRect().width ?? 0,
  }));
  check(
    '版本弹层移动端无横向溢出',
    dialogOverflow.document <= dialogOverflow.viewport + 2
      && dialogOverflow.body <= dialogOverflow.viewport + 2
      && dialogOverflow.dialog <= dialogOverflow.viewport,
    JSON.stringify(dialogOverflow)
  );
  await detailPage.keyboard.press('Escape');
  await detailPage.setViewportSize({ width: 1440, height: 950 });

  const adminPage = await adminContext.newPage();
  const consoleErrors = [];
  adminPage.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 180));
  });
  adminPage.on('pageerror', (error) => consoleErrors.push(`PAGEERROR ${String(error).slice(0, 180)}`));
  await adminPage.goto(`${BASE}/${adminBase}/media-assets`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await adminPage.locator('h1').first().waitFor({ timeout: 15000 });
  check('后台媒体资产页标题正确', (await adminPage.locator('h1').first().innerText()).trim() === '媒体资产');

  const search = adminPage.getByLabel('搜索电影或剧集');
  await search.fill(movie.title);
  const ownerButton = adminPage.locator('button', { hasText: movie.title }).first();
  await ownerButton.waitFor({ state: 'visible', timeout: 15000 });
  await ownerButton.click();
  await adminPage.getByText(PRIMARY_DISPLAY, { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
  check(
    '后台可搜索并选中测试影片，同时列出两个版本',
    (await adminPage.getByText(PRIMARY_DISPLAY, { exact: true }).isVisible())
      && (await adminPage.getByText(SECONDARY_DISPLAY, { exact: true }).isVisible())
  );

  await adminPage.getByRole('button', { name: '新增版本' }).click();
  const createDialog = adminPage.getByRole('dialog', { name: '新增媒体版本' });
  await createDialog.waitFor({ state: 'visible', timeout: 10000 });
  check('新增媒体版本弹窗可打开', await createDialog.isVisible());
  await createDialog.getByRole('button', { name: '关闭对话框' }).click();
  await createDialog.waitFor({ state: 'hidden', timeout: 10000 });

  await adminPage.getByTitle('编辑').first().click();
  const editDialog = adminPage.getByRole('dialog', { name: '编辑媒体版本' });
  await editDialog.waitFor({ state: 'visible', timeout: 10000 });
  check('编辑媒体版本弹窗可打开', await editDialog.isVisible());
  await editDialog.getByRole('button', { name: '关闭对话框' }).click();
  await editDialog.waitFor({ state: 'hidden', timeout: 10000 });
  check('后台页面没有运行时错误', consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 3)));

  await adminPage.setViewportSize({ width: 390, height: 844 });
  await adminPage.waitForTimeout(500);
  const mobileOverflow = await adminPage.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  check('媒体资产页移动端无横向溢出', mobileOverflow.document <= mobileOverflow.viewport + 2 && mobileOverflow.body <= mobileOverflow.viewport + 2, JSON.stringify(mobileOverflow));

  const listed = await api(adminRequest, `/api/admin/media-assets?owner_type=movie&owner_id=${encodeURIComponent(movie.id)}`);
  check(
    '后台接口可读回两个临时版本',
    listed.status === 200
      && listed.body?.assets?.some((asset) => asset.id === primaryAssetId)
      && listed.body?.assets?.some((asset) => asset.id === secondaryAssetId),
    JSON.stringify(listed.body?.assets?.map((asset) => asset.id))
  );

  const removedPrimary = await api(adminRequest, `/api/admin/media-assets?id=${encodeURIComponent(primaryAssetId)}`, { method: 'DELETE' });
  const removedSecondary = await api(adminRequest, `/api/admin/media-assets?id=${encodeURIComponent(secondaryAssetId)}`, { method: 'DELETE' });
  check(
    '后台删除两个临时版本成功',
    removedPrimary.status === 200 && removedPrimary.body?.success === true
      && removedSecondary.status === 200 && removedSecondary.body?.success === true,
    JSON.stringify([removedPrimary.body, removedSecondary.body])
  );
  primaryAssetId = null;
  secondaryAssetId = null;

  const after = await waitForAssets(memberRequest, movie.id, (body) => body?.data?.videos?.[0]?.asset_id === DEMO_ASSET_ID);
  check('删除真实版本后恢复演示回退', after.body?.data?.videos?.[0]?.asset_id === DEMO_ASSET_ID, JSON.stringify(after.body?.data?.videos?.[0]));

  await detailPage.close().catch(() => undefined);
  await adminPage.close().catch(() => undefined);

  checkUpstreamIsolation({ logStart, check, allowMissingLog: true });
  db.close();
}

main()
  .catch((error) => {
    failures += 1;
    console.error('media-assets e2e crashed:', error);
  })
  .finally(async () => {
    try {
      const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
      cleanupAsset(db);
      db.close();
    } catch (error) {
      console.error('media-assets cleanup failed:', error);
    }
    await browser?.close().catch(() => undefined);
    releaseUpstreamBlock();
    console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
