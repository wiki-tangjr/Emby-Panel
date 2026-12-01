#!/usr/bin/env node
/**
 * Concurrent speed-report settlement regression.
 *
 * Every report token is one-shot, but several independent test sessions may
 * finish together.  The account's traffic total must include every session,
 * not whichever request happened to write its stale absolute total last.
 *
 * Run with `EXPECT_ATOMIC=1` after the fix.  Without it the script is a probe:
 * it prints the observed statuses and traffic delta so a baseline can be
 * recorded without pretending the old implementation passed.
 */
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXPECT_ATOMIC = process.env.EXPECT_ATOMIC === '1';
const RUN = randomBytes(6).toString('hex');
const USERNAME = `zz-speed-concurrency-${RUN}`;
const PASSWORD = randomBytes(18).toString('base64url');
const SESSION_COUNT = 4;
const INITIAL_TRAFFIC_MB = 10;
const BYTES = [1, 2, 3, 4].map((mb) => mb * 1024 * 1024);
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 10000');

let userId = null;
let planId = null;
let cookie = '';
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function createFixtures() {
  const now = Date.now();
  planId = Number(db.prepare(
    'INSERT INTO Plan (name, price, cycle, duration, traffic, features, createdAt, updatedAt) VALUES (?, 0, ?, 30, 100, ?, ?, ?)',
  ).run(`speed-concurrency-${RUN}`, 'monthly', '[]', now, now).lastInsertRowid);
  userId = Number(db.prepare(
    'INSERT INTO User (username, password, role, planId, trafficUsed, trafficLimit, expireDate, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 100, ?, ?, ?)',
  ).run(USERNAME, bcrypt.hashSync(PASSWORD, 10), 'user', planId, INITIAL_TRAFFIC_MB, now + 30 * 86400000, now, now).lastInsertRowid);

  const insert = db.prepare(
    'INSERT INTO SpeedTestSession (id, reportToken, userId, lineId, sizeMib, status, serverBytes, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (let index = 0; index < SESSION_COUNT; index += 1) {
    insert.run(
      `speed-${RUN}-${index}`,
      `report-${RUN}-${index}`,
      userId,
      'local',
      BYTES[index] / 1024 / 1024,
      'created',
      BYTES[index],
      now,
    );
  }
}

function cleanup() {
  if (!userId) return;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { name } of tables) {
      const quoted = `"${name.replaceAll('"', '""')}"`;
      if (!db.prepare(`PRAGMA table_info(${quoted})`).all().some(({ name: column }) => column === 'userId')) continue;
      db.prepare(`DELETE FROM ${quoted} WHERE userId = ?`).run(userId);
    }
    db.prepare('DELETE FROM User WHERE id = ? AND username = ?').run(userId, USERNAME);
    if (planId !== null) db.prepare('DELETE FROM Plan WHERE id = ? AND name = ?').run(planId, `speed-concurrency-${RUN}`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function api(method, path, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) {
    const token = /(?:^|,\s*)token=([^;]+)/.exec(setCookie)?.[1];
    if (token) cookie = `token=${token}`;
  }
  return { status: response.status, body: await response.json().catch(() => null) };
}

function state() {
  return db.prepare('SELECT trafficUsed FROM User WHERE id = ?').get(userId);
}

async function main() {
  createFixtures();
  const login = await api('POST', '/api/auth/login', { username: USERNAME, password: PASSWORD, rememberMe: true });
  check('临时账号登录成功', login.status === 200 && Boolean(cookie), `status=${login.status}`);
  if (login.status !== 200) return;

  const reports = BYTES.map((bytes, index) => api('POST', '/api/speed-test/report', {
    session_id: `speed-${RUN}-${index}`,
    report_token: `report-${RUN}-${index}`,
    average_mbps: 100,
    peak_mbps: 120,
    elapsed_ms: 1000,
    sample_count: 10,
    server_downloaded_bytes: bytes,
  }));
  const results = await Promise.all(reports);
  const after = state();
  const expectedDelta = BYTES.reduce((sum, bytes) => sum + bytes / 1024 / 1024, 0);
  const actualDelta = Number(after?.trafficUsed) - INITIAL_TRAFFIC_MB;
  const statuses = results.map((result) => result.status).join(',');
  const sessions = db.prepare('SELECT status FROM SpeedTestSession WHERE userId = ? ORDER BY id').all(userId);

  console.log(`observed statuses=${statuses}`);
  console.log(`observed traffic=${after?.trafficUsed} expected=${INITIAL_TRAFFIC_MB + expectedDelta}`);
  console.log(`observed sessions=${JSON.stringify(sessions)}`);
  if (EXPECT_ATOMIC) {
    check('所有并发测速上报成功', results.every((result) => result.status === 200 && result.body?.ok === true), statuses);
    check('并发测速流量按所有服务端字节累计', actualDelta === expectedDelta, `delta=${actualDelta} expected=${expectedDelta}`);
    check('每个测速会话只结算一次', sessions.length === SESSION_COUNT && sessions.every((row) => row.status === 'completed'), JSON.stringify(sessions));

    const duplicateId = `speed-${RUN}-duplicate`;
    const duplicateToken = `report-${RUN}-duplicate`;
    db.prepare(
      'INSERT INTO SpeedTestSession (id, reportToken, userId, lineId, sizeMib, status, serverBytes, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(duplicateId, duplicateToken, userId, 'local', 5, 'created', 5 * 1024 * 1024, Date.now());
    const duplicate = await Promise.all([
      api('POST', '/api/speed-test/report', { session_id: duplicateId, report_token: duplicateToken, server_downloaded_bytes: 5 * 1024 * 1024 }),
      api('POST', '/api/speed-test/report', { session_id: duplicateId, report_token: duplicateToken, server_downloaded_bytes: 5 * 1024 * 1024 }),
    ]);
    const afterDuplicate = state();
    const duplicateRow = db.prepare('SELECT status FROM SpeedTestSession WHERE id = ?').get(duplicateId);
    check('同一测速令牌并发只接受一次', duplicate.filter((result) => result.status === 200 && result.body?.ok === true).length === 1
      && duplicate.filter((result) => result.status === 403 && result.body?.ok === false).length === 1,
    duplicate.map((result) => result.status).join(','));
    check('重复测速令牌不会重复扣流量', Number(afterDuplicate?.trafficUsed) === INITIAL_TRAFFIC_MB + expectedDelta + 5,
      `traffic=${afterDuplicate?.trafficUsed}`);
    check('重复令牌对应会话只保留一次完成状态', duplicateRow?.status === 'completed', JSON.stringify(duplicateRow));
  }
}

try {
  await main();
} catch (error) {
  check('测速并发回归完整执行', false, String(error.stack || error));
} finally {
  try { await api('POST', '/api/auth/logout'); } catch { /* cleanup below is authoritative */ }
  try { cleanup(); } catch (error) { check('清理测速并发夹具', false, String(error.stack || error)); }
  db.close();
  if (EXPECT_ATOMIC) console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}
