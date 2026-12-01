import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';
import { gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const keys = ['enable_tg_bind_guide', 'tg_group_url', 'tg_channel_url'];
const original = Object.fromEntries(keys.map((key) => [key, db.prepare('select value, isPublic from SystemSetting where key = ?').get(key)]));
const username = `zz-tg-guide-${crypto.randomBytes(5).toString('hex')}`;
const password = crypto.randomBytes(18).toString('base64url');
let checks = 0;
let failures = 0;
const check = (name, pass, detail = '') => {
  checks++;
  if (!pass) failures++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};

async function readGuideLinks(page) {
  const locator = page.locator('[data-testid="tg-bind-guide"] a[href]');
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await locator.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));
    } catch (error) {
      const message = String(error?.message || error);
      if (attempt === 4 || !/execution context was destroyed|frame was detached|not attached/i.test(message)) {
        throw error;
      }
      await page.waitForTimeout(150 * attempt);
    }
  }
  return [];
}

function setLinks(group, channel) {
  for (const [key, value] of Object.entries({ enable_tg_bind_guide: 'true', tg_group_url: group, tg_channel_url: channel })) {
    db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
      on conflict(key) do update set value = excluded.value, isPublic = 1`).run(key, value);
  }
}

async function main() {
  const release = acquireUpstreamBlock('telegram-guide-white-label-e2e');
  assertUpstreamBlocked();
  let browser;
  let userId;
  try {
    if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
    const now = Date.now();
    db.prepare(`insert into User (username, password, role, balance, commissionBalance, autoRenew, createdAt, updatedAt)
      values (?, ?, 'user', 0, 0, 0, ?, ?)`).run(username, bcrypt.hashSync(password, 8), now, now);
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
    check('临时账号登录', login?.ok(), `status=${login?.status()}`);
    if (!login?.ok()) throw new Error('登录 API 未返回成功');

    for (const [label, group, channel, expected] of [
      ['自有地址', 'https://t.me/operator_group', 'https://t.me/operator_channel', ['https://t.me/operator_group', 'https://t.me/operator_channel']],
      ['上游误配', 'https://t.me/uhd_chat', 'https://t.me/UHDNOW', []],
      ['危险协议', 'javascript:alert(1)', 'data:text/html,hello', []],
    ]) {
      setLinks(group, channel);
      await gotoResilient(page, `${BASE}/user/security`, { waitUntil: 'networkidle', timeout: 90000 }, { base: BASE });
      const banner = page.getByTestId('tg-bind-guide');
      await banner.waitFor({ state: 'visible', timeout: 30000 });
      const links = await readGuideLinks(page);
      check(`${label} 引导横幅链接`, JSON.stringify(links) === JSON.stringify(expected), JSON.stringify(links));
      for (const href of expected) {
        const node = banner.locator(`a[href="${href}"]`);
        check(`${label} 外链安全属性 ${href}`, await node.getAttribute('target') === '_blank' && await node.getAttribute('rel') === 'noopener noreferrer');
      }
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
