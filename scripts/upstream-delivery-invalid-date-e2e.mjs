/**
 * Invalid upstream-delivery snapshot regression.
 *
 * A persisted task with a malformed expiry is a deterministic local/business
 * rejection. It must become `failed` without reaching the provider and must
 * not be parked as `needs_reconcile` (which is reserved for unknown network
 * outcomes). The provider is always a loopback stub guarded by the upstream
 * breaker; no real credentials or upstream endpoint are used.
 *
 * Run with the dev server on 127.0.0.1:5001:
 *   node scripts/upstream-delivery-invalid-date-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = process.env.PANEL_PROJECT_ROOT || '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = crypto.randomBytes(5).toString('hex');
const ADMIN = `zz-invalid-date-${RUN}`;
const ADMIN_PASS = `Invalid-${RUN}-Pass!`;
const TEST_FLAG_DIR = process.env.PANEL_CONFIG_DIR || process.env.UPSTREAM_TEST_FLAG_DIR || path.join(ROOT, 'config');
const STUB_FLAG = path.join(TEST_FLAG_DIR, '.upstream-stub');
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let adminId = null;
let orderId = null;
let taskId = null;
let cookie = '';
let stubServer;
let stubPort;
let requests = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function createFixtures() {
  const now = Date.now();
  adminId = Number(db.prepare(
    `INSERT INTO User (username, password, role, adminRole, balance, createdAt, updatedAt)
     VALUES (?, ?, 'admin', 'super', 0, ?, ?)`,
  ).run(ADMIN, bcrypt.hashSync(ADMIN_PASS, 10), now, now).lastInsertRowid);
  orderId = Number(db.prepare(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, details)
     VALUES (?, 0, 'plan_purchase', 'success', ?, '{}')`,
  ).run(adminId, now).lastInsertRowid);
  taskId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO UpstreamDeliveryTask
      (id, orderId, userId, kind, payload, idempotencyKey, status, attempts, nextAttemptAt, createdAt, updatedAt)
     VALUES (?, ?, ?, 'subscription.renew', ?, ?, 'pending', 0, ?, ?, ?)`,
  ).run(
    taskId,
    orderId,
    adminId,
    JSON.stringify({
      action: 'renew',
      planId: 1,
      planName: 'invalid-date-fixture',
      trafficLimit: 100,
      days: 30,
      expireDate: 'not-a-date',
      upstreamMemberId: 'stub-invalid-date-member',
    }),
    `invalid-date:${RUN}`,
    new Date(0).toISOString(),
    new Date(0).toISOString(),
    new Date(0).toISOString(),
  );
}

function cleanup() {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (taskId) db.prepare('DELETE FROM UpstreamDeliveryTask WHERE id = ?').run(taskId);
    if (orderId) db.prepare('DELETE FROM "Order" WHERE id = ?').run(orderId);
    if (adminId) db.prepare('DELETE FROM User WHERE id = ?').run(adminId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

let releaseUpstreamBlock = () => undefined;

function writeStubFlags() {
  releaseUpstreamBlock = acquireUpstreamBlock('upstream-delivery-invalid-date-e2e');
  assertUpstreamBlocked();
  fs.writeFileSync(STUB_FLAG, JSON.stringify({
    baseUrl: `http://127.0.0.1:${stubPort}`,
    pid: process.pid,
    accountName: 'stub-owner',
  }));
}

function clearStubFlags() {
  try { fs.unlinkSync(STUB_FLAG); } catch { /* already absent */ }
  releaseUpstreamBlock();
}

function startStub() {
  stubServer = http.createServer((req, res) => {
    requests += 1;
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/auth/login' && req.method === 'POST') {
        res.end(JSON.stringify({ ok: true, data: { token: `invalid-date-stub-${RUN}` } }));
        return;
      }
      if (req.method === 'PUT' && req.url === '/owner/member/stub-invalid-date-member') {
        res.end(JSON.stringify({ ok: true, data: { id: 'stub-invalid-date-member' } }));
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

async function main() {
  await startStub();
  writeStubFlags();
  createFixtures();

  const login = await api('POST', '/api/auth/login', { username: ADMIN, password: ADMIN_PASS, rememberMe: true }, '');
  check('管理员登录成功', login.status === 200 && Boolean(cookie), `status=${login.status}`);

  const run = await api('POST', '/api/admin/upstream-deliveries', { taskId });
  const row = db.prepare('SELECT status, attempts, lastError FROM UpstreamDeliveryTask WHERE id = ?').get(taskId);
  check('非法 expiry 快照归类为确定性 failed', run.status === 200 && run.body?.task?.status === 'failed' && row?.status === 'failed', JSON.stringify({ status: run.status, body: run.body, row }));
  check('非法 expiry 不进入 needs_reconcile', row?.status !== 'needs_reconcile' && row?.lastError === '上游交付任务参数无效', JSON.stringify(row));
  check('非法 expiry 不触发上游请求', requests === 0, `requests=${requests}`);
}

try {
  await main();
} catch (error) {
  check('非法 expiry 回归完整执行', false, String(error?.stack || error));
} finally {
  clearStubFlags();
  try { if (stubServer) await new Promise((resolve) => stubServer.close(resolve)); } catch { /* teardown */ }
  try { cleanup(); } catch (error) { check('清理非法 expiry 夹具', false, String(error?.stack || error)); }
  db.close();
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}
