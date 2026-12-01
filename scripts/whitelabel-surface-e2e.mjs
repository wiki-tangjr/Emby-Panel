/** Browser proof for the remaining customer-visible white-label surfaces. */
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';
import { waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const originalBrand = db.prepare('SELECT value, isPublic FROM SystemSetting WHERE key = ?').get('site_name');
const adminPathRow = db.prepare('SELECT value FROM SystemSetting WHERE key = ?').get('admin_path');
const adminPath = String(adminPathRow?.value || 'admin').replace(/^\/+|\/+$/g, '') || 'admin';
const username = `zz-whitelabel-${crypto.randomBytes(5).toString('hex')}`;
const password = crypto.randomBytes(18).toString('base64url');
const customName = `ZZ 客户品牌 ${Date.now().toString(36)}`;
let checks = 0;
let failures = 0;

function check(label, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}

function setBrand(value) {
  db.prepare(`INSERT INTO SystemSetting (key, value, isPublic) VALUES ('site_name', ?, 1)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = 1`).run(value);
}

async function main() {
  const release = acquireUpstreamBlock('whitelabel-surface-e2e');
  const logStart = logMark('/tmp/panel-dev.log');
  let browser;
  let userId;
  try {
    assertUpstreamBlocked();
    check('开发服务已就绪', await waitForDevServer(BASE, { timeoutMs: 120000 }));
    const now = Date.now();
    const result = db.prepare(`INSERT INTO User
      (username, password, role, adminRole, balance, commissionBalance, autoRenew, createdAt, updatedAt)
      VALUES (?, ?, 'admin', 'super', 0, 0, 0, ?, ?)`).run(
      username,
      bcrypt.hashSync(password, 8),
      now,
      now,
    );
    userId = Number(result.lastInsertRowid);
    setBrand(customName);

    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const page = await context.newPage();
    const upstream = [];
    page.on('request', (request) => {
      if (/uhdnow\.com|\/owner\/member/i.test(request.url())) upstream.push(request.url());
    });

    await page.goto(`${BASE}/`, { waitUntil: 'networkidle', timeout: 90000 });
    const homeText = await page.locator('body').innerText();
    check('首页首屏显示自定义品牌', homeText.toLocaleLowerCase().includes(`${customName.toLocaleLowerCase()} media service`), homeText.slice(0, 180));
    check('首页不显示默认品牌', !homeText.includes('SHIYU MEDIA SERVICE'));

    await page.goto(`${BASE}/missing-brand-${Date.now()}`, { waitUntil: 'networkidle', timeout: 90000 });
    const notFoundText = await page.locator('body').innerText();
    check('404 页面显示自定义品牌', notFoundText.includes(customName), notFoundText.slice(0, 160));
    check('404 页面不显示默认品牌', !notFoundText.includes('视屿影业'));

    await page.goto(`${BASE}/unsubscribe`, { waitUntil: 'networkidle', timeout: 90000 });
    const unsubscribeText = await page.locator('body').innerText();
    check('退订页显示自定义品牌', unsubscribeText.includes(customName), unsubscribeText.slice(0, 160));
    check('退订页 metadata 使用自定义品牌', (await page.title()).includes(customName), await page.title());
    check('退订页不显示默认品牌', !unsubscribeText.includes('视屿影业'));

    const login = await context.request.post(`${BASE}/api/auth/login`, {
      data: { username, password, rememberMe: true },
    });
    check('临时管理员登录成功', login.status() === 200, `status=${login.status()}`);
    await page.goto(`${BASE}/${adminPath}`, { waitUntil: 'networkidle', timeout: 90000 });
    const adminText = await page.locator('body').innerText();
    check('后台顶部显示自定义品牌', adminText.toLocaleLowerCase().includes(`${customName.toLocaleLowerCase()}后台`), adminText.slice(0, 180));
    check('后台账户菜单显示自定义品牌', adminText.includes(`${customName}运营后台`));
    check('后台不显示默认品牌', !adminText.includes('视屿影业后台') && !adminText.includes('视屿影业运营后台'));
    check('白标页面无上游请求', upstream.length === 0, upstream.slice(0, 2).join(' | '));
    await page.close();
    await browser.close();
    browser = null;
    checkUpstreamIsolation({ logStart, check, allowMissingLog: true });
  } catch (error) {
    failures += 1;
    console.error(error);
  } finally {
    if (userId) db.prepare('DELETE FROM User WHERE id = ?').run(userId);
    if (originalBrand) db.prepare('UPDATE SystemSetting SET value = ?, isPublic = ? WHERE key = ?').run(originalBrand.value, originalBrand.isPublic, 'site_name');
    else db.prepare('DELETE FROM SystemSetting WHERE key = ?').run('site_name');
    await browser?.close().catch(() => undefined);
    db.close();
    release();
  }
  console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
