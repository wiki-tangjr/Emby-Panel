#!/usr/bin/env node

/**
 * Proves that a non-team customer cannot trigger the upstream member fan-out
 * through the compatibility endpoint. The local HTTP stub is only a test
 * receiver; the upstream circuit breaker remains active for the whole run.
 *
 * Run against the current route with:
 *   TEAM_GATE_EXPECT=guarded node scripts/team-members-upstream-gate-check.mjs
 *
 * `TEAM_GATE_EXPECT=baseline` is used by the transaction evidence after the
 * route is restored to its pre-fix source. It must observe the old call.
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXPECT = process.env.TEAM_GATE_EXPECT || 'guarded';
const RUN = crypto.randomBytes(6).toString('hex');
const USERNAME = `zz-team-gate-${RUN}`;
const PASSWORD = `TeamGate-${RUN}-2026!`;
const STUB_FLAG = path.join(ROOT, 'config', '.upstream-stub');
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma', 'dev.db'));
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let userId = null;
let releaseBlock = () => undefined;
let stub;
const requests = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function insertFixture() {
  const now = Date.now();
  userId = Number(db.prepare(
    `INSERT INTO User (username, email, password, role, balance, createdAt, updatedAt)
     VALUES (?, ?, ?, 'user', 0, ?, ?)`,
  ).run(USERNAME, `${USERNAME}@t.local`, bcrypt.hashSync(PASSWORD, 8), now, now).lastInsertRowid);
}

function cleanup() {
  if (userId == null) return;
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
    try { db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(userId); } catch { /* optional table */ }
  }
  db.prepare('DELETE FROM User WHERE id = ?').run(userId);
}

async function startStub() {
  stub = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    requests.push({ method: req.method, pathname: url.pathname });
    res.setHeader('content-type', 'application/json');
    if (req.method === 'POST' && url.pathname === '/auth/login') {
      res.end(JSON.stringify({ ok: true, data: { token: `team-gate-token-${RUN}` } }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/owner/member') {
      res.end(JSON.stringify({ ok: true, data: { page: 1, page_size: 100, total: 0, list: [] } }));
      return;
    }
    res.end(JSON.stringify({ ok: true, data: {} }));
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${stub.address().port}`;
}

function cookieFrom(response) {
  const values = response.headers.getSetCookie?.() || [];
  if (values.length) return values.map((value) => value.split(';')[0]).join('; ');
  return response.headers.get('set-cookie')?.split(';')[0] || '';
}

async function main() {
  if (!['baseline', 'guarded'].includes(EXPECT)) throw new Error(`invalid TEAM_GATE_EXPECT=${EXPECT}`);
  insertFixture();
  const stubUrl = await startStub();
  releaseBlock = acquireUpstreamBlock('team-members-upstream-gate-check');
  assertUpstreamBlocked();
  fs.writeFileSync(STUB_FLAG, JSON.stringify({
    baseUrl: stubUrl,
    accountName: 'team-gate-stub',
    pid: process.pid,
  }));
  try {
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
    });
    const cookie = cookieFrom(login);
    check('非团队临时账号登录成功', login.status === 200 && Boolean(cookie), `status=${login.status}`);

    const response = await fetch(`${BASE}/api/team/members`, { headers: { cookie } });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* report below */ }
    check('团队兼容接口返回 200', response.status === 200, `status=${response.status}`);
    check('非团队账号仍收到本地团队结构', Array.isArray(body?.members), text.slice(0, 220));

    const loginCalls = requests.filter((entry) => entry.method === 'POST' && entry.pathname === '/auth/login').length;
    const memberCalls = requests.filter((entry) => entry.method === 'GET' && entry.pathname === '/owner/member').length;
    const shouldCall = EXPECT === 'baseline';
    check(
      shouldCall ? '基线确实触发上游登录' : '修改后不触发上游登录',
      shouldCall ? loginCalls > 0 : loginCalls === 0,
      `observed=${loginCalls}`,
    );
    check(
      shouldCall ? '基线确实触发上游成员读取' : '修改后不触发上游成员读取',
      shouldCall ? memberCalls > 0 : memberCalls === 0,
      `observed=${memberCalls}`,
    );
    check('响应不含上游主机或替身地址', !/uhdnow\.com|127\.0\.0\.1:\d+/.test(text), text.slice(0, 220));
  } finally {
    // Remove the stub pointer before releasing the circuit breaker. This order
    // preserves the adapter's fail-closed invariant during teardown.
    fs.rmSync(STUB_FLAG, { force: true });
    releaseBlock();
    await new Promise((resolve) => stub.close(resolve));
    cleanup();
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
