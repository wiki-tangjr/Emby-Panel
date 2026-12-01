import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = Date.now().toString(36);
const PREFIX = ('zz-entitlement-probe-' + RUN).toUpperCase();
const USER = PREFIX + '-USER';
const PASS = 'EntitlementProbe2026!';
const MEMBER_ID = PREFIX + '-MEMBER';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
db.exec('PRAGMA busy_timeout = 15000');
let userId = 0;
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function q(sql, ...args) { return db.prepare(sql).get(...args); }
function cleanup() {
  if (!userId) return;
  for (const table of ['UpstreamDeliveryTask', 'Order', 'Session', 'NotifyLog']) {
    const cols = db.prepare('PRAGMA table_info("' + table + '")').all().map((row) => row.name);
    if (cols.includes('userId')) run('DELETE FROM "' + table + '" WHERE userId = ?', userId);
  }
  run('DELETE FROM RedeemCode WHERE code LIKE ?', PREFIX + '%');
  run('DELETE FROM User WHERE id = ?', userId);
}
async function call(pathname, body, cookie) {
  const response = await fetch(BASE + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
async function main() {
  const now = Date.now();
  userId = Number(run(
    'INSERT INTO User (username,email,password,role,uhdMemberId,balance,trafficUsed,trafficLimit,expireDate,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    USER, USER + '@local.test', bcrypt.hashSync(PASS, 8), 'user', MEMBER_ID, 10, 2048, 100,
    new Date(now + 30 * 86400000).toISOString(), now, now,
  ).lastInsertRowid);
  run('INSERT INTO RedeemCode (code,type,value,isUsed,isDisabled,createdAt) VALUES (?,?,?,?,?,?)',
    PREFIX + '-TRAFFIC', 'traffic', 50, 0, 0, now);
  const login = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS, rememberMe: true }),
  });
  const setCookie = login.headers.get('set-cookie') || '';
  const token = /(?:^|,\\s*)token=([^;]+)/.exec(setCookie)?.[1];
  const cookie = token ? 'token=' + token : '';
  const recharge = await call('/api/shop/recharge', { method: 'balance', traffic_gb: 100, commit: true }, cookie);
  const redeem = await call('/api/redeem', { code: PREFIX + '-TRAFFIC' }, cookie);
  const tasks = q('SELECT COUNT(*) AS count FROM UpstreamDeliveryTask WHERE userId = ?', userId)?.count ?? 0;
  console.log(JSON.stringify({ login: login.status, recharge: recharge.status, redeem: redeem.status, tasks: Number(tasks) }));
}
try { await main(); } finally { cleanup(); db.close(); }
