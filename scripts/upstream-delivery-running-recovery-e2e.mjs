/**
 * Recover a worker-crashed upstream delivery task without replaying its write.
 *
 * This is an HTTP + SQLite regression using only disposable local rows.  It
 * never configures or contacts the real upstream provider: recovery only
 * changes the local outbox state from stale `running` to `needs_reconcile`.
 *
 * Run with the local dev server on 127.0.0.1:5001:
 *   node scripts/upstream-delivery-running-recovery-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const DB_PATH = process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db';
const RUN = crypto.randomBytes(5).toString('hex');
const PREFIX = `zz-running-recovery-${RUN}-`;
const ADMIN = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const STALE_MS = 15 * 60 * 1000;

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout=15000');
let checks = 0;
let failures = 0;
let userId = null;
const orderIds = [];
const taskIds = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) { return db.prepare(sql).run(...args); }
function one(sql, ...args) { return db.prepare(sql).get(...args); }
function parse(text) {
  try { return JSON.parse(text); } catch { return text; }
}

async function login() {
  const supplied = process.env.PANEL_TOKEN;
  if (supplied) return supplied;
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN, password: ADMIN_PASS }),
  });
  const cookie = (response.headers.getSetCookie?.() || [])
    .map((entry) => entry.split(';')[0])
    .find((entry) => entry.startsWith('token='));
  if (!cookie) throw new Error(`admin login failed (${response.status})`);
  return cookie.slice('token='.length);
}

async function recover(taskId, token) {
  const response = await fetch(`${BASE}/api/admin/upstream-deliveries`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `token=${token}` },
    body: JSON.stringify({ taskId, action: 'recover' }),
  });
  const text = await response.text();
  return { status: response.status, body: parse(text) };
}

function seedTask(status, lastAttemptAt) {
  const now = Date.now();
  const orderId = Number(one('SELECT id FROM "Order" WHERE userId=? ORDER BY id DESC LIMIT 1', userId)?.id || 0) || (() => {
    run('INSERT INTO "Order" (userId,amount,type,status,createdAt) VALUES (?,?,?,?,?)', userId, 0, 'plan_purchase', 'success', now);
    const id = Number(one('SELECT last_insert_rowid() AS id').id);
    orderIds.push(id);
    return id;
  })();
  const id = crypto.randomUUID();
  const expireDate = new Date(now + 86_400_000).toISOString();
  run(`INSERT INTO UpstreamDeliveryTask
    (id,orderId,userId,kind,payload,idempotencyKey,status,attempts,nextAttemptAt,lastAttemptAt,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  id, orderId, userId, 'subscription.purchase', JSON.stringify({
    action: 'new', planId: 1, planName: 'fixture', trafficLimit: 1, days: 1, expireDate, upstreamMemberId: 'fixture',
  }), `${PREFIX}${id}`, status, status === 'running' ? 1 : 0, now,
  lastAttemptAt == null ? null : lastAttemptAt, now, now);
  taskIds.push(id);
  return id;
}

async function main() {
  const token = await login();
  const now = Date.now();
  run(`INSERT INTO User (username,email,password,role,balance,createdAt,updatedAt)
       VALUES (?,?,?,'user',0,?,?)`, PREFIX, `${PREFIX}@local.invalid`, '$2a$08$fixture', now, now);
  userId = Number(one('SELECT id FROM User WHERE username=?', PREFIX).id);

  const stale = seedTask('running', now - STALE_MS - 60_000);
  const fresh = seedTask('running', now - 1_000);
  const terminal = seedTask('needs_reconcile', now - STALE_MS - 60_000);

  const staleResult = await recover(stale, token);
  const staleRow = one('SELECT status,lastError,attempts FROM UpstreamDeliveryTask WHERE id=?', stale);
  check('stale running task is recoverable', staleResult.status === 200
    && staleResult.body?.ok === true
    && staleResult.body?.task?.status === 'needs_reconcile'
    && staleRow?.status === 'needs_reconcile'
    && staleRow?.lastError === '执行进程中断，需人工核对'
    && staleRow?.attempts === 1, JSON.stringify(staleResult.body));

  const freshResult = await recover(fresh, token);
  const freshRow = one('SELECT status FROM UpstreamDeliveryTask WHERE id=?', fresh);
  check('fresh running task stays protected', freshResult.status === 409
    && freshResult.body?.ok === false
    && Number(freshResult.body?.retryAfterSeconds) > 0
    && freshRow?.status === 'running', JSON.stringify(freshResult.body));

  const silentRun = await fetch(`${BASE}/api/admin/upstream-deliveries`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `token=${token}` },
    body: JSON.stringify({ taskId: fresh }),
  });
  const silentBody = parse(await silentRun.text());
  check('running task without action is not a silent no-op', silentRun.status === 409
    && silentBody?.ok === false
    && one('SELECT status FROM UpstreamDeliveryTask WHERE id=?', fresh)?.status === 'running',
  JSON.stringify(silentBody));

  const terminalResult = await recover(terminal, token);
  const terminalRow = one('SELECT status FROM UpstreamDeliveryTask WHERE id=?', terminal);
  check('terminal task cannot be recovered twice', terminalResult.status === 409
    && terminalResult.body?.ok === false
    && terminalRow?.status === 'needs_reconcile', JSON.stringify(terminalResult.body));

  const missingResult = await recover(`missing-${RUN}`, token);
  check('missing task returns 404', missingResult.status === 404 && missingResult.body?.ok === false,
    JSON.stringify(missingResult.body));

  const retryResult = await fetch(`${BASE}/api/admin/upstream-deliveries`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `token=${token}` },
    body: JSON.stringify({ taskId: stale, action: 'retry' }),
  });
  const retryBody = parse(await retryResult.text());
  check('recovered task still requires read-only reconciliation', retryResult.status === 409
    && retryBody?.ok === false, JSON.stringify(retryBody));
}

function cleanup() {
  for (const id of taskIds) run('DELETE FROM UpstreamDeliveryTask WHERE id=?', id);
  for (const id of orderIds) run('DELETE FROM "Order" WHERE id=?', id);
  if (userId != null) run('DELETE FROM User WHERE id=?', userId);
}

try {
  await main();
} catch (error) {
  failures += 1;
  console.error(`running recovery e2e failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  try { cleanup(); } finally { db.close(); }
}

console.log(`${checks}/${checks} checks, ${failures} failures`);
if (failures) process.exitCode = 1;
