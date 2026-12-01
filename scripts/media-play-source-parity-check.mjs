/**
 * Focused browser check for the live upstream playback-source contract.
 *
 * The asset response is modified in-browser with four Dolby Vision variants,
 * so this remains a local, disposable check: no upstream account or endpoint
 * is contacted and no database rows are written.
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';

const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const MEMBER_USER = process.env.PANEL_MEDIA_USER || 'zz-speed-ui';
const MEMBER_PASS = process.env.PANEL_MEDIA_PASS || 'SpeedUi2026!';
const MOVIE_ID = process.env.PANEL_MEDIA_MOVIE_ID || 'm-0001';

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

function isLocalMediaUrl(value) {
  try {
    const parsed = new URL(String(value), BASE);
    const base = new URL(BASE);
    return parsed.origin === base.origin
      && (/^\/api\/media\/proxy\?token=/.test(`${parsed.pathname}${parsed.search}`) || /^\/assets\//.test(parsed.pathname));
  } catch {
    return false;
  }
}

function dvVersion(base, assetId, displayName, metadata) {
  return {
    ...base,
    asset_id: assetId,
    name: displayName,
    display_name: displayName,
    profile: 'Dolby Vision',
    video_range: 'Dolby Vision',
    dolby_vision: metadata,
  };
}

async function main() {
  const release = acquireUpstreamBlock('media-play-source-parity-check');
  process.on('exit', release);
  assertUpstreamBlocked();
  const logStart = logMark();

  let browser;
  try {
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
  await context.addInitScript(() => {
    localStorage.setItem('site_locale', 'zh');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new Error('clipboard blocked by fixture'); } },
    });
    document.execCommand = () => false;
  });

  const request = context.request;
  const login = await request.post(`${BASE}/api/auth/login`, {
    data: { username: MEMBER_USER, password: MEMBER_PASS, rememberMe: true },
  });
  check('媒体账号登录成功', login.status() === 200, `status=${login.status()}`);
  const cookie = cookieHeader(login);
  check('登录响应建立本地会话', cookie.includes('token='), cookie ? 'token cookie present' : 'missing token cookie');

  await context.route('**/api/public/media-lines', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { id: 'local-parity', name: '本地线路', domain: BASE, description: 'local parity fixture', enabled: true },
      ]),
    })
  );

  let injected = 0;
  await context.route(`**/api/stream/movies/${MOVIE_ID}/assets`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const base = body?.data?.videos?.[0];
    if (!base) {
      await route.fulfill({ response, json: body });
      return;
    }
    injected += 1;
    body.data.videos = [
      dvVersion(base, 'dv-p5', 'DV Profile 5', { profile: 5 }),
      dvVersion(base, 'dv-p7', 'DV Profile 7', { profile: 7 }),
      dvVersion(base, 'dv-p81', 'DV Profile 8.1', { profile: 8, bl_signal_compatibility_id: 1 }),
      dvVersion(base, 'dv-p8-unknown', 'DV Profile 8 unknown', { profile: 8 }),
      dvVersion(base, 'dv-p8-el', 'DV Profile 8 EL', { profile: 8, bl_signal_compatibility_id: 1, dv_el_present_flag: 1 }),
    ];
    await route.fulfill({ response, json: body });
  });

  let promptMessage = '';
  const page = await context.newPage();
  page.on('dialog', async (dialog) => {
    promptMessage = dialog.message();
    await dialog.dismiss();
  });
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  await page.goto(`${BASE}/stream/movies/${encodeURIComponent(MOVIE_ID)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const chooseSource = page.getByTitle('选择播放线路').first();
  await chooseSource.waitFor({ state: 'visible', timeout: 30000 });
  await chooseSource.click();
  const dialog = page.getByRole('dialog', { name: '立即播放' });
  await dialog.waitFor({ state: 'visible', timeout: 15000 });
  await dialog.getByText('DV Profile 8.1', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });

  check('资产响应注入完成', injected > 0, `responses=${injected}`);
  check('Profile 5 显示上游兼容性原因', await dialog.getByLabel('Dolby Vision Profile 5 在网页端解出来颜色不正确,请用桌面客户端播放').count() === 1);
  check('Profile 7 显示双层片源原因', await dialog.getByLabel('Dolby Vision Profile 7 是双层片源,网页端只能解基础层,画面不完整,请用桌面客户端播放').count() === 1);
  check('Profile 8.1 保持可播放', await dialog.getByText('DV Profile 8.1', { exact: true }).locator('..').getAttribute('aria-disabled') !== 'true');
  check('Profile 8 缺少兼容信息时拒绝播放', await dialog.getByLabel('杜比视界基础层兼容性信息缺失,无法确认能否按 HDR10 播放').count() === 1);
  check('Profile 8 增强层被拒绝', await dialog.getByLabel('该杜比视界片源带增强层,网页端只能解基础层,画面不完整').count() === 1);

  const playableRow = dialog.getByText('DV Profile 8.1', { exact: true }).locator('..').locator('..');
  const actions = playableRow.getByRole('button', { name: '链接与下载' });
  const hasActions = (await actions.count()) === 1;
  check('版本行显示链接与下载入口', hasActions);
  if (hasActions) {
    await actions.click();
    const menu = page.getByRole('menu', { name: '影片操作' });
    await menu.waitFor({ state: 'visible', timeout: 5000 });
    check('链接菜单包含复制播放地址', await menu.getByRole('menuitem', { name: '复制播放地址' }).count() === 1);
    const download = menu.getByRole('menuitem', { name: '下载影片' });
    const downloadHref = await download.getAttribute('href');
    check('链接菜单下载地址保持站内地址且不暴露上游', isLocalMediaUrl(downloadHref) && !/uhdnow\.com/i.test(String(downloadHref)), String(downloadHref));
    await menu.getByRole('menuitem', { name: '复制播放地址' }).click();
    check('剪贴板失败时使用上游提示文案', promptMessage === '复制以下链接', `prompt=${promptMessage || '(none)'}`);
  } else {
    check('链接菜单包含复制播放地址', false, '入口缺失');
    check('链接菜单下载地址保持站内地址且不暴露上游', false, '入口缺失');
    check('剪贴板失败时使用上游提示文案', false, '入口缺失');
  }
  check('页面没有控制台错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

  check('浏览器未触达上游', upstreamHits.length === 0, JSON.stringify(upstreamHits));
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
  console.log(`${checks - failures}/${checks} passed`);
  if (failures) process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
