/** Browser regression for customer-visible free text from admin-managed content. */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';
import { gotoResilient, requestJsonResilient, waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const PREFIX = `zz-white-content-${Date.now().toString(36)}`;
const PASS = 'WhiteContent2026!pass';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const now = Date.now();
const docTitle = `${PREFIX}-UHDNOW 文档`;
const noticeTitle = `${PREFIX}-UHD Service 公告`;
const docContent = '可见指南 https://docs.uhdnow.com/partner、docs.uhdnow.com/partner 与 [上游入口](https://docs.uhdnow.com/partner)。\n客户帮助：https://docs.customer.example/help';
const noticeContent = '公告正文含 https://www.uhdnow.com/notice、docs.uhdnow.com/notice、https://t.me/uhd_chat 和 UHD Service。\n客户入口：https://help.customer.example';
const settingKeys = ['site_name', 'app_download_android', 'app_download_notice', 'media_lines'];
const originalSettings = Object.fromEntries(settingKeys.map((key) => [key, db.prepare('select value, isPublic from SystemSetting where key = ?').get(key)]));
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function seed() {
  const hash = bcrypt.hashSync(PASS, 8);
  db.prepare(`insert into User (username, email, password, plainPassword, role, balance, commissionBalance, planId, trafficUsed, trafficLimit, expireDate, autoRenew, allowDownload, createdAt, updatedAt)
    values (?, ?, ?, ?, 'user', 0, 0, 2, 0, 700, ?, 0, 1, ?, ?)`).run(PREFIX, `${PREFIX}@test.local`, hash, PASS, now + 30 * 86_400_000, now, now);
  db.prepare(`insert into Document (title, category, content, icon, views, baseViews, sortOrder, isVisible, createdAt, updatedAt)
    values (?, ?, ?, 'BookOpen', 0, 0, 1, 1, ?, ?)`).run(docTitle, `${PREFIX}-分类`, docContent, now, now);
  db.prepare(`insert into Notice (title, content, imgUrl, type, status, createdAt, updatedAt)
    values (?, ?, '', 'notice', 'active', ?, ?)`).run(noticeTitle, noticeContent, now, now);
  db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
    on conflict(key) do update set value = excluded.value, isPublic = 1`).run('app_download_android', '/docs');
  db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
    on conflict(key) do update set value = excluded.value, isPublic = 1`).run('app_download_notice', '客户提示：https://docs.uhdnow.com/partner\n本地帮助：https://help.customer.example');
  db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
    on conflict(key) do update set value = excluded.value, isPublic = 1`).run('site_name', 'UHD Service');
  db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
    on conflict(key) do update set value = excluded.value, isPublic = 1`).run('media_lines', JSON.stringify([
    { id: 'upstream-label', name: 'UHDNOW 线路', domain: 'https://docs.uhdnow.com/media', description: 'UHD Service' },
    { id: 'customer-label', name: '客户线路', domain: 'https://media.customer.example', description: '客户入口' },
  ]));
}

function restore() {
  db.prepare('delete from Notice where title = ?').run(noticeTitle);
  db.prepare('delete from Document where title = ?').run(docTitle);
  const user = db.prepare('select id from User where username = ?').get(PREFIX);
  if (user) {
    for (const table of ['Session', 'SecurityFlow', 'SecurityChallenge', 'SecurityEvent', 'NotifyLog', 'Order', 'CommissionLog', 'CouponUsage']) {
      const column = table === 'CommissionLog' ? 'inviteeId' : 'userId';
      db.prepare(`delete from "${table}" where "${column}" = ?`).run(user.id);
    }
  }
  db.prepare('delete from User where username = ?').run(PREFIX);
  for (const key of settingKeys) {
    const snapshot = originalSettings[key];
    if (snapshot) db.prepare('update SystemSetting set value = ?, isPublic = ? where key = ?').run(snapshot.value, snapshot.isPublic, key);
    else db.prepare('delete from SystemSetting where key = ?').run(key);
  }
}

async function login(page) {
  const response = await page.request.post(`${BASE}/api/auth/login`, { data: { username: PREFIX, password: PASS, rememberMe: true } });
  check('临时账号登录成功', response.ok(), `status=${response.status()}`);
  const cookies = await page.context().cookies();
  check('登录会话已建立', cookies.some((cookie) => cookie.name === 'token'));
}

async function main() {
  const release = acquireUpstreamBlock('public-content-whitelabel-e2e');
  assertUpstreamBlocked();
  const logStart = logMark();
  let browser;
  try {
    if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
    seed();
    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-proxy-server', '--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const page = await context.newPage();
    const upstreamRequests = [];
    page.on('request', (request) => { if (/uhdnow\.com|t\.me\/(?:uhdnow|uhd_chat|uhdhelper_bot|uhdnow_bot)/i.test(request.url())) upstreamRequests.push(request.url()); });

    const tutorials = await page.request.get(`${BASE}/api/public/tutorials`).then((response) => response.json());
    const tutorialText = JSON.stringify(tutorials);
    check('公开教程 API 隐藏上游域名/品牌', !/uhdnow|UHD Service|docs\.uhdnow|docs\.\s*\/|t\.me\/uhd_/i.test(tutorialText), tutorialText.slice(-240));
    check('公开教程 API 保留客户自有帮助链接', tutorialText.includes('https://docs.customer.example/help'));
    const publicConfig = await page.request.get(`${BASE}/api/public/config`, { timeout: 90000 }).then((response) => response.json());
    const mediaLinesResponse = await requestJsonResilient(page.request, `${BASE}/api/public/media-lines`, {}, { base: BASE, log: (message) => console.log(`NOTE ${message}`) });
    const publicMediaLines = mediaLinesResponse.body;
    check('公开配置隐藏文本站点名与下载提示', !/uhdnow|UHD Service|docs\.uhdnow|t\.me\/uhd_/i.test(JSON.stringify(publicConfig)), JSON.stringify(publicConfig));
    check('公开配置保留客户下载提示链接', String(publicConfig.app_download_notice || '').includes('https://help.customer.example'));
    check('公开配置媒体线路标签不泄漏上游', !/uhdnow|UHD Service|docs\.uhdnow/i.test(String(publicConfig.media_lines || '')), String(publicConfig.media_lines || ''));
    check('独立媒体线路 API 不泄漏上游标签', !/uhdnow|UHD Service|docs\.uhdnow/i.test(JSON.stringify(publicMediaLines)), JSON.stringify(publicMediaLines));
    check('独立媒体线路 API 保留客户线路', JSON.stringify(publicMediaLines).includes('客户线路'));
    await gotoResilient(page, `${BASE}/docs`, { waitUntil: 'networkidle', timeout: 90000 }, { base: BASE });
    const docsBody = await page.locator('body').innerText();
    check('公开文档页面隐藏上游自由文本', !/uhdnow|UHD Service|docs\.uhdnow|docs\.\s*\/|t\.me\/uhd_/i.test(docsBody), docsBody.includes(PREFIX) ? 'fixture visible' : 'fixture not visible');
    check('根布局标题隐藏上游站点名', !/uhdnow|UHD Service/i.test(await page.title()), await page.title());

    const notices = await page.request.get(`${BASE}/api/public/notices`).then((response) => response.json());
    const noticeText = JSON.stringify(notices);
    check('公告 API 隐藏上游域名/品牌', !/uhdnow|UHD Service|docs\.uhdnow|docs\.\s*\/|t\.me\/uhd_/i.test(noticeText), noticeText.slice(-240));
    check('公告 API 保留客户自有帮助链接', noticeText.includes('https://help.customer.example'));

    await login(page);
    await gotoResilient(page, `${BASE}/user/help/tutorial`, { waitUntil: 'networkidle', timeout: 90000 }, { base: BASE });
    const tutorialPageBody = await page.locator('body').innerText();
    check('教程页隐藏下载提示中的上游域名', !/uhdnow|docs\.uhdnow|t\.me\/uhd_/i.test(tutorialPageBody));
    check('教程页保留下载提示中的客户链接', tutorialPageBody.includes('https://help.customer.example'));
    await gotoResilient(page, `${BASE}/user/help/announcements`, { waitUntil: 'networkidle', timeout: 90000 }, { base: BASE });
    const announcementsBody = await page.locator('body').innerText();
    check('公告页隐藏上游自由文本', !/uhdnow|UHD Service|docs\.uhdnow|t\.me\/uhd_/i.test(announcementsBody));
    check('公告页保留客户自有帮助链接', announcementsBody.includes('https://help.customer.example'));
    check('浏览器未发出上游请求', upstreamRequests.length === 0, upstreamRequests.join('|'));
    await context.close();
  } catch (error) {
    console.error(error);
    failures += 1;
  } finally {
    try { restore(); } finally {
      if (browser) await browser.close();
      try { checkUpstreamIsolation({ check, logStart, allowMissingLog: true }); } catch (error) { console.error(error); failures += 1; }
      release();
    }
  }
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}

main();
