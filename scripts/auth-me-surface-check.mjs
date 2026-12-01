/**
 * Focused API contract check for the public profile surface.
 *
 * `/api/auth/me` is used by both the user center and the admin shell.  This
 * probe seeds a row with partner/internal fields, logs in, and verifies that
 * the response keeps the fields the UI needs while omitting upstream identity,
 * credentials, and operational policy fields.
 *
 * Run: node scripts/auth-me-surface-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const STAMP = process.env.AUTH_ME_SURFACE_STAMP
  || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const USERNAME = `zz-me-${STAMP}`;
const EMAIL = `${USERNAME}@t.local`;
const PASSWORD = 'AuthMeSurface2026!';
const UPSTREAM_ID = `partner-secret-${STAMP}`;
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
let failures = 0;

function check(name, pass, detail = '') {
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
  if (!pass) failures += 1;
}

function cleanup() {
  const row = db.prepare('select id from User where username = ?').get(USERNAME);
  if (!row) return;
  db.prepare('delete from Session where userId = ?').run(row.id);
  db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
  db.prepare('delete from User where id = ?').run(row.id);
}

async function main() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `insert into User
      (username, email, password, plainPassword, role, balance, commissionBalance,
       uhdMemberId, agentDiscount, agentPlanPrices, teamName, lastSyncAt,
       sessionsInvalidBefore, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 12.5, 88.5, ?, 0.8, ?, ?, ?, ?, ?, ?)`,
  ).run(
    USERNAME,
    EMAIL,
    bcrypt.hashSync(PASSWORD, 8),
    'v1:internal-credential-ciphertext',
    UPSTREAM_ID,
    '{"premium":42}',
    'Internal Team Label',
    now,
    now - 1_000,
    now,
    now,
  );

  try {
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
    });
    const cookie = login.headers.getSetCookie?.().map((value) => value.split(';')[0]).join('; ')
      || login.headers.get('set-cookie')?.split(';')[0]
      || '';
    check('临时账号登录成功', login.status === 200, `status=${login.status}`);

    const response = await fetch(`${BASE}/api/auth/me`, { headers: { cookie } });
    const body = await response.json();
    const user = body?.user || {};
    check('me 接口 200', response.status === 200, `status=${response.status}`);
    check('保留用户中心字段', user.username === USERNAME && user.email === EMAIL && user.balance === 12.5);
    check('保留角色字段', user.role === 'user' && Object.hasOwn(user, 'adminRole'));

    const forbiddenKeys = [
      'uhdMemberId',
      'plainPassword',
      'password',
      'totpSecret',
      'agentDiscount',
      'agentPlanPrices',
      'commissionBalance',
      'teamName',
      'lastSyncAt',
      'sessionsInvalidBefore',
    ];
    const present = forbiddenKeys.filter((key) => Object.hasOwn(user, key));
    check('不返回上游/内部字段', present.length === 0, present.join(', '));
    const serialized = JSON.stringify(body);
    check('响应正文不含上游成员 ID', !serialized.includes(UPSTREAM_ID), UPSTREAM_ID);
    check('响应正文不含明文凭据', !serialized.includes('internal-credential-ciphertext'));
  } finally {
    cleanup();
  }
}

try {
  await main();
} finally {
  db.close();
}

console.log(failures === 0 ? `\nPASS all checks` : `\nFAIL ${failures} check(s)`);
process.exit(failures === 0 ? 0 : 1);
