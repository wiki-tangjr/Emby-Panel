/** Browser proof that the shared login/signup/recovery shell uses site_name. */
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';
import { waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const original = db.prepare('SELECT value, isPublic FROM SystemSetting WHERE key = ?').get('site_name');
const customName = `ZZ 客户账户 ${Date.now().toString(36)}`;
let checks = 0;
let failures = 0;

function check(label, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}

async function main() {
  const release = acquireUpstreamBlock('public-account-brand-e2e');
  const logStart = logMark('/tmp/panel-dev.log');
  let browser;
  try {
    assertUpstreamBlocked();
    check('开发服务已就绪', await waitForDevServer(BASE, { timeoutMs: 120000 }));
    db.prepare(`INSERT INTO SystemSetting (key, value, isPublic) VALUES ('site_name', ?, 1)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = 1`).run(customName);
    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const upstream = [];
    page.on('request', (request) => {
      if (/uhdnow\.com|\/owner\/member/i.test(request.url())) upstream.push(request.url());
    });

    for (const path of ['/login', '/signup', '/forgot-password']) {
      await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle', timeout: 90000 });
      await page.waitForFunction((name) => document.body.innerText.includes(name), customName, { timeout: 15000 });
      const heading = page.locator('h1:visible').filter({ hasText: customName }).first();
      const bodyText = await page.locator('body').innerText();
      check(`${path} 显示自定义品牌`, bodyText.includes(customName), bodyText.slice(0, 120));
      if (path !== '/forgot-password') {
        check(`${path} 标题使用自定义品牌`, await heading.isVisible(), await page.locator('h1:visible').first().innerText());
      }
      check(`${path} 不显示默认品牌`, !bodyText.includes('视屿影业') || customName === '视屿影业');
      check(`${path} 移动端无横向溢出`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    }
    check('认证页无上游请求', upstream.length === 0, upstream.slice(0, 2).join(' | '));
    await page.close();
    checkUpstreamIsolation({ logStart, check, allowMissingLog: true });
  } catch (error) {
    failures += 1;
    console.error(error);
  } finally {
    if (original) db.prepare('UPDATE SystemSetting SET value = ?, isPublic = ? WHERE key = ?').run(original.value, original.isPublic, 'site_name');
    else db.prepare('DELETE FROM SystemSetting WHERE key = ?').run('site_name');
    await browser?.close().catch(() => undefined);
    db.close();
    release();
  }
  console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
