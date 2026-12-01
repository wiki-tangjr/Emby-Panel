/**
 * Upstream delivery worker lifecycle regression.
 *
 * Uses a loopback provider only. It verifies that concurrent admin sweeps share
 * one in-process execution, that a startup-style sweep reports stale claims as
 * manual-reconciliation work, and that no stale task is sent to the provider.
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = process.env.PANEL_PROJECT_ROOT
  ? path.resolve(process.env.PANEL_PROJECT_ROOT)
  : path.resolve(new URL('.', import.meta.url).pathname, '..');
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = crypto.randomBytes(5).toString('hex');
const PREFIX = `zz-worker-${RUN}-`;
const USER = `${PREFIX}user`;
const PASSWORD = `Worker-${RUN}-Pass!`;
const ADMIN = `${PREFIX}admin`;
const ADMIN_PASSWORD = `Admin-${RUN}-Pass!`;
const MEMBER_ID = `${PREFIX}member`;
const TEST_FLAG_DIR = process.env.PANEL_CONFIG_DIR
  ? path.resolve(process.env.PANEL_CONFIG_DIR)
  : process.env.UPSTREAM_TEST_FLAG_DIR
    ? path.resolve(process.env.UPSTREAM_TEST_FLAG_DIR)
    : path.join(ROOT, 'config');
const STUB_FLAG = path.join(TEST_FLAG_DIR, '.upstream-stub');
const DB_PATH = process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma', 'dev.db');
const STALE_MS = 15 * 60 * 1000;

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 15000');

let server;
let port = 0;
let userId = 0;
let adminId = 0;
let orderId = 0;
let pendingTaskId = '';
let staleTaskId = '';
let writes = 0;
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) { return db.prepare(sql).run(...args); }
function one(sql, ...args) { return db.prepare(sql).get(...args); }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function parse(text) {
  try { return JSON.parse(text); } catch { return text; }
}

async function api(method, pathname, body, cookie = '') {
  const headers = { accept: 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const setCookies = response.headers.getSetCookie?.() || [];
  const token = setCookies.map((value) => value.split(';')[0]).find((value) => value.startsWith('token='));
  return { status: response.status, body: parse(text), cookie: token || cookie };
}

function seed() {
  const now = Date.now();
  const expiry = new Date(now + 86_400_000).toISOString();
  userId = Number(run(
    `INSERT INTO User
      (username,email,password,role,uhdMemberId,balance,trafficUsed,trafficLimit,expireDate,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    USER, `${USER}@local.invalid`, bcrypt.hashSync(PASSWORD, 8), 'user', MEMBER_ID,
    0, 0, 100, expiry, now, now,
  ).lastInsertRowid);
  adminId = Number(run(
    `INSERT INTO User (username,email,password,role,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?)`,
    ADMIN, `${ADMIN}@local.invalid`, bcrypt.hashSync(ADMIN_PASSWORD, 8), 'admin', now, now,
  ).lastInsertRowid);
  orderId = Number(run(
    `INSERT INTO "Order" (userId,amount,type,status,createdAt) VALUES (?,?,?,?,?)`,
    userId, 0, 'plan_purchase', 'success', now,
  ).lastInsertRowid);
  const payload = JSON.stringify({
    action: 'new',
    planId: 1,
    planName: 'worker-fixture',
    trafficLimit: 100,
    days: 30,
    expireDate: expiry,
    upstreamMemberId: MEMBER_ID,
  });
  pendingTaskId = crypto.randomUUID();
  run(`INSERT INTO UpstreamDeliveryTask
    (id,orderId,userId,kind,payload,idempotencyKey,status,attempts,nextAttemptAt,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  pendingTaskId, orderId, userId, 'subscription.purchase', payload, `${PREFIX}pending`,
  'pending', 0, now, now, now);
}

function seedStaleTask() {
  const now = Date.now();
  staleTaskId = crypto.randomUUID();
  const payload = JSON.stringify({
    action: 'new',
    planId: 1,
    planName: 'worker-stale-fixture',
    trafficLimit: 100,
    days: 30,
    expireDate: new Date(now + 86_400_000).toISOString(),
    upstreamMemberId: `${PREFIX}stale-member`,
  });
  run(`INSERT INTO UpstreamDeliveryTask
    (id,orderId,userId,kind,payload,idempotencyKey,status,attempts,nextAttemptAt,lastAttemptAt,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  staleTaskId, orderId, userId, 'subscription.purchase', payload, `${PREFIX}stale`,
  'running', 1, now, now - STALE_MS - 1000, now, now);
}

let releaseUpstreamBlock = () => undefined;

function writeFlags() {
  releaseUpstreamBlock = acquireUpstreamBlock('upstream-delivery-worker-e2e');
  assertUpstreamBlocked();
  fs.writeFileSync(STUB_FLAG, JSON.stringify({
    baseUrl: `http://127.0.0.1:${port}`,
    pid: process.pid,
    accountName: 'worker-stub-owner',
  }));
}

function clearFlags() {
  try { fs.unlinkSync(STUB_FLAG); } catch { /* already absent */ }
  releaseUpstreamBlock();
}

function startStub() {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      if (req.method === 'POST' && req.url === '/auth/login') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { token: `stub-${RUN}` } }));
        return;
      }
      if (req.method === 'PUT' && req.url?.startsWith('/owner/member/')) {
        writes += 1;
        // Keep the sweep in flight long enough for the second admin request to
        // hit the shared promise rather than starting a second scan.
        await sleep(450);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { id: req.url.split('/').at(-1) } }));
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

async function login(username, password) {
  const result = await api('POST', '/api/auth/login', { username, password, rememberMe: true });
  check(`${username} login`, result.status === 200 && result.cookie.startsWith('token='), `status=${result.status}`);
  return result.cookie;
}

async function main() {
  await startStub();
  writeFlags();
  seed();
  const adminCookie = await login(ADMIN, ADMIN_PASSWORD);

  const first = api('POST', '/api/admin/upstream-deliveries', { limit: 1 }, adminCookie);
  await sleep(80);
  const second = api('POST', '/api/admin/upstream-deliveries', { limit: 1 }, adminCookie);
  const [firstResult, secondResult] = await Promise.all([first, second]);
  const pendingRow = one('SELECT status, attempts FROM UpstreamDeliveryTask WHERE id=?', pendingTaskId);
  check(
    'concurrent sweeps share one in-flight result',
    firstResult.status === 200
      && secondResult.status === 200
      && firstResult.body?.scanned === 1
      && secondResult.body?.scanned === 1
      && firstResult.body?.succeeded === 1
      && secondResult.body?.succeeded === 1
      && firstResult.body?.recovered === 0
      && secondResult.body?.recovered === 0
      && writes === 1
      && pendingRow?.status === 'succeeded'
      && pendingRow?.attempts === 1,
    JSON.stringify({ first: firstResult.body, second: secondResult.body, writes, task: pendingRow }),
  );

  seedStaleTask();
  const recovery = await api('POST', '/api/admin/upstream-deliveries', { limit: 1 }, adminCookie);
  const staleRow = one('SELECT status, attempts, lastError FROM UpstreamDeliveryTask WHERE id=?', staleTaskId);
  check(
    'sweep parks stale running work for manual reconciliation',
    recovery.status === 200
      && recovery.body?.recovered === 1
      && recovery.body?.scanned === 0
      && staleRow?.status === 'needs_reconcile'
      && staleRow?.attempts === 1
      && staleRow?.lastError === '执行进程中断，需人工核对'
      && writes === 1,
    JSON.stringify({ sweep: recovery.body, task: staleRow, writes }),
  );
}

function cleanup() {
  const taskIds = [pendingTaskId, staleTaskId].filter(Boolean);
  for (const id of taskIds) run('DELETE FROM UpstreamDeliveryTask WHERE id=?', id);
  if (orderId) run('DELETE FROM "Order" WHERE id=?', orderId);
  if (adminId) run('DELETE FROM Session WHERE userId=?', adminId);
  if (userId) run('DELETE FROM Session WHERE userId=?', userId);
  if (adminId) run('DELETE FROM User WHERE id=?', adminId);
  if (userId) run('DELETE FROM User WHERE id=?', userId);
}

try {
  await main();
} catch (error) {
  failures += 1;
  console.error(`worker e2e failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  clearFlags();
  try { if (server) await new Promise((resolve) => server.close(resolve)); } catch { /* best effort */ }
  try { cleanup(); } catch (error) {
    failures += 1;
    console.error(`worker fixture cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  db.close();
}

console.log(`${checks} checks, ${failures} failures`);
process.exitCode = failures ? 1 : 0;
