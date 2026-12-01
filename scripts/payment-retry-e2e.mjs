/**
 * One-click payment-callback retry E2E.
 * Seeds a recharge order + stored gateway callbacks (epay signed/unsigned,
 * coinbase) via sqlite, then drives POST /api/admin/payment-logs/:id/retry and
 * asserts: re-verify + order binding + idempotent settle, no double credit,
 * wrong-signature/amount/merchant rejection, coinbase rejection, auth and
 * not-found handling. Cleans up all seeded rows.
 * Requires dev server on 127.0.0.1:5001 and admin token (PANEL_TOKEN or admin creds).
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

const BASE = 'http://127.0.0.1:5001';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db');
let failures = 0;
function check(name, pass, detail = '') {
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function lastId() { return Number(db.prepare('select last_insert_rowid() as id').get().id); }
function q1(sql, ...args) { return db.prepare(sql).get(...args); }

async function fetchJson(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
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

// Mirror EPay.sign so we can build a correctly-signed callback payload.
function epaySign(params, key) {
  const sorted = Object.keys(params).sort();
  let str = '';
  for (const k of sorted) if (params[k] !== '' && k !== 'sign' && k !== 'sign_type') str += `${k}=${params[k]}&`;
  str = str.slice(0, -1) + key;
  return crypto.createHash('md5').update(str).digest('hex');
}

function mgateSign(params, secret) {
  const sorted = Object.keys(params).sort();
  let str = '';
  for (const k of sorted) {
    if (k !== 'signature' && params[k] !== undefined && params[k] !== null) str += `${k}=${params[k]}&`;
  }
  return crypto.createHash('md5').update(str + secret).digest('hex');
}

function seedOrder(userId, amount = 100, type = 'recharge', status = 'pending') {
  run(`insert into "Order" (userId,amount,type,status,createdAt,details) values (?,?,?,? ,datetime('now'), ?)`, userId, amount, type, status, JSON.stringify({ payment_method_id: 1, baseAmount: amount }));
  return lastId();
}
function seedLog(orderId, gateway, result, payload, event = 'notify', message = 'E2E') {
  run(`insert into PaymentLog (orderId,gateway,event,result,payload,message,remoteAddr,createdAt) values (?,?,?,?,?,?,?,datetime('now'))`, orderId, gateway, event, result, typeof payload === 'string' ? payload : JSON.stringify(payload), message, '127.0.0.1');
  return lastId();
}

function cleanup() {
  const like = 'zz-pay%';
  run('delete from PaymentLog where orderId in (select id from "Order" where userId in (select id from User where username like ?))', like);
  run('delete from CommissionLog where inviteeId in (select id from User where username like ?) or inviterId in (select id from User where username like ?)', like, like);
  run('delete from "Order" where userId in (select id from User where username like ?)', like);
  run('delete from User where username like ?', like);
}

async function main() {
  const adminToken = await loginAdmin();
  const epayConfig = q1("select config from PaymentMethod where gateway='epay' and status='active' limit 1");
  check('epay payment method exists', !!epayConfig, epayConfig ? 'ok' : 'missing');
  const epayParsed = JSON.parse(epayConfig.config);
  const key = epayParsed.key;
  const pid = epayParsed.pid;

  const mgateConfig = q1("select id,config from PaymentMethod where gateway='mgate' and status='active' limit 1");
  const mgateParsed = mgateConfig ? JSON.parse(mgateConfig.config) : null;

  const hash = '$2a$08$fakehashforuitestonly000000000000000000000000000000';
  const now = "datetime('now')";
  run(`insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt) values (?,?,?, 'user',0,0,${now},${now})`, 'zz-pay-user', 'zz-pay-user@t.local', hash);
  const userId = lastId();

  // --- 1. Failed epay callback with a CORRECT signature -> retry settles ---
  const order1 = seedOrder(userId, 100);
  const goodParams = { pid, type: 'alipay', out_trade_no: String(order1), trade_no: 'EPAY123', trade_status: 'TRADE_SUCCESS', money: '100.00', name: `Recharge #${order1}` };
  const goodSigned = { ...goodParams, sign: epaySign(goodParams, key), sign_type: 'MD5' };
  const log1 = seedLog(order1, 'epay', 'failed', goodSigned, 'notify', '签名校验失败');

  const r1 = await fetchJson(`/api/admin/payment-logs/${log1}/retry`, { method: 'POST', token: adminToken });
  check('retry signed callback 200', r1.status === 200, `status=${r1.status} ${JSON.stringify(r1.data).slice(0,160)}`);
  check('retry settled state', r1.data?.state === 'settled' && r1.data?.credited === 100, JSON.stringify(r1.data));
  const o1 = q1('select status,gatewayTradeNo,handledBy from "Order" where id=?', order1);
  check('order flipped to completed', o1.status === 'completed', JSON.stringify(o1));
  check('gatewayTradeNo recorded', o1.gatewayTradeNo === 'EPAY123', `tradeNo=${o1.gatewayTradeNo}`);
  const u1 = q1('select balance from User where id=?', userId);
  check('user balance credited 100', Number(u1.balance) === 100, `balance=${u1.balance}`);

  // --- 2. Retry the SAME log again -> duplicate, no double credit ---
  const r2 = await fetchJson(`/api/admin/payment-logs/${log1}/retry`, { method: 'POST', token: adminToken });
  check('retry again 200 duplicate', r2.status === 200 && r2.data?.state === 'duplicate', `status=${r2.status} ${JSON.stringify(r2.data).slice(0,120)}`);
  const u2 = q1('select balance from User where id=?', userId);
  check('balance NOT double credited (still 100)', Number(u2.balance) === 100, `balance=${u2.balance}`);

  // --- 3. Failed epay callback with a WRONG signature -> retry rejected 422 ---
  const order3 = seedOrder(userId, 50);
  const badParams = { pid: '1423', out_trade_no: String(order3), trade_no: 'EPAYBAD', trade_status: 'TRADE_SUCCESS', money: '50.00' };
  const badSigned = { ...badParams, sign: 'deadbeefdeadbeefdeadbeefdeadbeef', sign_type: 'MD5' };
  const log3 = seedLog(order3, 'epay', 'failed', badSigned, 'notify', '签名校验失败');
  const r3 = await fetchJson(`/api/admin/payment-logs/${log3}/retry`, { method: 'POST', token: adminToken });
  check('retry wrong-signature rejected 422', r3.status === 422, `status=${r3.status} ${JSON.stringify(r3.data).slice(0,120)}`);
  const o3 = q1('select status from "Order" where id=?', order3);
  check('order3 NOT settled', o3.status === 'pending', `status=${o3.status}`);
  const retryLog = q1('select id,result,message from PaymentLog where orderId=? and event=? order by id desc limit 1', order3, 'retry');
  check('failed retry logged', retryLog && retryLog.result === 'failed', JSON.stringify(retryLog));

  // --- 3b. Correct signature + WRONG amount -> retry rejected 422 ---
  const order3b = seedOrder(userId, 50);
  const tamperedAmountParams = { pid, out_trade_no: String(order3b), trade_no: 'EPAYTAMPER', trade_status: 'TRADE_SUCCESS', money: '0.01' };
  const tamperedAmountLog = seedLog(
    order3b,
    'epay',
    'failed',
    { ...tamperedAmountParams, sign: epaySign(tamperedAmountParams, key), sign_type: 'MD5' },
    'notify',
    '签名校验失败'
  );
  const r3b = await fetchJson(`/api/admin/payment-logs/${tamperedAmountLog}/retry`, { method: 'POST', token: adminToken });
  check('retry amount-mismatch rejected 422', r3b.status === 422, `status=${r3b.status} ${JSON.stringify(r3b.data).slice(0,160)}`);
  check('amount mismatch keeps order pending', q1('select status from "Order" where id=?', order3b).status === 'pending');
  const tamperLogRow = q1('select result,event,message from PaymentLog where orderId=? and event=? order by id desc limit 1', order3b, 'retry');
  check(
    'amount mismatch logs explanatory retry failure',
    tamperLogRow?.result === 'failed' && String(tamperLogRow?.message || '').includes('回调金额与订单金额不一致'),
    JSON.stringify(tamperLogRow)
  );

  // --- 4. coinbase callback -> not replayable 422 ---
  const order4 = seedOrder(userId, 30);
  const log4 = seedLog(order4, 'coinbase', 'failed', { type: 'charge:confirmed', data: { metadata: { order_id: order4 } } }, 'notify', 'HMAC 签名校验失败');
  const r4 = await fetchJson(`/api/admin/payment-logs/${log4}/retry`, { method: 'POST', token: adminToken });
  check('coinbase retry rejected 422', r4.status === 422, `status=${r4.status} ${JSON.stringify(r4.data).slice(0,160)}`);
  check('coinbase message points to manual', typeof r4.data?.error === 'string' && r4.data.error.includes('人工补单'), r4.data?.error);
  const o4 = q1('select status from "Order" where id=?', order4);
  check('order4 NOT settled', o4.status === 'pending', `status=${o4.status}`);

  // --- 5. ignored callback with valid signature can also be replayed ---
  const order5 = seedOrder(userId, 20);
  const p5 = { pid, out_trade_no: String(order5), trade_no: 'EPAY5', trade_status: 'TRADE_SUCCESS', money: '20.00' };
  const log5 = seedLog(order5, 'epay', 'ignored', { ...p5, sign: epaySign(p5, key), sign_type: 'MD5' }, 'notify', 'trade_status=...');
  const r5 = await fetchJson(`/api/admin/payment-logs/${log5}/retry`, { method: 'POST', token: adminToken });
  check('ignored->retry settles', r5.status === 200 && r5.data?.state === 'settled' && r5.data?.credited === 20, `status=${r5.status} ${JSON.stringify(r5.data).slice(0,120)}`);

  // --- 5b. MGate retry also enforces merchant/amount/currency binding ---
  if (mgateConfig && mgateParsed) {
    const order6 = seedOrder(userId, 40);
    const mgateOrderParams = {
      appid: mgateParsed.app_id,
      order_id: String(order6),
      amount: '40.00',
      currency: mgateParsed.source_currency || 'CNY',
      trade_no: 'MGATE6',
      status: 'PAID',
    };
    const mgateWrongMerchant = { ...mgateOrderParams, appid: 'zz-wrong-app' };
    const log6 = seedLog(
      order6,
      'mgate',
      'failed',
      { ...mgateWrongMerchant, signature: mgateSign(mgateWrongMerchant, mgateParsed.app_secret) },
      'notify',
      '签名校验失败'
    );
    const r6 = await fetchJson(`/api/admin/payment-logs/${log6}/retry`, { method: 'POST', token: adminToken });
    check('retry mgate merchant-mismatch rejected 422', r6.status === 422, `status=${r6.status} ${JSON.stringify(r6.data).slice(0,160)}`);
    check('mgate merchant mismatch keeps order pending', q1('select status from "Order" where id=?', order6).status === 'pending');

    const mgateWrongCurrency = { ...mgateOrderParams, currency: 'USD' };
    const log6b = seedLog(
      order6,
      'mgate',
      'failed',
      { ...mgateWrongCurrency, signature: mgateSign(mgateWrongCurrency, mgateParsed.app_secret) },
      'notify',
      '签名校验失败'
    );
    const r6b = await fetchJson(`/api/admin/payment-logs/${log6b}/retry`, { method: 'POST', token: adminToken });
    check('retry mgate currency-mismatch rejected 422', r6b.status === 422, `status=${r6b.status} ${JSON.stringify(r6b.data).slice(0,160)}`);
    check('mgate currency mismatch keeps order pending', q1('select status from "Order" where id=?', order6).status === 'pending');

    const log6c = seedLog(
      order6,
      'mgate',
      'failed',
      { ...mgateOrderParams, signature: mgateSign(mgateOrderParams, mgateParsed.app_secret) },
      'notify',
      '签名校验失败'
    );
    const r6c = await fetchJson(`/api/admin/payment-logs/${log6c}/retry`, { method: 'POST', token: adminToken });
    check('mgate bound retry settles', r6c.status === 200 && r6c.data?.state === 'settled' && r6c.data?.credited === 40, `status=${r6c.status} ${JSON.stringify(r6c.data).slice(0,120)}`);
  }

  // --- 6. auth + not-found + bad id ---
  const noAuth = await fetchJson(`/api/admin/payment-logs/${log1}/retry`, { method: 'POST' });
  // Permission contract: anonymous requests are 401; an authenticated user
  // without the admin capability is the 403 case covered by the role matrix.
  check('unauthenticated retry 401', noAuth.status === 401, `status=${noAuth.status}`);
  const missing = await fetchJson(`/api/admin/payment-logs/99999999/retry`, { method: 'POST', token: adminToken });
  check('missing log retry 404', missing.status === 404, `status=${missing.status}`);
  const badId = await fetchJson(`/api/admin/payment-logs/abc/retry`, { method: 'POST', token: adminToken });
  check('non-integer id retry 400', badId.status === 400, `status=${badId.status}`);
}

cleanup();
main()
  .catch((e) => { console.error('E2E crashed:', e); failures += 1; })
  .finally(() => { try { cleanup(); } catch (e) { console.error('cleanup err', e); } db.close(); console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURES`); process.exit(failures ? 1 : 0); });
