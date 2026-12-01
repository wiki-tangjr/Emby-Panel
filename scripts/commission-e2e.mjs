/**
 * Commission E2E through the REAL HTTP handlers.
 * Seeds an inviter/invitee pair + a recharge order via sqlite, drives settlement
 * through the admin manual-settle endpoint (the same path gateway callbacks use),
 * then exercises withdraw via a signed user token. Cleans up all seeded rows.
 *
 * Requires: dev server on 127.0.0.1:5001, admin token in /tmp/jar2.txt.
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db');

let failures = 0;
const cleanup = { users: [], orders: [], settings: [] };
function check(name, pass, detail = '') {
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function q(sql, ...args) { return db.prepare(sql).all(...args); }
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function lastId() { return Number(db.prepare('select last_insert_rowid() as id').get().id); }

async function fetchJson(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

function setSetting(key, value) {
  const existing = q('select id from SystemSetting where key=?', key)[0];
  if (existing) { run('update SystemSetting set value=? where key=?', value, key); }
  else { run('insert into SystemSetting (key,value,isPublic) values (?,?,0)', key, value); cleanup.settings.push(key); }
}
function restoreSetting(key, prev) {
  if (prev === undefined) run('delete from SystemSetting where key=?', key);
  else run('update SystemSetting set value=? where key=?', prev, key);
}
function getSetting(key) {
  const row = q('select value from SystemSetting where key=?', key)[0];
  return row ? row.value : undefined;
}

async function loginCookie(username, password) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, rememberMe: true }),
  });
  const raw = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  for (const entry of raw) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) return pair.split('=').slice(1).join('=');
  }
  const text = await res.text();
  throw new Error(`login failed for ${username}: ${res.status} ${text.slice(0, 180)}`);
}

async function loginAdmin() {
  if (process.env.PANEL_TOKEN) return process.env.PANEL_TOKEN;
  const user = process.env.PANEL_ADMIN_USER;
  const pass = process.env.PANEL_ADMIN_PASS;
  if (!user || !pass) throw new Error('set PANEL_TOKEN, or PANEL_ADMIN_USER + PANEL_ADMIN_PASS');
  return loginCookie(user, pass);
}

async function main() {
  const adminToken = await loginAdmin();

  // Force commission scope to include recharge so a manually-settled recharge
  // order is commissionable, and enable withdrawals so commission lands in the
  // rebate wallet (not balance).
  const prevScope = getSetting('commission_scope');
  const prevRate = getSetting('invite_commission_rate');
  const prevDisable = getSetting('disable_withdraw');
  setSetting('commission_scope', 'both');
  setSetting('invite_commission_rate', '10');
  setSetting('disable_withdraw', 'false');

  const hash = bcrypt.hashSync('TestPass123', 8);
  run("insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt) values (?,?,?,?,0,0,datetime('now'),datetime('now'))", `${'zz-com'}-inv`, 'zz-com-inv@t.local', hash, 'user');
  const inviterId = lastId(); cleanup.users.push(inviterId);
  run("insert into User (username,email,password,role,balance,commissionBalance,inviterId,createdAt,updatedAt) values (?,?,?,?,0,0,?,datetime('now'),datetime('now'))", `${'zz-com'}-tee`, 'zz-com-tee@t.local', hash, 'user', inviterId);
  const inviteeId = lastId(); cleanup.users.push(inviteeId);

  // A recharge order for the invitee, still pending (admin will settle it).
  run("insert into \"Order\" (userId,amount,type,status,createdAt,details) values (?,?,?, 'pending', datetime('now'), ?)", inviteeId, 100, 'recharge', JSON.stringify({ baseAmount: 100 }));
  const orderId = lastId(); cleanup.orders.push(orderId);

  // 1. Admin manual settle -> settleOrder -> settleCommissionForOrder
  const settleRes = await fetchJson(`/api/admin/orders/${orderId}`, { method: 'PUT', token: adminToken, body: { status: 'completed', note: 'E2E settle' } });
  check('admin settle 200', settleRes.status === 200, `status=${settleRes.status} ${JSON.stringify(settleRes.data).slice(0,120)}`);

  const logs = q('select * from CommissionLog where orderId=?', orderId);
  check('CommissionLog created', logs.length === 1, `count=${logs.length}`);
  const log = logs[0] || {};
  check('commission amount = 10% of 100', Number(log.amount) === 10, `amount=${log.amount} rate=${log.rate} orderAmount=${log.orderAmount}`);
  check('commission target = commission wallet', log.target === 'commission', `target=${log.target}`);
  check('ledger status settled', log.status === 'settled', `status=${log.status}`);
  check('inviter/invitee linked', Number(log.inviterId) === inviterId && Number(log.inviteeId) === inviteeId, `${log.inviterId}/${log.inviteeId}`);

  const inviterRow = q('select commissionBalance,balance from User where id=?', inviterId)[0];
  check('inviter wallet credited 10', Number(inviterRow.commissionBalance) === 10, JSON.stringify(inviterRow));

  // 2. Idempotency: settling an already-paid order is rejected (409), no double credit
  const reRes = await fetchJson(`/api/admin/orders/${orderId}`, { method: 'PUT', token: adminToken, body: { status: 'completed', note: 'dup' } });
  check('re-settle blocked 409', reRes.status === 409, `status=${reRes.status}`);
  const logs2 = q('select id from CommissionLog where orderId=?', orderId);
  check('still one ledger row', logs2.length === 1, `count=${logs2.length}`);
  const inv2 = q('select commissionBalance from User where id=?', inviterId)[0];
  check('wallet not double credited', Number(inv2.commissionBalance) === 10, `balance=${inv2.commissionBalance}`);

  // 3. Withdraw via user token
  // Use the real login/session path; the service intentionally signs with a runtime secret.
  const userToken = await loginCookie('zz-com-inv', 'TestPass123');
  const wcfg = await fetchJson('/api/user/withdraw', { token: userToken });
  check('GET withdraw config 200', wcfg.status === 200, `status=${wcfg.status}`);
  check('withdraw enabled + balance 10', wcfg.data?.enabled === true && Number(wcfg.data?.commissionBalance) === 10, JSON.stringify(wcfg.data));

  const myComm = await fetchJson('/api/user/commissions?page=1&pageSize=20', { token: userToken });
  check('GET my commissions 200', myComm.status === 200, `status=${myComm.status}`);
  check('my commission ledger has 1 settled row', Array.isArray(myComm.data?.list) && myComm.data.list.length === 1 && myComm.data.list[0].status === 'settled', JSON.stringify(myComm.data?.list));
  check('my settledAmount = 10', Number(myComm.data?.stats?.settledAmount) === 10, JSON.stringify(myComm.data?.stats));

  // threshold may block small withdraw; lower it so 10 is allowed
  const prevThresh = getSetting('withdraw_threshold');
  setSetting('withdraw_threshold', '1');
  const wpost = await fetchJson('/api/user/withdraw', { method: 'POST', token: userToken, body: { amount: 10, method: 'USDT', account: 'TxyzE2Eaddress' } });
  check('POST withdraw 200', wpost.status === 200, `status=${wpost.status} ${JSON.stringify(wpost.data).slice(0,120)}`);
  const wid = wpost.data?.request?.id;
  const invAfterWithdraw = q('select commissionBalance from User where id=?', inviterId)[0];
  check('funds reserved (commissionBalance 0)', Number(invAfterWithdraw.commissionBalance) === 0, `balance=${invAfterWithdraw.commissionBalance}`);

  // admin sees the pending request
  const wlist = await fetchJson('/api/admin/withdrawals?status=pending', { token: adminToken });
  check('admin withdrawals list 200', wlist.status === 200, `status=${wlist.status}`);
  check('pending request present', Array.isArray(wlist.data?.list) && wlist.data.list.some((r) => r.id === wid), `id=${wid} total=${wlist.data?.total}`);

  // 4. Reject -> refund
  const rejRes = await fetchJson(`/api/admin/withdrawals/${wid}`, { method: 'PUT', token: adminToken, body: { action: 'reject', note: 'E2E reject' } });
  check('admin reject 200', rejRes.status === 200, `status=${rejRes.status} ${JSON.stringify(rejRes.data).slice(0,120)}`);
  const invAfterReject = q('select commissionBalance from User where id=?', inviterId)[0];
  check('reject refunded 10 to wallet', Number(invAfterReject.commissionBalance) === 10, `balance=${invAfterReject.commissionBalance}`);
  const wrow = q('select status from WithdrawRequest where id=?', wid)[0];
  check('withdraw row rejected', wrow?.status === 'rejected', `status=${wrow?.status}`);

  // re-handle blocked
  const reRej = await fetchJson(`/api/admin/withdrawals/${wid}`, { method: 'PUT', token: adminToken, body: { action: 'approve' } });
  check('re-handle blocked 409', reRej.status === 409, `status=${reRej.status}`);

  // 5. Approve path on a fresh withdraw
  const wpost2 = await fetchJson('/api/user/withdraw', { method: 'POST', token: userToken, body: { amount: 10, method: 'USDT', account: 'TxyzApprove' } });
  const wid2 = wpost2.data?.request?.id;
  const apprRes = await fetchJson(`/api/admin/withdrawals/${wid2}`, { method: 'PUT', token: adminToken, body: { action: 'approve', note: 'E2E approve' } });
  check('admin approve 200', apprRes.status === 200, `status=${apprRes.status}`);
  const invAfterApprove = q('select commissionBalance from User where id=?', inviterId)[0];
  check('approve keeps funds out of wallet (0)', Number(invAfterApprove.commissionBalance) === 0, `balance=${invAfterApprove.commissionBalance}`);
  const wrow2 = q('select status from WithdrawRequest where id=?', wid2)[0];
  check('withdraw row approved', wrow2?.status === 'approved', `status=${wrow2?.status}`);

  // 6. Reverse: cancel the settled order -> commission clawed back
  const cancelRes = await fetchJson(`/api/admin/orders/${orderId}`, { method: 'PUT', token: adminToken, body: { status: 'cancelled', note: 'E2E cancel' } });
  check('admin cancel 200', cancelRes.status === 200, `status=${cancelRes.status} ${JSON.stringify(cancelRes.data).slice(0,120)}`);
  const logAfter = q('select status from CommissionLog where orderId=?', orderId)[0];
  check('ledger reversed', logAfter?.status === 'reversed', `status=${logAfter?.status}`);

  // restore settings
  restoreSetting('commission_scope', prevScope);
  restoreSetting('invite_commission_rate', prevRate);
  restoreSetting('disable_withdraw', prevDisable);
  restoreSetting('withdraw_threshold', prevThresh);
  cleanup.settings.length = 0;
}

function doCleanup() {
  const like = 'zz-com%';
  run('delete from PaymentLog where orderId in (select id from "Order" where userId in (select id from User where username like ?))', like);
  run('delete from Session where userId in (select id from User where username like ?)', like);
  run('delete from WithdrawRequest where userId in (select id from User where username like ?)', like);
  run('delete from CommissionLog where inviteeId in (select id from User where username like ?) or inviterId in (select id from User where username like ?)', like, like);
  run('delete from "Order" where userId in (select id from User where username like ?)', like);
  run('delete from User where username like ?', like);
  for (const key of cleanup.settings) run('delete from SystemSetting where key=?', key);
}

main()
  .catch((e) => { console.error('E2E crashed:', e); failures += 1; })
  .finally(() => { try { doCleanup(); } catch (e) { console.error('cleanup err', e); } db.close(); console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURES`); process.exit(failures ? 1 : 0); });
