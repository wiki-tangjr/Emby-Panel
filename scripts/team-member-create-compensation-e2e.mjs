/**
 * Concurrent team-member create compensation regression.
 *
 * Two requests intentionally race on one local username after both have
 * created a different upstream member. The losing local unique write must
 * compensate its remote member exactly once. DELETE 404 is treated as already
 * cleaned; a socket failure must be visible as HTTP 502, never a silent success.
 *
 * Run against the local dev server only:
 *   MODE=modified DELETE_MODE=success node --no-warnings scripts/team-member-create-compensation-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const MODE = process.env.MODE || 'modified';
const DELETE_MODE = process.env.DELETE_MODE || 'success';
const RUN = crypto.randomBytes(5).toString('hex');
// Provider member names are capped at 16 characters.
const PREFIX = `zz-${RUN.slice(0, 8)}`;
const OWNER = `${PREFIX}-o`;
const OWNER_PASS = 'CompensateOwner2026!';
const MEMBER = `${PREFIX}-m`;
const MEMBER_PASS = 'CompensateMember2026!';
const TOKEN = `stub-token-${RUN}`;
const STUB_FLAG = path.join(ROOT, 'config', '.upstream-stub');
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma', 'dev.db'));
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 15000');

let ownerId = 0;
let planId = 0;
let server;
let port = 0;
let cookie = '';
let checks = 0;
let failures = 0;
let releaseUpstreamBlock = () => undefined;
const creates = [];
const deletes = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) { return db.prepare(sql).run(...args); }
function one(sql, ...args) { return db.prepare(sql).get(...args); }

function writeFlags() {
  fs.mkdirSync(path.dirname(STUB_FLAG), { recursive: true });
  fs.writeFileSync(STUB_FLAG, JSON.stringify({
    baseUrl: `http://127.0.0.1:${port}`,
    pid: process.pid,
    accountName: 'stub-owner',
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
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString();
      let body = {};
      try { body = bodyText ? JSON.parse(bodyText) : {}; } catch { body = {}; }
      const pathname = new URL(req.url || '/', 'http://stub.local').pathname;

      if (req.method === 'POST' && pathname === '/auth/login') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { token: TOKEN } }));
        return;
      }
      if (req.method === 'POST' && pathname === '/owner/member') {
        const id = `${PREFIX}-remote-${creates.length + 1}`;
        creates.push({ id, body });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { id } }));
        return;
      }
      if (req.method === 'DELETE' && pathname.startsWith('/owner/member/')) {
        const id = pathname.split('/').at(-1);
        deletes.push(id);
      if (DELETE_MODE === 'unknown') {
          req.socket.destroy();
          return;
        }
        if (DELETE_MODE === 'not-found') {
          res.statusCode = 404;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: false, msg: 'not found' }));
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { id } }));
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

async function api(method, pathname, body, authCookie = cookie) {
  const headers = { accept: 'application/json' };
  if (authCookie) headers.cookie = authCookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  const setCookie = response.headers.get('set-cookie') || '';
  const token = /(?:^|,\s*)token=([^;]+)/.exec(setCookie)?.[1];
  if (token && !authCookie) cookie = `token=${token}`;
  return { status: response.status, data };
}

function seed() {
  const now = Date.now();
  planId = Number(run(
    `INSERT INTO Plan (name, price, yearlyPrice, cycle, duration, traffic, features, isActive, memberQuota, createdAt, updatedAt)
     VALUES (?, 1, 12, 'team', 30, 100, '[]', 1, 5, ?, ?)`,
    `${PREFIX}-plan`, now, now,
  ).lastInsertRowid);
  ownerId = Number(run(
    `INSERT INTO User (username, email, password, role, planId, trafficUsed, trafficLimit, expireDate, createdAt, updatedAt)
     VALUES (?, ?, ?, 'user', ?, 0, 100, ?, ?, ?)`,
    OWNER,
    `${OWNER}@local.invalid`,
    bcrypt.hashSync(OWNER_PASS, 8),
    planId,
    new Date(now + 30 * 86400000).toISOString(),
    now,
    now,
  ).lastInsertRowid);
  run(
    'INSERT INTO InviteCode (code, ownerId, createdAt) VALUES (?, ?, ?)',
    `${PREFIX}-invite`, ownerId, now,
  );
}

function cleanup() {
  const rows = db.prepare('SELECT id FROM User WHERE username LIKE ?').all(`${PREFIX}%`);
  const ids = rows.map((row) => Number(row.id));
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    for (const table of ['Session', 'AuthThrottle', 'Order', 'NotifyLog', 'InviteCode']) {
      const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name);
      const column = table === 'InviteCode' ? 'ownerId' : 'userId';
      if (columns.includes(column)) run(`DELETE FROM "${table}" WHERE "${column}" IN (${marks})`, ...ids);
    }
    run(`DELETE FROM User WHERE id IN (${marks})`, ...ids);
  }
  if (planId) run('DELETE FROM Plan WHERE id = ?', planId);
  run('DELETE FROM AuthThrottle WHERE id LIKE ?', `login:${OWNER}%`);
}

async function main() {
  if (!['baseline', 'modified'].includes(MODE)) throw new Error('MODE must be baseline or modified');
  if (!['success', 'unknown', 'not-found'].includes(DELETE_MODE)) {
    throw new Error('DELETE_MODE must be success, unknown, or not-found');
  }
  releaseUpstreamBlock = acquireUpstreamBlock('team-member-create-compensation-e2e');
  assertUpstreamBlocked();
  await startStub();
  writeFlags();
  seed();

  const login = await api('POST', '/api/auth/login', { username: OWNER, password: OWNER_PASS, rememberMe: true }, '');
  check('team owner login succeeds', login.status === 200 && cookie.startsWith('token='), `status=${login.status}`);

  const body = { name: MEMBER, password: MEMBER_PASS, trafficLimit: 100, days: 30 };
  const responses = await Promise.all([
    api('POST', '/api/team/members', body),
    api('POST', '/api/team/members', body),
  ]);
  console.log(`responses=${JSON.stringify(responses)}`);
  const local = one('SELECT id, uhdMemberId FROM User WHERE username = ?', MEMBER);
  const localCount = Number(one('SELECT count(*) AS count FROM User WHERE username = ?', MEMBER)?.count || 0);
  const expectedDeletes = MODE === 'modified' ? 1 : 0;

  check('concurrent requests create two disposable upstream members', creates.length === 2, JSON.stringify({ creates: creates.map((item) => item.id) }));
  check('local unique race leaves exactly one mirror row', localCount === 1, JSON.stringify({ localCount, local }));
  check('baseline has no compensation; modified deletes the losing remote member', deletes.length === expectedDeletes, JSON.stringify({ deletes, expectedDeletes }));

  if (MODE === 'modified' && DELETE_MODE === 'success') {
    const liveId = creates.map((item) => item.id).find((id) => !deletes.includes(id));
    check('successful compensation preserves the winning remote identity only', local?.uhdMemberId === liveId, JSON.stringify({ localId: local?.uhdMemberId, liveId }));
    check('successful compensation returns one success and one local-write failure', responses.filter((item) => item.status === 200).length === 1 && responses.filter((item) => item.status === 500).length === 1, JSON.stringify(responses.map((item) => item.status)));
  } else if (MODE === 'modified' && DELETE_MODE === 'unknown') {
    check('unknown compensation is visible as HTTP 502', responses.some((item) => item.status === 502 && String(item.data?.error || '').includes('清理结果未知')), JSON.stringify(responses.map((item) => ({ status: item.status, error: item.data?.error }))));
  } else if (MODE === 'modified' && DELETE_MODE === 'not-found') {
    check('upstream 404 is treated as already cleaned', responses.filter((item) => item.status === 500).length === 1 && responses.filter((item) => item.status === 200).length === 1, JSON.stringify(responses.map((item) => item.status)));
  } else {
    check('baseline exposes the losing local write as a generic failure', responses.some((item) => item.status === 500), JSON.stringify(responses.map((item) => item.status)));
  }

  console.log(JSON.stringify({ mode: MODE, deleteMode: DELETE_MODE, creates: creates.length, deletes: deletes.length, localRows: localCount, statuses: responses.map((item) => item.status) }));
}

try {
  await main();
} catch (error) {
  check('compensation regression completes', false, String(error?.stack || error));
} finally {
  clearFlags();
  try { if (server) await new Promise((resolve) => server.close(resolve)); } catch { /* teardown */ }
  try { cleanup(); } catch (error) { check('fixture cleanup', false, String(error?.stack || error)); }
  db.close();
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}
