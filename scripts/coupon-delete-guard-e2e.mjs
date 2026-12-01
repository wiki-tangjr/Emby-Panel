/**
 * Coupon deletion guards (财务管理 → 优惠码).
 *
 * Verifies that a never-used coupon can be deleted, while a redeemed coupon is
 * refused with 409 and its CouponUsage audit rows survive. Also checks auth,
 * id validation, and the admin dialog's disable-instead path.
 *
 * Requires the dev server on 127.0.0.1:5001. One headless Chromium, serial.
 * Run: nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *      node --no-warnings scripts/coupon-delete-guard-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import jwt from 'jsonwebtoken';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DB_PATH = process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db`;
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const PREFIX = `ZZCG${Date.now().toString(36).toUpperCase()}`;

let checks = 0;
let failures = 0;
let browser = null;
let releaseUpstreamBlock = () => {};

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 15000');
const run = (sql, ...args) => db.prepare(sql).run(...args);
const q1 = (sql, ...args) => db.prepare(sql).get(...args);
const lastId = () => Number(q1('select last_insert_rowid() as id').id);

async function pickToken(setCookie = []) {
  const hit = setCookie.find((value) => value.startsWith('token='));
  return hit ? hit.split(';')[0].replace(/^token=/, '') : null;
}

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, rememberMe: true }),
  });
  return { status: res.status, token: await pickToken(res.headers.getSetCookie?.() ?? []) };
}

async function api(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

function seedCoupon(code, { usedCount = 0, totalCount = 10 } = {}) {
  run(
    `insert into Coupon (code,discountPercent,totalCount,usedCount,isActive,applicablePlanIds,createdAt,updatedAt)
     values (?,10,?,?,1,'[]',datetime('now'),datetime('now'))`,
    code, totalCount, usedCount,
  );
  return lastId();
}

function seedUsage(couponId, couponCode, userId, userName) {
  run(
    `insert into CouponUsage (couponId,couponCode,userId,userName,originalAmount,discountPercent,discountAmount,payableAmount,createdAt)
     values (?,?,?,?,100,10,10,90,datetime('now'))`,
    couponId, couponCode, userId, userName,
  );
}

function seedUser(username) {
  run(
    `insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt)
     values (?,?,'$2a$08$fake','user',0,0,datetime('now'),datetime('now'))`,
    username, `${username}@t.local`,
  );
  return lastId();
}

function cleanup() {
  try {
    const rows = db.prepare(`select id from Coupon where code like ?`).all(`${PREFIX}%`);
    const ids = rows.map((row) => Number(row.id));
    if (ids.length) {
      const marks = ids.map(() => '?').join(',');
      run(`delete from CouponUsage where couponId in (${marks})`, ...ids);
    }
    run(`delete from Coupon where code like ?`, `${PREFIX}%`);
    run(`delete from User where username like ?`, `${PREFIX}%`);
  } catch { /* best effort */ }
  try { db.close(); } catch { /* already closed */ }
}

async function openAdminCoupons(page, token) {
  await page.context().addCookies([{
    name: 'token',
    value: token,
    url: BASE,
    httpOnly: true,
    sameSite: 'Lax',
  }]);
  await page.goto(`${BASE}/admin/coupons`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForResponse(
    (response) => response.url().includes('/api/admin/coupons?') && response.request().method() === 'GET',
    { timeout: 120000 },
  ).catch(() => undefined);
}

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('coupon-delete-guard-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark('/tmp/panel-dev.log');

  const adminLogin = await login(ADMIN_USER, ADMIN_PASS);
  check('管理员登录 200', adminLogin.status === 200 && Boolean(adminLogin.token), `status=${adminLogin.status}`);
  if (!adminLogin.token) throw new Error('管理员登录失败，无法继续');

  const userId = seedUser(`${PREFIX}USER`);
  const userToken = jwt.sign(
    { id: userId, username: `${PREFIX}USER`, role: 'user' },
    process.env.JWT_SECRET || 'super-secret-key-change-me',
    { expiresIn: '1h' },
  );

  const unusedId = seedCoupon(`${PREFIX}UNUSED`);
  const unusedRes = await api(`/api/admin/coupons/${unusedId}`, { method: 'DELETE', token: adminLogin.token });
  check('未使用优惠码可删除', unusedRes.status === 200 && unusedRes.data?.ok === true,
    `status=${unusedRes.status} body=${JSON.stringify(unusedRes.data)}`);
  check('未使用优惠码已从数据库删除', q1('select count(*) c from Coupon where id=?', unusedId).c === 0);

  const usedId = seedCoupon(`${PREFIX}USED`, { usedCount: 2 });
  seedUsage(usedId, `${PREFIX}USED`, userId, `${PREFIX}USER`);
  seedUsage(usedId, `${PREFIX}USED`, userId, `${PREFIX}USER`);
  const usedRes = await api(`/api/admin/coupons/${usedId}`, { method: 'DELETE', token: adminLogin.token });
  check('已使用优惠码删除返回 409', usedRes.status === 409 && usedRes.data?.ok === false,
    `status=${usedRes.status} body=${JSON.stringify(usedRes.data)}`);
  check('已使用优惠码仍在', q1('select count(*) c from Coupon where id=?', usedId).c === 1);
  check('兑换记录两条都保留', q1('select count(*) c from CouponUsage where couponId=?', usedId).c === 2);

  const usageCountOnlyId = seedCoupon(`${PREFIX}DRIFT`, { usedCount: 0 });
  seedUsage(usageCountOnlyId, `${PREFIX}DRIFT`, userId, `${PREFIX}USER`);
  const driftRes = await api(`/api/admin/coupons/${usageCountOnlyId}`, { method: 'DELETE', token: adminLogin.token });
  check('计数漂移时仍按实际兑换记录拒绝', driftRes.status === 409,
    `status=${driftRes.status} body=${JSON.stringify(driftRes.data)}`);
  check('漂移行兑换记录保留', q1('select count(*) c from CouponUsage where couponId=?', usageCountOnlyId).c === 1);

  const unauth = await api(`/api/admin/coupons/${usedId}`, { method: 'DELETE' });
  check('未登录删除 401', unauth.status === 401, `status=${unauth.status}`);
  const nonAdmin = await api(`/api/admin/coupons/${usedId}`, { method: 'DELETE', token: userToken });
  check('普通用户删除 403', nonAdmin.status === 403, `status=${nonAdmin.status}`);
  const badId = await api('/api/admin/coupons/not-a-number', { method: 'DELETE', token: adminLogin.token });
  check('非法 id 返回 400', badId.status === 400, `status=${badId.status}`);

  const update = await api(`/api/admin/coupons/${usedId}`, {
    method: 'PUT', token: adminLogin.token, body: { total_count: 1 },
  });
  check('发行数量不能少于已使用次数', update.status === 400, `status=${update.status} body=${JSON.stringify(update.data)}`);

  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--no-proxy-server', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  await openAdminCoupons(page, adminLogin.token);
  await page.getByRole('button', { name: `优惠码 ${PREFIX}USED 的操作` }).click();
  await page.getByRole('button', { name: '删除' }).click();
  const dialog = page.getByRole('dialog', { name: '删除优惠码' });
  await dialog.waitFor({ state: 'visible', timeout: 30000 });
  check('后台弹窗提示不能删除', await dialog.getByText('已有兑换记录，不能删除').isVisible());
  check('后台弹窗按钮改为停用', await dialog.getByRole('button', { name: '改为停用' }).isVisible());
  check('后台弹窗不再提供确认删除', await dialog.getByRole('button', { name: '确认删除' }).count() === 0);

  const disableResponse = page.waitForResponse(
    (response) => response.url().endsWith(`/api/admin/coupons/${usedId}`) && response.request().method() === 'PUT',
    { timeout: 60000 },
  );
  await dialog.getByRole('button', { name: '改为停用' }).click();
  const disabled = await disableResponse;
  check('后台停用请求 200', disabled.status() === 200, `status=${disabled.status()}`);
  check('停用状态已落库', q1('select isActive a from Coupon where id=?', usedId).a === 0);
  check('停用后兑换记录仍在', q1('select count(*) c from CouponUsage where couponId=?', usedId).c === 2);

  checkUpstreamIsolation({
    logStart,
    check,
    requireTrace: false,
    allowMissingLog: true,
  });
}

main()
  .catch((error) => {
    failures += 1;
    console.error('E2E crashed:', error);
  })
  .finally(async () => {
    if (browser) await browser.close().catch(() => undefined);
    releaseUpstreamBlock();
    cleanup();
    const leftover = (() => {
      try {
        const probe = new DatabaseSync(DB_PATH);
        const result = probe.prepare('select count(*) c from Coupon where code like ?').get(`${PREFIX}%`).c;
        probe.close();
        return Number(result);
      } catch { return -1; }
    })();
    check('清理测试优惠码', leftover === 0, `leftover=${leftover}`);
    const flagLeft = fs.existsSync(`${ROOT}/config/.upstream-blocked`) ? 1 : 0;
    check('上游熔断标记已清除', flagLeft === 0, `left=${flagLeft}`);
    console.log(failures === 0 ? `\nALL GREEN (${checks} checks)` : `\n${failures}/${checks} FAILURES`);
    process.exit(failures === 0 ? 0 : 1);
  });
