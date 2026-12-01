#!/usr/bin/env node
/**
 * Agent user-management security regression.
 *
 * HTTP and one browser against the already-running local dev server. Seeds disposable
 * accounts directly in SQLite, then verifies:
 *   - only accounts whose current role is `agent` can call the route;
 *   - an agent cannot mutate users outside its own referral scope;
 *   - malformed ids, passwords and notes are rejected before Prisma sees them;
 *   - a password reset changes the bcrypt hash and encrypted retention copy;
 *   - every old platform/stream credential is revoked in the same operation.
 *
 * Browser checks revoked-session recovery and old/new password login. No upstream traffic. Run:
 *   nice -n 15 node scripts/agent-users-security-e2e.mjs
 */
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

import { decryptCredential, isEncryptedCredential } from './lib/credential-vault.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const DEV_LOG = '/tmp/panel-dev.log';
const STAMP = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const PREFIX = `zz-agent-sec-${STAMP}`;
const PASSWORD = 'AgentOwner2026!';
const NEW_MEMBER_PASSWORD = 'MemberReset2026!';

const NAMES = {
  agent: `${PREFIX}-agent`,
  member: `${PREFIX}-member`,
  outsider: `${PREFIX}-outsider`,
  referrer: `${PREFIX}-referrer`,
  referred: `${PREFIX}-referred`,
};

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
const ids = new Map();

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function run(sql, ...args) {
  return db.prepare(sql).run(...args);
}

function cleanup() {
  const names = Object.values(NAMES);
  const placeholders = names.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id FROM User WHERE username IN (${placeholders})`).all(...names);
  const allIds = [...new Set([...rows.map((row) => Number(row.id)), ...ids.values()])];

  if (allIds.length) {
    const idPlaceholders = allIds.map(() => '?').join(',');
    run(`DELETE FROM AgentPermissionGrant
         WHERE agentId IN (${idPlaceholders}) OR parentAgentId IN (${idPlaceholders})`, ...allIds, ...allIds);
    run(`DELETE FROM Session WHERE userId IN (${idPlaceholders})`, ...allIds);
    run(`DELETE FROM InviteCode WHERE ownerId IN (${idPlaceholders})`, ...allIds);
    run(`DELETE FROM SecurityEvent WHERE userId IN (${idPlaceholders}) OR actorId IN (${idPlaceholders})`, ...allIds, ...allIds);
    run(`UPDATE User SET inviterId = NULL WHERE inviterId IN (${idPlaceholders})`, ...allIds);
    run(`DELETE FROM User WHERE id IN (${idPlaceholders})`, ...allIds);
  }
  for (const username of names) run('DELETE FROM AuthThrottle WHERE id = ?', `login:${username}`);
  ids.clear();
}

async function seed() {
  cleanup();
  const now = Date.now();
  const hash = await bcrypt.hash(PASSWORD, 10);
  const insert = db.prepare(
    `INSERT INTO User (username, email, password, role, balance, commissionBalance,
       autoRenew, trafficUsed, trafficLimit, createdAt, updatedAt, inviterId)
     VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, ?, ?, ?)`,
  );

  const add = (key, role, inviterId = null) => {
    const username = NAMES[key];
    const result = insert.run(username, `${username}@t.local`, hash, role, now, now, inviterId);
    const id = Number(result.lastInsertRowid);
    ids.set(key, id);
    return id;
  };

  const agentId = add('agent', 'agent');
  run(
    `INSERT INTO AgentPermissionGrant
       (id, agentId, parentAgentId, permissions, maxDepth, status, createdAt, updatedAt)
     VALUES (?, ?, NULL, ?, 0, 'active', ?, ?)`,
    crypto.randomUUID(),
    agentId,
    JSON.stringify(['dashboard.read', 'users.read', 'users.update', 'users.disable', 'users.delete']),
    now,
    now,
  );
  add('member', 'user', agentId);
  add('outsider', 'user');
  const referrerId = add('referrer', 'user');
  add('referred', 'user', referrerId);
}

function cookieFrom(response) {
  const values = response.headers.getSetCookie?.() || [];
  const token = values
    .map((value) => value.split(';', 1)[0])
    .find((value) => value.startsWith('token='));
  return token || null;
}

async function login(username, password = PASSWORD) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, rememberMe: true }),
  });
  const body = await response.json().catch(() => null);
  return { response, body, cookie: cookieFrom(response) };
}

async function api(path, { method = 'GET', cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 200) }; }
  return { status: response.status, body: data };
}

async function main() {
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);
  await seed();

  const agentLogin = await login(NAMES.agent);
  check('代理商账号可以登录', agentLogin.response.status === 200 && Boolean(agentLogin.cookie), `status=${agentLogin.response.status}`);
  const memberLogin = await login(NAMES.member);
  check('被管理用户改密前可以登录', memberLogin.response.status === 200 && Boolean(memberLogin.cookie), `status=${memberLogin.response.status}`);
  const referrerLogin = await login(NAMES.referrer);
  check('普通邀请人账号可以登录', referrerLogin.response.status === 200 && Boolean(referrerLogin.cookie), `status=${referrerLogin.response.status}`);

  const memberBefore = await api('/api/auth/me', { cookie: memberLogin.cookie });
  check('旧成员会话初始有效', memberBefore.status === 200, `status=${memberBefore.status}`);

  const anonymous = await api('/api/agent/users');
  check('未登录访问代理用户接口返回 401', anonymous.status === 401, `status=${anonymous.status}`);

  const referrerGet = await api('/api/agent/users', { cookie: referrerLogin.cookie });
  check('普通邀请人即使有下属也不能读取代理接口', referrerGet.status === 401, `status=${referrerGet.status}`);
  const referrerPut = await api('/api/agent/users', {
    method: 'PUT', cookie: referrerLogin.cookie,
    body: { id: ids.get('referred'), note: 'must not work' },
  });
  check('普通邀请人不能借下属权限改密或改备注', referrerPut.status === 401, `status=${referrerPut.status}`);
  const referrerDelete = await api(`/api/agent/users?id=${ids.get('referred')}`, {
    method: 'DELETE', cookie: referrerLogin.cookie,
  });
  check('普通邀请人不能删除下属账号', referrerDelete.status === 401, `status=${referrerDelete.status}`);

  const list = await api('/api/agent/users', { cookie: agentLogin.cookie });
  check('代理商可以读取自己的用户列表', list.status === 200 && Array.isArray(list.body?.users), `status=${list.status}`);

  const invalidIds = ['abc', '0', '-1', null];
  for (const id of invalidIds) {
    const result = await api('/api/agent/users', {
      method: 'PUT', cookie: agentLogin.cookie, body: { id, note: 'probe' },
    });
    check(`非法用户 ID ${String(id)} 返回 400`, result.status === 400, `status=${result.status}`);
  }

  const invalidPasswords = [12345678, 'short', '密'.repeat(22)];
  for (const password of invalidPasswords) {
    const result = await api('/api/agent/users', {
      method: 'PUT', cookie: agentLogin.cookie,
      body: { id: ids.get('member'), password },
    });
    check('非法密码类型或长度返回 400', result.status === 400, `status=${result.status}`);
  }

  const invalidNotes = [{ text: 'probe' }, 'x'.repeat(501)];
  for (const note of invalidNotes) {
    const result = await api('/api/agent/users', {
      method: 'PUT', cookie: agentLogin.cookie,
      body: { id: ids.get('member'), note },
    });
    check('非法备注格式或长度返回 400', result.status === 400, `status=${result.status}`);
  }

  const foreignPut = await api('/api/agent/users', {
    method: 'PUT', cookie: agentLogin.cookie,
    body: { id: ids.get('outsider'), note: 'must not work' },
  });
  check('代理商不能修改非下属用户', foreignPut.status === 403, `status=${foreignPut.status}`);
  const foreignDelete = await api(`/api/agent/users?id=${ids.get('outsider')}`, {
    method: 'DELETE', cookie: agentLogin.cookie,
  });
  check('代理商不能删除非下属用户', foreignDelete.status === 403, `status=${foreignDelete.status}`);
  check('越权删除后外部用户仍存在', Boolean(db.prepare('SELECT id FROM User WHERE id = ?').get(ids.get('outsider'))));

  const noteUpdate = await api('/api/agent/users', {
    method: 'PUT', cookie: agentLogin.cookie,
    body: { id: ids.get('member'), note: '  retained note  ' },
  });
  check('代理商可以更新下属备注', noteUpdate.status === 200 && noteUpdate.body?.user?.note === 'retained note', `status=${noteUpdate.status}`);

  const reset = await api('/api/agent/users', {
    method: 'PUT', cookie: agentLogin.cookie,
    body: { id: ids.get('member'), password: NEW_MEMBER_PASSWORD },
  });
  check('代理商可以重置下属密码', reset.status === 200, `status=${reset.status}`);

  const memberRow = db.prepare(
    'SELECT password, plainPassword, sessionsInvalidBefore FROM User WHERE id = ?',
  ).get(ids.get('member'));
  check('新密码哈希已落库', await bcrypt.compare(NEW_MEMBER_PASSWORD, memberRow.password));
  check('新密码保留可恢复密文副本',
    isEncryptedCredential(memberRow.plainPassword) && decryptCredential(memberRow.plainPassword) === NEW_MEMBER_PASSWORD);
  check('改密写入会话撤销水位', Boolean(memberRow.sessionsInvalidBefore));

  const remainingCredentials = db.prepare(
    `SELECT COUNT(*) AS count FROM Session
     WHERE userId = ? AND credentialType IN ('platform', 'stream')`,
  ).get(ids.get('member')).count;
  check('改密撤销全部平台与流媒体会话', remainingCredentials === 0, `remaining=${remainingCredentials}`);

  const oldCookie = await api('/api/auth/me', { cookie: memberLogin.cookie });
  check('改密后旧成员 Cookie 立即失效', oldCookie.status === 401, `status=${oldCookie.status}`);
  const oldPasswordLogin = await login(NAMES.member);
  check('改密后旧密码不能登录', oldPasswordLogin.response.status === 401, `status=${oldPasswordLogin.response.status}`);
  const newPasswordLogin = await login(NAMES.member, NEW_MEMBER_PASSWORD);
  check('改密后新密码可以登录', newPasswordLogin.response.status === 200 && Boolean(newPasswordLogin.cookie), `status=${newPasswordLogin.response.status}`);

  const browser = await chromium.launch({
    executablePath: '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    args: ['--disable-gpu', '--no-proxy-server'],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies([{ name: 'token', value: memberLogin.cookie.slice('token='.length), url: BASE }]);
    const page = await context.newPage();
    const pageErrors = [], upstreamHits = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await context.route(/https?:\/\/([^/]+\.)?uhdnow\.com\//, route => {
      upstreamHits.push(route.request().url());
      return route.abort();
    });
    await page.goto(`${BASE}/user`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.getByText('请重新登录后重试。', { exact: true }).waitFor({ timeout: 90000 });
    for (const [locale, label] of [['en', 'Sign in again'], ['zh-TW', '重新登入'], ['ko', '다시 로그인'], ['ja', '再ログイン'], ['zh', '重新登录']]) {
      await page.evaluate(value => {
        localStorage.setItem('site_locale', value);
        window.dispatchEvent(new Event('storage'));
      }, locale);
      await page.getByRole('link', { name: label, exact: true }).waitFor();
      check(`${locale} 会话失效恢复入口已翻译`, true);
    }
    await page.locator('main a[href="/login?redirect=/user"]').click();
    await page.waitForURL('**/login**', { timeout: 90000 });
    check('浏览器持旧会话可从过期提示进入登录页', new URL(page.url()).searchParams.get('redirect') === '/user');
    await page.getByRole('textbox', { name: '用户名', exact: true }).fill(NAMES.member);
    await page.getByRole('textbox', { name: '密码', exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByText('用户名或密码错误', { exact: true }).waitFor();
    check('浏览器提交旧密码显示可读错误并保留登录表单', new URL(page.url()).pathname === '/login');
    await page.getByRole('textbox', { name: '密码', exact: true }).fill(NEW_MEMBER_PASSWORD);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForURL('**/user', { timeout: 90000 });
    await page.locator('[data-testid="user-overview-page"]').waitFor({ timeout: 90000 });
    check('浏览器用新密码登录成功并渲染会员中心', true);
    check('改密浏览器验收无运行时异常', pageErrors.length === 0, pageErrors.join('; '));
    check('改密浏览器验收零上游请求', upstreamHits.length === 0);
  } finally {
    await browser.close();
  }

  checkUpstreamIsolation({ logStart, check, requireTrace: false, devLog: DEV_LOG, allowMissingLog: true });
  return logStart;
}

const releaseUpstreamBlock = acquireUpstreamBlock('agent-users-security-e2e');

main()
  .then(() => {
    console.log(`\n${failures === 0 ? 'ALL GREEN' : 'FAILED'} ${checks - failures}/${checks}`);
  })
  .catch((error) => {
    failures += 1;
    console.error('agent users security e2e crashed:', error);
  })
  .finally(() => {
    cleanup();
    db.close();
    releaseUpstreamBlock();
    if (failures > 0) process.exitCode = 1;
  });
