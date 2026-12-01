#!/usr/bin/env node
/**
 * Verifies that revoking an agent's parent grant invalidates the descendant on
 * the next request, including the descendant-permission mutation endpoint.
 * Uses only the local panel and SQLite fixture; no upstream request is made.
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/emby/emby-panel';
const PREFIX = `zz-agent-revoke-${Date.now()}-`;
const PASSWORD = 'AgentRevoke2026!';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const names = { parent: `${PREFIX}parent`, child: `${PREFIX}child`, member: `${PREFIX}member` };
let ids = {};
let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) passed += 1; else failed += 1;
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}
function cleanup() {
  const rows = db.prepare(`select id from User where username like ?`).all(`${PREFIX}%`);
  const idsToDelete = rows.map((row) => Number(row.id));
  if (!idsToDelete.length) return;
  const marks = idsToDelete.map(() => '?').join(',');
  db.prepare(`delete from AgentPermissionGrant where agentId in (${marks}) or parentAgentId in (${marks})`).run(...idsToDelete, ...idsToDelete);
  db.prepare(`delete from Session where userId in (${marks})`).run(...idsToDelete);
  db.prepare(`update User set inviterId = null where inviterId in (${marks})`).run(...idsToDelete);
  db.prepare(`delete from User where id in (${marks})`).run(...idsToDelete);
}
function cookieFrom(response) {
  const values = response.headers.getSetCookie?.() || [];
  return values.map((value) => value.split(';', 1)[0]).find((value) => value.startsWith('token=')) || null;
}
async function login(username) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD, rememberMe: true }),
  });
  return { response, cookie: cookieFrom(response) };
}
async function api(path, cookie, init = {}) {
  const headers = { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) };
  const response = await fetch(`${BASE}${path}`, { ...init, headers, body: init.body ? JSON.stringify(init.body) : undefined });
  return { status: response.status, body: await response.text() };
}

async function main() {
  cleanup();
  const now = new Date().toISOString();
  const hash = bcrypt.hashSync(PASSWORD, 8);
  const insert = db.prepare(`insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt) values (?,?,?,?,0,0,?,?)`);
  ids.parent = Number(insert.run(names.parent, `${names.parent}@local.test`, hash, 'agent', now, now).lastInsertRowid);
  ids.child = Number(insert.run(names.child, `${names.child}@local.test`, hash, 'agent', now, now).lastInsertRowid);
  ids.member = Number(insert.run(names.member, `${names.member}@local.test`, hash, 'user', now, now).lastInsertRowid);
  db.prepare('update User set inviterId = ? where id = ?').run(ids.parent, ids.child);
  db.prepare('update User set inviterId = ? where id = ?').run(ids.child, ids.member);
  const perms = JSON.stringify(['dashboard.read', 'users.read', 'users.create', 'agents.manage', 'agents.create']);
  const grantInsert = db.prepare(`insert into AgentPermissionGrant (id,agentId,parentAgentId,permissions,maxDepth,status,createdAt,updatedAt) values (?,?,?,?,?,?,?,?)`);
  grantInsert.run(crypto.randomUUID(), ids.parent, null, perms, 2, 'active', now, now);
  grantInsert.run(crypto.randomUUID(), ids.child, ids.parent, JSON.stringify(['dashboard.read', 'users.read']), 0, 'active', now, now);

  try {
    const parent = await login(names.parent);
    const child = await login(names.child);
    check('父代理登录成功', parent.response.status === 200 && Boolean(parent.cookie), `status=${parent.response.status}`);
    check('子代理登录成功', child.response.status === 200 && Boolean(child.cookie), `status=${child.response.status}`);
    const before = await api('/api/agent/users', child.cookie);
    check('父权限有效时子代理可读下级', before.status === 200, `status=${before.status}`);
    db.prepare('update AgentPermissionGrant set status = ? where agentId = ?').run('revoked', ids.parent);
    const after = await api('/api/agent/users', child.cookie);
    check('父代理回收后子代理立即失去数据权限', after.status === 403, `status=${after.status}`);
    const permissions = await api('/api/agent/permissions', child.cookie);
    check('父代理回收后子代理权限接口立即拒绝', permissions.status === 403, `status=${permissions.status}`);
    const mutation = await api('/api/agent/permissions', child.cookie, { method: 'PUT', body: { agentId: ids.child, permissions: ['users.read'] } });
    check('父代理回收后子代理不能继续下发权限', mutation.status === 403, `status=${mutation.status}`);
  } finally {
    cleanup();
    db.close();
  }
  console.log(`${passed}/${passed + failed} passed`);
  process.exitCode = failed ? 1 : 0;
}
main().catch((error) => { console.error(error); cleanup(); db.close(); process.exitCode = 1; });
