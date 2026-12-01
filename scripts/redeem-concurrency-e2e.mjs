/**
 * Redeem / wallet concurrency E2E.
 *
 * This is intentionally HTTP-only: no browser, no upstream request. It seeds a
 * pair of disposable users, then races real API requests to prove that:
 *
 * 1. one redeem code can only be claimed once, even when many requests submit
 *    it at the same time;
 * 2. a wallet can never be overdrawn by concurrent generated-code requests;
 * 3. the user ledger and generated-code rows stay consistent with the wallet.
 *
 * Run against the local dev server:
 *   nice -n 15 node scripts/redeem-concurrency-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { waitForDevServer } from './lib/dev-nav.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const DB_PATH = process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db');
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-key-change-me';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
const USER_PREFIX = `zz-rcc-${RUN.toLowerCase()}`;
const CODE_PREFIX = `ZZRCC${RUN}`;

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
       (username, email, password, role, balance, commissionBalance, createdAt, updatedAt)
     values (?, ?, '$2a$08$concurrency-fixture', 'user', ?, 0, ?, ?)`,
    username, `${username}@t.local`, balance, now, now,
  );
  return Number(q1('select id from User where username = ?', username).id);
}

function seedCode(code, { type = 'balance', value = 1, disabled = 0 } = {}) {
  run(
    `insert into RedeemCode (code, type, value, isUsed, isDisabled, createdAt)
     values (?, ?, ?, 0, ?, ?)`,
    code, type, value, disabled, Date.now(),
  );
  return Number(q1('select id from RedeemCode where code = ?', code).id);
}

function tokenFor(id, username) {
  return jwt.sign({ id, username, role: 'user' }, JWT_SECRET, { expiresIn: '1h' });
}

async function call(pathname, { method = 'POST', token, body } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    let response;
    try {
      response = await fetch(BASE + pathname, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      if (attempt === 4) throw error;
      await sleep(400 * attempt);
      continue;
    }

    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }

    // A cold Next dev route can briefly return an HTML compile-error page.
    if (/^\s*</.test(text) && attempt < 4) {
      await sleep(700 * attempt);
      continue;
    }
    return { status: response.status, data, text };
  }
  throw new Error(`request did not complete: ${method} ${pathname}`);
}

function cleanup() {
  const users = all(
    'select id, username from User where username = ? or username = ?',
    `${USER_PREFIX}-redeem`, `${USER_PREFIX}-generate`,
  );
  for (const user of users) {
    const codes = all(
      `select details from "Order" where userId = ? and type = 'redeem_generate'`,
      user.id,
    );
    for (const row of codes) {
      try {
        const details = JSON.parse(String(row.details || '{}'));
        if (details.code) run('delete from RedeemCode where code = ?', details.code);
      } catch {
        // A malformed fixture must not prevent the rest of cleanup.
      }
    }
    run('delete from RedeemCode where usedBy = ?', user.id);
    run('delete from RedeemCode where code like ?', `${CODE_PREFIX}%`);
    run('delete from Session where userId = ?', user.id);
    run('delete from "Order" where userId = ?', user.id);
    run('delete from User where id = ?', user.id);
  }
  run('delete from RedeemCode where code like ?', `${CODE_PREFIX}%`);
}

async function main() {
  cleanup();
  if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) {
    throw new Error('dev server is not ready on ' + BASE);
  }

  const releaseUpstream = acquireUpstreamBlock('redeem-concurrency-e2e');
  assertUpstreamBlocked();
  const logStart = logMark();

  try {
    /* ------------------------- one code, many callers ------------------------- */
    const redeemUser = seedUser(`${USER_PREFIX}-redeem`, 10);
    const redeemToken = tokenFor(redeemUser, `${USER_PREFIX}-redeem`);
    const sharedCode = `${CODE_PREFIX}-SHARED`;
    const sharedCodeId = seedCode(sharedCode, { value: 37.5 });

    const redeemResults = await Promise.all(
      Array.from({ length: 8 }, () => call('/api/redeem', {
        token: redeemToken,
        body: { code: sharedCode },
      })),
    );
    const redeemSuccesses = redeemResults.filter((item) => item.status === 200 && item.data?.success === true);
    const redeemRejections = redeemResults.filter((item) => item.status === 400);
    const redeemStatuses = redeemResults.map((item) => item.status).join(',');

    check('shared code: exactly one caller succeeds', redeemSuccesses.length === 1,
      `statuses=${redeemStatuses}`);
    check('shared code: all losers receive a business 400', redeemRejections.length === redeemResults.length - 1,
      `statuses=${redeemStatuses}`);
    check('shared code: no request returns 500',
      redeemResults.every((item) => item.status !== 500), `statuses=${redeemStatuses}`);
    check('shared code: loser message stays user-facing',
      redeemRejections.every((item) => String(item.data?.error || '').includes('兑换码无效或已被使用')),
      JSON.stringify(redeemRejections.map((item) => item.data)));

    const redeemBalance = Number(q1('select balance from User where id = ?', redeemUser).balance);
    const activationRows = all(
      `select id, details from "Order" where userId = ? and type = 'activation'`,
      redeemUser,
    );
    const claimed = q1('select isUsed, usedBy, usedAt, orderId from RedeemCode where id = ?', sharedCodeId);
    check('shared code: wallet credited exactly once', Math.abs(redeemBalance - 47.5) < 0.0001,
      `balance=${redeemBalance}`);
    check('shared code: exactly one activation ledger row', activationRows.length === 1,
      `rows=${activationRows.length}`);
    check('shared code: claim points at the activation ledger',
      Number(claimed.isUsed) === 1
      && Number(claimed.usedBy) === redeemUser
      && Number(claimed.orderId) === Number(activationRows[0]?.id),
      JSON.stringify(claimed));
    check('shared code: activation snapshot matches the code',
      JSON.stringify(JSON.parse(String(activationRows[0]?.details || '{}')).code) === JSON.stringify(sharedCode),
      String(activationRows[0]?.details || ''));

    /* ----------------------- concurrent wallet generation ---------------------- */
    const generateUser = seedUser(`${USER_PREFIX}-generate`, 25);
    const generateToken = tokenFor(generateUser, `${USER_PREFIX}-generate`);
    const amount = 10;
    const generateResults = await Promise.all(
      Array.from({ length: 12 }, () => call('/api/redeem/generate', {
        token: generateToken,
        body: { amount },
      })),
    );
    const generated = generateResults.filter((item) => item.status === 200 && item.data?.success === true);
    const generatedCodes = generated.map((item) => String(item.data?.code || '')).filter(Boolean);
    const generationStatuses = generateResults.map((item) => item.status).join(',');

    check('generate race: exactly two requests can spend 25.00', generated.length === 2,
      `successes=${generated.length} statuses=${generationStatuses}`);
    check('generate race: all rejected spends are business 400',
      generateResults.filter((item) => item.status === 400).length === 10,
      `statuses=${generationStatuses}`);
    check('generate race: no request returns 500',
      generateResults.every((item) => item.status !== 500), `statuses=${generationStatuses}`);
    check('generate race: rejection text stays unchanged',
      generateResults.filter((item) => item.status === 400)
        .every((item) => item.data?.error === '账户余额不足，无法生成卡密'),
      JSON.stringify(generateResults.filter((item) => item.status === 400).map((item) => item.data)));
    check('generate race: returned codes are distinct',
      generatedCodes.length === 2 && new Set(generatedCodes).size === 2,
      generatedCodes.join(','));

    const finalBalance = Number(q1('select balance from User where id = ?', generateUser).balance);
    const generatedOrders = all(
      `select id, amount, details from "Order" where userId = ? and type = 'redeem_generate'`,
      generateUser,
    );
    const generatedRows = generatedCodes.length
      ? all(
        `select code, value, isUsed from RedeemCode where code in (${generatedCodes.map(() => '?').join(',')})`,
        ...generatedCodes,
      )
      : [];
    const orderCodes = generatedOrders.map((row) => JSON.parse(String(row.details || '{}')).code).sort();
    const debited = generatedOrders.reduce((sum, row) => sum + Math.abs(Number(row.amount || 0)), 0);

    check('generate race: final wallet is non-negative and exact', Math.abs(finalBalance - 5) < 0.0001,
      `balance=${finalBalance}`);
    check('generate race: exactly two generated-code ledger rows', generatedOrders.length === 2,
      `rows=${generatedOrders.length}`);
    check('generate race: charge total equals generated face value', Math.abs(debited - 20) < 0.0001,
      `debited=${debited}`);
    check('generate race: every generated row exists and is unused',
      generatedRows.length === 2 && generatedRows.every((row) => Number(row.value) === amount && Number(row.isUsed) === 0),
      JSON.stringify(generatedRows));
    check('generate race: order snapshots match returned codes',
      orderCodes.length === generatedCodes.length
      && orderCodes.every((code) => generatedCodes.includes(code))
      && generatedCodes.every((code) => orderCodes.includes(code)),
      `orders=${orderCodes.join(',')} returned=${generatedCodes.join(',')}`);

    checkUpstreamIsolation({ logStart, check, requireTrace: false });
  } finally {
    releaseUpstream();
  }

  cleanup();
  const leftovers = q1(
    'select count(*) c from User where username = ? or username = ?',
    `${USER_PREFIX}-redeem`, `${USER_PREFIX}-generate`,
  ).c;
  check('cleanup removed all seeded users', Number(leftovers) === 0, `left=${leftovers}`);

  console.log(failures === 0 ? `\nALL GREEN (${checks} checks)` : `\n${failures}/${checks} FAILURES`);
}

main()
  .catch((error) => {
    console.error('E2E crashed:', error);
    failures += 1;
  })
  .finally(() => {
    try {
      cleanup();
    } finally {
      db.close();
      process.exit(failures === 0 ? 0 : 1);
    }
  });
