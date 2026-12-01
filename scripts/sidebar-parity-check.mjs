#!/usr/bin/env node
/**
 * 会员中心侧边栏与上游新版导航对齐检查。
 *
 * 上游 2026-09 改版后移除了工单/公告/教程/客服四条帮助路由，并把「服务工具」
 * 组收敛为线路测速 + 文档外链。本脚本用一个一次性会员账号打开 /user，断言：
 *   1. 四条已下线路由不再出现在侧边栏；
 *   2. 上游仍保留的导航项一个不少；
 *   3. 工具组仍提供文档入口（站内 /docs 或后台配置的外链）；
 *   4. 旧链接没有被硬 404 掉，历史书签仍能打开。
 *
 * 单浏览器、串行、一次性账号，结束时清库。
 * Run: nice -n 15 node scripts/sidebar-parity-check.mjs
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const USERNAME = 'zz-sidebar-parity';
const PASSWORD = 'SidebarParity2026!';
const EMAIL = `${USERNAME}@t.local`;

/** 上游新版侧边栏保留的全部入口；少一个都算回归。 */
const REQUIRED_INTERNAL = [
  '/user', '/user/subscription/plans', '/user/subscription/records', '/user/fund-orders',
  '/user/redeem', '/user/security', '/user/invite', '/user/team',
  '/user/help/media-requests', '/user/help/media-requests/mine', '/user/help/media-requests/plaza',
];
/** 上游新版已经删掉的帮助分区；只允许走旧链接兼容，不允许回到导航。 */
const RETIRED = [
  '/user/help/tickets', '/user/help/announcements', '/user/help/support', '/user/help/tutorial',
];

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
function cleanup() {
  const row = db.prepare('select id from User where username = ?').get(USERNAME);
  if (row) {
    for (const table of ['Session', 'SecurityFlow', 'NotifyLog', 'MediaFavorite', 'MediaPlaybackState']) {
      try { db.prepare(`delete from ${table} where userId = ?`).run(row.id); } catch {}
    }
    try { db.prepare('delete from InviteCode where ownerId = ?').run(row.id); } catch {}
    db.prepare('delete from User where id = ?').run(row.id);
  }
  db.prepare('delete from VerificationCode where email = ?').run(EMAIL);
}

cleanup();
const now = Date.now();
db.prepare(
  `insert into User (username, email, password, plainPassword, role, createdAt, updatedAt)
   values (?, ?, ?, ?, 'user', ?, ?)`,
).run(USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD, now, now);

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: EXE,
    args: ['--disable-gpu', '--no-proxy-server'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

  const login = await page.request.post(`${BASE}/api/auth/login`, {
    data: { username: USERNAME, password: PASSWORD },
  });
  check('一次性会员登录', login.ok(), String(login.status()));
  const setCookie = (login.headers()['set-cookie'] || '');
  const token = (setCookie.match(/token=([^;]+)/) || [])[1];
  check('登录返回会话 cookie', Boolean(token));
  if (token) {
    await page.context().addCookies([{ name: 'token', value: token, url: BASE }]);
  }

  await gotoResilient(page, `${BASE}/user`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#user-sidebar', { timeout: 15000 });

  const sidebar = page.locator('#user-sidebar');
  const hrefs = await sidebar.locator('a[href]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));
  check('侧边栏已渲染出链接', hrefs.length > 0, `links=${hrefs.length}`);

  for (const path of REQUIRED_INTERNAL) {
    check(`保留导航 ${path}`, hrefs.includes(path));
  }
  for (const path of RETIRED) {
    check(`已下线项移出导航 ${path}`, !hrefs.includes(path));
  }
  check(
    '工具组保留文档入口',
    hrefs.some((href) => href === '/docs' || /^https?:\/\//.test(href)),
    hrefs.filter((href) => href === '/docs' || /^https?:\/\//.test(href)).join(','),
  );

  // The legacy support pages are still valid deep links, but Next dev compiles
  // each page lazily. Warm them serially before the actual compatibility
  // assertions so a cold webpack build cannot masquerade as a broken redirect.
  for (const legacy of RETIRED) {
    await page.request.get(`${BASE}${legacy}`, { timeout: 120000 }).catch(() => undefined);
  }
  async function legacyGet(path) {
    let lastError;
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        return await page.request.get(`${BASE}${path}`, { timeout: 90000 });
      } catch (error) {
        lastError = error;
        if (attempt === 4) throw error;
        await waitForDevServer(BASE, { timeoutMs: 120000 });
      }
    }
    throw lastError;
  }
  for (const legacy of RETIRED) {
    const response = await legacyGet(legacy);
    check(`旧链接仍可打开 ${legacy}`, response.ok(), String(response.status()));
  }
} catch (error) {
  check('脚本执行完成', false, error?.stack || String(error));
} finally {
  if (browser) await browser.close();
  cleanup();
  db.close();
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
