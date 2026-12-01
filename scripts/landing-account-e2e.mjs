#!/usr/bin/env node
/** Landing CTA parity: real login, subscription states, five locales, themes,
 * responsive layout and navigation. One browser/context/page, disposable user.
 * Run: nice -n 15 node --no-warnings scripts/landing-account-e2e.mjs
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const USER = `zz-landing-${crypto.randomBytes(5).toString('hex')}`;
const PASSWORD = crypto.randomBytes(18).toString('base64url');
const OUT = 'output/playwright/landing-account';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || 'prisma/dev.db');
const release = acquireUpstreamBlock('landing-account-e2e');
const localeCopies = [
  ['zh', '免费注册', '进入后台', '前往流媒体'],
  ['zh-TW', '免費註冊', '進入後台', '前往串流媒體'],
  ['en', 'Sign up free', 'Enter Dashboard', 'Start streaming'],
  ['ko', '무료 가입', '대시보드로 이동', '스트리밍으로 이동'],
  ['ja', '無料登録', '管理画面へ', 'ストリーミングへ'],
];
let checks = 0, failures = 0, browser, userId;
const errors = [], serverErrors = [], upstream = [];
function check(name, pass, detail = '') {
  checks++; if (!pass) failures++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}
function cleanup() {
  if (!userId) return;
  for (const table of ['Session', 'InviteCode', 'SecurityEvent', 'MediaPlaybackState', 'MediaFavorite']) {
    const key = table === 'InviteCode' ? 'ownerId' : 'userId';
    db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`).run(userId);
  }
  db.prepare('DELETE FROM AuthThrottle WHERE id = ?').run(`login:${USER}`);
  db.prepare('DELETE FROM User WHERE id = ?').run(userId);
  check('测试账号清理', !db.prepare('SELECT id FROM User WHERE id = ?').get(userId));
}
try {
  assertUpstreamBlocked();
  fs.mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  userId = Number(db.prepare(`INSERT INTO User
    (username,email,password,role,createdAt,updatedAt,autoRenew,trafficLimit)
    VALUES (?,?,?,'user',?,?,0,700)`).run(USER, `${USER}@t.local`, await bcrypt.hash(PASSWORD, 10), now, now).lastInsertRowid);
  browser = await chromium.launch({ executablePath: EXE, args: ['--disable-gpu', '--no-proxy-server'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 500 && r.url().startsWith(BASE)) serverErrors.push(`${r.status()} ${r.url()}`); });
  await context.route(/https?:\/\/([^/]+\.)?uhdnow\.com\//, route => { upstream.push(route.request().url()); return route.abort(); });
  const actions = page.locator('.landing-hero-actions');
  const primary = actions.locator('.landing-solid-button');
  const stream = actions.locator('.landing-stream-button');
  let meRequests = 0;
  page.on('request', r => { if (new URL(r.url()).pathname === '/api/auth/me') meRequests++; });
  async function home() {
    meRequests = 0;
    await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.locator('.landing-hero-actions[aria-busy="false"]').waitFor();
    check('首屏与导航只查询一次账号', meRequests === 1, `requests=${meRequests}`);
  }
  async function locale(value) {
    await page.evaluate(v => { localStorage.setItem('site_locale', v); window.dispatchEvent(new Event('storage')); }, value);
    await page.waitForFunction(v => document.documentElement.lang === (v === 'zh' ? 'zh-CN' : v), value);
  }
  async function theme(value) {
    const current = await page.locator('html').getAttribute('class');
    if (!current?.split(' ').includes(value)) await page.getByRole('button', { name: /显示与语言设置|Display and language|顯示與語言|표시|表示/ }).click();
    // The upstream control is one toggle button inside the settings popover.
    if (!current?.split(' ').includes(value)) {
      await page.locator('button.theme-toggle-button:visible').click();
      await page.keyboard.press('Escape');
    }
    await page.waitForFunction(v => document.documentElement.classList.contains(v), value);
  }
  async function layout(label) {
    const result = await actions.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const links = Array.from(el.querySelectorAll('a')).map(a => a.getBoundingClientRect());
      return { overflow: document.documentElement.scrollWidth > innerWidth + 1,
        visible: links.every(r => r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight),
        overlap: links.length > 1 && !(links[0].right <= links[1].left || links[1].right <= links[0].left || links[0].bottom <= links[1].top || links[1].bottom <= links[0].top),
        height: bounds.height };
    });
    check(`${label} 无横向溢出且入口在视口内`, !result.overflow && result.visible && !result.overlap, JSON.stringify(result));
    for (const link of await actions.locator('a').all()) await link.click({ trial: true });
  }
  await home();
  for (const [language, register] of localeCopies) {
    await locale(language);
    await page.waitForFunction(text => document.querySelector('.landing-solid-button')?.textContent?.trim() === text, register);
    check(`${language} 游客注册入口`, await primary.getAttribute('href') === '/login?redirect=/user/subscription/plans' && await stream.count() === 0);
  }
  await locale('zh');
  await primary.hover();
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.landing-solid-button')).transform.match(/matrix\(([^,]+)/)?.[1]) > 1.04);
  check('主按钮悬停放大', true);
  await primary.click();
  await page.waitForURL('**/login?redirect=/user/subscription/plans', { timeout: 90000 });
  await page.getByRole('textbox', { name: '用户名', exact: true }).fill(USER);
  await page.getByRole('textbox', { name: '密码', exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL('**/user/subscription/plans', { timeout: 90000 });
  check('注册入口经真实登录回到套餐页', true);
  await home();
  check('未订阅账号只有后台入口', await primary.innerText() === '进入后台' && await primary.getAttribute('href') === '/user' && await stream.count() === 0);
  check('导航与首屏登录态一致', await page.locator('header .landing-header-cta').innerText() === '进入后台');
  const plan = db.prepare('SELECT id FROM Plan WHERE isActive = 1 ORDER BY id LIMIT 1').get();
  if (!plan) throw new Error('A configured plan is required for the entitled fixture');
  db.prepare('UPDATE User SET planId=?, expireDate=?, cancelledAt=NULL WHERE id=?').run(plan.id, now + 86400000, userId);
  await home();
  await stream.waitFor();
  for (const [language, , dashboard, streaming] of localeCopies) {
    await locale(language);
    await page.waitForFunction(text => document.querySelector('.landing-stream-button')?.textContent?.trim() === text, streaming);
    check(`${language} 已订阅双入口`, await primary.innerText() === dashboard && await stream.getAttribute('href') === '/stream');
    for (const width of [390, 834, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await layout(`${language}/${width}`);
    }
  }
  await locale('zh');
  for (const value of ['light', 'dark']) {
    await theme(value);
    for (const width of [390, 834, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await layout(`${value}/${width}`);
      await page.screenshot({ path: `${OUT}/${value}-${width}.png` });
    }
    const colors = await stream.evaluate(el => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
    check(`${value} 流媒体按钮文字随主题变化`, colors.color === (value === 'dark' ? 'rgb(255, 255, 255)' : 'rgb(24, 32, 43)'), JSON.stringify(colors));
  }
  await stream.hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.landing-stream-button svg')).transform === 'matrix(1, 0, 0, 1, 4, 0)');
  check('流媒体入口悬停箭头位移', true);
  await stream.click();
  await page.waitForURL('**/stream', { timeout: 90000 });
  await page.locator('.media-service-main').waitFor({ timeout: 90000 });
  check('流媒体入口真实跳转并渲染', true);
  db.prepare('UPDATE User SET expireDate=? WHERE id=?').run(now - 86400000, userId);
  await home();
  check('已到期订阅隐藏流媒体入口', await stream.count() === 0 && await primary.innerText() === '进入后台');
  db.prepare('UPDATE User SET expireDate=?,cancelledAt=? WHERE id=?').run(now + 86400000, now, userId);
  await home();
  check('已退订但尚未到期仍隐藏流媒体入口', await stream.count() === 0);
  await context.clearCookies();
  await home();
  check('清除会话后恢复游客入口', await primary.innerText() === '免费注册' && await stream.count() === 0);
  await context.route('**/api/auth/me', route => route.abort('failed'));
  await home();
  check('账号请求失败时保持可用游客入口', await primary.innerText() === '免费注册');
  check('无浏览器运行时异常', errors.length === 0, errors.join('; '));
  check('无服务器 5xx', serverErrors.length === 0, serverErrors.join('; '));
  check('浏览器零上游请求', upstream.length === 0);
  assertUpstreamBlocked();
} catch (error) {
  failures++; console.error(error);
} finally {
  await browser?.close();
  cleanup(); db.close(); release();
  console.log(`${failures ? 'FAILED' : 'ALL GREEN'} ${checks - failures}/${checks}`);
  if (failures) process.exitCode = 1;
}
