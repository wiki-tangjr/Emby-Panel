import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';
import { gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PLAYWRIGHT_CORE = process.env.PLAYWRIGHT_CORE_MODULE
  || '/Users/tangjr/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/index.mjs';
const { chromium } = await import(PLAYWRIGHT_CORE);
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const keys = ['site_media_url', 'app_browser_url', 'media_lines'];
const original = Object.fromEntries(keys.map((key) => [key, db.prepare('select value, isPublic from SystemSetting where key = ?').get(key)]));
const username = `zz-media-links-${crypto.randomBytes(5).toString('hex')}`;
const password = crypto.randomBytes(18).toString('base64url');
let checks = 0;
let failures = 0;
function check(label, pass, detail = '') {
  checks++;
  if (!pass) failures++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}
function configure(media, browser, lines) {
  for (const [key, value] of Object.entries({ site_media_url: media, app_browser_url: browser, media_lines: lines })) {
    db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
      on conflict(key) do update set value = excluded.value, isPublic = 1`).run(key, value);
  }
}
async function main() {
  const release = acquireUpstreamBlock('media-links-white-label-e2e');
  assertUpstreamBlocked();
  let browser;
  let userId;
  try {
    if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
    const now = Date.now();
    db.prepare(`insert into User (username, password, role, balance, commissionBalance, autoRenew, createdAt, updatedAt)
      values (?, ?, 'agent', 0, 0, 0, ?, ?)`).run(username, bcrypt.hashSync(password, 8), now, now);
    userId = db.prepare('select id from User where username = ?').get(username).id;
    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const page = await context.newPage();
    let login;
    for (let attempt = 0; attempt < 5; attempt++) {
      login = await context.request.post(`${BASE}/api/auth/login`, { data: { username, password } });
      if (login.ok()) break;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    check('临时代理账号登录', login?.ok(), `status=${login?.status()}`);
    if (!login?.ok()) throw new Error('登录失败');

    const cases = [
      {
        label: '自有线路', media: 'https://media.operator.example/player', browser: '',
        lines: '主线路|https://media.operator.example/media|推荐线路',
        lineIds: ['line-1'], names: ['主线路'], privateValues: ['https://media.operator.example/media'],
      },
      {
        label: '上游目标与自有备用', media: 'https://www.uhdnow.com/player', browser: 'https://backup.operator.example',
        lines: '主线路|https://www.uhdnow.com/media|推荐线路\n备用线路|https://backup.operator.example/media|备用入口',
        lineIds: ['line-1', 'line-2'], names: ['主线路', '备用线路'],
        privateValues: ['https://www.uhdnow.com/media', 'https://backup.operator.example/media'],
      },
      {
        label: '危险协议与站内回退', media: 'javascript:alert(1)', browser: 'data:text/html,hi',
        lines: '坏线路|javascript:alert(1)|误配\n站内线路|/stream|可用',
        lineIds: ['line-2'], names: ['站内线路'], privateValues: ['/stream'],
      },
      {
        label: '全部误配', media: 'javascript:alert(1)', browser: 'data:text/html,hi',
        lines: '坏线路|javascript:alert(1)|误配\n危险线路|data:text/html,hi|误配',
        lineIds: [], names: [], privateValues: [],
      },
    ];
    const forbiddenKeys = ['domain', 'target', 'url'];
    const hasPrivateLineFields = (lines) => lines.some((line) => forbiddenKeys.some((key) => Object.prototype.hasOwnProperty.call(line, key)));
    const hasUpstreamText = (value) => /uhdnow\.com|https?:\/\/[^\s"']*uhdnow/i.test(JSON.stringify(value));
    for (const item of cases) {
      const hiddenExternalValues = item.privateValues.filter((value) => /^https?:\/\//i.test(value));
      configure(item.media, item.browser, item.lines);
      const lineResponse = await context.request.get(`${BASE}/api/public/media-lines`);
      const lineData = await lineResponse.json();
      const publicLines = Array.isArray(lineData) ? lineData.filter((line) => line.enabled !== false) : [];
      const publicIds = publicLines.map((line) => line.id);
      const publicNames = publicLines.map((line) => line.name);
      check(`${item.label} 公开线路仅含元数据`, lineResponse.ok() && JSON.stringify(publicIds) === JSON.stringify(item.lineIds) && JSON.stringify(publicNames) === JSON.stringify(item.names) && !hasPrivateLineFields(Array.isArray(lineData) ? lineData : []), JSON.stringify(lineData));
      check(`${item.label} 公开线路不含目标地址`, !hasUpstreamText(lineData) && hiddenExternalValues.every((value) => !JSON.stringify(lineData).includes(value)), JSON.stringify(lineData));

      const configResponse = await context.request.get(`${BASE}/api/public/config`);
      const configData = await configResponse.json();
      let configLines = [];
      try {
        configLines = JSON.parse(configData.media_lines || '[]');
      } catch {}
      check(`${item.label} 公开配置保持本站播放入口`, configResponse.ok() && configData.site_media_url === '/stream' && configData.app_browser_url === '/stream', JSON.stringify({ site_media_url: configData.site_media_url, app_browser_url: configData.app_browser_url }));
      check(`${item.label} 公开配置不含线路目标`, !hasPrivateLineFields(Array.isArray(configLines) ? configLines : []) && !hasUpstreamText(configData) && hiddenExternalValues.every((value) => !JSON.stringify(configData).includes(value)), JSON.stringify(configData));

      const speedResponse = await context.request.get(`${BASE}/api/speed-test/domains`);
      const speedData = await speedResponse.json();
      const speedLines = Array.isArray(speedData?.data?.list) ? speedData.data.list : [];
      const speedConfiguredIds = speedLines.filter((line) => line.id !== 'local').map((line) => line.id);
      check(`${item.label} 测速线路仅含元数据`, speedResponse.ok() && JSON.stringify(speedConfiguredIds) === JSON.stringify(item.lineIds) && speedLines.some((line) => line.id === 'local') && !hasPrivateLineFields(speedLines), JSON.stringify(speedLines));
      check(`${item.label} 测速线路不含目标地址`, !hasUpstreamText(speedLines) && hiddenExternalValues.every((value) => !JSON.stringify(speedLines).includes(value)), JSON.stringify(speedLines));

      const observedUrls = [];
      const recordUrl = (request) => observedUrls.push(request.url());
      page.on('request', recordUrl);
      await gotoResilient(page, `${BASE}/user`, { waitUntil: 'networkidle', timeout: 90000 }, { base: BASE });
      const streamLinks = page.locator('#user-sidebar a[href="/stream"]');
      const matches = await streamLinks.evaluateAll((nodes) => nodes.map((node) => ({ href: node.getAttribute('href'), target: node.getAttribute('target'), rel: node.getAttribute('rel') })));
      check(`${item.label} 侧栏播放入口固定本站`, matches.length > 0 && matches.every((link) => link.href === '/stream' && !link.target && !link.rel), JSON.stringify(matches));
      const leaked = await page.locator('#user-sidebar a[href*="uhdnow.com"], #user-sidebar a[href^="javascript:"], #user-sidebar a[href^="data:"]').count();
      check(`${item.label} 侧栏无泄漏`, leaked === 0, `count=${leaked}`);
      check(`${item.label} 浏览器请求无上游地址`, !observedUrls.some((url) => /uhdnow\.com/i.test(url)), observedUrls.filter((url) => /uhdnow\.com/i.test(url)).join(', '));
      page.off('request', recordUrl);

      await page.getByRole('button', { name: /导入 Emby|Import to Emby|匯入 Emby|Emby로 가져오기|Emby にインポート/ }).click();
      const lineDialog = page.getByRole('dialog', { name: /选择线路|Choose a line|選擇線路|회선 선택|視聴回線を選択/ });
      await lineDialog.waitFor({ state: 'visible', timeout: 10000 });
      const dialogText = await lineDialog.textContent();
      check(`${item.label} 线路弹窗只显示白标元数据`, item.names.every((name) => dialogText?.includes(name)) && !/uhdnow\.com|javascript:|data:text|https?:\/\//i.test(dialogText || ''), String(dialogText).slice(0, 240));
      await page.keyboard.press('Escape');
    }
    await context.close();
  } catch (error) {
    console.error(error);
    failures++;
  } finally {
    if (browser) await browser.close();
    if (userId) {
      db.prepare('delete from Session where userId = ?').run(userId);
      db.prepare('delete from User where id = ?').run(userId);
    }
    for (const key of keys) {
      const row = original[key];
      if (row) db.prepare('update SystemSetting set value = ?, isPublic = ? where key = ?').run(row.value, row.isPublic, key);
      else db.prepare('delete from SystemSetting where key = ?').run(key);
    }
    db.close();
    release();
  }
  console.log(`共 ${checks} 项检查，失败 ${failures} 项`);
  if (failures) process.exitCode = 1;
}
main();
