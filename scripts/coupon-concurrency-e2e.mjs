/**
 * Coupon quota / wallet concurrency E2E.
 *
 * HTTP-only against the local panel: no browser and no upstream traffic. One
 * coupon with two remaining uses is raced by eight disposable wallets; exactly
 * two purchases may commit, and every rolled-back loser must keep its balance.
 *
 * Run with: nice -n 15 node scripts/coupon-concurrency-e2e.mjs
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
// Coupon lookup normalises input to uppercase, so the fixture must match it.
const PREFIX = `ZZ-CCE-${RUN}`;
const COUPON_CODE = `${PREFIX}-50`;
const PLAN_NAME = `ZZCCE-${RUN}-PLAN`;
const USERS = 8;
const TOTAL_USES = 2;
const PLAN_PRICE = 10;
const DISCOUNT_PERCENT = 50;
const PAYABLE = 5;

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

function seedPlan() {
  const now = Date.now();
  run(
    `insert into Plan
       (name, price, duration, traffic, features, summary, isPopular, sortOrder,
        isActive, createdAt, updatedAt, cycle, memberQuota, activeVideoDeliveryLimit,
        cnOptimized, isFamily)
     values (?, ?, 30, 100, '[]', '', 0, 0, 1, ?, ?, 'month', 0, 0, 0, 0)`,
    PLAN_NAME, PLAN_PRICE, now, now,
  );
  return Number(q1('select id from Plan where name = ?', PLAN_NAME).id);
}

function seedUser(username) {
  const now = Date.now();
  run(
    `insert into User
       (username, email, password, role, balance, commissionBalance, trafficLimit, trafficUsed,
        createdAt, updatedAt)
     values (?, ?, '$2a$08$concurrency-fixture', 'user', ?, 0, 100, 0, ?, ?)`,
    username, `${username}@t.local`, PAYABLE, now, now,
  );
  return Number(q1('select id from User where username = ?', username).id);
}

function seedCoupon() {
  const now = Date.now();
  run(
    `insert into Coupon
       (code, discountPercent, totalCount, usedCount, isActive, applicablePlanIds, createdAt, updatedAt)
     values (?, ?, ?, 0, 1, '[]', ?, ?)`,
    COUPON_CODE, DISCOUNT_PERCENT, TOTAL_USES, now, now,
  );
  return Number(q1('select id from Coupon where code = ?', COUPON_CODE).id);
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

function cleanup(userIds, planId, couponId) {
  if (userIds.length) {
    const marks = userIds.map(() => '?').join(',');
    run(`delete from "Order" where userId in (${marks})`, ...userIds);
    run(`delete from CommissionLog where inviterId in (${marks}) or inviteeId in (${marks})`, ...userIds, ...userIds);
    run(`delete from Session where userId in (${marks})`, ...userIds);
    run(`delete from User where id in (${marks})`, ...userIds);
  }
  if (couponId) {
    run('delete from CouponUsage where couponId = ?', couponId);
    run('delete from Coupon where id = ?', couponId);
  }
  if (planId) run('delete from Plan where id = ?', planId);
}

async function main() {
  const logStart = logMark('coupon-concurrency');
  const releaseUpstream = await acquireUpstreamBlock();
  let planId = null;
  let couponId = null;
  const userIds = [];
  try {
    planId = seedPlan();
    couponId = seedCoupon();
    const accounts = Array.from({ length: USERS }, (_, index) => {
      const username = `${PREFIX}-u${index}`;
      const id = seedUser(username);
      userIds.push(id);
      return { id, username, token: tokenFor(id, username) };
    });

    const results = await Promise.all(accounts.map((account) => call('/api/shop/purchase', {
      token: account.token,
      body: {
        planId,
        months: 1,
        coupon_code: COUPON_CODE,
        commit: true,
      },
    })));
    const successes = results.filter(
      (item) => item.status === 200 && item.data?.ok === true && item.data?.preview === false,
    );
    const statuses = results.map((item) => item.status);
    const marks = userIds.map(() => '?').join(',');
    const orders = all(
      `select amount, userId from "Order" where userId in (${marks}) and type = 'plan_purchase'`,
      ...userIds,
    );
    const usages = all(
      `select originalAmount, discountAmount, payableAmount, orderId
         from CouponUsage where couponId = ?`,
      couponId,
    );
    const wallet = q1(
      `select coalesce(sum(balance), 0) as total, count(*) as users from User where id in (${marks})`,
      ...userIds,
    );
    const coupon = q1('select usedCount, totalCount from Coupon where id = ?', couponId);

    check('coupon race: exactly the remaining two uses succeed',
      successes.length === TOTAL_USES,
      `successes=${successes.length} statuses=${statuses.join(',')} `
        + `messages=${results.map((item) => item.data?.msg ?? item.data?.error ?? item.text?.slice?.(0, 80)).join('|')}`);
    check('coupon race: rejected requests are business 400s',
      statuses.filter((status) => status !== 200).every((status) => status === 400),
      `statuses=${statuses.join(',')}`);
    check('coupon race: coupon counter stops at quota',
      Number(coupon.usedCount) === TOTAL_USES && Number(coupon.totalCount) === TOTAL_USES,
      JSON.stringify(coupon));
    check('coupon race: exactly two audit usages exist',
      usages.length === TOTAL_USES, `rows=${usages.length}`);
    check('coupon race: audit amounts match the charged settlement',
      usages.every((usage) => (
        Number(usage.originalAmount) === PLAN_PRICE
        && Number(usage.discountAmount) === PLAN_PRICE - PAYABLE
        && Number(usage.payableAmount) === PAYABLE
        && usage.orderId != null
      )), JSON.stringify(usages));
    check('coupon race: exactly two orders exist',
      orders.length === TOTAL_USES, `rows=${orders.length}`);
    check('coupon race: only two wallets were debited',
      Number(wallet.total) === (USERS - TOTAL_USES) * PAYABLE
      && Number(wallet.users) === USERS,
    JSON.stringify(wallet));

    checkUpstreamIsolation({ logStart, check, requireTrace: false });
  } finally {
    await releaseUpstream();
    cleanup(userIds, planId, couponId);
  }
}

main()
  .catch((error) => {
    console.error('E2E crashed:', error);
    failures += 1;
  })
  .finally(() => {
    try {
      db.close();
    } catch (error) {
      console.error('database close failed:', error);
      failures += 1;
    } finally {
      console.log(failures === 0 ? `\nALL GREEN (${checks} checks)` : `\n${failures}/${checks} FAILURES`);
      process.exit(failures === 0 ? 0 : 1);
    }
  });
