/**
 * Admin order cancellation integrity check.
 *
 * This is a local HTTP regression harness (no browser and no upstream calls).
 * It proves that the generic admin status endpoint only reverses wallet credit
 * for recharge orders.  Consumption orders already deducted the wallet while
 * granting an entitlement or issuing a code; they must be handed to a
 * dedicated compensation flow instead of being charged a second time.
 *
 * Run with the existing local admin fixture:
 *   PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *     node scripts/order-cancel-integrity-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const DB_PATH = process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db';
const PREFIX = `zz-oc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let userId = null;
const orderIds = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) {
  return db.prepare(sql).run(...args);
}

function one(sql, ...args) {
  return db.prepare(sql).get(...args);
}

function parseBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function loginAdmin() {
  const token = process.env.PANEL_TOKEN;
  if (token) return token;

  const username = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
  const password = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok) throw new Error(`admin login failed: ${response.status}`);
  const cookie = (response.headers.getSetCookie?.() || [])
    .map((entry) => entry.split(';')[0])
    .find((entry) => entry.startsWith('token='));
  if (!cookie) throw new Error('admin login did not return a token cookie');
  return cookie.slice('token='.length);
}

async function putOrder(id, token, status, note) {
  const response = await fetch(`${BASE}/api/admin/orders/${id}`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      cookie: `token=${token}`,
    },
    body: JSON.stringify({ status, note }),
  });
  const text = await response.text();
  return { status: response.status, body: parseBody(text) };
}

function seedUser() {
  const now = Date.now();
  run(
    `insert into User
       (username,email,password,role,balance,commissionBalance,createdAt,updatedAt)
     values (?,?,?,'user',?,0,?,?)`,
    PREFIX,
    `${PREFIX}@t.local`,
    '$2a$08$order-cancel-integrity-fixture',
    100,
    now,
    now,
  );
  userId = Number(one('select id from User where username = ?', PREFIX).id);
}

function seedOrder(type, amount, status = 'success', details = {}) {
  run(
    `insert into "Order" (userId,amount,type,status,createdAt,details)
     values (?,?,?,?,?,?)`,
    userId,
    amount,
    type,
    status,
    Date.now(),
    JSON.stringify(details),
  );
  const id = Number(one('select last_insert_rowid() as id').id);
  orderIds.push(id);
  return id;
}

function balance() {
  return Number(one('select balance from User where id = ?', userId)?.balance ?? NaN);
}

async function main() {
  const token = await loginAdmin();
  seedUser();

  const consumptionOrders = [
    ['plan_purchase', 20, { action: 'new', planId: 7, balanceBefore: 120, balanceAfter: 100 }],
    ['plan_switch', 12, { action: 'switch', fromPlanId: 7, toPlanId: 8, due: 12 }],
    ['team_settlement', 18, { action: 'new', orderType: 'global', payableAmount: 18 }],
    ['traffic', 5, { method: 'balance', trafficGB: 500, balanceBefore: 100, balanceAfter: 95 }],
    ['activation', 10, { type: 'balance', value: 10 }],
    ['redeem_generate', -5, { type: 'balance', value: 5 }],
  ];

  for (const [type, amount, details] of consumptionOrders) {
    const id = seedOrder(type, amount, 'success', details);
    const before = balance();
    const result = await putOrder(id, token, 'cancelled', `integrity ${type}`);
    const after = balance();
    const row = one('select status from "Order" where id = ?', id);

    check(`${type} generic rollback rejected`, result.status === 409
      && result.body?.code === 'ORDER_COMPENSATION_REQUIRED',
    `status=${result.status} body=${JSON.stringify(result.body)}`);
    check(`${type} wallet and order unchanged`, after === before && row?.status === 'success',
      `balance=${before}->${after} order=${row?.status}`);
  }

  // A recharge is the one supported wallet-credit rollback.  baseAmount is the
  // credited principal, so a fee-inclusive amount must debit only that amount.
  const recharge = seedOrder('recharge', 12, 'success', { baseAmount: 10, currency: 'USD' });
  const rechargeBefore = balance();
  const rechargeResult = await putOrder(recharge, token, 'cancelled', 'integrity recharge');
  const rechargeAfter = balance();
  const rechargeRow = one('select status from "Order" where id = ?', recharge);
  check('recharge rollback remains supported', rechargeResult.status === 200,
    `status=${rechargeResult.status} body=${JSON.stringify(rechargeResult.body)}`);
  check('recharge rollback debits credited principal once', rechargeAfter === rechargeBefore - 10
    && rechargeRow?.status === 'cancelled',
  `balance=${rechargeBefore}->${rechargeAfter} order=${rechargeRow?.status}`);

  // If the credited wallet has already been spent, the reversal must not
  // silently claw back a partial amount or change the order state.
  run('update User set balance = ? where id = ?', 4, userId);
  const spentRecharge = seedOrder('recharge', 12, 'success', { baseAmount: 10, currency: 'USD' });
  const spentBefore = balance();
  const spentResult = await putOrder(spentRecharge, token, 'cancelled', 'integrity insufficient wallet');
  const spentAfter = balance();
  const spentRow = one('select status from "Order" where id = ?', spentRecharge);
  const spentLog = one(
    `select result, message from PaymentLog where orderId = ? and event = 'manual_status' order by id desc limit 1`,
    spentRecharge,
  );
  check('insufficient recharge rollback rejected atomically', spentResult.status === 409
    && spentResult.body?.code === 'WALLET_CLAWBACK_INSUFFICIENT',
  `status=${spentResult.status} body=${JSON.stringify(spentResult.body)}`);
  check('insufficient recharge keeps wallet/order unchanged', spentAfter === spentBefore
    && spentRow?.status === 'success'
    && spentLog?.result === 'failed',
  `balance=${spentBefore}->${spentAfter} order=${spentRow?.status} log=${JSON.stringify(spentLog)}`);

  // Unpaid consumption orders may still be marked failed/cancelled: no wallet
  // credit was ever settled, so this is a status correction rather than a refund.
  const pendingPlan = seedOrder('plan_purchase', 30, 'pending', { action: 'new' });
  const pendingBefore = balance();
  const pendingResult = await putOrder(pendingPlan, token, 'failed', 'integrity unpaid plan');
  const pendingAfter = balance();
  const pendingRow = one('select status from "Order" where id = ?', pendingPlan);
  check('unpaid consumption status correction remains allowed', pendingResult.status === 200
    && pendingRow?.status === 'failed' && pendingAfter === pendingBefore,
  `status=${pendingResult.status} balance=${pendingBefore}->${pendingAfter} order=${pendingRow?.status}`);

  const blockedLogs = one(
    `select count(*) as count from PaymentLog
     where orderId in (${orderIds.slice(0, consumptionOrders.length).map(() => '?').join(',')})
       and event = 'manual_status' and result = 'failed'`,
    ...orderIds.slice(0, consumptionOrders.length),
  );
  check('blocked rollback leaves an auditable failed manual event', Number(blockedLogs?.count) === consumptionOrders.length,
    `count=${blockedLogs?.count}`);
}

function cleanup() {
  if (userId == null) return;
  run('delete from PaymentLog where orderId in (select id from "Order" where userId = ?)', userId);
  run('delete from CommissionLog where inviterId = ? or inviteeId = ?', userId, userId);
  run('delete from "Order" where userId = ?', userId);
  run('delete from User where id = ?', userId);
}

try {
  await main();
} catch (error) {
  failures += 1;
  console.error(`order-cancel-integrity-e2e failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  try {
    cleanup();
  } finally {
    db.close();
  }
}

console.log(`${checks - failures}/${checks} passed`);
if (failures) process.exitCode = 1;
