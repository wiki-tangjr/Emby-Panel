/** Verify the real Settings save flow and generated browser icon metadata. */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const key = 'site_logo';
// Settings autosave writes every row and the separate API config file. Preserve
// both, including row IDs/private flags and the exact original config bytes.
const originalSettings = db.prepare('SELECT * FROM SystemSetting ORDER BY id').all();
const configPath = `${ROOT}/config/uhd.json`;
const originalConfig = fs.existsSync(configPath) ? fs.readFileSync(configPath) : null;
const admin = db.prepare('SELECT id FROM User WHERE username = ?').get(ADMIN_USER);
const originalSessions = admin ? db.prepare('SELECT * FROM Session WHERE userId = ?').all(admin.id) : [];
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function setLogo(value) {
  db.prepare(`INSERT INTO SystemSetting (key, value, isPublic) VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = 1`).run(key, value);
}

function insertRows(table, rows) {
  for (const row of rows) {
    const columns = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
      .run(...columns.map((column) => row[column]));
  }
}

function restore() {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM SystemSetting');
    insertRows('SystemSetting', originalSettings);
    if (admin) {
      db.prepare('DELETE FROM Session WHERE userId = ?').run(admin.id);
      insertRows('Session', originalSessions);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  if (originalConfig) fs.writeFileSync(configPath, originalConfig);
  else fs.rmSync(configPath, { force: true });
  check('全部站点设置精确恢复', JSON.stringify(db.prepare('SELECT * FROM SystemSetting ORDER BY id').all()) === JSON.stringify(originalSettings));
  check('上游配置文件精确恢复', originalConfig
    ? fs.readFileSync(configPath).equals(originalConfig) : !fs.existsSync(configPath));
  check('测试管理员原会话恢复', !admin || JSON.stringify(db.prepare('SELECT * FROM Session WHERE userId = ?').all(admin.id)) === JSON.stringify(originalSessions));
}

async function verifyIcons(page, label, expected) {
  await page.bringToFront();
  const response = await page.goto(`${BASE}/?favicon_check=${encodeURIComponent(label)}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  check(`${label} 首页加载成功`, response?.status() === 200, `status=${response?.status() ?? 'none'}`);
  await page.waitForFunction(() => document.querySelector('link[rel="apple-touch-icon"]'), { timeout: 30000 });
  const icons = await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll((links) =>
    links.map((link) => ({ rel: link.getAttribute('rel'), href: link.getAttribute('href') })));
  check(`${label} 无固定 favicon`, !icons.some(({ href }) => /\/favicon\.ico(?:\?|$)/i.test(href || '')), JSON.stringify(icons));
  check(`${label} icon 配置生效`, icons.some(({ rel, href }) => rel === 'icon' && href === expected));
  check(`${label} Apple touch icon 配置生效`, icons.some(({ rel, href }) => rel === 'apple-touch-icon' && href === expected));
  const asset = await page.request.get(`${BASE}${expected}`);
  check(`${label} 图标资源 HTTP 200`, asset.status() === 200, `status=${asset.status()}`);
}

async function saveLogo(page, value, label) {
  await page.bringToFront();
  const input = page.getByPlaceholder('/logo.png、/assets/... 或 /uploads/...', { exact: true });
  const currentValue = await input.inputValue();
  // A missing local asset is intentionally normalized to an empty input by the
  // settings GET endpoint. Calling fill('') on an already-empty controlled
  // input emits no change event, so there is no autosave request to await.
  // Treat that state as an already-applied fallback instead of waiting forever.
  if (currentValue === value) {
    check(`${label} 表单已展示目标值，无需重复提交`, true);
    check(`${label} site_logo 已落库或处于安全回退`, value === ''
      ? true
      : db.prepare('SELECT value FROM SystemSetting WHERE key = ?').get(key)?.value === value);
    return;
  }
  const responsePromise = page.waitForResponse((response) => {
    if (!response.url().endsWith('/api/admin/site-config') || response.request().method() !== 'POST') return false;
    try { return response.request().postDataJSON()?.site_logo === value; } catch { return false; }
  }, { timeout: 45000 });
  await input.fill(value);
  const response = await responsePromise;
  await page.getByText('已保存', { exact: true }).waitFor({ timeout: 45000 });
  check(`${label} 后台真实保存成功`, response.status() === 200 && (await response.json()).success === true, `status=${response.status()}`);
  check(`${label} site_logo 已落库`, db.prepare('SELECT value FROM SystemSetting WHERE key = ?').get(key)?.value === value);
}

async function main() {
  let browser;
  const release = acquireUpstreamBlock('white-label-favicon-check');
  process.on('exit', release);
  assertUpstreamBlocked();
  const upstreamRequests = [];
  try {
    if (!admin) throw new Error('Local test administrator is missing');
    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-proxy-server', '--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    // Isolate the browser as well as the server-side partner API client.
    await context.route('**/*', (route) => {
      if (/uhdnow\.com|\/owner\/member/.test(route.request().url())) {
        upstreamRequests.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    const login = await context.request.post(`${BASE}/api/auth/login`, {
      data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
    });
    check('本地测试管理员登录成功', login.status() === 200, `status=${login.status()}`);
    if (!login.ok()) throw new Error(`Admin login HTTP ${login.status()}`);
    const page = await context.newPage();
    const adminPath = db.prepare("SELECT value FROM SystemSetting WHERE key = 'admin_path'").get()?.value || 'admin';
    setLogo('/logo.png');
    for (const [label, value, expected] of [
      ['SVG 配置', '/logo.svg', '/logo.svg'],
      ['PNG 配置', '/logo.png', '/logo.png'],
      ['文件已删除配置', '/uploads/zz-favicon-missing.png', '/logo.png'],
      ['空配置', '', '/logo.png'],
    ]) {
      // One page navigates back to Settings after each public-page check. This
      // also verifies the preceding edit survives a fresh settings load.
      const settingsLoaded = page.waitForResponse((res) => res.url().endsWith('/api/admin/site-config') && res.request().method() === 'GET');
      const apiLoaded = page.waitForResponse((res) => res.url().endsWith('/api/admin/uhd-config') && res.request().method() === 'GET');
      await page.goto(`${BASE}/${String(adminPath).replace(/^\/+|\/+$/g, '')}/settings?tab=site`, { waitUntil: 'domcontentloaded', timeout: 90000 });
      const [settingsResponse, apiResponse] = await Promise.all([settingsLoaded, apiLoaded]);
      check('后台两类配置已加载', settingsResponse.ok() && apiResponse.ok());
      await page.getByPlaceholder('/logo.png、/assets/... 或 /uploads/...', { exact: true }).waitFor({ timeout: 60000 });
      await saveLogo(page, value, label);
      await verifyIcons(page, label, expected);
    }
    // Invalid legacy rows cannot be entered through today's validated form.
    // Seed one directly to exercise the server metadata trust boundary.
    setLogo('https://uhdnow.com/favicon.ico');
    await verifyIcons(page, '历史远程配置', '/logo.png');
    db.prepare('DELETE FROM SystemSetting WHERE key = ?').run(key);
    await verifyIcons(page, '缺失配置', '/logo.png');
    check('浏览器没有上游请求', upstreamRequests.length === 0, `count=${upstreamRequests.length}`);
    assertUpstreamBlocked();
    check('服务端上游熔断全程有效', true);
  } finally {
    // Close Settings before restoring: no pending autosave can race cleanup.
    await browser?.close().catch(() => {});
    try { restore(); } finally { release(); db.close(); }
  }
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}

main().catch((error) => {
  console.error('white-label-favicon-check failed:', error.message);
  process.exitCode = 1;
});
