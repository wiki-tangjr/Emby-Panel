/** Isolated Chromium acceptance for the real media proxy route; never calls UHD. */
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';

const dbPath = process.env.PANEL_DB_PATH;
const base = process.env.PANEL_BASE_URL;
const marker = process.env.UPSTREAM_BLOCK_FLAG_PATH;
const secret = process.env.JWT_SECRET;
const stubPort = Number(process.env.PANEL_MEDIA_STUB_PORT || 5071);
if (!dbPath?.startsWith('/tmp/emby-proxy-resource-browser.') || !base?.startsWith('http://127.0.0.1:') || !marker || !existsSync(marker) || !secret || process.env.DATABASE_URL !== `file:${dbPath}`) {
  throw new Error('Disposable database, local app, upstream block marker and matching JWT_SECRET are required');
}
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout=15000');
const password = 'DisposableMedia2026!';
const source = 'https://media.invalid/probe/master.m3u8';
const accounts = [
  { name: 'qa-media-a', member: 'test-member-a', traffic: 100 },
  { name: 'qa-media-b', member: 'test-member-b', traffic: 100 },
  { name: 'qa-media-unmapped', member: null, traffic: 100 },
  { name: 'qa-media-no-plan', member: 'test-member-no-plan', traffic: 0 },
];
const assetId = 'qa-resource-browser-asset';
let checks = 0;
function check(label, predicate, detail = '') {
  checks++;
  console.log(`${predicate ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
  assert.ok(predicate, label);
}
function userId(name) {
  return db.prepare('select id from User where username = ?').get(name)?.id;
}
function insertFixture() {
  const now = Date.now();
  db.prepare('insert into SystemSetting (key, value, isPublic) values (?, ?, 0) on conflict(key) do update set value=excluded.value')
    .run('media_lines', JSON.stringify([{ id: 'qa', name: '测试线路', target: `http://127.0.0.1:${stubPort}`, enabled: true }]));
  db.prepare(`insert into MediaItem (id, type, title, originTitle, description, releaseDate, releaseYear, posterPath, fanartPath, assetUpdatedAt, updatedAt)
    values (?, 'movie', 'QA movie', 'QA movie', '', '2026-10-04', 2026, '', '', ?, ?)`)
    .run('qa-resource-browser-item', new Date(now).toISOString(), now);
  db.prepare('insert into MediaAsset (id, itemId, name, displayName, playPath, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?)')
    .run(assetId, 'qa-resource-browser-item', 'QA asset', 'QA asset', source, now, now);
  for (const account of accounts) {
    db.prepare(`insert into User (username, password, role, trafficLimit, trafficUsed, expireDate, uhdMemberId, createdAt, updatedAt)
      values (?, ?, 'user', ?, 0, ?, ?, ?, ?)`).run(account.name, bcrypt.hashSync(password, 8), account.traffic, now + 86_400_000, account.member, now, now);
  }
  check('空库已种入四个隔离账号和一个片源', accounts.every((account) => Number.isInteger(userId(account.name))) && Boolean(db.prepare('select id from MediaAsset where id=?').get(assetId)));
}
function proxyPath(name) {
  const payload = { v: 1, assetId, userId: userId(name), kind: 'video', exp: Math.floor(Date.now() / 1000) + 3600 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `/api/media/proxy?token=${encodeURIComponent(`${encoded}.${signature}`)}&line=qa`;
}
async function runBrowser() {
  const playwrightPath = process.env.PLAYWRIGHT_MODULE_PATH || '/Users/tangjr/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/index.mjs';
  const executablePath = process.env.CHROMIUM_PATH || '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
  const { chromium } = await import(pathToFileURL(playwrightPath).href);
  const hits = [];
  const stub = createServer((req, res) => {
    hits.push({ path: req.url, member: req.headers['x-upstream-member-id'] || '' });
    if (req.url === '/probe/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:3,\nsegment.ts\n#EXT-X-ENDLIST\n');
    } else if (req.url === '/probe/segment.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end('disposable segment');
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise((resolve, reject) => stub.once('error', reject).listen(stubPort, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
  const leaked = [];
  const contexts = [];
  async function makePage() {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    contexts.push(context);
    const page = await context.newPage();
    page.on('request', (request) => { if (request.url().includes(`127.0.0.1:${stubPort}`) || /media\.invalid|uhdnow\.com/i.test(request.url())) leaked.push(request.url().replace(/\?.*$/, '')); });
    return page;
  }
  async function login(page, name) {
    await page.goto(`${base}/login`, { waitUntil: 'networkidle', timeout: 90000 });
    await page.locator('#login-username').fill(name);
    await page.locator('#login-password').fill(password);
    const loginResponse = page.waitForResponse((response) => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST', { timeout: 30000 });
    await page.locator('form button[type=submit]').click();
    const loginResult = await loginResponse;
    check(`${name} 登录接口返回 200`, loginResult.status() === 200, `status=${loginResult.status()}, body=${(await loginResult.text()).slice(0, 120)}`);
    const cookies = await page.context().cookies(base);
    check(`${name} 浏览器登录成功`, cookies.some((cookie) => cookie.name === 'token'));
  }
  async function get(page, url) {
    return page.evaluate(async (path) => {
      const response = await fetch(path, { credentials: 'include' });
      return { status: response.status, body: await response.text() };
    }, new URL(url, base).toString());
  }
  try {
    const page = await makePage();
    await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const pathA = proxyPath('qa-media-a');
    const anon = await get(page, pathA);
    check('未登录播放受限', anon.status === 401, `status=${anon.status}`);
    await login(page, 'qa-media-a');
    const root = await get(page, pathA);
    check('真实路由返回重写后的 HLS 清单', root.status === 200 && root.body.includes('/api/media/proxy?') && !root.body.includes('127.0.0.1') && !root.body.includes('media.invalid'), `status=${root.status}`);
    const resource = root.body.split('\n').find((line) => line.startsWith('/api/media/proxy?'));
    check('清单中只有本站代理资源地址', Boolean(resource));
    const segment = await get(page, resource);
    check('有效资源令牌可获取片段', segment.status === 200 && segment.body === 'disposable segment', `status=${segment.status}`);
    check('服务端只以用户自己的上游成员 ID 回源', hits.length === 2 && hits.every((hit) => hit.member === 'test-member-a'), `hits=${hits.length}`);
    const beforeInvalid = hits.length;
    const tampered = await get(page, `${pathA}&resource=tampered`);
    const empty = await get(page, `${pathA}&resource=`);
    check('篡改及空资源令牌均返回 403', tampered.status === 403 && empty.status === 403, `status=${tampered.status}/${empty.status}`);
    check('两种非法令牌均零回源', hits.length === beforeInvalid, `hits=${hits.length - beforeInvalid}`);
    const second = await makePage();
    await login(second, 'qa-media-b');
    const cross = await get(second, pathA);
    check('跨账号令牌被拒绝且不回源', cross.status === 403 && hits.length === beforeInvalid, `status=${cross.status}`);
    const own = await get(second, proxyPath('qa-media-b'));
    check('另一个用户只能用自己的令牌及流量身份', own.status === 200 && hits.at(-1)?.member === 'test-member-b', `status=${own.status}, member=${hits.at(-1)?.member}`);
    const third = await makePage();
    await login(third, 'qa-media-unmapped');
    const beforeNoMap = hits.length;
    const noMap = await get(third, proxyPath('qa-media-unmapped'));
    check('未绑定上游成员禁止消耗运营账号流量', noMap.status === 403 && hits.length === beforeNoMap, `status=${noMap.status}`);
    const fourth = await makePage();
    await login(fourth, 'qa-media-no-plan');
    const beforeNoPlan = hits.length;
    const noPlan = await get(fourth, proxyPath('qa-media-no-plan'));
    check('无套餐流量账号禁止播放', noPlan.status === 403 && hits.length === beforeNoPlan, `status=${noPlan.status}`);
    check('浏览器未直连替身上游或上游域名', leaked.length === 0, `requests=${leaked.length}`);
    console.log(`BROWSER_RESULT ${checks}/${checks} passed; stubHits=${hits.length}; upstreamNetwork=0`);
  } finally {
    await Promise.all(contexts.map((context) => context.close().catch(() => undefined)));
    await browser.close();
    await new Promise((resolve) => stub.close(resolve));
  }
}
try {
  if (process.argv[2] === 'seed') insertFixture();
  else if (process.argv[2] === 'browser') await runBrowser();
  else throw new Error('usage: media-proxy-resource-browser-e2e.mjs seed|browser');
} finally { db.close(); }
