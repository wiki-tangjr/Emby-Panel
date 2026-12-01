/**
 * Team settlement / wallet concurrency E2E.
 *
 * HTTP-only against the local panel: no browser and no upstream traffic. It
 * seeds one disposable owner, races identical team settlements and verifies the
 * wallet, order ledger and generated plan all describe exactly one purchase.
 *
 * Run with: nice -n 15 node scripts/team-settlement-concurrency-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import {
  acquireUpstreamBlock,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db');
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-key-change-me';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
const PREFIX = `zz-tsc-${RUN.toLowerCase()}`;
const TRAFFIC_GB = 11_000 + Math.floor(Math.random() * 800_000);
const PRICE = Math.round(TRAFFIC_GB * 0.006 * 100) / 100;
const PLAN_NAME = `团队方案 Global ${TRAFFIC_GB.toLocaleString('en-US')} GB`;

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

function seedUser(username, balance) {
  const now = Date.now();
  run(
    `insert into User
       (username, email, password, role, balance, commissionBalance, trafficLimit, trafficUsed,
        createdAt, updatedAt)
     values (?, ?, '$2a$08$concurrency-fixture', 'user', ?, 0, 0, 0, ?, ?)`,
    username, `${username}@t.local`, balance, now, now,
  );
  return Number(q1('select id from User where username = ?', username).id);
}

function tokenFor(id, username) {
  return jwt.sign({ id, username, role: 'user' }, JWT_SECRET, { expiresIn: '1h' });
}

async function call(token, body) {
  const headers = { 'content-type': 'application/json', cookie: `token=${token}` };
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await fetch(BASE + '/api/team/settlement', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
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
  throw new Error('team settlement request did not complete');
}

function cleanup(userId) {
  if (userId) {
    run('delete from "Order" where userId = ?', userId);
    run('delete from CommissionLog where inviterId = ? or inviteeId = ?', userId, userId);
    run('delete from Session where userId = ?', userId);
    run('delete from User where id = ?', userId);
  }
  const plan = q1('select id from Plan where name = ? and cycle = ?', PLAN_NAME, 'team');
  if (plan) {
    const inUse = q1('select count(*) as n from User where planId = ?', plan.id).n;
    if (Number(inUse) === 0) run('delete from Plan where id = ?', plan.id);
  }
}

async function main() {
  const logStart = logMark('team-settlement-concurrency');
  const releaseUpstream = await acquireUpstreamBlock();
  let userId = null;
  try {
    const username = `${PREFIX}-owner`;
    userId = seedUser(username, PRICE);
    const token = tokenFor(userId, username);
    const body = {
      commit: true,
      order_type: 'global',
      team_traffic_gb: TRAFFIC_GB,
      months: 1,
      name: `${PREFIX} team`,
      active_video_delivery_limit: 0,
    };

    const results = await Promise.all(Array.from({ length: 8 }, () => call(token, body)));
    const successes = results.filter(
      (item) => item.status === 200 && item.data?.ok === true && item.data?.preview === false,
    );
    const user = q1(
      'select balance, planId, trafficLimit, expireDate from User where id = ?',
      userId,
    );
    const orders = all(
      `select amount, type, details from "Order" where userId = ? and type = 'team_settlement'`,
      userId,
    );
    const deliveryTasks = all(
      `select kind, status, payload from UpstreamDeliveryTask where userId = ? order by createdAt`,
      userId,
    );
    const plans = all('select id, price, traffic from Plan where name = ? and cycle = ?', PLAN_NAME, 'team');
    const plan = plans[0] ? q1('select id from Plan where name = ? and cycle = ?', PLAN_NAME, 'team') : null;

    check('team settlement race: exactly one charge succeeds', successes.length === 1,
      `successes=${successes.length} statuses=${results.map((r) => r.status).join(',')}`);
    check('team settlement race: wallet is exact and non-negative',
      Number(user.balance) === 0, `balance=${user.balance} price=${PRICE}`);
    check('team settlement race: subscription points at generated plan',
      plan !== null && Number(user.planId) === Number(plan.id),
      `planId=${user.planId} generated=${plan?.id}`);
    check('team settlement race: team traffic is committed',
      Number(user.trafficLimit) === TRAFFIC_GB, `traffic=${user.trafficLimit}`);
    check('team settlement race: exactly one team order',
      orders.length === 1, `rows=${orders.length}`);
    check('team settlement race: order amount matches one month',
      Math.abs(Number(orders[0]?.amount) - PRICE) < 0.0001,
      `amount=${orders[0]?.amount} expected=${PRICE}`);
    check('team settlement race: generated plan is unique',
      plans.length === 1, `rows=${plans.length}`);
    check('team settlement creates one pending team.settlement outbox task',
      deliveryTasks.length === 1 && deliveryTasks[0]?.kind === 'team.settlement'
      && deliveryTasks[0]?.status === 'pending', JSON.stringify(deliveryTasks));
    const deliveryPayload = deliveryTasks[0] ? JSON.parse(deliveryTasks[0].payload) : {};
    check('team settlement outbox snapshots stream limit and expiry',
      deliveryPayload.action === 'team_settlement'
      && Number(deliveryPayload.activeVideoDeliveryLimit) === 0
      && typeof deliveryPayload.expireDate === 'string', JSON.stringify(deliveryPayload));

    checkUpstreamIsolation({ logStart, check, requireTrace: false });
  } finally {
    await releaseUpstream();
    cleanup(userId);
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
