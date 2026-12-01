#!/usr/bin/env node
/**
 * Admin referral assignment integrity regression.
 *
 * The old admin PUT handlers accepted self-links, descendant links and missing
 * inviter ids. This test exercises both the single-user and collection update
 * routes through a real browser context, while keeping every fixture local and
 * without a configured upstream member id.
 */
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';
const PREFIX = `zz-referral-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
const NAMES = {
  admin: `${PREFIX}-admin`,
  target: `${PREFIX}-target`,
  parent: `${PREFIX}-parent`,
  child: `${PREFIX}-child`,
};
const PASSWORD = 'ReferralAdmin2026!';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let activeBrowser = null;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) {
  return db.prepare(sql).run(...args);
}

function one(sql, ...args) {
  return db.prepare(sql).get(...args);
}

function cleanup() {
  const rows = db
    .prepare(`SELECT id FROM User WHERE username IN (${Object.values(NAMES).map(() => '?').join(',')})`)
    .all(...Object.values(NAMES));
  const ids = rows.map((row) => Number(row.id));
  if (!ids.length) return;
  const marks = ids.map(() => '?').join(',');
  run(`UPDATE User SET inviterId = NULL WHERE inviterId IN (${marks})`, ...ids);
  run(`DELETE FROM Session WHERE userId IN (${marks})`, ...ids);
  run(`DELETE FROM SecurityFlow WHERE userId IN (${marks})`, ...ids);
  run(`DELETE FROM NotifyLog WHERE userId IN (${marks})`, ...ids);
  run(`DELETE FROM InviteCode WHERE ownerId IN (${marks})`, ...ids);
  run(`DELETE FROM User WHERE id IN (${marks})`, ...ids);
}

function seed() {
  cleanup();
  const now = Date.now();
  const hash = bcrypt.hashSync(PASSWORD, 8);
  const insert = db.prepare(
    `INSERT INTO User (username, email, password, plainPassword, role, adminRole,
      balance, commissionBalance, autoRenew, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)`,
  );
  const add = (key, role, adminRole = null) => Number(
    insert.run(
      NAMES[key],
      `${NAMES[key]}@t.local`,
      hash,
      PASSWORD,
      role,
      adminRole,
      now,
      now,
    ).lastInsertRowid,
  );
  return {
    admin: add('admin', 'admin', 'super'),
    target: add('target', 'user'),
    parent: add('parent', 'user'),
    child: add('child', 'user'),
  };
}

function cookieFrom(response) {
  const setCookies = response.headers.getSetCookie?.() || [];
  const value = setCookies.find((item) => item.startsWith('token='));
  return value ? value.split(';', 1)[0] : null;
}

async function login(username) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD, rememberMe: true }),
  });
  return { response, cookie: cookieFrom(response) };
}

async function api(path, { method = 'GET', cookie, body } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text.slice(0, 200) };
  }
  return { status: response.status, body: parsed };
}

async function main() {
  const releaseUpstreamBlock = acquireUpstreamBlock('admin-referral-integrity-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);
  const ids = seed();
  console.log(`seeded ${JSON.stringify(ids)}`);

  const adminLogin = await login(NAMES.admin);
  check('超级管理员可以登录', adminLogin.response.status === 200 && Boolean(adminLogin.cookie), `status=${adminLogin.response.status}`);

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--no-proxy-server'],
  });
  activeBrowser = browser;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{
      name: 'token',
      value: adminLogin.cookie.slice('token='.length),
      url: BASE,
      httpOnly: true,
      sameSite: 'Lax',
    }]);
    const page = await context.newPage();
    const upstreamHits = [];
    const pageErrors = [];
    page.on('request', (request) => {
      if (/uhdnow\.com|\/owner\/member/.test(request.url())) upstreamHits.push(request.url());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(`${BASE}/admin/users`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    check('后台用户页在浏览器中打开', new URL(page.url()).pathname.endsWith('/users'), page.url());

    const browserSelf = await page.evaluate(async (id) => {
      const response = await fetch(`/api/admin/users/${id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ inviterId: id }),
      });
      return { status: response.status, body: await response.json() };
    }, ids.target);
    check('浏览器提交自邀被拒绝', browserSelf.status === 400 && /自己的邀请人/.test(browserSelf.body?.error || ''), JSON.stringify(browserSelf));
    check('自邀拒绝后数据库保持空上级', one('SELECT inviterId FROM User WHERE id = ?', ids.target)?.inviterId == null);

    const singleInvalid = await api(`/api/admin/users/${ids.target}`, {
      method: 'PUT', cookie: adminLogin.cookie, body: { inviterId: 999999999 },
    });
    check('单用户接口对不存在的邀请人返回 400', singleInvalid.status === 400 && singleInvalid.body?.error === '无效的邀请人', JSON.stringify(singleInvalid));

    const singleValid = await api(`/api/admin/users/${ids.target}`, {
      method: 'PUT', cookie: adminLogin.cookie, body: { inviterId: ids.parent },
    });
    check('单用户接口允许有效上级', singleValid.status === 200, JSON.stringify(singleValid));
    check('有效上级已落库', Number(one('SELECT inviterId FROM User WHERE id = ?', ids.target)?.inviterId) === ids.parent);

    const singleCycle = await api(`/api/admin/users/${ids.parent}`, {
      method: 'PUT', cookie: adminLogin.cookie, body: { inviterId: ids.target },
    });
    check('单用户接口拒绝绑定到下级用户', singleCycle.status === 400 && /下级用户/.test(singleCycle.body?.error || ''), JSON.stringify(singleCycle));
    check('拒绝循环后原上级关系保持', one('SELECT inviterId FROM User WHERE id = ?', ids.parent)?.inviterId == null);

    run('UPDATE User SET inviterId = NULL WHERE id IN (?, ?)', ids.target, ids.parent);
    const [raceTarget, raceParent] = await Promise.all([
      api(`/api/admin/users/${ids.target}`, {
        method: 'PUT', cookie: adminLogin.cookie, body: { inviterId: ids.parent },
      }),
      api(`/api/admin/users/${ids.parent}`, {
        method: 'PUT', cookie: adminLogin.cookie, body: { inviterId: ids.target },
      }),
    ]);
    const raceStatuses = [raceTarget.status, raceParent.status].sort((a, b) => a - b);
    check('并发互邀最多只有一条写入成功', raceStatuses[0] === 200 && raceStatuses[1] === 400, JSON.stringify(raceStatuses));
    const raceRows = db.prepare('SELECT id, inviterId FROM User WHERE id IN (?, ?) ORDER BY id').all(ids.target, ids.parent);
    const hasCycle = raceRows.length === 2 && Number(raceRows[0].inviterId) === Number(raceRows[1].id)
      && Number(raceRows[1].inviterId) === Number(raceRows[0].id);
    check('并发互邀后数据库没有循环', !hasCycle, JSON.stringify(raceRows));

    run('UPDATE User SET inviterId = NULL WHERE id IN (?, ?)', ids.target, ids.parent);

    const collectionSelf = await api('/api/admin/users', {
      method: 'PUT', cookie: adminLogin.cookie, body: { id: ids.target, inviterId: ids.target },
    });
    check('集合接口对自邀返回 400', collectionSelf.status === 400 && /自己的邀请人/.test(collectionSelf.body?.error || ''), JSON.stringify(collectionSelf));

    const collectionInvalid = await api('/api/admin/users', {
      method: 'PUT', cookie: adminLogin.cookie, body: { id: ids.target, inviterId: 'not-an-id' },
    });
    check('集合接口对非法邀请人 id 返回 400', collectionInvalid.status === 400 && collectionInvalid.body?.error === '无效的邀请人', JSON.stringify(collectionInvalid));

    const collectionValid = await api('/api/admin/users', {
      method: 'PUT', cookie: adminLogin.cookie, body: { id: ids.target, inviterId: ids.parent },
    });
    check('集合接口允许有效上级', collectionValid.status === 200, JSON.stringify(collectionValid));
    check('集合接口有效上级已落库', Number(one('SELECT inviterId FROM User WHERE id = ?', ids.target)?.inviterId) === ids.parent);

    const collectionCycle = await api('/api/admin/users', {
      method: 'PUT', cookie: adminLogin.cookie, body: { id: ids.parent, inviterId: ids.target },
    });
    check('集合接口拒绝循环', collectionCycle.status === 400 && /下级用户/.test(collectionCycle.body?.error || ''), JSON.stringify(collectionCycle));
    check('集合接口拒绝循环后数据库无环', one('SELECT inviterId FROM User WHERE id = ?', ids.parent)?.inviterId == null);
    check('浏览器控制台无页面异常', pageErrors.length === 0, JSON.stringify(pageErrors));
    check('浏览器未触达真实上游', upstreamHits.length === 0, JSON.stringify(upstreamHits));
  } finally {
    await browser.close();
    activeBrowser = null;
  }

  checkUpstreamIsolation({ logStart, check, requireTrace: false });
  cleanup();
  releaseUpstreamBlock();
  console.log(`${checks - failures}/${checks} ALL GREEN`);
  process.exitCode = failures ? 1 : 0;
}

main().catch(async (error) => {
  console.error(error);
  if (activeBrowser) await activeBrowser.close().catch(() => undefined);
  cleanup();
  process.exitCode = 1;
});
