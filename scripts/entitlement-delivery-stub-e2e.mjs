import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = process.env.PANEL_PROJECT_ROOT || '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = Date.now().toString(36);
const PREFIX = 'zz-entitlement-' + RUN;
const CODE_PREFIX = PREFIX.toUpperCase();
const USER = PREFIX + '-user';
const PASS = 'Entitlement2026!';
const ADMIN = PREFIX + '-admin';
const ADMIN_PASS = 'Admin2026!';
const MEMBER_ID = PREFIX + '-upstream';
const STUB_TOKEN = 'stub-' + RUN;
const TEST_FLAG_DIR = process.env.PANEL_CONFIG_DIR || process.env.UPSTREAM_TEST_FLAG_DIR || path.join(ROOT, 'config');
const STUB_FLAG = path.join(TEST_FLAG_DIR, '.upstream-stub');
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
db.exec('PRAGMA busy_timeout = 15000');
let userId = 0;
let adminId = 0;
let stubServer;
let stubPort = 0;
let mode = 'success';
let userCookie = '';
let adminCookie = '';
let checks = 0;
let failures = 0;
const writes = [];

function check(name, pass, detail = '') {
  checks++;
  if (!pass) failures++;
  console.log((pass ? 'ok  ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
}
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function taskRows() {
  return db.prepare('SELECT id, kind, status, attempts, payload, lastError FROM UpstreamDeliveryTask WHERE userId = ? ORDER BY createdAt').all(userId);
}
let releaseUpstreamBlock = () => undefined;

function writeFlags() {
  releaseUpstreamBlock = acquireUpstreamBlock('entitlement-delivery-stub-e2e');
  assertUpstreamBlocked();
  fs.writeFileSync(STUB_FLAG, JSON.stringify({
    baseUrl: 'http://127.0.0.1:' + stubPort, pid: process.pid, accountName: 'stub-owner',
  }));
}
function clearFlags() {
  try { fs.unlinkSync(STUB_FLAG); } catch {}
  releaseUpstreamBlock();
}
function startStub() {
  stubServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/auth/login' && req.method === 'POST') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { token: STUB_TOKEN } }));
        return;
      }
      if ((req.method === 'PUT' || req.method === 'POST') && req.url?.startsWith('/owner/member')) {
        writes.push({ method: req.method, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') });
        if (mode === 'unknown') { req.socket.destroy(); return; }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { id: req.url.split('/').pop() || PREFIX + '-created' } }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, msg: 'not found' }));
    });
  });
  return new Promise((resolve) => stubServer.listen(0, '127.0.0.1', () => {
    stubPort = stubServer.address().port; resolve();
  }));
}
async function api(method, pathname, body, cookie = '') {
  const headers = { accept: 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  const setCookie = response.headers.get('set-cookie') || '';
  const match = /(?:^|,\s*)token=([^;]+)/.exec(setCookie);
  return { status: response.status, data, cookie: match ? 'token=' + match[1] : cookie };
}
async function login(username, password) {
  const result = await api('POST', '/api/auth/login', { username, password, rememberMe: true });
  check(username + ' login', result.status === 200 && result.cookie.includes('token='), 'status=' + result.status);
  return result.cookie;
}
function seed() {
  const now = Date.now();
  const hash = bcrypt.hashSync(PASS, 8);
  const adminHash = bcrypt.hashSync(ADMIN_PASS, 8);
  userId = Number(run(
    'INSERT INTO User (username,email,password,role,uhdMemberId,balance,trafficUsed,trafficLimit,expireDate,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    USER, USER + '@local.test', hash, 'user', MEMBER_ID, 10, 2048, 100, new Date(now + 30 * 86400000).toISOString(), now, now,
  ).lastInsertRowid);
  adminId = Number(run(
    'INSERT INTO User (username,email,password,role,createdAt,updatedAt) VALUES (?,?,?,?,?,?)',
    ADMIN, ADMIN + '@local.test', adminHash, 'admin', now, now,
  ).lastInsertRowid);
  run('INSERT INTO RedeemCode (code,type,value,isUsed,isDisabled,createdAt) VALUES (?,?,?,?,?,?)', CODE_PREFIX + '-TRAFFIC', 'traffic', 50, 0, 0, now);
  run('INSERT INTO RedeemCode (code,type,value,isUsed,isDisabled,createdAt) VALUES (?,?,?,?,?,?)', CODE_PREFIX + '-DAYS', 'days', 7, 0, 0, now);
}
function cleanup() {
  const ids = [userId, adminId].filter(Boolean);
  if (!ids.length) return;
  const marks = ids.map(() => '?').join(',');
  for (const table of ['UpstreamDeliveryTask', 'Order', 'Session', 'NotifyLog']) {
    const cols = db.prepare('PRAGMA table_info("' + table + '")').all().map((row) => row.name);
    if (cols.includes('userId')) run('DELETE FROM "' + table + '" WHERE userId IN (' + marks + ')', ...ids);
  }
  run('DELETE FROM RedeemCode WHERE code LIKE ?', PREFIX + '%');
  run('DELETE FROM User WHERE id IN (' + marks + ')', ...ids);
}
async function main() {
  await startStub(); writeFlags(); seed();
  userCookie = await login(USER, PASS);
  const recharge = await api('POST', '/api/shop/recharge', { method: 'balance', traffic_gb: 100, commit: true }, userCookie);
  const rechargeTask = taskRows().find((row) => row.kind === 'traffic.recharge');
  check('traffic recharge commits and queues', recharge.status === 200 && recharge.data?.ok === true && rechargeTask?.status === 'pending', JSON.stringify({ status: recharge.status, task: rechargeTask }));
  const pendingOrders = await api('GET', '/api/shop/all-orders', undefined, userCookie);
  const pendingOrder = Array.isArray(pendingOrders.data)
    ? pendingOrders.data.find((order) => order.upstreamDeliveryTasks?.some((task) => task.id === rechargeTask?.id))
    : null;
  check('用户资金明细暴露待交付任务状态', pendingOrders.status === 200
    && pendingOrder?.upstreamDeliveryTasks?.some((task) => task.id === rechargeTask?.id && task.status === 'pending'),
  JSON.stringify({ status: pendingOrders.status, order: pendingOrder }));
  const rechargePayload = JSON.parse(rechargeTask?.payload || '{}');
  check('recharge task stores absolute bounded snapshot', rechargePayload.action === 'traffic_recharge' && rechargePayload.trafficUsedMB === 0 && rechargePayload.trafficLimit === 100 && typeof rechargePayload.expireDate === 'string' && rechargePayload.upstreamMemberId === MEMBER_ID, JSON.stringify(rechargePayload));
  adminCookie = await login(ADMIN, ADMIN_PASS);
  mode = 'success';
  const runRecharge = await api('POST', '/api/admin/upstream-deliveries', { taskId: rechargeTask.id }, adminCookie);
  check('recharge delivery succeeds exactly once', runRecharge.status === 200 && runRecharge.data?.task?.status === 'succeeded' && taskRows().find((row) => row.id === rechargeTask.id)?.attempts === 1, JSON.stringify(runRecharge.data));
  const deliveredOrders = await api('GET', '/api/shop/all-orders', undefined, userCookie);
  const deliveredOrder = Array.isArray(deliveredOrders.data)
    ? deliveredOrders.data.find((order) => order.id === pendingOrder?.id)
    : null;
  check('用户资金明细反映已交付状态', deliveredOrders.status === 200
    && deliveredOrder?.upstreamDeliveryTasks?.some((task) => task.id === rechargeTask?.id && task.status === 'succeeded'),
  JSON.stringify({ status: deliveredOrders.status, order: deliveredOrder }));
  check('balance pack updates usage only', JSON.stringify(writes.at(-1)?.body) === '{"trafficUsed":0}', JSON.stringify(writes.at(-1)));
  const runRechargeAgain = await api('POST', '/api/admin/upstream-deliveries', { taskId: rechargeTask.id }, adminCookie);
  check('completed recharge does not write twice', runRechargeAgain.status === 200 && writes.length === 1, JSON.stringify(runRechargeAgain.data));
  const timeRecharge = await api('POST', '/api/shop/recharge', { method: 'time', option: '15d_half', commit: true }, userCookie);
  const timeTask = taskRows().filter((row) => row.kind === 'traffic.recharge').at(-1);
  const timePayload = JSON.parse(timeTask?.payload || '{}');
  check('time recharge snapshots expiry change', timeRecharge.status === 200 && timeTask?.status === 'pending'
    && timePayload.changesExpiry === true, JSON.stringify({ status: timeRecharge.status, task: timeTask }));
  const runTimeRecharge = await api('POST', '/api/admin/upstream-deliveries', { taskId: timeTask.id }, adminCookie);
  check('time recharge updates usage and expiry', runTimeRecharge.status === 200
    && runTimeRecharge.data?.task?.status === 'succeeded'
    && Object.keys(writes.at(-1)?.body || {}).sort().join(',') === 'expireAt,trafficUsed', JSON.stringify(writes.at(-1)));
  const traffic = await api('POST', '/api/redeem', { code: CODE_PREFIX + '-TRAFFIC' }, userCookie);
  const trafficTask = taskRows().find((row) => row.kind === 'redeem.traffic');
  check('traffic redeem queues delivery', traffic.status === 200 && traffic.data?.success === true && trafficTask?.status === 'pending', JSON.stringify({ status: traffic.status, task: trafficTask }));
  const trafficPayload = JSON.parse(trafficTask.payload);
  check('traffic redeem snapshot has bounded absolute limit', trafficPayload.action === 'traffic_redeem' && trafficPayload.trafficLimit === 150 && trafficPayload.trafficUsedMB === 0, JSON.stringify(trafficPayload));
  const runTraffic = await api('POST', '/api/admin/upstream-deliveries', { taskId: trafficTask.id }, adminCookie);
  check('traffic redeem delivery succeeds', runTraffic.status === 200 && runTraffic.data?.task?.status === 'succeeded', JSON.stringify(runTraffic.data));
  check('traffic code updates limit only', JSON.stringify(writes.at(-1)?.body) === '{"trafficLimit":150}', JSON.stringify(writes.at(-1)));
  const duplicateTraffic = await api('POST', '/api/redeem', { code: CODE_PREFIX + '-TRAFFIC' }, userCookie);
  check('duplicate code does not create a second task', duplicateTraffic.status === 400 && taskRows().filter((row) => row.kind === 'redeem.traffic').length === 1, JSON.stringify(duplicateTraffic.data));
  const days = await api('POST', '/api/redeem', { code: CODE_PREFIX + '-DAYS' }, userCookie);
  const daysTask = taskRows().find((row) => row.kind === 'redeem.days');
  check('days redeem queues delivery', days.status === 200 && days.data?.success === true && daysTask?.status === 'pending', JSON.stringify({ status: days.status, task: daysTask }));
  mode = 'unknown';
  const runDays = await api('POST', '/api/admin/upstream-deliveries', { taskId: daysTask.id }, adminCookie);
  check('unknown upstream result parks needs_reconcile', runDays.status === 200 && runDays.data?.task?.status === 'needs_reconcile', JSON.stringify(runDays.data));
  check('days code updates expiry only', Object.keys(writes.at(-1)?.body || {}).join(',') === 'expireAt', JSON.stringify(writes.at(-1)));
  const blocked = await api('POST', '/api/admin/upstream-deliveries', { taskId: daysTask.id, action: 'retry' }, adminCookie);
  check('needs_reconcile cannot blind retry', blocked.status === 409, JSON.stringify(blocked.data));
  run('INSERT INTO RedeemCode (code,type,value,isUsed,isDisabled,createdAt) VALUES (?,?,?,?,?,?)', CODE_PREFIX + '-OVERLIMIT', 'traffic', 4096, 0, 0, Date.now());
  const overLimit = await api('POST', '/api/redeem', { code: CODE_PREFIX + '-OVERLIMIT' }, userCookie);
  const invalidCode = db.prepare('SELECT isUsed, orderId FROM RedeemCode WHERE code = ?').get(CODE_PREFIX + '-OVERLIMIT');
  check('invalid traffic code rolls back claim and creates no task', overLimit.status === 400 && invalidCode.isUsed === 0 && invalidCode.orderId === null && taskRows().length === 4, JSON.stringify({ response: { status: overLimit.status, data: overLimit.data }, code: invalidCode }));
}
try { await main(); }
catch (error) { check('entitlement stub E2E completed', false, String(error?.stack || error)); }
finally {
  clearFlags();
  try { if (stubServer) await new Promise((resolve) => stubServer.close(resolve)); } catch {}
  try { cleanup(); } catch (error) { check('entitlement fixture cleanup', false, String(error?.stack || error)); }
  db.close();
  console.log(checks + ' checks, ' + failures + ' failures');
  process.exitCode = failures ? 1 : 0;
}
