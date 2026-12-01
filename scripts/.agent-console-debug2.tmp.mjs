#!/usr/bin/env node
/**
 * Browser regression for the customer-facing agent console.
 *
 * The fixture is local-only. Every request is made from a real Chromium page
 * so cookie authentication, page rendering and permission-gated fetches are
 * covered together. No upstream host is contacted.
 */
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = process.cwd();
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE = process.env.CHROMIUM_PATH
  || '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const PREFIX = `zz-agent-console-${Date.now()}-`;
const PASSWORD = 'AgentConsole2026!';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db`);
db.exec('PRAGMA busy_timeout = 15000');

const names = {
  admin: `${PREFIX}admin`,
  root: `${PREFIX}root`,
  child: `${PREFIX}child`,
  rootUser: `${PREFIX}root-user`,
  childUser: `${PREFIX}child-user`,
  outsider: `${PREFIX}outsider`,
};
const ids = {};
let checks = 0;
let failures = 0;
let templateId = null;
let databaseClosed = false;

function closeDb() {
  if (databaseClosed) return;
  db.close();
  databaseClosed = true;
}

function check(label, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return db.prepare(sql).run(...args);
    } catch (error) {
      if (error?.errcode !== 5 || attempt > 8) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * attempt);
    }
  }
}

function cleanup() {
  const rows = db.prepare('select id from User where username like ?').all(`${PREFIX}%`);
  const userIds = rows.map((row) => Number(row.id));
  if (userIds.length) {
    const marks = userIds.map(() => '?').join(',');
    run(`delete from AgentWalletEntry where agentId in (${marks})`, ...userIds);
    run(`delete from AgentPermissionGrant where agentId in (${marks}) or parentAgentId in (${marks})`, ...userIds, ...userIds);
    run(`delete from PaymentLog where orderId in (select id from "Order" where userId in (${marks}))`, ...userIds);
    run(`delete from "Order" where userId in (${marks})`, ...userIds);
    run(`delete from Session where userId in (${marks})`, ...userIds);
    run(`delete from InviteCode where ownerId in (${marks})`, ...userIds);
    run(`update User set inviterId = null where inviterId in (${marks})`, ...userIds);
    run(`delete from User where id in (${marks})`, ...userIds);
  }
  if (templateId) run('delete from AgentPermissionTemplate where id = ?', templateId);
  run('delete from AgentPermissionTemplate where name like ?', `${PREFIX}%`);
}

function insertUser(key, role, inviterId = null, extra = {}) {
  const now = Date.now();
  const result = db.prepare(`
    insert into User
      (username,email,password,plainPassword,role,adminRole,balance,commissionBalance,
       agentTrafficPool,agentTrafficUsed,trafficLimit,trafficUsed,inviterId,createdAt,updatedAt)
    values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    names[key], `${names[key]}@local.test`, bcrypt.hashSync(PASSWORD, 8), PASSWORD,
    role, extra.adminRole || null, extra.balance || 0, extra.commissionBalance || 0,
    extra.agentTrafficPool || 0, extra.agentTrafficUsed || 0, extra.trafficLimit ?? null,
    extra.trafficUsed || 0, inviterId, now, now,
  );
  ids[key] = Number(result.lastInsertRowid);
  return ids[key];
}

function grant(agentId, parentAgentId, permissions, maxDepth) {
  const now = Date.now();
  run(`insert into AgentPermissionGrant
    (id,agentId,parentAgentId,permissions,maxDepth,status,createdAt,updatedAt)
    values (?,?,?,?,?,'active',?,?)`,
    crypto.randomUUID(), agentId, parentAgentId, JSON.stringify(permissions), maxDepth, now, now);
}

function seed() {
  cleanup();
  insertUser('admin', 'admin', null, { adminRole: 'super' });
  insertUser('root', 'agent', null, { balance: 10, agentTrafficPool: 100 });
  insertUser('child', 'agent', ids.root, { agentTrafficPool: 2 });
  insertUser('rootUser', 'user', ids.root, { trafficLimit: 10 });
  insertUser('childUser', 'user', ids.child, { trafficLimit: 10 });
  insertUser('outsider', 'user', null, { trafficLimit: 10 });

  grant(ids.root, null, [
    'dashboard.read', 'users.read', 'users.create', 'users.update', 'users.disable', 'users.delete',
    'finance.read', 'finance.recharge', 'traffic.read', 'traffic.allocate', 'orders.read',
    'reports.export', 'agents.read', 'agents.create', 'agents.manage',
  ], 2);
  grant(ids.child, ids.root, ['dashboard.read', 'users.read'], 0);

  const now = Date.now();
  run(`insert into "Order" (userId,amount,type,status,createdAt,paidAt,details) values (?,?,?,'success',?,?,?)`, ids.childUser, 42, 'recharge', now, now, '{}');
  run(`insert into "Order" (userId,amount,type,status,createdAt,paidAt,details) values (?,?,?,'success',?,?,?)`, ids.outsider, 999, 'recharge', now, now, '{}');
}

async function login(context, username) {
  const page = await context.newPage();
  await page.goto(`${BASE}/api/ping`, { waitUntil: 'domcontentloaded' });
  const result = await page.evaluate(async ({ base, username: name, password }) => {
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username: name, password, rememberMe: true }),
    });
    return { status: response.status, body: await response.text() };
  }, { base: BASE, username, password: PASSWORD });
  check(`${username} 登录成功`, result.status === 200, result.body);
  return page;
}

async function api(page, path, options = {}) {
  return page.evaluate(async ({ base, path: target, options: input }) => {
    const response = await fetch(`${base}${target}`, {
      method: input.method || 'GET',
      credentials: 'include',
      headers: input.body === undefined ? undefined : { 'content-type': 'application/json' },
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    });
    const text = await response.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* CSV or plain text */ }
    return { status: response.status, data, text };
  }, { base: BASE, path, options });
}

async function main() {
  // The admin page mounts SystemStatus and can trigger a server-side upstream
  // probe before the browser can observe anything. Install the structural gate
  // before seeding, logging in, or navigating.
  const releaseUpstreamBlock = acquireUpstreamBlock('agent-console-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  seed();
  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--no-proxy-server', '--no-sandbox'] });
  const adminContext = await browser.newContext();
  const rootContext = await browser.newContext();
  const childContext = await browser.newContext();
  let adminPage;
  let rootPage;
  let childPage;
  try {
    adminPage = await login(adminContext, names.admin);
    rootPage = await login(rootContext, names.root);
    childPage = await login(childContext, names.child);

    const template = await api(adminPage, '/api/admin/agent-permissions', {
      method: 'POST',
      body: {
        action: 'template',
        name: `${PREFIX}黄金代理`,
        permissions: ['dashboard.read', 'users.read', 'users.create', 'users.update', 'users.disable', 'users.delete', 'finance.read', 'traffic.read', 'traffic.allocate', 'orders.read', 'reports.export', 'agents.read', 'agents.create', 'agents.manage'],
        maxDepth: 2,
      },
    });
    templateId = template.data?.template?.id;
    check('管理员创建代理权限模板', template.status === 200 && typeof templateId === 'string');

    const assigned = await api(adminPage, '/api/admin/agent-permissions', {
      method: 'POST', body: { action: 'grant', agentId: ids.root, templateId },
    });
    check('管理员向根代理下发模板', assigned.status === 200 && assigned.data?.grant?.status === 'active');

    const funded = await api(adminPage, '/api/admin/agents/wallet', {
      method: 'POST', body: { agentId: ids.root, balance: 5, trafficGB: 10, note: 'e2e inventory' },
    });
    check('管理员补充代理余额与流量池', funded.status === 200 && funded.data?.agent?.balance === 15 && funded.data?.agent?.trafficPool === 110);

    await adminPage.goto(`${BASE}/admin/agent-permissions`, { waitUntil: 'domcontentloaded' });
    await adminPage.locator('main').getByRole('heading', { name: '代理权限中心', exact: true }).last().waitFor({ timeout: 30000 });
    check('管理员浏览器渲染代理权限中心', true);

    const rootPermissions = await api(rootPage, '/api/agent/permissions');
    check('根代理读取自身授权与下级树', rootPermissions.status === 200 && rootPermissions.data?.grant?.permissions?.includes('agents.manage'));

    const rootUsers = await api(rootPage, '/api/agent/users?limit=100');
    const rootUsernames = (rootUsers.data?.users || []).map((user) => user.username);
    check('根代理只能读取自身代理树', rootUsers.status === 200 && rootUsernames.includes(names.childUser) && rootUsernames.includes(names.outsider) === false);

    const created = await api(rootPage, '/api/agent/users', {
      method: 'POST', body: { username: `${PREFIX}new-user`, password: 'NewUser2026!', role: 'user', trafficGB: 5, days: 30 },
    });
    const createdId = created.data?.user?.id;
    check('代理创建下级用户并扣减流量池', created.status === 201 && Number.isInteger(createdId), JSON.stringify(created));

    const createdAgent = await api(rootPage, '/api/agent/users', {
      method: 'POST', body: { username: `${PREFIX}new-agent`, password: 'NewAgent2026!', role: 'agent', trafficGB: 7, permissions: ['dashboard.read', 'finance.read', 'agents.manage'] },
    });
    const createdAgentId = createdAgent.data?.user?.id;
    const createdGrant = createdAgentId
      ? db.prepare('select permissions,maxDepth,parentAgentId from AgentPermissionGrant where agentId = ?').get(createdAgentId)
      : null;
    check('代理按级差权限发展下级代理', createdAgent.status === 201 && createdGrant?.parentAgentId === ids.root && JSON.parse(createdGrant.permissions).includes('finance.read'), JSON.stringify({createdAgent, createdGrant}));

    const disabled = await api(rootPage, '/api/agent/users', { method: 'PUT', body: { id: createdId, disabled: true } });
    const reenabled = await api(rootPage, '/api/agent/users', { method: 'PUT', body: { id: createdId, disabled: false } });
    check('代理可封禁并解封下级用户', disabled.status === 200 && disabled.data?.user?.isDisabled === true && reenabled.status === 200 && reenabled.data?.user?.isDisabled === false, JSON.stringify({disabled, reenabled}));
    const deleted = await api(rootPage, `/api/agent/users?id=${createdId}`, { method: 'DELETE' });
    check('代理可删除自己创建的下级用户', deleted.status === 200 && !db.prepare('select id from User where id = ?').get(createdId), JSON.stringify({deleted, createdId}));

    const allocatedUser = await api(rootPage, '/api/agent/wallet', { method: 'POST', body: { targetId: ids.rootUser, trafficGB: 3 } });
    const rootUserRow = db.prepare('select trafficLimit from User where id = ?').get(ids.rootUser);
    check('代理可向下级用户分配流量池', allocatedUser.status === 200 && Number(rootUserRow.trafficLimit) === 13);

    const allocatedAgent = await api(rootPage, '/api/agent/wallet', { method: 'POST', body: { targetId: ids.child, trafficGB: 4 } });
    const childRow = db.prepare('select agentTrafficPool from User where id = ?').get(ids.child);
    check('代理可向下级代理分配库存', allocatedAgent.status === 200 && Number(childRow.agentTrafficPool) === 6);

    const wallet = await api(rootPage, '/api/agent/wallet');
    check('财务流水包含下级代理但不超出代理树', wallet.status === 200 && wallet.data?.entries?.some((entry) => entry.agent?.username === names.child) && wallet.data?.entries?.every((entry) => entry.agent?.username !== names.outsider));

    const exported = await api(rootPage, '/api/agent/orders?format=csv');
    check('根代理可导出代理树订单且不含平级订单', exported.status === 200 && exported.data.includes(names.childUser) && !exported.data.includes(names.outsider));

    const childPermissions = await api(childPage, '/api/agent/permissions');
    const childUsers = await api(childPage, '/api/agent/users?limit=100');
    const childWalletBefore = await api(childPage, '/api/agent/wallet');
    const childOrdersBefore = await api(childPage, '/api/agent/orders');
    check('下级代理仅能读取自己名下用户', childPermissions.status === 200 && childUsers.status === 200 && childUsers.data?.users?.some((user) => user.username === names.childUser) && !childUsers.data?.users?.some((user) => user.username === names.rootUser));
    check('未授权的财务和订单模块被服务端拒绝', childWalletBefore.status === 403 && childOrdersBefore.status === 403);

    await childPage.goto(`${BASE}/user/agent`, { waitUntil: 'domcontentloaded' });
    await childPage.locator('main').getByText('代理商中心', { exact: true }).waitFor({ timeout: 30000 });
    check('下级代理浏览器按权限隐藏财务模块', await childPage.getByRole('button', { name: '财务与订单' }).count() === 0);

    const clipped = await api(rootPage, '/api/agent/permissions', {
      method: 'PUT', body: { agentId: ids.child, permissions: ['dashboard.read', 'users.read', 'finance.read'], maxDepth: 0 },
    });
    const childWalletAfter = await api(childPage, '/api/agent/wallet');
    check('上级可实时裁剪并重新授予下级财务权限', clipped.status === 200 && childWalletAfter.status === 200 && childWalletAfter.data?.entries?.every((entry) => entry.agent?.username !== names.root));

    await rootPage.goto(`${BASE}/user/agent`, { waitUntil: 'domcontentloaded' });
    await rootPage.locator('main').getByText('代理商中心', { exact: true }).waitFor({ timeout: 30000 });
    check('根代理浏览器显示完整代理商中心', await rootPage.getByRole('button', { name: '财务与订单' }).count() === 1);

    await childPage.goto(`${BASE}/user/agent`, { waitUntil: 'domcontentloaded' });
    await childPage.locator('main').getByText('代理商中心', { exact: true }).waitFor({ timeout: 30000 });
    check('下级代理浏览器在授权变更后显示财务模块', await childPage.getByRole('button', { name: '财务与订单' }).count() === 1);

    const revoked = await api(adminPage, '/api/admin/agent-permissions', { method: 'PUT', body: { agentId: ids.root, status: 'revoked' } });
    const rootAfterRevoke = await api(rootPage, '/api/agent/permissions');
    const childAfterRevoke = await api(childPage, '/api/agent/users');
    check('管理员实时回收根代理并级联阻断下级', revoked.status === 200 && rootAfterRevoke.status === 403 && childAfterRevoke.status === 403);

  } finally {
    await browser.close();
    try { cleanup(); } finally { closeDb(); }
  }

  console.log(`\n${checks - failures}/${checks} passed`);
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  try { if (!databaseClosed) cleanup(); } catch { /* best effort */ }
  closeDb();
  process.exitCode = 1;
});
