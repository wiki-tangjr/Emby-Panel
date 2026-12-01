/**
 * Durable upstream-delivery outbox regression (HTTP + loopback stub only).
 *
 * It proves that a paid subscription creates one pending delivery task, a
 * successful task is idempotent, a known `{ok:false}` rejection can be
 * explicitly retried, and an unknown network result is parked for manual
 * reconciliation instead of being replayed. No browser or real upstream is
 * used.
 *
 * Run with the local dev server on 127.0.0.1:5001:
 *   node scripts/upstream-delivery-stub-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';
import { encryptCredential } from './lib/credential-vault.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const TEST_FLAG_DIR = process.env.PANEL_CONFIG_DIR ? path.resolve(process.env.PANEL_CONFIG_DIR) : process.env.UPSTREAM_TEST_FLAG_DIR ? path.resolve(process.env.UPSTREAM_TEST_FLAG_DIR) : path.join(ROOT, 'config');
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = crypto.randomBytes(5).toString('hex');
const PREFIX = `zz-delivery-${RUN}-`;
// The provider contract caps member names at 16 characters; the create-then-
// fan-out fixture must exercise the real create branch instead of failing
// locally on an overlong disposable username.
const ADMIN = `za${RUN}`;
const ADMIN_PASS = `Admin-${RUN}-Pass!`;
const MEMBER = `${PREFIX}member`;
const MEMBER_PASS = `Member-${RUN}-Pass!`;
const PLAN_NAME = `${PREFIX}plan`;
const STUB_TOKEN = `delivery-stub-${RUN}`;
const STUB_FLAG = path.join(TEST_FLAG_DIR, '.upstream-stub');
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let planId = null;
let adminId = null;
let memberId = null;
let cookie = '';
let mode = 'success';
let stubServer;
let stubPort;
const remoteMembers = new Map();

function rememberMember(id, patch = {}) {
  const current = remoteMembers.get(String(id)) || { id: String(id) };
  remoteMembers.set(String(id), { ...current, ...patch, id: String(id) });
}

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function sqlUser(username, password, role = 'user', uhdMemberId = null, balance = 0) {
  const now = Date.now();
  return Number(db.prepare(
    `INSERT INTO User (username, password, plainPassword, uhdMemberId, role, adminRole, balance, planId, trafficUsed, trafficLimit, expireDate, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 100, ?, ?, ?)`,
  ).run(
    username,
    bcrypt.hashSync(password, 10),
    null,
    uhdMemberId,
    role,
    role === 'admin' ? null : null,
    balance,
    planId,
    Date.now() + 30 * 86400000,
    now,
    now,
  ).lastInsertRowid);
}

function createFixtures() {
  const now = Date.now();
  planId = Number(db.prepare(
    `INSERT INTO Plan (name, price, yearlyPrice, cycle, duration, traffic, features, isActive, createdAt, updatedAt)
     VALUES (?, 1, 12, 'monthly', 30, 100, '[]', 1, ?, ?)`,
  ).run(PLAN_NAME, now, now).lastInsertRowid);
  adminId = sqlUser(ADMIN, ADMIN_PASS, 'admin', null, 0);
  memberId = sqlUser(MEMBER, MEMBER_PASS, 'user', 'member-success', 5);
  // The admin doubles as a disposable owner for the create-then-fan-out
  // failure case below. Keep a recoverable local password so the worker can
  // exercise the same createMember branch used in production.
  db.prepare('UPDATE User SET plainPassword = ? WHERE id = ?').run(encryptCredential(ADMIN_PASS), adminId);
}

function cleanup() {
  const userIds = [adminId, memberId].filter(Boolean);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (userIds.length) {
      const marks = userIds.map(() => '?').join(',');
      for (const table of ['UpstreamDeliveryTask', 'CouponUsage', 'Order', 'Session', 'AuthThrottle']) {
        const column = table === 'AuthThrottle' ? 'id' : 'userId';
        if (table === 'AuthThrottle') {
          db.prepare(`DELETE FROM ${table} WHERE id IN (?, ?)`)
            .run(`login:${ADMIN}`, `login:${MEMBER}`);
        } else {
          const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name);
          if (columns.includes(column)) db.prepare(`DELETE FROM "${table}" WHERE ${column} IN (${marks})`).run(...userIds);
        }
      }
      db.prepare(`DELETE FROM User WHERE id IN (${marks})`).run(...userIds);
    }
    if (planId !== null) db.prepare('DELETE FROM Plan WHERE id = ?').run(planId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

let releaseUpstreamBlock = () => undefined;

function writeStubFlags() {
  releaseUpstreamBlock = acquireUpstreamBlock('upstream-delivery-stub-e2e');
  assertUpstreamBlocked();
  fs.writeFileSync(STUB_FLAG, JSON.stringify({ baseUrl: `http://127.0.0.1:${stubPort}`, pid: process.pid, accountName: 'stub-owner' }));
}

function clearStubFlags() {
  try { fs.unlinkSync(STUB_FLAG); } catch { /* already absent */ }
  releaseUpstreamBlock();
}

function startStub() {
  stubServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (mode === 'fanout-unknown') console.log(`stub ${req.method} ${req.url}`);
      const rawBody = Buffer.concat(chunks).toString();
      let body = {};
      try { body = rawBody ? JSON.parse(rawBody) : {}; } catch { body = {}; }
      if (req.url === '/auth/login' && req.method === 'POST') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { token: STUB_TOKEN } }));
        return;
      }
      if (req.method === 'PUT' && req.url?.startsWith('/owner/member/')) {
        if (mode === 'unknown') {
          req.socket.destroy();
          return;
        }
        if (mode === 'fanout-unknown' && req.url.endsWith('/member-child')) {
          req.socket.destroy();
          return;
        }
        res.setHeader('content-type', 'application/json');
        if (mode === 'business') {
          res.end(JSON.stringify({ ok: false, msg: 'stub business rejection' }));
        } else {
          rememberMember(req.url.split('/').at(-1), body);
          res.end(JSON.stringify({ ok: true, data: { id: req.url.split('/').at(-1) } }));
        }
        return;
      }
      if (req.method === 'POST' && req.url === '/owner/member') {
        res.setHeader('content-type', 'application/json');
        if (mode === 'create-business') {
          res.end(JSON.stringify({ ok: false, msg: 'stub create rejection' }));
        } else {
          rememberMember('created-owner', body);
          res.end(JSON.stringify({ ok: true, data: { id: 'created-owner' } }));
        }
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/owner/member')) {
        const query = new URL(req.url, 'http://stub.local').searchParams;
        const memberId = query.get('memberId');
        const member = memberId ? remoteMembers.get(memberId) : null;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { list: member ? [member] : [], total: member ? 1 : 0 } }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, msg: 'not found' }));
    });
  });
  return new Promise((resolve) => stubServer.listen(0, '127.0.0.1', () => {
    stubPort = stubServer.address().port;
    resolve();
  }));
}

async function api(method, pathname, body, authCookie = cookie) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (authCookie) headers.cookie = authCookie;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie && !authCookie) {
    const token = /(?:^|,\s*)token=([^;]+)/.exec(setCookie)?.[1];
    if (token) cookie = `token=${token}`;
  }
  return { status: response.status, body: await response.json().catch(() => null) };
}

function taskRows() {
  return db.prepare('SELECT id, status, attempts, lastError FROM UpstreamDeliveryTask WHERE userId = ? ORDER BY createdAt').all(memberId);
}

async function loginAs(username, password) {
  cookie = '';
  const result = await api('POST', '/api/auth/login', { username, password, rememberMe: true }, '');
  check(`${username} 登录成功`, result.status === 200 && Boolean(cookie), `status=${result.status}`);
}

async function main() {
  await startStub();
  writeStubFlags();
  createFixtures();

  await loginAs(MEMBER, MEMBER_PASS);
  const purchase = await api('POST', '/api/shop/purchase', { planId, months: 1, commit: true });
  const memberCookie = cookie;
  const afterPurchase = taskRows();
  check('套餐购买创建唯一 pending 上游任务', purchase.status === 200 && purchase.body?.ok === true && afterPurchase.length === 1 && afterPurchase[0].status === 'pending', JSON.stringify({ purchase: purchase.body, tasks: afterPurchase }));
  check('本地扣款在上游交付前已提交', Number(purchase.body?.user?.balance) === 4, JSON.stringify(purchase.body?.user));
  const pendingRecords = await api('GET', '/api/shop/orders', undefined, memberCookie);
  check('订阅记录暴露待交付任务状态', pendingRecords.status === 200
    && Array.isArray(pendingRecords.body)
    && pendingRecords.body.some((order) => order.upstreamDeliveryTasks?.some((task) => task.id === afterPurchase[0]?.id && task.status === 'pending')),
  JSON.stringify({ status: pendingRecords.status, records: pendingRecords.body }));

  await loginAs(ADMIN, ADMIN_PASS);
  mode = 'success';
  const firstRun = await api('POST', '/api/admin/upstream-deliveries', { limit: 10 });
  check('成功交付标记 succeeded', firstRun.status === 200 && firstRun.body?.succeeded === 1 && taskRows()[0]?.status === 'succeeded', JSON.stringify(firstRun.body));
  const deliveredRecords = await api('GET', '/api/shop/orders', undefined, memberCookie);
  check('订阅记录反映已交付状态', deliveredRecords.status === 200
    && Array.isArray(deliveredRecords.body)
    && deliveredRecords.body.some((order) => order.upstreamDeliveryTasks?.some((task) => task.id === afterPurchase[0]?.id && task.status === 'succeeded')),
  JSON.stringify({ status: deliveredRecords.status, records: deliveredRecords.body }));
  const secondRun = await api('POST', '/api/admin/upstream-deliveries', { limit: 10 });
  check('已完成任务不会重复调用或重复扣款', secondRun.status === 200 && secondRun.body?.scanned === 0 && taskRows()[0]?.attempts === 1, JSON.stringify(secondRun.body));

  const teamOrder = Number(db.prepare(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, details) VALUES (?, 0, 'team_settlement', 'success', ?, '{}')`,
  ).run(memberId, Date.now()).lastInsertRowid);
  const teamTask = String(crypto.randomUUID());
  db.prepare(
    `INSERT INTO UpstreamDeliveryTask (id, orderId, userId, kind, payload, idempotencyKey, status, attempts, nextAttemptAt, createdAt, updatedAt)
     VALUES (?, ?, ?, 'team.settlement', ?, ?, 'pending', 0, ?, ?, ?)`,
  ).run(
    teamTask,
    teamOrder,
    memberId,
    JSON.stringify({
      action: 'team_settlement',
      planId,
      planName: PLAN_NAME,
      trafficLimit: 100,
      days: 30,
      expireDate: new Date(Date.now() + 86400000).toISOString(),
      activeVideoDeliveryLimit: 3,
      upstreamMemberId: 'member-success',
      memberUpstreamIds: ['member-child'],
    }),
    `team:${RUN}`,
    new Date(0).toISOString(),
    new Date(0).toISOString(),
    new Date(0).toISOString(),
  );
  const teamRun = await api('POST', '/api/admin/upstream-deliveries', { taskId: teamTask });
  check('团队结算任务更新 owner 与成员并标记 succeeded',
    teamRun.status === 200 && teamRun.body?.task?.kind === 'team.settlement'
    && teamRun.body?.task?.status === 'succeeded', JSON.stringify(teamRun.body));

  const dueNow = new Date(0).toISOString();
  const createFanoutOrder = Number(db.prepare(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, details) VALUES (?, 0, 'team_settlement', 'success', ?, '{}')`,
  ).run(adminId, Date.now()).lastInsertRowid);
  const createFanoutTask = String(crypto.randomUUID());
  db.prepare(
    `INSERT INTO UpstreamDeliveryTask (id, orderId, userId, kind, payload, idempotencyKey, status, attempts, nextAttemptAt, createdAt, updatedAt)
     VALUES (?, ?, ?, 'team.settlement', ?, ?, 'pending', 0, ?, ?, ?)`,
  ).run(
    createFanoutTask,
    createFanoutOrder,
    adminId,
    JSON.stringify({
      action: 'team_settlement',
      planId,
      planName: PLAN_NAME,
      trafficLimit: 100,
      days: 30,
      expireDate: new Date(Date.now() + 86400000).toISOString(),
      activeVideoDeliveryLimit: 4,
      upstreamMemberId: null,
      memberUpstreamIds: ['member-child'],
    }),
    `team-create-fanout:${RUN}`,
    dueNow,
    dueNow,
    dueNow,
  );
  mode = 'fanout-unknown';
  const createFanoutRun = await api('POST', '/api/admin/upstream-deliveries', { taskId: createFanoutTask });
  const createFanoutTaskRow = db.prepare('SELECT status, upstreamMemberId FROM UpstreamDeliveryTask WHERE id = ?').get(createFanoutTask);
  const createFanoutOwner = db.prepare('SELECT uhdMemberId FROM User WHERE id = ?').get(adminId);
  check('主账号创建成功后扇出未知结果进入 needs_reconcile',
    createFanoutRun.status === 200
    && createFanoutRun.body?.task?.status === 'needs_reconcile'
    && createFanoutTaskRow?.status === 'needs_reconcile', JSON.stringify(createFanoutRun.body));
  check('扇出失败仍保留已创建的上游主账号身份',
    createFanoutTaskRow?.upstreamMemberId === 'created-owner'
    && createFanoutOwner?.uhdMemberId === 'created-owner', JSON.stringify({ task: createFanoutTaskRow, owner: createFanoutOwner }));
  mode = 'success';

  const businessOrder = Number(db.prepare(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, details) VALUES (?, 0, 'plan_purchase', 'success', ?, '{}')`,
  ).run(memberId, Date.now()).lastInsertRowid);
  const businessTask = String(crypto.randomUUID());
  // Use a clearly due ISO timestamp. The claim query is portable across the
  // SQLite DateTime encodings used by Prisma and direct fixture inserts.
  db.prepare(
    `INSERT INTO UpstreamDeliveryTask (id, orderId, userId, kind, payload, idempotencyKey, status, attempts, nextAttemptAt, createdAt, updatedAt)
     VALUES (?, ?, ?, 'subscription.renew', ?, ?, 'pending', 0, ?, ?, ?)`,
  ).run(businessTask, businessOrder, memberId, JSON.stringify({ action: 'renew', planId, planName: PLAN_NAME, trafficLimit: 100, days: 30, expireDate: new Date(Date.now() + 86400000).toISOString(), upstreamMemberId: 'member-business' }), `business:${RUN}`, dueNow, dueNow, dueNow);
  mode = 'business';
  const businessRun = await api('POST', '/api/admin/upstream-deliveries', { taskId: businessTask });
  check('HTTP 200 ok:false 业务失败落为 failed', businessRun.status === 200 && businessRun.body?.task?.status === 'failed' && taskRows().some((row) => row.id === businessTask && row.status === 'failed'), JSON.stringify(businessRun.body));
  mode = 'success';
  const retryRun = await api('POST', '/api/admin/upstream-deliveries', { taskId: businessTask, action: 'retry' });
  check('已知业务失败允许显式重试', retryRun.status === 200 && retryRun.body?.task?.status === 'succeeded', JSON.stringify(retryRun.body));

  const unknownOrder = Number(db.prepare(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, details) VALUES (?, 0, 'plan_purchase', 'success', ?, '{}')`,
  ).run(memberId, Date.now()).lastInsertRowid);
  const unknownTask = String(crypto.randomUUID());
  db.prepare(
    `INSERT INTO UpstreamDeliveryTask (id, orderId, userId, kind, payload, idempotencyKey, status, attempts, nextAttemptAt, createdAt, updatedAt)
     VALUES (?, ?, ?, 'subscription.renew', ?, ?, 'pending', 0, ?, ?, ?)`,
  ).run(unknownTask, unknownOrder, memberId, JSON.stringify({ action: 'renew', planId, planName: PLAN_NAME, trafficLimit: 100, days: 30, expireDate: new Date(Date.now() + 86400000).toISOString(), upstreamMemberId: 'member-unknown' }), `unknown:${RUN}`, dueNow, dueNow, dueNow);
  mode = 'unknown';
  const unknownRun = await api('POST', '/api/admin/upstream-deliveries', { taskId: unknownTask });
  check('网络未知结果进入 needs_reconcile', unknownRun.status === 200 && unknownRun.body?.task?.status === 'needs_reconcile', JSON.stringify(unknownRun.body));
  const blockedRetry = await api('POST', '/api/admin/upstream-deliveries', { taskId: unknownTask, action: 'retry' });
  check('needs_reconcile 禁止盲目重试', blockedRetry.status === 409 && blockedRetry.body?.ok === false, JSON.stringify(blockedRetry.body));

  const unknownPayload = JSON.parse(db.prepare('SELECT payload FROM UpstreamDeliveryTask WHERE id = ?').get(unknownTask).payload);
  rememberMember('member-unknown', {
    trafficLimit: unknownPayload.trafficLimit,
    expireAt: unknownPayload.expireDate,
  });
  mode = 'success';
  const matchedReconcile = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: unknownTask,
    action: 'reconcile',
  });
  check('上游绝对快照一致时可确认未知任务', matchedReconcile.status === 200
    && matchedReconcile.body?.state === 'matched'
    && matchedReconcile.body?.task?.status === 'succeeded', JSON.stringify(matchedReconcile.body));

  const mismatchOrder = Number(db.prepare(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, details) VALUES (?, 0, 'plan_purchase', 'success', ?, '{}')`,
  ).run(memberId, Date.now()).lastInsertRowid);
  const mismatchTask = String(crypto.randomUUID());
  const mismatchExpire = new Date(Date.now() + 86400000).toISOString();
  db.prepare(
    `INSERT INTO UpstreamDeliveryTask (id, orderId, userId, kind, payload, idempotencyKey, status, attempts, nextAttemptAt, createdAt, updatedAt)
     VALUES (?, ?, ?, 'subscription.renew', ?, ?, 'needs_reconcile', 1, ?, ?, ?)`,
  ).run(
    mismatchTask,
    mismatchOrder,
    memberId,
    JSON.stringify({ action: 'renew', planId, planName: PLAN_NAME, trafficLimit: 100, days: 30, expireDate: mismatchExpire, upstreamMemberId: 'member-mismatch' }),
    `mismatch:${RUN}`,
    dueNow,
    dueNow,
    dueNow,
  );
  rememberMember('member-mismatch', { trafficLimit: 50, expireAt: mismatchExpire });
  const mismatchReconcile = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: mismatchTask,
    action: 'reconcile',
  });
  check('上游快照不一致保持待人工核对', mismatchReconcile.status === 200
    && mismatchReconcile.body?.state === 'mismatch'
    && mismatchReconcile.body?.task?.status === 'needs_reconcile'
    && mismatchReconcile.body?.mismatches?.includes('member-mismatch.trafficLimit'), JSON.stringify(mismatchReconcile.body));
  const blockedMismatchRetry = await api('POST', '/api/admin/upstream-deliveries', { taskId: mismatchTask, action: 'retry' });
  check('快照不一致不会解锁盲目重试', blockedMismatchRetry.status === 409
    && remoteMembers.get('member-mismatch')?.trafficLimit === 50, JSON.stringify(blockedMismatchRetry.body));
}

try {
  await main();
} catch (error) {
  check('上游交付回归完整执行', false, String(error?.stack || error));
} finally {
  clearStubFlags();
  try { if (stubServer) await new Promise((resolve) => stubServer.close(resolve)); } catch { /* teardown */ }
  try { cleanup(); } catch (error) { check('清理上游交付夹具', false, String(error?.stack || error)); }
  db.close();
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}
