/**
 * Redeem-code bulk operations E2E.
 * Seeds a throwaway user + redeem codes via sqlite, then drives
 * POST /api/admin/redeem-codes/batch, GET /api/admin/redeem-codes/export and
 * POST /api/redeem to assert: bulk disable/enable, bulk delete refuses used
 * codes (409), validation errors, auth, CSV filters honour list filters, and a
 * disabled code cannot be redeemed. Cleans up all seeded rows.
 * Requires dev server on 127.0.0.1:5001 and admin token (PANEL_TOKEN or admin creds).
 */
import { DatabaseSync } from 'node:sqlite';
import jwt from 'jsonwebtoken';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db');
let failures = 0;
let checks = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function lastId() { return Number(db.prepare('select last_insert_rowid() as id').get().id); }
function q1(sql, ...args) { return db.prepare(sql).get(...args); }
function qall(sql, ...args) { return db.prepare(sql).all(...args); }

async function fetchJson(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function loginAdmin() {
  if (process.env.PANEL_TOKEN) return process.env.PANEL_TOKEN;
  const user = process.env.PANEL_ADMIN_USER, pass = process.env.PANEL_ADMIN_PASS;
  if (!user || !pass) throw new Error('set PANEL_TOKEN or PANEL_ADMIN_USER+PASS');
  const res = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: pass }) });
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) return pair.split('=').slice(1).join('=');
  }
  throw new Error('admin login failed: ' + res.status);
}

const PREFIX = 'ZZRC';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();
const QUERY = `${PREFIX}${RUN}`;
function seedUser(username, role = 'user') {
  run(`insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt) values (?,?, '$2a$08$fake', ?,0,0, datetime('now'), datetime('now'))`,
    username, `${username}@t.local`, role);
  return lastId();
}
function seedCode(code, { type = 'balance', value = 50, usedBy = null, disabled = 0 } = {}) {
  run(`insert into RedeemCode (code,type,value,isUsed,isDisabled,usedBy,usedAt,createdAt) values (?,?,?,?,?,?,?,datetime('now'))`,
    code, type, value, usedBy ? 1 : 0, disabled, usedBy, usedBy ? new Date().toISOString() : null);
  return lastId();
}

async function main() {
  const adminToken = await loginAdmin();
  check('admin token', Boolean(adminToken));

  // user token for the redeem endpoint (same secret/fallback as lib/auth.ts)
  const redeemUserId = seedUser('zz-rc-user');
  const userToken = jwt.sign({ id: redeemUserId, username: 'zz-rc-user', role: 'user' },
    process.env.JWT_SECRET || 'super-secret-key-change-me', { expiresIn: '1h' });

  const unusedA = seedCode(`${QUERY}UNUSEDA`);
  const unusedB = seedCode(`${QUERY}UNUSEDB`, { type: 'traffic', value: 10 });
  const disabledC = seedCode(`${QUERY}DISABLC`, { disabled: 1 });
  const usedD = seedCode(`${QUERY}USEDDDD`, { usedBy: redeemUserId });

  const listRes = await fetchJson(`/api/admin/redeem-codes?query=${QUERY}&pageSize=50`, { token: adminToken });
  check('GET list 200 with stats.disabled', listRes.status === 200 && typeof listRes.data?.stats?.disabled === 'number',
    `status=${listRes.status} stats=${JSON.stringify(listRes.data?.stats)}`);
  check('stats.disabled >= 1 (global)', (listRes.data?.stats?.disabled ?? 0) >= 1, `disabled=${listRes.data?.stats?.disabled}`);
  check('filtered total = 4', listRes.data?.total === 4, `total=${listRes.data?.total}`);

  // ---- batch disable ----
  const dis = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'disable', ids: [unusedA, unusedB] },
  });
  check('batch disable 200', dis.status === 200 && dis.data?.affected === 2, `status=${dis.status} body=${JSON.stringify(dis.data)}`);
  check('disable persisted', q1('select isDisabled d from RedeemCode where id=?', unusedA).d === 1
    && q1('select isDisabled d from RedeemCode where id=?', unusedB).d === 1);

  // disabled code must not be redeemable by a normal user
  const redeemBlocked = await fetchJson('/api/redeem', {
    method: 'POST', token: userToken, body: { code: `${QUERY}UNUSEDA` },
  });
  check('POST /api/redeem rejects disabled code', redeemBlocked.status === 400,
    `status=${redeemBlocked.status} body=${JSON.stringify(redeemBlocked.data)}`);
  check('rejected redeem left user balance untouched', Number(q1('select balance b from User where id=?', redeemUserId).b) === 0);

  // ---- status filter ----
  const disFilter = await fetchJson(`/api/admin/redeem-codes?status=disabled&query=${QUERY}&pageSize=50`, { token: adminToken });
  check('status=disabled returns only disabled codes', disFilter.status === 200
    && (disFilter.data?.list || []).every((c) => c.isDisabled === true)
    && (disFilter.data?.list || []).length === 3,
    `count=${(disFilter.data?.list || []).length}`);
  const enFilter = await fetchJson(`/api/admin/redeem-codes?status=enabled&query=${QUERY}&pageSize=50`, { token: adminToken });
  check('status=enabled excludes disabled codes', enFilter.status === 200
    && (enFilter.data?.list || []).every((c) => c.isDisabled === false)
    && (enFilter.data?.list || []).length === 1, `count=${(enFilter.data?.list || []).length}`);

  // ---- batch enable (idempotent on already-enabled) ----
  const en = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'enable', ids: [unusedA, unusedB, disabledC] },
  });
  check('batch enable 200', en.status === 200 && en.data?.affected === 3, `status=${en.status} body=${JSON.stringify(en.data)}`);
  check('enable persisted', qall(`select isDisabled d from RedeemCode where id in (${[unusedA, unusedB, disabledC].join(',')})`).every((r) => r.d === 0));

  // re-enable a code that is enabled again -> still 200 (idempotent)
  const en2 = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'enable', ids: [unusedA] },
  });
  check('batch enable is idempotent', en2.status === 200 && en2.data?.affected === 1, `status=${en2.status}`);

  // ---- batch delete refuses used codes ----
  const delUsed = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'delete', ids: [unusedA, usedD] },
  });
  check('batch delete with used code -> 409', delUsed.status === 409, `status=${delUsed.status} body=${JSON.stringify(delUsed.data)}`);
  check('409 leaves rows intact', qall('select id from RedeemCode where id in (?,?)', unusedA, usedD).length === 2);

  // ---- batch delete unused only ----
  const del = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'delete', ids: [unusedA, unusedB] },
  });
  check('batch delete unused 200', del.status === 200 && del.data?.affected === 2, `status=${del.status} body=${JSON.stringify(del.data)}`);
  check('deleted rows gone', qall('select id from RedeemCode where id in (?,?)', unusedA, unusedB).length === 0);

  // missing ids are reported, not fatal
  const delMissing = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'delete', ids: [disabledC, unusedA] },
  });
  check('delete tolerates missing ids and reports them', delMissing.status === 200
    && delMissing.data?.affected === 1
    && Array.isArray(delMissing.data?.missing) && delMissing.data.missing.includes(unusedA),
    `body=${JSON.stringify(delMissing.data)}`);

  // ---- validation ----
  const badAction = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'explode', ids: [usedD] },
  });
  check('unknown action -> 400', badAction.status === 400, `status=${badAction.status}`);
  const noIds = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'disable' },
  });
  check('missing ids -> 400', noIds.status === 400, `status=${noIds.status}`);
  const zeroId = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'disable', ids: [0] },
  });
  check('non-positive id -> 400', zeroId.status === 400, `status=${zeroId.status}`);
  const floatId = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'disable', ids: [1.5] },
  });
  check('non-integer id -> 400', floatId.status === 400, `status=${floatId.status}`);
  const tooMany = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'disable', ids: Array.from({ length: 501 }, (_, i) => i + 1) },
  });
  check('over 500 ids -> 400', tooMany.status === 400, `status=${tooMany.status}`);
  const notArray = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: adminToken, body: { action: 'disable', ids: 'nope' },
  });
  check('non-array ids -> 400', notArray.status === 400, `status=${notArray.status}`);
  const badJson = await fetch(BASE + '/api/admin/redeem-codes/batch', {
    method: 'POST', headers: { cookie: `token=${adminToken}`, 'content-type': 'application/json' }, body: '{oops',
  });
  check('malformed JSON -> 400', badJson.status === 400, `status=${badJson.status}`);

  // ---- auth ----
  const unauth = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', body: { action: 'disable', ids: [usedD] },
  });
  check('batch unauthenticated -> 401', unauth.status === 401, `status=${unauth.status}`);
  const unauthExport = await fetchJson('/api/admin/redeem-codes/export');
  check('export unauthenticated -> 401', unauthExport.status === 401, `status=${unauthExport.status}`);
  const userTokenBatch = await fetchJson('/api/admin/redeem-codes/batch', {
    method: 'POST', token: userToken, body: { action: 'disable', ids: [usedD] },
  });
  // Authenticated non-admins are distinguished from anonymous callers by the
  // unified admin guard: anonymous -> 401, authenticated but unauthorized -> 403.
  check('non-admin user -> 403', userTokenBatch.status === 403, `status=${userTokenBatch.status}`);

  // ---- export ----
  seedCode(`${QUERY}EXPA`, { type: 'days', value: 7 });
  seedCode(`${QUERY}EXPB`, { type: 'balance', value: 88, disabled: 1 });
  const exportAll = await fetch(BASE + `/api/admin/redeem-codes/export?query=${QUERY}`, { headers: { cookie: `token=${adminToken}` } });
  const csv = await exportAll.text();
  check('export 200 CSV', exportAll.status === 200 && /text\/csv/.test(exportAll.headers.get('content-type') || ''),
    `status=${exportAll.status} ct=${exportAll.headers.get('content-type')}`);
  check('export has attachment header', /attachment; filename="redeem-codes-/.test(exportAll.headers.get('content-disposition') || ''),
    exportAll.headers.get('content-disposition') || '');
  check('export header row', csv.split('\n')[0].trim() === 'code,type,value,status,disabled,usedBy,usedAt,createdAt', csv.split('\n')[0]);
  check('export contains seeded codes', csv.includes(`${QUERY}EXPA`) && csv.includes(`${QUERY}EXPB`) && csv.includes(`${QUERY}USEDDDD`));
  check('export labels types and disabled state', /时长卡/.test(csv) && /已禁用/.test(csv) && /已使用/.test(csv));

  const exportTraffic = await fetch(BASE + '/api/admin/redeem-codes/export?type=traffic', { headers: { cookie: `token=${adminToken}` } });
  const csvTraffic = await exportTraffic.text();
  check('export honours type filter', exportTraffic.status === 200 && !csvTraffic.includes(`${QUERY}EXPA`) && !csvTraffic.includes(`${QUERY}EXPB`),
    csvTraffic.slice(0, 120));
  const exportDisabled = await fetch(BASE + `/api/admin/redeem-codes/export?status=disabled&query=${QUERY}`, { headers: { cookie: `token=${adminToken}` } });
  const csvDisabled = await exportDisabled.text();
  check('export honours disabled filter', exportDisabled.status === 200
    && csvDisabled.includes(`${QUERY}EXPB`) && !csvDisabled.includes(`${QUERY}EXPA`), csvDisabled.slice(0, 160));
  const exportEmpty = await fetch(BASE + '/api/admin/redeem-codes/export?query=ZZRCNOMATCHATALL', { headers: { cookie: `token=${adminToken}` } });
  const csvEmpty = await exportEmpty.text();
  check('export empty result still 200 with header only', exportEmpty.status === 200
    && csvEmpty.trim() === 'code,type,value,status,disabled,usedBy,usedAt,createdAt',
    `status=${exportEmpty.status} rows=${csvEmpty.trim().split('\n').length}`);

  // ---- cleanup ----
  run(`delete from RedeemCode where code like ?`, `${QUERY}%`);
  run(`delete from "Order" where userId=?`, redeemUserId);
  run(`delete from User where id=?`, redeemUserId);
  const leftoverCodes = q1(`select count(*) c from RedeemCode where code like ?`, `${QUERY}%`).c;
  const leftoverUsers = q1(`select count(*) c from User where username like 'zz-rc%'`).c;
  check('cleanup removed seeded codes', leftoverCodes === 0, `left=${leftoverCodes}`);
  check('cleanup removed seeded user', leftoverUsers === 0, `left=${leftoverUsers}`);

  console.log(failures === 0 ? `\nALL GREEN (${checks} checks)` : `\n${failures}/${checks} FAILURES`);
  db.close();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('E2E crashed:', e); db.close(); process.exit(2); });
