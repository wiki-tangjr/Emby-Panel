/** Browser proof that the admin login entry respects white-label settings. */
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';
import { waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const names = ['site_name', 'site_logo'];
const original = Object.fromEntries(names.map((key) => [key, db.prepare('SELECT value, isPublic FROM SystemSetting WHERE key = ?').get(key)]));
const customName = `ZZ 白标后台 ${Date.now().toString(36)}`;
let checks = 0;
let failures = 0;

function check(label, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}

function put(key, value) {
  db.prepare(`INSERT INTO SystemSetting (key, value, isPublic) VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = 1`).run(key, value);
}

function normalizeAdminPath(value) {
  const normalized = String(value ?? '').trim().replace(/^\/+|\/+$/g, '');
  return /^[a-z0-9_-]{1,64}$/i.test(normalized) ? normalized : 'admin';
}

async function main() {
  const release = acquireUpstreamBlock('admin-login-brand-e2e');
  const logStart = logMark('/tmp/panel-dev.log');
  let browser;
  try {
    assertUpstreamBlocked();
    check('开发服务已就绪', await waitForDevServer(BASE, { timeoutMs: 120000 }));
    const adminPathRow = db.prepare('SELECT value FROM SystemSetting WHERE key = ?').get('admin_path');
    const adminPath = normalizeAdminPath(adminPathRow?.value);
    put('site_name', customName);
    put('site_logo', '/logo.svg');

    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
    const upstream = [];
    page.on('request', (request) => {
      if (/uhdnow\.com|\/owner\/member/i.test(request.url())) upstream.push(request.url());
    });
    await page.goto(`${BASE}/${adminPath}/login`, { waitUntil: 'networkidle', timeout: 90000 });
    const heading = page.getByRole('heading', { name: `${customName} · 管理后台` });
    check('后台登录页显示自定义站点名称', await heading.isVisible(), await page.locator('h1').first().innerText().catch(() => ''));
    const logo = page.locator(`img[alt="${customName}"]`).first();
    check('后台登录 Logo alt 跟随自定义站点名称', await logo.count() === 1, await logo.getAttribute('alt').catch(() => 'missing'));
    check('后台登录 Logo 使用本地配置路径', (await logo.getAttribute('src').catch(() => ''))?.includes('logo.svg') === true, await logo.getAttribute('src').catch(() => 'missing'));
    check('后台登录页面不出现默认品牌', !(await page.locator('body').innerText()).includes('视屿影业 · 管理后台'));
    check('后台登录页面无上游请求', upstream.length === 0, upstream.slice(0, 2).join(' | '));
    await page.setViewportSize({ width: 390, height: 844 });
    check('移动端品牌标题仍在视口内', await heading.isVisible() && (await heading.boundingBox())?.x >= 0, JSON.stringify(await heading.boundingBox()));
    await page.close();
    checkUpstreamIsolation({ logStart, check, allowMissingLog: true });
  } catch (error) {
    failures += 1;
    console.error(error);
  } finally {
    for (const key of names) {
      const row = original[key];
      if (row) db.prepare('UPDATE SystemSetting SET value = ?, isPublic = ? WHERE key = ?').run(row.value, row.isPublic, key);
      else db.prepare('DELETE FROM SystemSetting WHERE key = ?').run(key);
    }
    await browser?.close().catch(() => undefined);
    db.close();
    release();
  }
  console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
