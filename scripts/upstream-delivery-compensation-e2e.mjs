/**
 * Local-only regression for upstream delivery compensation.
 *
 * The loopback provider deliberately returns a business rejection or drops the
 * socket. The test proves that known failures are reversible, unknown outcomes
 * require an explicit operator confirmation, and a later local state change
 * blocks compensation instead of being overwritten.
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = crypto.randomBytes(5).toString('hex');
const PREFIX = `zz-comp-${RUN}-`;
const USER = `${PREFIX}user`;
const UNKNOWN_USER = `${PREFIX}unknown`;
const ADMIN = `${PREFIX}admin`;
const PASSWORD = `Comp-${RUN}-Pass!`;
const ADMIN_PASSWORD = `Admin-${RUN}-Pass!`;
const PLAN_NAME = `${PREFIX}plan`;
const MEMBER_ID = `${PREFIX}member`;
const UNKNOWN_MEMBER_ID = `${PREFIX}unknown-member`;
const TEST_FLAG_DIR = process.env.PANEL_CONFIG_DIR
  ? path.resolve(process.env.PANEL_CONFIG_DIR)
  : process.env.UPSTREAM_TEST_FLAG_DIR ? path.resolve(process.env.UPSTREAM_TEST_FLAG_DIR) : path.join(ROOT, 'config');
const STUB_FLAG = path.join(TEST_FLAG_DIR, '.upstream-stub');
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma', 'dev.db'));
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 15000');

let userId = 0;
let unknownUserId = 0;
let adminId = 0;
let planId = 0;
let server;
let port = 0;
let mode = 'business';
let userCookie = '';
let unknownCookie = '';
let adminCookie = '';
let checks = 0;
let failures = 0;
const writes = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) { return db.prepare(sql).run(...args); }
function one(sql, ...args) { return db.prepare(sql).get(...args); }
function userRow(id) {
  return one('SELECT id, balance, planId, uhdMemberId, trafficUsed, trafficLimit, expireDate, cancelledAt, teamName, activeVideoDeliveryLimit FROM User WHERE id = ?', id);
}
function taskRow(id) {
  return one('SELECT id, orderId, status, compensationStatus, compensationNote, attempts FROM UpstreamDeliveryTask WHERE id = ?', id);
}
function taskFor(id) {
  return one('SELECT * FROM UpstreamDeliveryTask WHERE userId = ? ORDER BY createdAt DESC LIMIT 1', id);
}

async function api(method, pathname, body, cookie = '') {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(BASE + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  const setCookie = response.headers.get('set-cookie') || '';
  const token = /(?:^|,\s*)token=([^;]+)/.exec(setCookie)?.[1];
  return { status: response.status, data, cookie: token ? `token=${token}` : cookie };
}

async function login(username, password) {
  const result = await api('POST', '/api/auth/login', { username, password, rememberMe: true });
  check(`${username} login`, result.status === 200 && result.cookie.includes('token='), `status=${result.status}`);
  return result.cookie;
}

function seed() {
  const now = Date.now();
  const expiry = new Date(now + 30 * 86400000).toISOString();
  const hash = bcrypt.hashSync(PASSWORD, 10);
  const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 10);
  planId = Number(run(
    `INSERT INTO Plan (name, price, cycle, duration, traffic, features, isActive, createdAt, updatedAt)
     VALUES (?, 2, 'monthly', 30, 100, '[]', 1, ?, ?)`,
    PLAN_NAME, now, now,
  ).lastInsertRowid);
  userId = Number(run(
    `INSERT INTO User (username, email, password, role, uhdMemberId, balance, trafficUsed, trafficLimit, expireDate, createdAt, updatedAt)
     VALUES (?, ?, ?, 'user', ?, 10, 2048, 100, ?, ?, ?)`,
    USER, `${USER}@local.test`, hash, MEMBER_ID, expiry, now, now,
  ).lastInsertRowid);
  unknownUserId = Number(run(
    `INSERT INTO User (username, email, password, role, uhdMemberId, balance, trafficUsed, trafficLimit, expireDate, createdAt, updatedAt)
     VALUES (?, ?, ?, 'user', ?, 10, 1024, 100, ?, ?, ?)`,
    UNKNOWN_USER, `${UNKNOWN_USER}@local.test`, hash, UNKNOWN_MEMBER_ID, expiry, now, now,
  ).lastInsertRowid);
  adminId = Number(run(
    `INSERT INTO User (username, email, password, role, createdAt, updatedAt) VALUES (?, ?, ?, 'admin', ?, ?)`,
    ADMIN, `${ADMIN}@local.test`, adminHash, now, now,
  ).lastInsertRowid);
}

function cleanup() {
  const ids = [userId, unknownUserId, adminId].filter(Boolean);
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    for (const table of ['UpstreamDeliveryTask', 'CouponUsage', 'PaymentLog', 'Order', 'Session', 'AuthThrottle']) {
      const cols = db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name);
      if (cols.includes('userId')) run(`DELETE FROM "${table}" WHERE userId IN (${marks})`, ...ids);
      else if (table === 'AuthThrottle') {
        run('DELETE FROM AuthThrottle WHERE id IN (?, ?)', `login:${USER}`, `login:${UNKNOWN_USER}`);
      }
    }
    run(`DELETE FROM User WHERE id IN (${marks})`, ...ids);
  }
  if (planId) run('DELETE FROM Plan WHERE id = ?', planId);
}

let releaseUpstreamBlock = () => undefined;

function writeFlags() {
  releaseUpstreamBlock = acquireUpstreamBlock('upstream-delivery-compensation-e2e');
  assertUpstreamBlocked();
  fs.writeFileSync(STUB_FLAG, JSON.stringify({
    baseUrl: `http://127.0.0.1:${port}`,
    pid: process.pid,
    accountName: 'stub-owner',
  }));
}

function clearFlags() {
  try { fs.unlinkSync(STUB_FLAG); } catch {}
  releaseUpstreamBlock();
}

function startStub() {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch {}
      if (req.method === 'POST' && req.url === '/auth/login') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { token: 'stub-token' } }));
        return;
      }
      if (req.method === 'PUT' && req.url?.startsWith('/owner/member/')) {
        writes.push({ url: req.url, body });
        if (mode === 'unknown') {
          req.socket.destroy();
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: false, msg: 'stub business rejection' }));
        return;
      }
      res.statusCode = 404;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: false, msg: 'not found' }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    port = server.address().port;
    resolve();
  }));
}

async function main() {
  await startStub();
  writeFlags();
  seed();

  userCookie = await login(USER, PASSWORD);
  adminCookie = await login(ADMIN, ADMIN_PASSWORD);
  const purchase = await api('POST', '/api/shop/purchase', { planId, months: 1, commit: true }, userCookie);
  const firstTask = taskFor(userId);
  check('known failure purchase creates snapshot task', purchase.status === 200 && firstTask?.status === 'pending'
    && JSON.parse(firstTask.payload).localSnapshot?.userBefore?.balance === 10
    && JSON.parse(firstTask.payload).localSnapshot?.userAfter?.balance === 8,
  JSON.stringify({ status: purchase.status, task: firstTask && { id: firstTask.id, status: firstTask.status } }));

  const firstRun = await api('POST', '/api/admin/upstream-deliveries', { taskId: firstTask.id }, adminCookie);
  check('known upstream rejection becomes eligible', firstRun.status === 200
    && firstRun.data?.task?.status === 'failed'
    && firstRun.data?.task?.compensationStatus === 'eligible', JSON.stringify(firstRun.data));
  const beforeCompensation = userRow(userId);
  const apply = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: firstTask.id,
    action: 'compensate',
    note: '确认上游业务拒绝，恢复本地状态',
  }, adminCookie);
  const afterCompensation = userRow(userId);
  const firstOrder = one('SELECT status FROM "Order" WHERE id = ?', firstTask.orderId);
  check('known failure compensation restores exact user state', apply.status === 200
    && apply.data?.state === 'applied'
    && JSON.stringify(afterCompensation) === JSON.stringify({ ...beforeCompensation, balance: 8, planId }) === false
    && afterCompensation.balance === 10
    && afterCompensation.planId === null
    && firstOrder?.status === 'failed'
    && taskRow(firstTask.id)?.compensationStatus === 'applied',
  JSON.stringify({ state: apply.data?.state, user: afterCompensation, order: firstOrder }));
  const duplicate = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: firstTask.id,
    action: 'compensate',
    note: '重复补偿请求',
  }, adminCookie);
  check('compensation is idempotent', duplicate.status === 200 && duplicate.data?.state === 'already_applied'
    && userRow(userId).balance === 10, JSON.stringify(duplicate.data));

  const secondPurchase = await api('POST', '/api/shop/purchase', { planId, months: 1, commit: true }, userCookie);
  const secondTask = taskFor(userId);
  check('conflict fixture purchase queued', secondPurchase.status === 200 && secondTask?.id !== firstTask.id);
  const secondRun = await api('POST', '/api/admin/upstream-deliveries', { taskId: secondTask.id }, adminCookie);
  run('UPDATE User SET balance = balance + 1 WHERE id = ?', userId);
  const conflict = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: secondTask.id,
    action: 'compensate',
    note: '尝试补偿但账号已有后续钱包变化',
  }, adminCookie);
  check('later wallet change blocks compensation', secondRun.data?.task?.compensationStatus === 'eligible'
    && conflict.status === 409
    && conflict.data?.state === 'blocked'
    && taskRow(secondTask.id)?.compensationStatus === 'blocked', JSON.stringify(conflict.data));

  unknownCookie = await login(UNKNOWN_USER, PASSWORD);
  const unknownPurchase = await api('POST', '/api/shop/purchase', { planId, months: 1, commit: true }, unknownCookie);
  const unknownTask = taskFor(unknownUserId);
  mode = 'unknown';
  const unknownRun = await api('POST', '/api/admin/upstream-deliveries', { taskId: unknownTask.id }, adminCookie);
  const blind = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: unknownTask.id,
    action: 'compensate',
    note: '未确认',
  }, adminCookie);
  check('unknown outcome cannot compensate blindly', unknownPurchase.status === 200
    && unknownRun.data?.task?.status === 'needs_reconcile'
    && blind.status === 409, JSON.stringify({ run: unknownRun.data, blind: blind.data }));
  const authorized = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: unknownTask.id,
    action: 'authorize_compensation',
    note: '已通过上游后台确认该请求未生效',
  }, adminCookie);
  const unknownApply = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: unknownTask.id,
    action: 'compensate',
    note: '确认上游未生效并恢复本地状态',
  }, adminCookie);
  check('operator-confirmed unknown outcome compensates once', authorized.status === 200
    && authorized.data?.state === 'authorized'
    && unknownApply.status === 200
    && unknownApply.data?.state === 'applied'
    && userRow(unknownUserId).balance === 10,
  JSON.stringify({ authorized: authorized.data, applied: unknownApply.data }));
}

try {
  await main();
} catch (error) {
  check('compensation e2e completed', false, String(error?.stack || error));
} finally {
  clearFlags();
  try { if (server) await new Promise((resolve) => server.close(resolve)); } catch {}
  try { cleanup(); } catch (error) { check('compensation fixture cleanup', false, String(error?.stack || error)); }
  db.close();
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}
