/**
 * 后台本地图片配置的存在性回归：失效上传记录仍保留在库里供运营者修复，
 * 但管理端 API 与 APP 设置页不能再把一个必然 404 的 URL 发给浏览器。
 *
 * 需要正在运行的本地 staging/dev server：
 *   PANEL_BASE_URL=http://127.0.0.1:5018 \
 *   node --no-warnings scripts/admin-local-image-guard-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { chromium, request } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5018';
const ROOT = '/Users/tangjr/Desktop/emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const KEY = 'app_icon_ios';
const INVALID = '/uploads/1772885634578-%E6%8A%96%E9%9F%B3.png';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const before = db.prepare('SELECT key,value,isPublic FROM SystemSetting WHERE key=?').get(KEY) ?? null;
const upsert = db.prepare(
  'INSERT INTO SystemSetting(key,value,isPublic) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,isPublic=excluded.isPublic',
);
const checks = [];
const releaseUpstreamBlock = acquireUpstreamBlock('admin-local-image-guard-e2e');
process.on('exit', releaseUpstreamBlock);
assertUpstreamBlocked();
function check(label, pass, detail = '') {
  checks.push({ label, pass });
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}

upsert.run(KEY, INVALID, 1);
const api = await request.newContext({ baseURL: BASE });
let browser;
try {
  const login = await api.post('/api/auth/login', { data: { username: ADMIN_USER, password: ADMIN_PASS } });
  check('管理员登录成功', login.ok(), `HTTP ${login.status()}`);

  const siteConfig = await api.get('/api/admin/site-config');
  const settings = await api.get('/api/admin/settings');
  check('站点配置接口正常', siteConfig.ok(), `HTTP ${siteConfig.status()}`);
  check('通用设置接口正常', settings.ok(), `HTTP ${settings.status()}`);
  const siteJson = await siteConfig.json();
  const settingsJson = await settings.json();
  check('站点配置接口过滤失效本地图标', siteJson[KEY] === '', JSON.stringify(siteJson[KEY]));
  check('通用设置接口过滤失效本地图标', settingsJson[KEY] === '', JSON.stringify(settingsJson[KEY]));

  browser = await chromium.launch({
    headless: true,
    executablePath: EXE,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ storageState: await api.storageState() });
  const page = await context.newPage();
  const errors = [];
  const badRequests = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(`PAGEERROR ${String(error)}`));
  page.on('response', (response) => {
    if (response.status() >= 400 && response.url().includes('1772885634578')) {
      badRequests.push(`${response.status()} ${response.url()}`);
    }
  });
  await page.goto(`${BASE}/admin/settings?tab=app`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.getByText('客户端版本、下载链接').waitFor({ timeout: 90000 });
  await page.waitForTimeout(1200);
  check('APP 设置页已打开', /settings/.test(new URL(page.url()).pathname), page.url());
  check('APP 设置页不渲染失效图标 URL', await page.locator(`img[src*="1772885634578"]`).count() === 0);
  check('APP 设置页未请求失效图标', badRequests.length === 0, badRequests.join(' | '));
  check('APP 设置页无 console 错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
} finally {
  if (before) {
    db.prepare('UPDATE SystemSetting SET value=?,isPublic=? WHERE key=?').run(before.value, before.isPublic, KEY);
  } else {
    db.prepare('DELETE FROM SystemSetting WHERE key=?').run(KEY);
  }
  await api.dispose();
  if (browser) await browser.close();
}

const failed = checks.filter((item) => !item.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
if (failed.length) process.exit(1);
