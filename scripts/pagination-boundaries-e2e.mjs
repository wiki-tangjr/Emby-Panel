#!/usr/bin/env node
/**
 * Browser-free pagination hardening regression.
 *
 * Seeds a disposable local admin and member, signs short-lived JWTs in memory,
 * and drives the list endpoints that accept untrusted page/pageSize values.
 * The assertion is intentionally behavioural: omitted fields keep each route's
 * documented default, malformed values never become Prisma `NaN`/negative
 * `take` inputs, and every authenticated request stays out of the 500 bucket.
 *
 * No browser and no upstream traffic. Run against the existing 5001 server:
 *   nice -n 15 node scripts/pagination-boundaries-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-key-change-me';

const ADMIN = 'zz-pagination-admin';
const USER = 'zz-pagination-user';
const EMAIL = 'zz-pagination@t.local';

let checks = 0;
let failures = 0;
let adminId = 0;
let userId = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function run(sql, ...args) {
  return db.prepare(sql).run(...args);
}

function cleanup() {
  const ids = [ADMIN, USER].map((name) => {
    const row = db.prepare('select id from User where username = ?').get(name);
    return row?.id;
  }).filter((id) => id != null);

  for (const id of ids) {
    run('delete from Session where userId = ?', id);
    run('delete from "Order" where userId = ?', id);
    run('delete from CommissionLog where inviterId = ? or inviteeId = ?', id, id);
    run('delete from WithdrawRequest where userId = ?', id);
    run('delete from NotifyLog where userId = ?', id);
    run('delete from SecurityEvent where userId = ? or actorId = ?', id, id);
    run('delete from User where id = ?', id);
  }
  run('delete from "Order" where userId not in (select id from User)');
}

function seed() {
  cleanup();
  const now = Date.now();
  const hash = bcrypt.hashSync('PaginationTest2026!', 8);
  run(
    `insert into User (username, email, password, role, adminRole, balance, commissionBalance,
       autoRenew, trafficUsed, trafficLimit, createdAt, updatedAt)
     values (?, ?, ?, 'admin', 'super', 0, 0, 0, 0, 0, ?, ?)`,
    ADMIN, EMAIL, hash, now, now,
  );
  adminId = Number(db.prepare('select id from User where username = ?').get(ADMIN).id);

  run(
    `insert into User (username, email, password, role, balance, commissionBalance,
       autoRenew, trafficUsed, trafficLimit, createdAt, updatedAt)
       values (?, ?, ?, 'agent', 0, 0, 0, 0, 0, ?, ?)`,
    USER, 'zz-pagination-user@t.local', hash, now, now,
  );
  userId = Number(db.prepare('select id from User where username = ?').get(USER).id);

  // Keep enough deterministic rows to prove `/api/shop/all-orders` honors
  // the requested page offset while preserving its legacy array response.
  for (let index = 0; index < 51; index += 1) {
    run(
      `insert into "Order" (userId, amount, type, status, createdAt)
       values (?, ?, 'recharge', 'paid', ?)`,
      userId, index + 1, now + index,
    );
  }
}

function tokenFor(id, role) {
  return jwt.sign({ id, username: role === 'admin' ? ADMIN : USER, role }, JWT_SECRET, { expiresIn: '30m' });
}

const adminToken = () => tokenFor(adminId, 'admin');
const userToken = () => tokenFor(userId, 'user');

async function request(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

const GET_CASES = [
  { name: 'recharge', path: '/api/recharge', token: userToken, defaultSize: 10, dataPath: 'pagination' },
  { name: 'agent users', path: '/api/agent/users', token: userToken, defaultSize: 10, sizeQuery: 'limit', noSizeField: true },
  { name: 'admin commissions', path: '/api/admin/commissions', token: adminToken, defaultSize: 20, minSize: 5 },
  { name: 'admin withdrawals', path: '/api/admin/withdrawals', token: adminToken, defaultSize: 20, minSize: 5 },
  { name: 'admin security events', path: '/api/admin/security-events', token: adminToken, defaultSize: 20, dataPath: 'data', pageSizeKey: 'page_size' },
  { name: 'admin referrals', path: '/api/admin/referrals', token: adminToken, defaultSize: 10, minSize: 5 },
  { name: 'user commissions', path: '/api/user/commissions', token: userToken, defaultSize: 20, minSize: 5 },
  { name: 'admin redeem codes', path: '/api/admin/redeem-codes', token: adminToken, defaultSize: 10 },
  { name: 'admin orders', path: '/api/admin/orders', token: adminToken, defaultSize: 10 },
  { name: 'admin coupons', path: '/api/admin/coupons', token: adminToken, defaultSize: 20, dataPath: 'data', pageSizeKey: 'page_size' },
  { name: 'admin coupon usages', path: '/api/admin/coupons/usages', token: adminToken, defaultSize: 15, dataPath: 'data', sizeQuery: 'page_size', pageSizeKey: 'page_size' },
  { name: 'admin redeem records', path: '/api/admin/redeem-records', token: adminToken, defaultSize: 15, dataPath: 'data', pageSizeKey: 'page_size' },
  { name: 'admin notify logs', path: '/api/admin/notify/logs', token: adminToken, defaultSize: 20 },
  { name: 'all orders', path: '/api/shop/all-orders', token: userToken, defaultSize: 50, arrayResponse: true },
];

function at(payload, dataPath, key) {
  if (!dataPath) return payload?.[key];
  if (dataPath === 'data') return payload?.data?.[key];
  return payload?.[dataPath]?.[key];
}

async function assertGetCase(spec) {
  const query = spec.sizeQuery || 'pageSize';
  const sizeKey = spec.pageSizeKey || 'pageSize';

  const omitted = await request(`${spec.path}?page=1`, { token: spec.token() });
  if (spec.arrayResponse) {
    check(`${spec.name}: omitted page size keeps response contract`,
      omitted.status === 200 && Array.isArray(omitted.data) && omitted.data.length <= spec.defaultSize,
      `status=${omitted.status} rows=${Array.isArray(omitted.data) ? omitted.data.length : 'not-array'}`);
  } else if (spec.noSizeField) {
    check(`${spec.name}: omitted page size keeps response contract`,
      omitted.status === 200 && omitted.data?.page === 1
        && Array.isArray(omitted.data?.users) && omitted.data.users.length <= spec.defaultSize,
      `status=${omitted.status} page=${omitted.data?.page} rows=${omitted.data?.users?.length}`);
  } else {
    const omittedSize = at(omitted.data, spec.dataPath, sizeKey);
    check(`${spec.name}: omitted page size keeps default`,
      omitted.status === 200 && omittedSize === spec.defaultSize,
      `status=${omitted.status} pageSize=${omittedSize}`);
  }

  const badValues = ['NaN', 'Infinity', '-5', '0', '1.9', '999999999999999999999', 'not-a-number', ''];
  for (const value of badValues) {
    const res = await request(`${spec.path}?page=${encodeURIComponent(value)}&${query}=${encodeURIComponent(value)}`, { token: spec.token() });
    if (spec.arrayResponse) {
      check(`${spec.name}: malformed ${value || '<empty>'} stays non-500`,
        res.status === 200 && Array.isArray(res.data) && res.data.length <= spec.defaultSize,
        `status=${res.status} rows=${Array.isArray(res.data) ? res.data.length : 'not-array'}`);
    } else if (spec.noSizeField) {
      check(`${spec.name}: malformed ${value || '<empty>'} stays non-500`,
        res.status === 200 && Number.isInteger(res.data?.page) && res.data.page >= 1
          && Array.isArray(res.data?.users) && res.data.users.length <= 100,
        `status=${res.status} page=${res.data?.page} rows=${res.data?.users?.length}`);
    } else {
      const page = at(res.data, spec.dataPath, 'page');
      const pageSize = at(res.data, spec.dataPath, sizeKey);
      check(`${spec.name}: malformed ${value || '<empty>'} stays non-500`,
        res.status === 200 && Number.isInteger(page) && page >= 1
          && Number.isInteger(pageSize) && pageSize >= (spec.minSize || 1) && pageSize <= 100,
        `status=${res.status} page=${page} pageSize=${pageSize}`);
    }
  }
}

async function assertPostCase(name, path, token, { maxPageSize = 50 } = {}) {
  const omitted = await request(path, { method: 'POST', token: token(), body: { page: 1 } });
  check(`${name}: omitted page_size keeps default`, omitted.status === 200 && at(omitted.data, 'data', 'page_size') === 20,
    `status=${omitted.status} page_size=${at(omitted.data, 'data', 'page_size')}`);

  for (const value of [NaN, Infinity, -5, 0, 1.9, 999999999999999999999, 'not-a-number', null]) {
    const payload = { page: 1, page_size: value };
    const res = await request(path, { method: 'POST', token: token(), body: payload });
    const pageSize = at(res.data, 'data', 'page_size');
    check(`${name}: body page_size ${String(value)} stays non-500`,
      res.status === 200 && Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= maxPageSize,
      `status=${res.status} page_size=${pageSize}`);
  }
}

async function main() {
  assertUpstreamBlocked();
  seed();

  check('unauthenticated protected list returns 401/403',
    (await request('/api/recharge?page=NaN&pageSize=-1')).status === 401,
    'GET /api/recharge without a session');

  for (const spec of GET_CASES) await assertGetCase(spec);

  const firstOrders = await request('/api/shop/all-orders?page=1&pageSize=50', { token: userToken() });
  const secondOrders = await request('/api/shop/all-orders?page=2&pageSize=50', { token: userToken() });
  check('all orders: page offset advances the result set',
    firstOrders.status === 200 && secondOrders.status === 200
      && Array.isArray(firstOrders.data) && Array.isArray(secondOrders.data)
      && firstOrders.data.length === 50 && secondOrders.data.length === 1
      && firstOrders.data[0]?.id !== secondOrders.data[0]?.id,
    `page1=${firstOrders.data?.length} page2=${secondOrders.data?.length}`);

  await assertPostCase('media requests mine', '/api/media-requests/mine/list', userToken);
  await assertPostCase('media requests topics', '/api/media-requests/topics/list', userToken);
  await assertPostCase('admin media request title blocks', '/api/admin/media-requests/title-blocks/list', adminToken, { maxPageSize: 100 });
  await assertPostCase('admin media request user restrictions', '/api/admin/media-requests/user-restrictions/list', adminToken, { maxPageSize: 100 });

  const search = await request('/api/media-requests/search', {
    method: 'POST',
    token: userToken(),
    body: { keyword: 'zz-no-results', request_type: 'missing', page: 1, page_size: -1 },
  });
  check('media request search: negative page_size stays non-500',
    search.status === 200 && search.data?.ok === true,
    `status=${search.status}`);
}

const releaseUpstreamBlock = acquireUpstreamBlock('pagination-boundaries-e2e');
const logStart = logMark();

main()
  .then(() => {
    // Every route in this suite is local-only and returns before upstream I/O.
    // Zero leakage is still a hard assertion; a blocked-call trace is optional.
    checkUpstreamIsolation({ logStart, check, requireTrace: false });
  })
  .catch((error) => {
    console.error('pagination boundaries e2e crashed:', error);
    failures += 1;
  })
  .finally(() => {
    cleanup();
    db.close();
    releaseUpstreamBlock();
    console.log(`\n${failures === 0 ? 'ALL GREEN' : `${failures} FAILURES`} (${checks - failures}/${checks})`);
    process.exit(failures === 0 ? 0 : 1);
  });
