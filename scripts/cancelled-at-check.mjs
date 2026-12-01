/**
 * Focused, no-browser check for the upstream-compatible `cancelled_at` field.
 *
 * Creates one throwaway user, signs in, and verifies `/api/auth/me` exposes the
 * `cancelled_at` marker as RFC3339/null. Sweep behaviour for cancelled users is
 * covered separately by scripts/auto-renew-e2e.mjs; this script stays focused
 * on the API field and removes every row it created.
 *
 * Run: nice -n 15 node scripts/cancelled-at-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const USERNAME = 'zz-cancelled-at-check';
const PASSWORD = 'CancelledCheck2026!';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
let failures = 0;

function check(name, pass, detail = '') {
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
  if (!pass) failures += 1;
}

function cleanup() {
  const row = db.prepare('select id from User where username = ?').get(USERNAME);
  if (!row) return;
  for (const table of ['Session', 'InviteCode']) {
    const column = table === 'InviteCode' ? 'ownerId' : 'userId';
    const exists = db.prepare('select name from sqlite_master where type = ? and name = ?').get('table', table);
    if (exists) db.prepare(`delete from ${table} where ${column} = ?`).run(row.id);
  }
  db.prepare('delete from VerificationCode where email = ?').run(`${USERNAME}@t.local`);
  db.prepare('delete from User where id = ?').run(row.id);
}

async function main() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `insert into User (username, email, password, role, balance, commissionBalance, autoRenew,
       createdAt, updatedAt) values (?, ?, ?, 'user', 0, 0, 1, ?, ?)`,
  ).run(USERNAME, `${USERNAME}@t.local`, bcrypt.hashSync(PASSWORD, 8), now, now);
  const id = Number(db.prepare('select id from User where username = ?').get(USERNAME).id);

  const login = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  const cookie = login.headers.getSetCookie?.().map((value) => value.split(';')[0]).join('; ')
    || login.headers.get('set-cookie')?.split(';')[0] || '';
  check('临时账号登录成功', login.status === 200, `status=${login.status}`);

  const before = await fetch(`${BASE}/api/auth/me`, { headers: { cookie } }).then((res) => res.json());
  check('未取消时 cancelled_at 为 null', before?.user?.cancelled_at === null, JSON.stringify(before?.user?.cancelled_at));

  const cancelledAt = new Date('2026-09-20T10:30:00.000Z').toISOString();
  db.prepare('update User set cancelledAt = ? where id = ?').run(cancelledAt, id);

  const after = await fetch(`${BASE}/api/auth/me`, { headers: { cookie } }).then((res) => res.json());
  check('取消后 cancelled_at 以 RFC3339 返回', after?.user?.cancelled_at === cancelledAt, String(after?.user?.cancelled_at));
}

try {
  await main();
} finally {
  cleanup();
  db.close();
}

console.log(failures === 0 ? '\nPASS all checks' : `\nFAIL ${failures} check(s)`);
process.exit(failures === 0 ? 0 : 1);
