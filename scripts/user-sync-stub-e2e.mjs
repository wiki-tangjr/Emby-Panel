/**
 * 上游成员镜像同步专项 E2E（纯 HTTP + 本地替身 + 单 Chromium）。
 *
 * 覆盖 `POST /api/admin/sync-users` 的真实端到端结果：新建镜像、更新镜像、
 * 为旧镜像补齐邀请码与团队归属、保留本地独有客户、报告上游已缺失成员，并
 * 从后台点击“同步上游”后用主账号打开 `/user/team` 断言成员真实渲染。
 *
 * 铁律：测试期间只允许访问本地替身。脚本先取得结构性上游熔断，再写入替身指针；
 * 退出时严格按“先撤替身、再释放熔断”的顺序清理，绝不读取或发送真实凭据。
 *
 * 运行：
 *   nice -n 15 node --no-warnings scripts/user-sync-stub-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
  readLogDelta,
} from './lib/upstream-guard.mjs';
import { waitForDevServer } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const DEV_LOG = '/tmp/panel-dev.log';
const STUB_FLAG = path.join(ROOT, 'config', '.upstream-stub');
const RESULT_DUMP = '/tmp/user-sync-stub-e2e-last.log';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');

const PREFIX = 'zz-sync-';
const OWNER = `${PREFIX}owner`;
const OWNER_PASS = 'SyncOwner2026!';
const PLAN_NAME = 'ZZ 镜像同步专项方案';
const ADMIN = `${PREFIX}admin`;
const ADMIN_PASS = 'SyncAdmin2026!';
const MATCHED_BY_ID = `${PREFIX}by-id`;
const MATCHED_BY_NAME = `${PREFIX}by-name`;
const CREATED = `${PREFIX}created`;
const LOCAL_ONLY = `${PREFIX}local-only`;
const MISSING = `${PREFIX}missing`;
const MISSING_UHD_ID = '01SYNCMISSING00000000000001';
const CREATED_UHD_ID = '01SYNCCREATED00000000000001';
const MATCHED_BY_ID_UHD = '01SYNCBYID00000000000000001';
const MATCHED_BY_NAME_UHD = '01SYNCBYNAME0000000000000001';
const STUB_TOKEN = `stub-token-${crypto.randomBytes(10).toString('hex')}`;
// The stub account name doubles as the upstream team-owner identity. It must
// match the local team owner row so `syncUpstreamMembers()` can resolve the
// authoritative owner without a request session.
const STUB_OWNER_USER = OWNER;
const STUB_OWNER_PASS = 'stub-password';

let checks = 0;
let failures = 0;
const resultLines = [];
let browser = null;
let releaseUpstreamBlock = () => undefined;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  const line = `${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`;
  resultLines.push(line);
  console.log(line);
}

function note(name, detail = '') {
  const line = `note ${name}${detail ? ' :: ' + detail : ''}`;
  resultLines.push(line);
  console.log(line);
}

function dumpResults() {
  try { fs.writeFileSync(RESULT_DUMP, resultLines.join('\n') + '\n'); } catch { /* ignore */ }
}

function withLockRetry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      if (error?.code !== 'ERR_SQLITE_ERROR' || error?.errcode !== 5 || attempt > 8) throw error;
      console.log(`retry(${attempt}) ${label}: ${error.errstr}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * attempt);
    }
  }
}
function run(sql, ...args) { return withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args)); }
function q1(sql, ...args) { return withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args)); }
function qa(sql, ...args) { return withLockRetry(sql.slice(0, 40), () => db.prepare(sql).all(...args)); }

const CHILD_TABLES = [
  ['NotifyLog', 'userId'], ['Session', 'userId'], ['InviteCode', 'ownerId'],
  ['Order', 'userId'], ['WithdrawRequest', 'userId'], ['CommissionLog', 'inviterId'],
  ['TelegramBindToken', 'userId'], ['SecurityEvent', 'userId'],
  ['SecurityChallenge', 'userId'], ['SecurityFlow', 'userId'], ['Passkey', 'userId'],
  ['MediaFavorite', 'userId'], ['MediaPlaybackState', 'userId'], ['SpeedTestSession', 'userId'],
];

function userRow(username) {
  return q1('select * from User where username = ?', username);
}

function dropUser(username) {
  const row = userRow(username);
  if (!row) return;
  const id = Number(row.id);
  run('update User set inviterId = null where inviterId = ?', id);
  for (const [table, column] of CHILD_TABLES) run(`delete from "${table}" where "${column}" = ?`, id);
  run('delete from "CommissionLog" where "inviteeId" = ?', id);
  run('delete from "CouponUsage" where "userId" = ?', id);
  run('update "RedeemCode" set "usedBy" = null where "usedBy" = ?', id);
  run('delete from User where id = ?', id);
}

function dropSeed() {
  for (const row of qa('select username from User where username like ?', `${PREFIX}%`)) {
    dropUser(String(row.username));
  }
  const plan = q1('select id from Plan where name = ?', PLAN_NAME);
  if (plan) {
    const inUse = Number(q1('select count(*) as n from User where planId = ?', Number(plan.id)).n);
    if (!inUse) run('delete from Plan where id = ?', Number(plan.id));
  }
}

async function hash(password) {
  return bcrypt.hash(password, 10);
}

async function seed() {
  dropSeed();
  const now = Date.now();
  run(
    `insert into Plan (name, price, cycle, duration, traffic, features, isPopular, sortOrder,
       isActive, yearlyPrice, cnOptimized, isFamily, memberQuota, activeVideoDeliveryLimit,
       loginDeviceLimit, createdAt, updatedAt)
     values (?, 1, 'month', 30, 10000, '[]', 0, 999, 1, null, 0, 0, 8, 0, 10, ?, ?)`,
    PLAN_NAME, now, now,
  );
  const planId = Number(q1('select id from Plan where name = ?', PLAN_NAME).id);

  const ownerPass = await hash(OWNER_PASS);
  run(
    `insert into User (username, password, role, planId, expireDate, createdAt, updatedAt)
     values (?, ?, 'user', ?, ?, ?, ?)`,
    OWNER, ownerPass, planId, now + 86400000 * 60, now, now,
  );
  const owner = userRow(OWNER);

  const adminPass = await hash(ADMIN_PASS);
  run(
    'insert into User (username, password, role, createdAt, updatedAt) values (?, ?, ?, ?, ?)',
    ADMIN, adminPass, 'admin', now, now,
  );

  const memberPass = await hash('SyncMember2026!');
  run(
    `insert into User (username, password, role, inviterId, uhdMemberId, trafficLimit, trafficUsed,
      trafficResetDay, expireDate, createdAt, updatedAt)
     values (?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?)`,
    MATCHED_BY_ID, memberPass, owner.id, MATCHED_BY_ID_UHD, 100, 1, 2, now + 86400000 * 10, now - 3000, now,
  );
  run(
    `insert into User (username, password, role, inviterId, uhdMemberId, trafficLimit, trafficUsed,
      trafficResetDay, expireDate, createdAt, updatedAt)
     values (?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?)`,
    MATCHED_BY_NAME, memberPass, owner.id, null, 200, 2, 3, now + 86400000 * 11, now - 2000, now,
  );
  run(
    `insert into User (username, password, role, inviterId, uhdMemberId, trafficLimit, trafficUsed,
      trafficResetDay, expireDate, createdAt, updatedAt)
     values (?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?)`,
    LOCAL_ONLY, memberPass, owner.id, null, 300, 3, 4, now + 86400000 * 12, now - 1000, now,
  );
  run(
    `insert into User (username, password, role, inviterId, uhdMemberId, trafficLimit, trafficUsed,
      trafficResetDay, expireDate, createdAt, updatedAt)
     values (?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?)`,
    MISSING, memberPass, owner.id, MISSING_UHD_ID, 400, 4, 5, now + 86400000 * 13, now, now,
  );

  return { ownerId: Number(owner.id), planId };
}

const stubRequests = [];
const issuedTokens = new Set();

const upstreamMembers = new Map();
function resetUpstreamMembers() {
  upstreamMembers.clear();
  upstreamMembers.set(MATCHED_BY_ID_UHD, {
    id: MATCHED_BY_ID_UHD, name: MATCHED_BY_ID, expireAt: '2027-02-15T12:34:56+08:00',
    trafficLimit: 777, trafficUsed: 12345, renew_day: 19, session_count: 3,
  });
  upstreamMembers.set(MATCHED_BY_NAME_UHD, {
    id: MATCHED_BY_NAME_UHD, name: MATCHED_BY_NAME, expireAt: '2027-03-15T12:34:56+08:00',
    trafficLimit: 222, trafficUsed: 2345, renew_day: 20, session_count: 4,
  });
  upstreamMembers.set(CREATED_UHD_ID, {
    id: CREATED_UHD_ID, name: CREATED, expireAt: '2027-04-15T12:34:56+08:00',
    trafficLimit: 333, trafficUsed: 3456, renew_day: 21, session_count: 5,
  });
}

const stub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let body = null;
    if (raw) { try { body = JSON.parse(raw); } catch { body = raw; } }
    const record = { method: req.method, pathname: url.pathname, query: Object.fromEntries(url.searchParams), body,
      auth: String(req.headers.authorization ?? ''), at: Date.now() };
    stubRequests.push(record);
    res.setHeader('content-type', 'application/json');

    if (req.method === 'POST' && url.pathname === '/auth/login') {
      if (body?.username === STUB_OWNER_USER && body?.password === STUB_OWNER_PASS) {
        issuedTokens.add(STUB_TOKEN);
        return res.end(JSON.stringify({ ok: true, data: { token: STUB_TOKEN } }));
      }
      return res.end(JSON.stringify({ ok: false, msg: 'user not exists' }));
    }

    if (url.pathname === '/owner/member' && req.method === 'GET') {
      if (!issuedTokens.has(record.auth)) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ ok: false, msg: 'invalid or expired token' }));
      }
      const page = Math.max(1, Number(url.searchParams.get('page') || 1));
      const pageSize = Math.max(1, Number(url.searchParams.get('pageSize') || 20));
      const all = [...upstreamMembers.values()];
      const start = (page - 1) * pageSize;
      return res.end(JSON.stringify({ ok: true, data: { page, page_size: pageSize, total: all.length,
        list: all.slice(start, start + pageSize) } }));
    }

    res.end(JSON.stringify({ ok: true, data: {} }));
  });
});

async function startStub() {
  resetUpstreamMembers();
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${stub.address().port}`;
}

async function login(username, password, attempts = 5) {
  let status = 0;
  let token = '';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const res = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    status = res.status;
    token = '';
    for (const entry of res.headers.getSetCookie?.() || []) {
      const [pair] = entry.split(';');
      if (pair.trim().startsWith('token=')) token = pair.split('=').slice(1).join('=');
    }
    if (token || status < 500) return { status, token };
    await new Promise((resolve) => setTimeout(resolve, 750 * attempt));
  }
  return { status, token };
}

async function call(pathname, { method = 'GET', cookie = '', body } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      ...(cookie ? { cookie: `token=${cookie}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function callRetry(pathname, options, attempts = 5) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await call(pathname, options);
    if (!(typeof res.data === 'string' && res.data.trimStart().startsWith('<!DOCTYPE html')) || attempt >= attempts) return res;
    await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
  }
}

function cookiesFrom(headersArray) {
  return (headersArray || [])
    .filter((header) => String(header?.name || '').toLowerCase() === 'set-cookie')
    .flatMap((header) => String(header?.value || '').split(/,(?=\s*[^=;,]+=)/))
    .map((entry) => {
      const [pair] = entry.split(';');
      const separator = pair.indexOf('=');
      if (separator <= 0) return null;
      return {
        name: pair.slice(0, separator).trim(),
        value: pair.slice(separator + 1).trim(),
        domain: '127.0.0.1',
        path: '/',
      };
    })
    .filter(Boolean);
}

async function main() {
  await waitForDevServer(BASE);
  releaseUpstreamBlock = acquireUpstreamBlock('user-sync-stub-e2e');
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);

  const stubBase = await startStub();
  fs.writeFileSync(STUB_FLAG, JSON.stringify({
    baseUrl: stubBase,
    pid: process.pid,
    label: 'user-sync-stub-e2e',
    accountName: STUB_OWNER_USER,
  }));
  const seeded = await seed();

  const adminLogin = await login(ADMIN, ADMIN_PASS);
  check('后台管理员登录成功', adminLogin.status === 200 && Boolean(adminLogin.token), `status=${adminLogin.status}`);

  const beforeOwner = userRow(OWNER);
  const beforeCreated = userRow(CREATED);
  const beforeId = userRow(MATCHED_BY_ID);
  const beforeName = userRow(MATCHED_BY_NAME);
  const beforeLocal = userRow(LOCAL_ONLY);

  // Older mirrors can exist without a team relationship. The team API must
  // still expose them before the sync has had a chance to backfill `inviterId`.
  run('update User set inviterId = null where id = ?', beforeId.id);
  // The local owner row must carry the upstream identity so sync can resolve it
  // as the team owner even though the admin performing the sync is a different
  // account. Keep it unowned so the backfill rule is exercised too.
  run('update User set uhdMemberId = ?, inviterId = null where id = ?',
    '01SYNCSTUBOWNER000000000000001', seeded.ownerId);
  const ownerLoginBeforeSync = await login(OWNER, OWNER_PASS);
  const teamBeforeSync = await callRetry('/api/team/members', { cookie: ownerLoginBeforeSync.token });
  check('同步前团队接口按上游 ID 合并无归属的旧镜像',
    teamBeforeSync.status === 200
    && (teamBeforeSync.data?.members || []).some((member) => member.username === MATCHED_BY_ID),
    JSON.stringify((teamBeforeSync.data?.members || []).map((member) => member.username)));

  const sync = await callRetry('/api/admin/sync-users', { method: 'POST', cookie: adminLogin.token });
  check('后台同步接口成功', sync.status === 200 && sync.data?.success === true,
    `${sync.status} ${JSON.stringify(sync.data?.error || '')}`);
  check('同步统计为新增 1、更新 2',
    sync.data?.stats?.created === 1 && sync.data?.stats?.updated === 2,
    JSON.stringify(sync.data?.stats));
  check('缺失上游报告包含已从上游移除的本地镜像',
    Number(sync.data?.stats?.missingUpstream) >= 1
    && Array.isArray(sync.data?.missingUpstream)
    && sync.data.missingUpstream.some((row) => row.username === MISSING),
    `missing=${sync.data?.stats?.missingUpstream}`);

  const created = userRow(CREATED);
  check('上游新成员已镜像到本地并挂到团队主账号', Boolean(created) && Number(created.inviterId) === seeded.ownerId,
    JSON.stringify({ exists: Boolean(created), inviterId: created?.inviterId, ownerId: seeded.ownerId }));
  check('新建镜像写入上游成员 id 与流量字段', created?.uhdMemberId === CREATED_UHD_ID
    && Number(created.trafficLimit) === 333 && Number(created.trafficUsed) === 3456
    && Number(created.trafficResetDay) === 21
    && Number(created.lastKnownSessionCount) === 5, JSON.stringify(created));
  check('新建镜像自动生成邀请码', Number(q1('select count(*) as n from InviteCode where ownerId = ?', created.id).n) === 1,
    JSON.stringify(created.id));

  const updatedById = userRow(MATCHED_BY_ID);
  check('按 uhdMemberId 匹配的旧镜像被更新并补齐团队归属',
    updatedById?.uhdMemberId === MATCHED_BY_ID_UHD && Number(updatedById.inviterId) === seeded.ownerId
    && Number(updatedById.trafficLimit) === 777 && Number(updatedById.trafficUsed) === 12345
    && Number(updatedById.trafficResetDay) === 19
    && Number(updatedById.lastKnownSessionCount) === 3, JSON.stringify(updatedById));
  check('按用户名匹配的旧镜像被更新并补写上游成员 id',
    beforeName && userRow(MATCHED_BY_NAME)?.uhdMemberId === MATCHED_BY_NAME_UHD
    && Number(userRow(MATCHED_BY_NAME)?.trafficLimit) === 222
    && Number(userRow(MATCHED_BY_NAME)?.trafficResetDay) === 20
    && Number(userRow(MATCHED_BY_NAME)?.lastKnownSessionCount) === 4, JSON.stringify(userRow(MATCHED_BY_NAME)));
  check('无法匹配上游 ID 的旧镜像被补齐邀请码', Number(q1('select count(*) as n from InviteCode where ownerId = ?', beforeId.id).n) === 1,
    `after=${Number(q1('select count(*) as n from InviteCode where ownerId = ?', beforeId.id).n)}`);
  check('本地独有客户没有被删除或改写', Boolean(beforeLocal) && Boolean(userRow(LOCAL_ONLY))
    && userRow(LOCAL_ONLY).uhdMemberId === null, JSON.stringify(userRow(LOCAL_ONLY)));

  const team = await callRetry('/api/team/members', { cookie: (await login(OWNER, OWNER_PASS)).token });
  check('团队接口以主账号登录可见同步后的镜像成员',
    team.status === 200 && (team.data?.members || []).some((m) => m.username === CREATED)
    && (team.data?.members || []).some((m) => m.username === MATCHED_BY_ID)
    && (team.data?.members || []).some((m) => m.username === LOCAL_ONLY),
    JSON.stringify((team.data?.members || []).map((m) => m.username)));
  check('团队接口返回实时上游会话数',
    (team.data?.members || []).find((m) => m.username === CREATED)?.sessionCount === 5
    && (team.data?.members || []).find((m) => m.username === MATCHED_BY_ID)?.sessionCount === 3,
    JSON.stringify((team.data?.members || []).map((m) => ({ u: m.username, s: m.sessionCount }))));

  // A missing field is not evidence that a customer has zero sessions. Keep the
  // last valid local observation instead of overwriting retention with null.
  const invalidSessionCount = upstreamMembers.get(CREATED_UHD_ID);
  invalidSessionCount.session_count = 'not-a-number';
  const invalidSync = await callRetry('/api/admin/sync-users', { method: 'POST', cookie: adminLogin.token });
  check('上游返回非法 session_count 时同步仍成功',
    invalidSync.status === 200 && invalidSync.data?.success === true,
    `${invalidSync.status} ${JSON.stringify(invalidSync.data?.error || '')}`);
  check('非法 session_count 不覆盖最后一次有效留存值',
    Number(userRow(CREATED)?.lastKnownSessionCount) === 5,
    JSON.stringify(userRow(CREATED)));
  invalidSessionCount.session_count = 5;

  browser = await chromium.launch({
    headless: true,
    // 系统代理（127.0.0.1:7897）会被 Chromium 继承，Node 侧 fetch 不会；
    // 不关代理会出现"接口全通但页面偶发卡死"的假红。
    args: ['--disable-gpu', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const adminPage = await context.newPage();
  const adminLoginResponse = await adminPage.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN, password: ADMIN_PASS },
  });
  if (adminLoginResponse.ok()) {
    await context.addCookies(cookiesFrom(adminLoginResponse.headersArray()));
  }
  await adminPage.goto(`${BASE}/admin/members`, { waitUntil: 'domcontentloaded' });
  await adminPage.getByRole('button', { name: '同步上游' }).click();
  // The click kicks off POST /api/admin/sync-users and then an awaited
  // fetchMembers(). Under a cold dev-server compile that round trip can take
  // several seconds, so a fixed 500ms sample reads the pre-sync table and
  // flakes. Poll for the row instead; the hard timeout still catches a real
  // "sync completed but table never refreshed" regression.
  let adminSynced = true;
  try {
    await adminPage.waitForFunction(
      (needle) => document.body.innerText.includes(needle),
      CREATED,
      { timeout: 15000 },
    );
  } catch {
    adminSynced = false;
  }
  check('后台“同步上游”按钮触发接口后页面出现成员数据', adminSynced, '');

  const ownerLoginResponse = await page.request.post(`${BASE}/api/auth/login`, {
    data: { username: OWNER, password: OWNER_PASS },
  });
  if (ownerLoginResponse.ok()) {
    await context.addCookies(cookiesFrom(ownerLoginResponse.headersArray()));
  }
  await page.goto(`${BASE}/user/team`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const teamText = await page.locator('body').innerText();
  check('真实浏览器 /user/team 显示同步创建的上游成员与本地独有客户',
    teamText.includes(CREATED) && teamText.includes(MATCHED_BY_ID) && teamText.includes(LOCAL_ONLY),
    teamText.replace(/\s+/g, ' ').slice(0, 400));

  if (fs.existsSync(DEV_LOG)) {
    // Stub mode bypasses the block deliberately (real credentials never enter
    // memory), so the log carries `Upstream stubbed:` rather than an
    // `Upstream blocked` trace. Assert zero real-upstream fingerprints and use
    // the stub request log as the positive proof that outbound calls happened.
    checkUpstreamIsolation({ logStart, check, requireTrace: false, devLog: DEV_LOG });
    const delta = readLogDelta(logStart, DEV_LOG);
    check('后端确实通过本地替身调用上游成员接口',
      stubRequests.some((r) => r.method === 'GET' && r.pathname === '/owner/member'),
      `stubRequests=${stubRequests.length}${delta.includes('Upstream stubbed:') ? ' log=stub' : ' log=unavailable'}`);
  } else {
    note('日志口径不可用', `${DEV_LOG} 不存在，跳过日志扫描；替身请求记录仍为正向证据`);
    check('替身收到同步的 GET 成员请求', stubRequests.some((r) => r.method === 'GET' && r.pathname === '/owner/member'),
      `requests=${stubRequests.length}`);
  }
  console.log(`\n${checks - failures}/${checks} passed${failures ? ` (${failures} FAILED)` : ''}`);
}

function teardown() {
  try { browser?.close(); } catch { /* ignore */ }
  browser = null;
  dropSeed();
  try { fs.rmSync(STUB_FLAG, { force: true }); } catch { /* ignore */ }
  releaseUpstreamBlock();
}

let torn = false;
function teardownOnce() {
  if (torn) return;
  torn = true;
  teardown();
}

main()
  .catch((error) => { console.error('脚本异常退出：', error); failures += 1; })
  .finally(() => {
    dumpResults();
    teardownOnce();
    stub.close();
    console.log('cleanup done');
    console.log(`${checks - failures}/${checks} 项检查通过${failures ? `（${failures} 项失败）` : ''}`);
    process.exit(failures ? 1 : 0);
  });
