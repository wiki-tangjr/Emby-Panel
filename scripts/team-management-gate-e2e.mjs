#!/usr/bin/env node

/**
 * Local-only regression check for the customer team-management gate.
 *
 * The fixture has a team owner, two local-only members, and a no-plan account.
 * `config/.upstream-blocked` stays held for the whole run; uhdMemberId is null
 * on every fixture row, so no real provider account is ever touched.
 *
 * Run the candidate with:
 *   TEAM_GATE_EXPECT=guarded node scripts/team-management-gate-e2e.mjs
 * Run the disposable pre-fix source with TEAM_GATE_EXPECT=baseline.
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { chromium, resolveChromiumExecutable, workspaceRoot } from './lib/browser-runtime.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = workspaceRoot(import.meta.url);
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXPECT = process.env.TEAM_GATE_EXPECT || 'guarded';
const RUN = crypto.randomBytes(6).toString('hex');
const OWNER = `zz-team-gate-owner-${RUN}`;
const OWNER_PASSWORD = `GateOwner-${RUN}-2026!`;
const NOPLAN = `zz-team-gate-noplan-${RUN}`;
const NOPLAN_PASSWORD = `GateNoPlan-${RUN}-2026!`;
const CHILD_PUT = `zz-team-gate-put-${RUN}`;
const CHILD_DELETE = `zz-team-gate-delete-${RUN}`;
const CHILD_PASSWORD = `GateChild-${RUN}-2026!`;
const TEAM_PLAN = `ZZ gate team ${RUN}`;
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let releaseUpstreamBlock = () => undefined;
let browser = null;
let originalSetting = null;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function compact(value) {
  return JSON.stringify(value).slice(0, 400);
}

function captureSetting() {
  return db.prepare('SELECT id, key, value, description, isPublic FROM SystemSetting WHERE key = ?').get('team_management_enabled') || null;
}

function setManagement(value) {
  if (captureSetting()) {
    db.prepare('UPDATE SystemSetting SET value = ? WHERE key = ?').run(value, 'team_management_enabled');
  } else {
    db.prepare('INSERT INTO SystemSetting (key, value, description, isPublic) VALUES (?, ?, ?, ?)')
      .run('team_management_enabled', value, 'Customer team console gate', 0);
  }
}

function restoreSetting() {
  if (originalSetting) {
    db.prepare('UPDATE SystemSetting SET value = ?, description = ?, isPublic = ? WHERE id = ?')
      .run(originalSetting.value, originalSetting.description, originalSetting.isPublic, originalSetting.id);
  } else {
    db.prepare('DELETE FROM SystemSetting WHERE key = ?').run('team_management_enabled');
  }
}

function insertUser(username, password, patch = {}) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
  ).run(username, `${username}@gate.local`, bcrypt.hashSync(password, 8), password, now, now);
  const id = Number(db.prepare('SELECT id FROM User WHERE username = ?').get(username).id);
  const entries = Object.entries(patch);
  if (entries.length) {
    db.prepare(`UPDATE User SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ?`)
      .run(...entries.map(([, value]) => value), id);
  }
  return id;
}

function seed() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `INSERT INTO Plan (name, price, cycle, duration, traffic, features, isPopular, sortOrder,
       isActive, yearlyPrice, cnOptimized, isFamily, memberQuota, activeVideoDeliveryLimit,
       loginDeviceLimit, createdAt, updatedAt) VALUES (?, 99, 'team', 30, 500, '[]', 0, 999,
       0, NULL, 0, 0, 4, 0, 10, ?, ?)`,
  ).run(TEAM_PLAN, now, now);
  const planId = Number(db.prepare('SELECT id FROM Plan WHERE name = ?').get(TEAM_PLAN).id);
  const ownerId = insertUser(OWNER, OWNER_PASSWORD, {
    planId,
    teamName: 'Gate Team',
    expireDate: now + 86_400_000 * 30,
    trafficLimit: 500,
    uhdMemberId: null,
  });
  const putId = insertUser(CHILD_PUT, CHILD_PASSWORD, {
    inviterId: ownerId,
    expireDate: now + 86_400_000 * 30,
    trafficLimit: 100,
    trafficUsed: 1,
    uhdMemberId: null,
  });
  const deleteId = insertUser(CHILD_DELETE, CHILD_PASSWORD, {
    inviterId: ownerId,
    expireDate: now + 86_400_000 * 30,
    trafficLimit: 100,
    trafficUsed: 2,
    uhdMemberId: null,
  });
  const noPlanId = insertUser(NOPLAN, NOPLAN_PASSWORD);
  return { ownerId, putId, deleteId, noPlanId };
}

function cleanupUser(username) {
  const row = db.prepare('SELECT id FROM User WHERE username = ?').get(username);
  if (!row) return;
  const id = Number(row.id);
  for (const [table, column] of [
    ['Session', 'userId'],
    ['InviteCode', 'ownerId'],
    ['Order', 'userId'],
    ['WithdrawRequest', 'userId'],
    ['CommissionLog', 'inviterId'],
    ['SecurityEvent', 'userId'],
    ['SecurityChallenge', 'userId'],
    ['SecurityFlow', 'userId'],
    ['Passkey', 'userId'],
    ['NotifyLog', 'userId'],
  ]) {
    try { db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(id); } catch { /* optional table */ }
  }
  try { db.prepare('UPDATE User SET inviterId = NULL WHERE inviterId = ?').run(id); } catch { /* best effort */ }
  db.prepare('DELETE FROM User WHERE id = ?').run(id);
}

function cleanup() {
  for (const name of [OWNER, NOPLAN, CHILD_PUT, CHILD_DELETE]) cleanupUser(name);
  db.prepare('DELETE FROM Plan WHERE name = ?').run(TEAM_PLAN);
}

function cookieFrom(response) {
  const values = response.headers.getSetCookie?.() || [];
  if (values.length) return values.map((value) => value.split(';')[0]).join('; ');
  return response.headers.get('set-cookie')?.split(';')[0] || '';
}

async function login(username, password) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, rememberMe: true }),
  });
  return { response, cookie: cookieFrom(response) };
}

async function api(cookie, path, options = {}) {
  const headers = { ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), cookie, ...(options.headers || {}) };
  const response = await fetch(`${BASE}${path}`, { ...options, headers });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* report raw text */ }
  return { status: response.status, data, text };
}

function userRow(id) {
  return db.prepare('SELECT id, username, teamName, trafficUsed, inviterId FROM User WHERE id = ?').get(id);
}

async function runApiChecks(ids) {
  const ownerLogin = await login(OWNER, OWNER_PASSWORD);
  const noPlanLogin = await login(NOPLAN, NOPLAN_PASSWORD);
  check('代理商主账号登录成功', ownerLogin.response.status === 200 && Boolean(ownerLogin.cookie), `status=${ownerLogin.response.status}`);
  check('无套餐账号登录成功', noPlanLogin.response.status === 200 && Boolean(noPlanLogin.cookie), `status=${noPlanLogin.response.status}`);

  setManagement('false');
  const disabledGet = await api(ownerLogin.cookie, '/api/team/members');
  check('关闭时团队读取仍返回 200', disabledGet.status === 200, `status=${disabledGet.status}`);
  check('关闭时读取返回空订阅和空成员', disabledGet.data?.subscription === null && Array.isArray(disabledGet.data?.members) && disabledGet.data.members.length === 0, compact(disabledGet.data));
  check('关闭时读取明确返回 disabled 标记', disabledGet.data?.settings?.teamManagementEnabled === false, compact(disabledGet.data?.settings));

  const disabledCreate = await api(ownerLogin.cookie, '/api/team/members', {
    method: 'POST', body: JSON.stringify({ name: `zz-gate-new-${RUN}`, password: CHILD_PASSWORD, trafficLimit: 10 }),
  });
  check(EXPECT === 'baseline' ? '基线成员创建未被关闭开关拦截' : '关闭时成员创建被拦截', EXPECT === 'baseline' ? disabledCreate.status !== 403 : disabledCreate.status === 403, `status=${disabledCreate.status} ${compact(disabledCreate.data)}`);

  const beforeTeamName = String(userRow(ids.ownerId).teamName || '');
  const disabledSettings = await api(ownerLogin.cookie, '/api/team/settings', {
    method: 'PUT', body: JSON.stringify({ teamName: 'Gate Disabled Write' }),
  });
  const afterDisabledSettings = String(userRow(ids.ownerId).teamName || '');
  check(EXPECT === 'baseline' ? '基线团队名称写入成功' : '关闭时代理商设置被拦截', EXPECT === 'baseline' ? disabledSettings.status === 200 && afterDisabledSettings === 'Gate Disabled Write' : disabledSettings.status === 403 && afterDisabledSettings === beforeTeamName, `status=${disabledSettings.status} before=${beforeTeamName} after=${afterDisabledSettings}`);

  const disabledPut = await api(ownerLogin.cookie, `/api/members/${ids.putId}`, {
    method: 'PUT', body: JSON.stringify({ trafficUsed: 17 }),
  });
  const putAfterDisabled = Number(userRow(ids.putId).trafficUsed || 0);
  check(EXPECT === 'baseline' ? '基线成员编辑未被关闭开关拦截' : '关闭时成员编辑被拦截', EXPECT === 'baseline' ? disabledPut.status === 200 && putAfterDisabled === 17 : disabledPut.status === 403 && putAfterDisabled === 1, `status=${disabledPut.status} trafficUsed=${putAfterDisabled}`);

  const disabledDelete = await api(ownerLogin.cookie, `/api/members/${ids.deleteId}`, { method: 'DELETE' });
  const deleteStillExists = Boolean(userRow(ids.deleteId));
  check(EXPECT === 'baseline' ? '基线成员删除未被关闭开关拦截' : '关闭时成员删除被拦截', EXPECT === 'baseline' ? disabledDelete.status === 200 && !deleteStillExists : disabledDelete.status === 403 && deleteStillExists, `status=${disabledDelete.status} exists=${deleteStillExists}`);

  const disabledSettlement = await api(ownerLogin.cookie, '/api/team/settlement', {
    method: 'POST', body: JSON.stringify({ order_type: 'global', team_traffic_gb: 500, months: 1, commit: false }),
  });
  check(EXPECT === 'baseline' ? '基线代理商结算预览未被关闭开关拦截' : '关闭时代理商结算被拦截', EXPECT === 'baseline' ? disabledSettlement.status !== 403 : disabledSettlement.status === 403, `status=${disabledSettlement.status} ${compact(disabledSettlement.data)}`);

  setManagement('true');
  const enabledNoPlanGet = await api(noPlanLogin.cookie, '/api/team/members');
  check('启用时无套餐读取仍可用', enabledNoPlanGet.status === 200 && enabledNoPlanGet.data?.settings?.teamManagementEnabled !== false, `status=${enabledNoPlanGet.status} ${compact(enabledNoPlanGet.data)}`);
  const noPlanCreate = await api(noPlanLogin.cookie, '/api/team/members', {
    method: 'POST', body: JSON.stringify({ name: `zzg${RUN.slice(0, 10)}`, password: CHILD_PASSWORD, trafficLimit: 10 }),
  });
  check('启用时无套餐创建返回套餐要求', noPlanCreate.status === 400 && noPlanCreate.data?.error === '请先开通代理商方案', `status=${noPlanCreate.status} ${compact(noPlanCreate.data)}`);
  const noPlanSettingsBefore = String(userRow(ids.noPlanId).teamName || '');
  const noPlanSettings = await api(noPlanLogin.cookie, '/api/team/settings', {
    method: 'PUT', body: JSON.stringify({ teamName: 'No Plan Write' }),
  });
  const noPlanSettingsAfter = String(userRow(ids.noPlanId).teamName || '');
  check('启用时无套餐名称写入被拦截', noPlanSettings.status === 400 && noPlanSettings.data?.error === '请先开通代理商方案' && noPlanSettingsAfter === noPlanSettingsBefore, `status=${noPlanSettings.status} ${compact(noPlanSettings.data)}`);
  const noPlanPut = await api(noPlanLogin.cookie, `/api/members/${ids.putId}`, {
    method: 'PUT', body: JSON.stringify({ trafficUsed: 19 }),
  });
  check('启用时无套餐成员编辑被拦截', noPlanPut.status === 400 && noPlanPut.data?.error === '请先开通代理商方案', `status=${noPlanPut.status} ${compact(noPlanPut.data)}`);
  const noPlanDelete = await api(noPlanLogin.cookie, `/api/members/${ids.putId}`, { method: 'DELETE' });
  check('启用时无套餐成员删除被拦截', noPlanDelete.status === 400 && noPlanDelete.data?.error === '请先开通代理商方案', `status=${noPlanDelete.status} ${compact(noPlanDelete.data)}`);
}

async function runBrowserCheck() {
  if (EXPECT === 'baseline') {
    console.log('NOTE baseline browser check skipped: the pre-fix page has no disabled-state contract');
    return;
  }
  browser = await chromium.launch({
    executablePath: resolveChromiumExecutable(),
    headless: true,
    args: ['--disable-gpu', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 220)));
  const ownerLogin = await login(OWNER, OWNER_PASSWORD);
  const token = ownerLogin.cookie.match(/token=([^;]+)/)?.[1];
  if (token) await context.addCookies([{ name: 'token', value: token, domain: new URL(BASE).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }]);
  setManagement('false');
  await page.goto(`${BASE}/user/team`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(700);
  check('旧团队入口重定向到代理商中心并拒绝无权限账号', /\/user\/agent(?:[?#]|$)/.test(page.url()) && await page.locator('[data-testid="agent-console-unavailable"]').count() === 1, await page.locator('body').innerText().then((text) => text.slice(0, 320)));
  check('旧入口不再显示团队方案和成员控制', await page.getByText('创建代理商方案', { exact: true }).count() === 0 && await page.getByText('添加成员', { exact: true }).count() === 0, 'visible controls absent');
  check('浏览器页面无运行期错误', errors.length === 0, JSON.stringify(errors));
  await browser.close();
  browser = null;
}

async function main() {
  if (!['baseline', 'guarded'].includes(EXPECT)) throw new Error(`invalid TEAM_GATE_EXPECT=${EXPECT}`);
  releaseUpstreamBlock = acquireUpstreamBlock(`team-management-gate-${EXPECT}`);
  assertUpstreamBlocked();
  originalSetting = captureSetting();
  const ids = seed();
  try {
    await runApiChecks(ids);
    await runBrowserCheck();
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    restoreSetting();
    cleanup();
    releaseUpstreamBlock();
  }
}

try {
  await main();
} catch (error) {
  failures += 1;
  console.error(error?.stack || error);
} finally {
  db.close();
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
process.exitCode = failures ? 1 : 0;
