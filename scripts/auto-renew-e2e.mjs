/**
 * Auto-renew settlement E2E.
 *
 * HTTP-only against the local panel: no browser and no upstream traffic. The
 * sweep is global, so every scenario parks all pre-existing auto-renew users
 * for the duration of the run, then restores their exact column snapshots.
 * All newly created rows use a unique run prefix and are removed in `finally`.
 *
 * Run: nice -n 15 node scripts/auto-renew-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const DB_PATH = process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db');
const FIXTURE_PASS = 'Are2026!pass';
const FIXTURE_HASH = bcrypt.hashSync(FIXTURE_PASS, 8);
const RUN = `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
const PREFIX = `zz-are-${RUN}`;
const DAY_MS = 86_400_000;
const NOW = Date.now();

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let releaseUpstreamBlock = () => {};
let logStart = 0;
const userIds = [];
const planIds = [];
const parkedUsers = [];
const settingSnapshots = new Map();

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function retryable(error) {
  return error?.code === 'ERR_SQLITE_ERROR' && (error?.errcode === 5 || error?.errcode === 6);
}

function retry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      if (!retryable(error) || attempt >= 10) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * attempt);
    }
  }
}

const run = (sql, ...args) => retry(sql.slice(0, 40), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => retry(sql.slice(0, 40), () => db.prepare(sql).get(...args));
const all = (sql, ...args) => retry(sql.slice(0, 40), () => db.prepare(sql).all(...args));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function iso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Prisma's SQLite DateTime storage in this database is Unix milliseconds. */
function dbDate(value) {
  if (value == null) return null;
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

async function loginFixtureUser(username) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: FIXTURE_PASS, rememberMe: true }),
  });
  const cookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  const cookie = cookies.find((value) => value.startsWith('token='));
  if (response.status !== 200 || !cookie) {
    const text = await response.text();
    throw new Error(`夹具账号登录失败 ${username}: status=${response.status} ${text.slice(0, 180)}`);
  }
  return cookie.split(';', 1)[0].slice('token='.length);
}

async function api(pathname, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      const response = await fetch(`${BASE}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text.slice(0, 300) };
      }
      if (/^\s*</.test(text) && attempt < 8) {
        await sleep(500 * attempt);
        continue;
      }
      return { status: response.status, data, text };
    } catch (error) {
      const code = error?.cause?.code || error?.code;
      const transient = code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'UND_ERR_SOCKET';
      // A write may have reached the server before the socket reset. The
      // auto-renew sweep is idempotent: once a user is renewed the expiry moves
      // out of the window, so replaying the sweep cannot double-charge. Other
      // writes are not replayed; an unreachable dev server surfaces as red.
      const safeToReplay = method === 'GET'
        || pathname.includes('/api/ping')
        || pathname === '/api/admin/auto-renew';
      if (!transient || attempt >= 8 || !safeToReplay) throw error;
      await sleep(500 * attempt);
    }
  }
  throw new Error(`request did not complete: ${method} ${pathname}`);
}

function snapshotSetting(key) {
  if (settingSnapshots.has(key)) return;
  settingSnapshots.set(key, q1('select value, description, isPublic from SystemSetting where key = ?', key) ?? null);
}

function setSetting(key, value) {
  snapshotSetting(key);
  const row = q1('select value from SystemSetting where key = ?', key);
  if (row) run('update SystemSetting set value = ? where key = ?', value, key);
  else run(
    'insert into SystemSetting (key, value, description, isPublic) values (?, ?, null, 0)',
    key,
    value,
  );
}

function restoreSettings() {
  for (const [key, row] of settingSnapshots) {
    if (row === null) run('delete from SystemSetting where key = ?', key);
    else run(
      'update SystemSetting set value = ?, description = ?, isPublic = ? where key = ?',
      row.value,
      row.description,
      row.isPublic,
      key,
    );
  }
  settingSnapshots.clear();
}

function parkOtherAutoRenewUsers() {
  const rows = all(
    `select id, planId, balance, autoRenew, cancelledAt, expireDate, trafficUsed,
            trafficLimit, updatedAt
       from User
      where autoRenew = 1
        and id not in (select id from User where username like ?)`,
    `${PREFIX}%`,
  );
  for (const row of rows) parkedUsers.push({ ...row });
  for (const row of rows) {
    run(
      'update User set autoRenew = 0, updatedAt = ? where id = ?',
      Date.now(),
      row.id,
    );
  }
}

function restoreParkedUsers() {
  for (const row of parkedUsers) {
    run(
      `update User
          set planId = ?, balance = ?, autoRenew = ?, cancelledAt = ?, expireDate = ?,
              trafficUsed = ?, trafficLimit = ?, updatedAt = ?
        where id = ?`,
      row.planId,
      row.balance,
      row.autoRenew,
      row.cancelledAt,
      row.expireDate,
      row.trafficUsed,
      row.trafficLimit,
      row.updatedAt,
      row.id,
    );
  }
  parkedUsers.length = 0;
}

function seedUser(name, extra = {}) {
  const username = `${PREFIX}-${name}`;
  const now = NOW;
  const result = run(
    `insert into User
       (username, email, password, role, adminRole, balance, commissionBalance, planId,
        expireDate, trafficLimit, trafficUsed, autoRenew, cancelledAt, createdAt, updatedAt)
     values (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
    username,
    `${username}@t.local`,
    FIXTURE_HASH,
    extra.role ?? 'user',
    extra.adminRole ?? null,
    extra.balance ?? 0,
    extra.planId ?? null,
    extra.expireDate ? dbDate(extra.expireDate) : null,
    extra.trafficLimit ?? 50,
    extra.trafficUsed ?? 12,
    extra.autoRenew === true ? 1 : 0,
    extra.cancelledAt ? dbDate(extra.cancelledAt) : null,
    now,
    now,
  );
  const id = Number(result.lastInsertRowid);
  userIds.push(id);
  return { id, username, role: extra.role ?? 'user' };
}

function seedPlan(name, price = 8, duration = 30, traffic = 100) {
  const stamp = NOW;
  const planName = `${PREFIX}-${name}`;
  const result = run(
    `insert into Plan
       (name, price, cycle, duration, traffic, features, isPopular, sortOrder,
        isActive, createdAt, updatedAt, summary, cnOptimized, isFamily, memberQuota,
        activeVideoDeliveryLimit, loginDeviceLimit)
     values (?, ?, 'month', ?, ?, '[]', 0, 0, 1, ?, ?, '', 0, 0, 0, 0, 10)`,
    planName,
    price,
    duration,
    traffic,
    stamp,
    stamp,
  );
  const id = Number(result.lastInsertRowid);
  planIds.push(id);
  return id;
}

function userRow(id) {
  return q1(
    `select id, username, balance, planId, expireDate, trafficLimit, trafficUsed,
            autoRenew, cancelledAt, updatedAt
       from User where id = ?`,
    id,
  );
}

function orderRows(userId) {
  return all(
    `select id, amount, type, status, details, createdAt
       from "Order" where userId = ? order by id asc`,
    Number(userId),
  );
}

function resetUserForScenario(userId, planId, extras = {}) {
  const expireDate = extras.expireDate ?? NOW + DAY_MS / 2;
  run(
    `update User
        set balance = ?, planId = ?, expireDate = ?, trafficLimit = ?, trafficUsed = ?,
            autoRenew = ?, cancelledAt = ?, updatedAt = ?
      where id = ?`,
    extras.balance ?? 20,
    planId,
    dbDate(expireDate),
    extras.trafficLimit ?? 50,
    extras.trafficUsed ?? 12,
    extras.autoRenew === false ? 0 : 1,
    extras.cancelledAt ? dbDate(extras.cancelledAt) : null,
    Date.now(),
    userId,
  );
  run('delete from "Order" where userId = ?', userId);
}

/** Keep the global sweep deterministic while this HTTP-only suite runs. */
function disableOtherFixtureUsers(userId) {
  run(
    `update User set autoRenew = 0, updatedAt = ?
      where username like ? and id <> ?`,
    Date.now(),
    `${PREFIX}%`,
    userId,
  );
}

function cleanupNewRows() {
  for (const id of userIds) {
    run('delete from NotifyLog where userId = ?', id);
    run('delete from Session where userId = ?', id);
    run('delete from "Order" where userId = ?', id);
    run('delete from User where id = ?', id);
  }
  for (const id of planIds) run('delete from Plan where id = ?', id);
  userIds.length = 0;
  planIds.length = 0;
}

function snapshotFixtureSetting() {
  snapshotSetting('event_renew_subscription');
  snapshotSetting('tg_notify_admin_order');
}

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('auto-renew-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  logStart = logMark('/tmp/panel-dev.log');

  cleanupNewRows();
  parkOtherAutoRenewUsers();
  snapshotFixtureSetting();
  setSetting('tg_notify_admin_order', 'false');
  setSetting('event_renew_subscription', 'reset_traffic');

  const admin = seedUser('admin', { role: 'admin', adminRole: 'super' });

  const health = await api('/api/ping');
  check('本地面板可达', health.status === 200, `status=${health.status}`);
  const adminToken = await loginFixtureUser(admin.username);

  const anonymousPost = await api('/api/admin/auto-renew', { method: 'POST', body: {} });
  const anonymousGet = await api('/api/admin/auto-renew');
  check('未登录 GET 被拒绝', [401, 403].includes(anonymousGet.status), `status=${anonymousGet.status}`);
  check('未登录 POST 被拒绝', [401, 403].includes(anonymousPost.status), `status=${anonymousPost.status}`);

  const normalPlan = seedPlan('normal', 8, 30, 100);
  const normalUser = seedUser('normal', { balance: 20, planId: normalPlan });
  resetUserForScenario(normalUser.id, normalPlan, {
    balance: 20,
    expireDate: NOW + DAY_MS / 2,
    trafficUsed: 12,
  });

  const listed = await api('/api/admin/auto-renew', { token: adminToken });
  check('管理员可读取自动续费列表', listed.status === 200 && listed.data?.ok === true, `status=${listed.status}`);
  check('列表包含测试订阅', listed.data?.users?.some((row) => row.id === normalUser.id) === true);

  const success = await api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} });
  const afterSuccess = userRow(normalUser.id);
  const successOrders = orderRows(normalUser.id);
  const successAfter = Number(afterSuccess.expireDate ? new Date(afterSuccess.expireDate).getTime() : 0);
  const expiryDeltaDays = (successAfter - (NOW + DAY_MS / 2)) / DAY_MS;
  let details = null;
  try { details = JSON.parse(successOrders[0]?.details || 'null'); } catch { details = null; }

  check('正常续费请求成功', success.status === 200 && success.data?.ok === true, `status=${success.status}`);
  check('正常续费只处理测试用户', success.data?.scanned === 1 && success.data?.renewed === 1,
    `scanned=${success.data?.scanned} renewed=${success.data?.renewed}`);
  check('正常续费按套餐价扣款', Math.abs(Number(afterSuccess.balance) - 12) < 0.0001,
    `balance=${afterSuccess.balance}`);
  check('正常续费顺延 30 天', Math.abs(expiryDeltaDays - 30) < 0.01, `days=${expiryDeltaDays}`);
  check('正常续费重置流量', Number(afterSuccess.trafficUsed) === 0, `trafficUsed=${afterSuccess.trafficUsed}`);
  check('正常续费更新流量上限', Number(afterSuccess.trafficLimit) === 100, `trafficLimit=${afterSuccess.trafficLimit}`);
  check('正常续费只生成一笔订单', successOrders.length === 1, `orders=${successOrders.length}`);
  check('正常续费订单金额与类型正确',
    Math.abs(Number(successOrders[0]?.amount) - 8) < 0.0001
      && successOrders[0]?.type === 'plan_purchase'
      && successOrders[0]?.status === 'success',
    JSON.stringify(successOrders[0] && { amount: successOrders[0].amount, type: successOrders[0].type, status: successOrders[0].status }));
  check('正常续费订单详情标记 auto_renew',
    details?.action === 'auto_renew'
      && details?.planId === normalPlan
      && details?.days === 30
      && details?.traffic === 100
      && details?.resetTraffic === true,
    JSON.stringify(details));

  const repeat = await api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} });
  check('同一用户不会被重复续费',
    repeat.status === 200 && repeat.data?.renewed === 0 && orderRows(normalUser.id).length === 1,
    `renewed=${repeat.data?.renewed} orders=${orderRows(normalUser.id).length}`);

  const insufficientPlan = seedPlan('insufficient', 9, 30, 60);
  const insufficientUser = seedUser('insufficient', { balance: 3, planId: insufficientPlan });
  disableOtherFixtureUsers(insufficientUser.id);
  resetUserForScenario(insufficientUser.id, insufficientPlan, { balance: 3, trafficUsed: 7 });
  const insufficientBefore = userRow(insufficientUser.id);
  const insufficient = await api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} });
  const insufficientAfter = userRow(insufficientUser.id);
  check('余额不足被计入并跳过',
    insufficient.status === 200 && insufficient.data?.insufficientBalance === 1 && insufficient.data?.renewed === 0,
    JSON.stringify(insufficient.data));
  check('余额不足不扣款且不建订单',
    Math.abs(Number(insufficientAfter.balance) - Number(insufficientBefore.balance)) < 0.0001
      && orderRows(insufficientUser.id).length === 0
      && iso(insufficientAfter.expireDate) === iso(insufficientBefore.expireDate),
    JSON.stringify({ before: insufficientBefore.balance, after: insufficientAfter.balance, orders: orderRows(insufficientUser.id).length }));

  const inactivePlan = seedPlan('inactive', 7, 30, 40);
  const inactiveUser = seedUser('inactive', { balance: 20, planId: inactivePlan });
  disableOtherFixtureUsers(inactiveUser.id);
  resetUserForScenario(inactiveUser.id, inactivePlan, { balance: 20 });
  run('update Plan set isActive = 0 where id = ?', inactivePlan);
  const inactiveBefore = userRow(inactiveUser.id);
  const inactive = await api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} });
  const inactiveAfter = userRow(inactiveUser.id);
  check('套餐下架被计入并跳过',
    inactive.status === 200 && inactive.data?.noActivePlan === 1 && inactive.data?.renewed === 0,
    JSON.stringify(inactive.data));
  check('套餐下架不扣款且不建订单',
    Math.abs(Number(inactiveAfter.balance) - Number(inactiveBefore.balance)) < 0.0001
      && orderRows(inactiveUser.id).length === 0,
    `balance=${inactiveAfter.balance} orders=${orderRows(inactiveUser.id).length}`);

  const cancelledPlan = seedPlan('cancelled', 6, 30, 30);
  const cancelledUser = seedUser('cancelled', { balance: 20, planId: cancelledPlan, autoRenew: true, cancelledAt: NOW });
  disableOtherFixtureUsers(cancelledUser.id);
  resetUserForScenario(cancelledUser.id, cancelledPlan, { balance: 20, cancelledAt: NOW });
  const cancelledBefore = userRow(cancelledUser.id);
  const cancelled = await api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} });
  const cancelledAfter = userRow(cancelledUser.id);
  check('已取消订阅完全不被扫描',
    cancelled.status === 200 && cancelled.data?.scanned === 0
      && Math.abs(Number(cancelledAfter.balance) - Number(cancelledBefore.balance)) < 0.0001
      && orderRows(cancelledUser.id).length === 0,
    JSON.stringify({ scanned: cancelled.data?.scanned, balance: cancelledAfter.balance }));

  const offPlan = seedPlan('off', 6, 30, 30);
  const offUser = seedUser('off', { balance: 20, planId: offPlan, autoRenew: false });
  disableOtherFixtureUsers(offUser.id);
  resetUserForScenario(offUser.id, offPlan, { balance: 20, autoRenew: false });
  const offBefore = userRow(offUser.id);
  const off = await api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} });
  const offAfter = userRow(offUser.id);
  check('自动续费关闭时完全不被扫描',
    off.status === 200 && off.data?.scanned === 0
      && Math.abs(Number(offAfter.balance) - Number(offBefore.balance)) < 0.0001
      && orderRows(offUser.id).length === 0,
    JSON.stringify({ scanned: off.data?.scanned, balance: offAfter.balance }));

  const outsidePlan = seedPlan('outside', 6, 30, 30);
  const outsideUser = seedUser('outside', { balance: 20, planId: outsidePlan });
  disableOtherFixtureUsers(outsideUser.id);
  resetUserForScenario(outsideUser.id, outsidePlan, { balance: 20, expireDate: NOW + 3 * DAY_MS });
  const outsideBefore = userRow(outsideUser.id);
  const outside = await api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} });
  const outsideAfter = userRow(outsideUser.id);
  check('不在续费窗口时完全不被扫描',
    outside.status === 200 && outside.data?.scanned === 0
      && Math.abs(Number(outsideAfter.balance) - Number(outsideBefore.balance)) < 0.0001
      && orderRows(outsideUser.id).length === 0,
    JSON.stringify({ scanned: outside.data?.scanned, balance: outsideAfter.balance }));

  const racePlan = seedPlan('race', 10, 30, 80);
  const raceUser = seedUser('race', { balance: 10, planId: racePlan });
  disableOtherFixtureUsers(raceUser.id);
  resetUserForScenario(raceUser.id, racePlan, { balance: 10, expireDate: NOW + DAY_MS / 2, trafficUsed: 5 });
  const race = await Promise.all([
    api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} }),
    api('/api/admin/auto-renew', { token: adminToken, method: 'POST', body: {} }),
  ]);
  const raceUserAfter = userRow(raceUser.id);
  const raceOrders = orderRows(raceUser.id);
  const raceRenewed = race.reduce((sum, result) => sum + Number(result.data?.renewed ?? 0), 0);
  check('并发 sweep 只成功一笔续费',
    race.every((result) => result.status === 200 && result.data?.ok === true) && raceRenewed === 1,
    JSON.stringify(race.map((result) => result.data && { scanned: result.data.scanned, renewed: result.data.renewed })));
  check('并发 sweep 余额不会透支',
    Math.abs(Number(raceUserAfter.balance)) < 0.0001, `balance=${raceUserAfter.balance}`);
  check('并发 sweep 只生成一笔订单', raceOrders.length === 1, `orders=${raceOrders.length}`);

  checkUpstreamIsolation({ logStart, check, allowMissingLog: true });
}

main()
  .catch((error) => {
    console.error('auto-renew e2e crashed:', error);
    failures += 1;
  })
  .finally(() => {
    try {
      cleanupNewRows();
    } catch (error) {
      console.error('fixture cleanup failed:', error);
      failures += 1;
    }
    try {
      restoreParkedUsers();
    } catch (error) {
      console.error('parked-user restore failed:', error);
      failures += 1;
    }
    try {
      restoreSettings();
    } catch (error) {
      console.error('setting restore failed:', error);
      failures += 1;
    }
    db.close();
    releaseUpstreamBlock();
    console.log(failures === 0 ? `\nPASS ${checks}/${checks}` : `\nFAIL ${checks - failures}/${checks}`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
