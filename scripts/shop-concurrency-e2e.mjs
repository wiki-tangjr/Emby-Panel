/**
 * Shop / wallet concurrency E2E.
 *
 * HTTP-only against the local panel: no browser and no upstream traffic. It
 * seeds disposable users, races real purchase / switch / traffic-pack requests
 * and verifies wallet and ledger invariants, then removes every fixture.
 *
 * Run with: nice -n 15 node scripts/shop-concurrency-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import {
  acquireUpstreamBlock,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const DB_PATH = process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db');
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-key-change-me';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
const PREFIX = `zz-scc-${RUN.toLowerCase()}`;

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function withLockRetry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      if (error?.code !== 'ERR_SQLITE_ERROR' || error?.errcode !== 5 || attempt > 8) throw error;
      console.log(`retry(${attempt}) ${label}: ${error.errstr}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * attempt);
    }
  }
}

const run = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args));
const all = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).all(...args));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function seedUser(username, balance, extra = {}) {
  const now = Date.now();
  const planId = extra.planId ?? null;
  const expireDate = extra.expireDate ?? null;
  const trafficLimit = extra.trafficLimit ?? 100;
  run(
    `insert into User
       (username, email, password, role, balance, commissionBalance, planId, expireDate,
        trafficLimit, trafficUsed, createdAt, updatedAt)
     values (?, ?, '$2a$08$concurrency-fixture', 'user', ?, 0, ?, ?, ?, ?, ?, ?)`,
    username, `${username}@t.local`, balance, planId, expireDate, trafficLimit,
    extra.trafficUsed ?? 0, now, now,
  );
  return Number(q1('select id from User where username = ?', username).id);
}

function seedPlan(name, price, duration = 30) {
  const now = Date.now();
  run(
    `insert into Plan
       (name, price, duration, traffic, features, summary, isPopular, sortOrder,
        isActive, createdAt, updatedAt, cycle, memberQuota, activeVideoDeliveryLimit,
        cnOptimized, isFamily)
     values (?, ?, ?, 100, '[]', '', 0, 0, 1, ?, ?, 'month', 0, 0, 0, 0)`,
    name, price, duration, now, now,
  );
  return Number(q1('select id from Plan where name = ?', name).id);
}

function tokenFor(id, username) {
  return jwt.sign({ id, username, role: 'user' }, JWT_SECRET, { expiresIn: '1h' });
}

async function call(pathname, { token, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.cookie = `token=${token}`;

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await fetch(BASE + pathname, {
      method: 'POST',
      headers,
      body: JSON.stringify(body ?? {}),
    });
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    if (/^\s*</.test(text) && attempt < 4) {
      await sleep(700 * attempt);
      continue;
    }
    return { status: response.status, data, text };
  }
  throw new Error(`request did not complete: ${pathname}`);
}

function cleanup() {
  const userRows = all('select id from User where username like ?', `${PREFIX}%`);
  for (const row of userRows) {
    run('delete from "Order" where userId = ?', row.id);
    run('delete from CommissionLog where inviterId = ? or inviteeId = ?', row.id, row.id);
    run('delete from Session where userId = ?', row.id);
    run('delete from User where id = ?', row.id);
  }
  run('delete from Plan where name like ?', `ZZSCC-${RUN}-%`);
}

async function main() {
  const logStart = logMark('shop-concurrency');
  const releaseUpstream = await acquireUpstreamBlock();
  try {
    const planA = seedPlan(`ZZSCC-${RUN}-A`, 10);
    const planB = seedPlan(`ZZSCC-${RUN}-B`, 20);

    /* Concurrent purchases: 25.00 wallet, 12 x 10.00 => exactly 2 succeed. */
    const purchaseUser = seedUser(`${PREFIX}-purchase`, 25);
    const purchaseToken = tokenFor(purchaseUser, `${PREFIX}-purchase`);
    const purchaseResults = await Promise.all(
      Array.from({ length: 12 }, () => call('/api/shop/purchase', {
        token: purchaseToken,
        body: { planId: planA, months: 1, commit: true },
      })),
    );
    const purchaseSuccess = purchaseResults.filter(
      (item) => item.status === 200 && item.data?.ok === true && item.data?.preview === false,
    );
    const purchaseBalance = Number(q1('select balance from User where id = ?', purchaseUser).balance);
    const purchaseOrders = all(
      `select amount from "Order" where userId = ? and type = 'plan_purchase'`,
      purchaseUser,
    );
    check('purchase race: exactly two charges succeed', purchaseSuccess.length === 2,
      `successes=${purchaseSuccess.length} statuses=${purchaseResults.map((r) => r.status).join(',')}`);
    check('purchase race: wallet is exact and non-negative', Math.abs(purchaseBalance - 5) < 0.0001,
      `balance=${purchaseBalance}`);
    check('purchase race: ledger has exactly two charges', purchaseOrders.length === 2,
      `rows=${purchaseOrders.length}`);
    check('purchase race: charge total is exactly 20.00',
      Math.abs(purchaseOrders.reduce((sum, row) => sum + Number(row.amount), 0) - 20) < 0.0001,
      `charges=${JSON.stringify(purchaseOrders)}`);

    /* Concurrent switches: plan 10.00 with 15 days left credits 5.00, so a
       15.50 wallet covers exactly one 20.00-plan switch and leaves 0.50. */
    const switchExpiry = new Date(Date.now() + 15 * 86_400_000).toISOString();
    const switchUser = seedUser(`${PREFIX}-switch`, 15.5, {
      planId: planA,
      expireDate: switchExpiry,
      trafficLimit: 100,
    });
    const switchToken = tokenFor(switchUser, `${PREFIX}-switch`);
    const switchResults = await Promise.all(
      Array.from({ length: 12 }, () => call('/api/shop/switch', {
        token: switchToken,
        body: { planId: planB, months: 1, commit: true },
      })),
    );
    const switchSuccess = switchResults.filter(
      (item) => item.status === 200 && item.data?.ok === true && item.data?.preview === false,
    );
    const switchUserRow = q1('select balance, planId from User where id = ?', switchUser);
    const switchOrders = all(
      `select amount, details from "Order" where userId = ? and type = 'plan_switch'`,
      switchUser,
    );
    check('switch race: exactly one switch succeeds', switchSuccess.length === 1,
      `successes=${switchSuccess.length} statuses=${switchResults.map((r) => r.status).join(',')}`);
    check('switch race: target plan and debit are exact',
      Number(switchUserRow.planId) === planB && Math.abs(Number(switchUserRow.balance) - 0.5) < 0.0001,
      JSON.stringify(switchUserRow));
    check('switch race: only one switch ledger row exists', switchOrders.length === 1,
      `rows=${switchOrders.length}`);

    /* Concurrent traffic packs: one 5.00 pack must not overdraw a 5.00 wallet twice. */
    const packUser = seedUser(`${PREFIX}-pack`, 5);
    const packToken = tokenFor(packUser, `${PREFIX}-pack`);
    const packResults = await Promise.all(
      Array.from({ length: 8 }, () => call('/api/shop/recharge', {
        token: packToken,
        body: { method: 'balance', traffic_gb: 500, commit: true },
      })),
    );
    const packSuccess = packResults.filter((item) => item.status === 200 && item.data?.ok === true);
    const packBalance = Number(q1('select balance from User where id = ?', packUser).balance);
    const packOrders = all(
      `select amount from "Order" where userId = ? and type = 'traffic'`,
      packUser,
    );
    check('traffic pack race: exactly one charge succeeds', packSuccess.length === 1,
      `successes=${packSuccess.length} statuses=${packResults.map((r) => r.status).join(',')}`);
    check('traffic pack race: wallet never goes negative', Math.abs(packBalance) < 0.0001,
      `balance=${packBalance}`);
    check('traffic pack race: one ledger row worth 5.00', packOrders.length === 1
      && Math.abs(Number(packOrders[0]?.amount) - 5) < 0.0001,
    JSON.stringify(packOrders));

    checkUpstreamIsolation({ logStart, check, requireTrace: false });
  } finally {
    await releaseUpstream();
  }
}

main()
  .catch((error) => {
    console.error('E2E crashed:', error);
    failures += 1;
  })
  .finally(() => {
    try {
      cleanup();
    } catch (error) {
      console.error('cleanup failed:', error);
      failures += 1;
    } finally {
      db.close();
      console.log(failures === 0 ? `\nALL GREEN (${checks} checks)` : `\n${failures}/${checks} FAILURES`);
      process.exit(failures === 0 ? 0 : 1);
    }
  });
