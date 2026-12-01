/**
 * Node-only contract check for the customer-facing team member payload.
 *
 * The local member id is sufficient for `/api/members/:id` authorization and
 * routing. The partner's member id is an adapter detail and must not reach a
 * customer browser. This check proves both halves with the same authenticated
 * owner: GET omits the partner id, while PUT/DELETE still work with local ids.
 *
 * Run: node scripts/team-member-id-contract-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
} from './lib/upstream-guard.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const STAMP = process.env.TEAM_MEMBER_ID_STAMP || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const OWNER = `zz-team-contract-${STAMP}`;
const OWNER_EMAIL = `${OWNER}@t.local`;
const PASSWORD = 'TeamContract2026!';
const PLAN = `ZZ member contract ${STAMP}`;
const UPSTREAM_ID = `partner-member-${STAMP}`;
const LOCAL_MEMBER = `zz-local-member-${STAMP}`;
const REMOTE_MEMBER = `zz-remote-member-${STAMP}`;
const READ_ONLY = process.env.TEAM_MEMBER_ID_READ_ONLY === '1';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
let failures = 0;

function check(name, pass, detail = '') {
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!pass) failures += 1;
}

function findId(username) {
  return db.prepare('select id from User where username = ?').get(username)?.id ?? null;
}

function cleanup() {
  const ids = [findId(OWNER), findId(LOCAL_MEMBER), findId(REMOTE_MEMBER)].filter((id) => id != null);
  for (const id of ids) {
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
      try { db.prepare(`delete from ${table} where ${column} = ?`).run(id); } catch { /* table may not exist in old fixtures */ }
    }
    db.prepare('delete from User where id = ?').run(id);
  }
  db.prepare('delete from Plan where name = ?').run(PLAN);
}

async function login() {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: OWNER, password: PASSWORD }),
  });
  const cookie = response.headers.getSetCookie?.().map((value) => value.split(';')[0]).join('; ')
    || response.headers.get('set-cookie')?.split(';')[0]
    || '';
  check('团队账号登录成功', response.status === 200, `status=${response.status}`);
  return cookie;
}

async function request(path, cookie, init = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', cookie, ...(init.headers || {}) },
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 200) }; }
  return { status: response.status, body };
}

async function main() {
  cleanup();
  const release = acquireUpstreamBlock('team-member-id-contract-check');
  process.on('exit', release);
  assertUpstreamBlocked();
  try {
    const now = Date.now();
    const passwordHash = bcrypt.hashSync(PASSWORD, 8);
    db.prepare(
      `insert into Plan
        (name, price, cycle, duration, traffic, features, isActive, memberQuota,
         activeVideoDeliveryLimit, loginDeviceLimit, createdAt, updatedAt)
       values (?, 99, 'team', 30, 1000, '[]', 1, 4, 0, 10, ?, ?)`,
    ).run(PLAN, now, now);
    const planId = db.prepare('select id from Plan where name = ?').get(PLAN).id;
    db.prepare(
      `insert into User
        (username, email, password, role, planId, balance, expireDate, createdAt, updatedAt)
       values (?, ?, ?, 'user', ?, 0, ?, ?, ?)`,
    ).run(OWNER, OWNER_EMAIL, passwordHash, planId, now + 86_400_000, now, now);
    const ownerId = findId(OWNER);
    db.prepare(
      `insert into User
        (username, password, role, inviterId, uhdMemberId, trafficLimit, trafficUsed, expireDate, createdAt, updatedAt)
       values (?, ?, 'user', ?, ?, 200, 0, ?, ?, ?)`,
    ).run(REMOTE_MEMBER, passwordHash, ownerId, UPSTREAM_ID, now + 86_400_000, now, now);
    db.prepare(
      `insert into User
        (username, password, role, inviterId, trafficLimit, trafficUsed, expireDate, createdAt, updatedAt)
       values (?, ?, 'user', ?, 200, 12, ?, ?, ?)`,
    ).run(LOCAL_MEMBER, passwordHash, ownerId, now + 86_400_000, now, now);
    const localId = findId(LOCAL_MEMBER);

    const cookie = await login();
    const list = await request('/api/team/members', cookie);
    const remoteRow = list.body?.members?.find((entry) => entry.username === REMOTE_MEMBER);
    check('团队列表 200', list.status === 200, `status=${list.status}`);
    check('列表包含拥有上游映射的成员', Boolean(remoteRow), JSON.stringify(remoteRow));
    check('列表不返回 uhdMemberId 字段', remoteRow && !Object.hasOwn(remoteRow, 'uhdMemberId'), JSON.stringify(remoteRow));
    check('列表正文不含上游成员 ID', !JSON.stringify(list.body).includes(UPSTREAM_ID), UPSTREAM_ID);

    if (!READ_ONLY) {
      const update = await request(`/api/members/${localId}`, cookie, {
        method: 'PUT',
        body: JSON.stringify({ trafficUsed: 24 }),
      });
      check('使用本地成员 id 修改成功', update.status === 200 && update.body?.success === true, `${update.status} ${JSON.stringify(update.body)}`);
      check('本地成员修改已落库', Number(db.prepare('select trafficUsed from User where id = ?').get(localId).trafficUsed) === 24);

      const removed = await request(`/api/members/${localId}`, cookie, { method: 'DELETE' });
      check('使用本地成员 id 删除成功', removed.status === 200 && removed.body?.success === true, `${removed.status} ${JSON.stringify(removed.body)}`);
      check('删除只影响本地目标成员', findId(LOCAL_MEMBER) === null && findId(REMOTE_MEMBER) !== null);
    }
  } finally {
    cleanup();
    release();
  }
}

try {
  await main();
} finally {
  db.close();
}

console.log(failures === 0 ? '\nPASS all checks' : `\nFAIL ${failures} check(s)`);
process.exit(failures === 0 ? 0 : 1);
