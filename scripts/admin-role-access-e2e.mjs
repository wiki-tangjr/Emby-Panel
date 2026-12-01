/**
 * 「后台角色权限」定向 E2E。
 *
 * 只跑一个 headless Chromium，串行验证媒体管理员与超级管理员的服务端边界、
 * 菜单渲染和直接访问拦截。测试账号在运行时随机生成，结束后按用户 ID 精确清理。
 *
 * 跑法：nice -n 15 node scripts/admin-role-access-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const STAMP = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const PASSWORD = `Zz${crypto.randomBytes(12).toString('base64url')}!8`;
const USERS = {
  super: `zz-role-super-${STAMP}`,
  media: `zz-role-media-${STAMP}`,
  member: `zz-role-member-${STAMP}`,
  expired: `zz-role-expired-${STAMP}`,
  active: `zz-role-active-${STAMP}`,
  demoted: `zz-role-demoted-${STAMP}`,
  staleTarget: `zz-role-stale-target-${STAMP}`,
};

let checks = 0;
let failures = 0;
let browser = null;
let releaseUpstreamBlock = () => {};
let adminBase = 'admin';
const userIds = [];
const userIdByName = new Map();

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

async function seed(db) {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const now = Date.now();
  const insert = db.prepare(
    `INSERT INTO User (username, role, adminRole, password, expireDate, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const [key, role, adminRole, expireDate] of [
    ['super', 'admin', 'super', null],
    ['media', 'admin', 'media', null],
    ['member', 'user', null, null],
    ['expired', 'user', null, now - 86_400_000],
    ['active', 'user', null, now + 86_400_000],
    ['demoted', 'admin', 'super', null],
    ['staleTarget', 'user', null, null],
  ]) {
    const result = insert.run(USERS[key], role, adminRole, passwordHash, expireDate, now, now);
    const id = Number(result.lastInsertRowid);
    userIds.push(id);
    userIdByName.set(key, id);
  }
  // The stale-role probe targets a member owned by the real super-admin account.
  // It intentionally has no uhdMemberId, so the request must be decided entirely
  // by the local inviterId scope without touching the upstream circuit breaker.
  db.prepare('UPDATE User SET inviterId = ? WHERE id = ?')
    .run(userIdByName.get('super'), userIdByName.get('staleTarget'));
}

function cleanup(db) {
  if (userIds.length === 0) {
    const names = Object.values(USERS);
    db.prepare(`DELETE FROM Session WHERE userId IN (SELECT id FROM User WHERE username IN (${names.map(() => '?').join(',')}))`).run(...names);
    db.prepare(`DELETE FROM User WHERE username IN (${names.map(() => '?').join(',')})`).run(...names);
    return;
  }
  const placeholders = userIds.map(() => '?').join(',');
  db.prepare(`DELETE FROM Session WHERE userId IN (${placeholders})`).run(...userIds);
  db.prepare(`DELETE FROM User WHERE id IN (${placeholders})`).run(...userIds);
  userIds.length = 0;
}

function normalizeAdminBase(raw) {
  const value = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  return /^[a-z0-9_-]{1,64}$/i.test(value) ? value : 'admin';
}

async function login(request, username) {
  const response = await request.post(`${BASE}/api/auth/login`, {
    data: { username, password: PASSWORD, rememberMe: true },
  });
  return response;
}

async function api(request, path, options = {}) {
  const response = await request.fetch(`${BASE}${path}`, options);
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 200) }; }
  return { status: response.status(), body };
}

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('admin-role-access-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark('/tmp/panel-dev.log');

  const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
  cleanup(db);
  await seed(db);

  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });

  const superContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const mediaContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const memberContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });

  try {
    check('超级管理员登录 200', (await login(superContext.request, USERS.super)).status() === 200);
    check('媒体管理员登录 200', (await login(mediaContext.request, USERS.media)).status() === 200);
    check('普通用户登录 200', (await login(memberContext.request, USERS.member)).status() === 200);

    // A JWT keeps carrying the role it had at sign-in time. Demote this isolated
    // administrator in the database after login and prove member management
    // resolves the current database role instead of trusting the stale claim.
    const demotedContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    check('待降权管理员登录 200', (await login(demotedContext.request, USERS.demoted)).status() === 200);
    db.prepare('UPDATE User SET role = ?, adminRole = ? WHERE id = ?')
      .run('user', null, userIdByName.get('demoted'));
    const staleRoleEdit = await api(demotedContext.request, `/api/members/${userIdByName.get('staleTarget')}`, {
      method: 'PUT',
      data: {},
    });
    check(
      '降权后旧 JWT 不能继续跨团队修改成员',
      staleRoleEdit.status >= 400 && staleRoleEdit.status < 500,
      `status=${staleRoleEdit.status}`
    );
    await demotedContext.close();

    const siteConfig = await api(superContext.request, '/api/admin/site-config');
    adminBase = normalizeAdminBase(siteConfig.body?.admin_path);
    check('超级管理员可读取站点配置', siteConfig.status === 200, `admin_path=${adminBase}`);

    // `/api/admin/plans` is super-admin only: it can change the catalogue and
    // delete tiers. Exercise every role and the anonymous case before the
    // destructive endpoints are touched anywhere else in this run.
    const superPlans = await api(superContext.request, '/api/admin/plans');
    const memberPlans = await api(memberContext.request, '/api/admin/plans');
    const mediaPlans = await api(mediaContext.request, '/api/admin/plans');
    const anonymousPlans = await fetch(`${BASE}/api/admin/plans`);
    check('超级管理员可读取套餐接口', superPlans.status === 200 && Array.isArray(superPlans.body), `status=${superPlans.status}`);
    check('普通用户读取套餐接口返回 403', memberPlans.status === 403, `status=${memberPlans.status}`);
    check('媒体管理员读取套餐接口返回 403', mediaPlans.status === 403, `status=${mediaPlans.status}`);
    check('未登录读取套餐接口返回 401', anonymousPlans.status === 401, `status=${anonymousPlans.status}`);

    // Backup is the most destructive admin surface: the UI can create, delete
    // and replace the database. Verify both read endpoints and make sure every
    // mutation rejects unauthorized callers before validating their payload or
    // touching any backup file.
    const superBackups = await api(superContext.request, '/api/admin/backup');
    const superBackupConfig = await api(superContext.request, '/api/admin/backup/config');
    check('超级管理员可读取备份列表', superBackups.status === 200 && Array.isArray(superBackups.body?.backups), `status=${superBackups.status}`);
    check('超级管理员可读取备份配置', superBackupConfig.status === 200, `status=${superBackupConfig.status}`);

    const backupReads = [
      ['/api/admin/backup', '备份列表'],
      ['/api/admin/backup/config', '备份配置'],
    ];
    for (const [path, label] of backupReads) {
      const member = await api(memberContext.request, path);
      const media = await api(mediaContext.request, path);
      const anonymous = await fetch(`${BASE}${path}`);
      check(`普通用户读取${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员读取${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录读取${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    const missingBackup = 'emby-2020-01-01T00-00-00-000Z.db';
    const backupWrites = [
      ['POST', '/api/admin/backup', undefined, '创建备份'],
      ['DELETE', `/api/admin/backup?filename=${missingBackup}`, undefined, '删除备份'],
      ['POST', '/api/admin/backup/restore', { filename: missingBackup }, '恢复备份'],
      ['POST', '/api/admin/backup/config', {}, '保存备份配置'],
    ];
    for (const [method, path, data, label] of backupWrites) {
      const member = await api(memberContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const media = await api(mediaContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const anonymous = await fetch(`${BASE}${path}`, {
        method,
        ...(data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
      });
      check(`普通用户${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    // Money and fulfilment surfaces are super-admin only as well. Read paths
    // can be exercised end to end; write paths receive deliberately invalid
    // payloads and must reject the caller before parsing or mutating anything.
    const financialReads = [
      ['/api/admin/orders', '订单列表'],
      ['/api/admin/payments', '支付方式'],
      ['/api/admin/payment-logs', '支付回调日志'],
      ['/api/admin/redeem-codes', '兑换码列表'],
      ['/api/admin/redeem-codes/export', '兑换码导出'],
      ['/api/admin/withdrawals', '提现队列'],
    ];
    for (const [path, label] of financialReads) {
      const superResult = await api(superContext.request, path);
      const member = await api(memberContext.request, path);
      const media = await api(mediaContext.request, path);
      const anonymous = await fetch(`${BASE}${path}`);
      check(`超级管理员可读取${label}`, superResult.status === 200, `status=${superResult.status}`);
      check(`普通用户读取${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员读取${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录读取${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    const financialWrites = [
      ['PUT', '/api/admin/orders/0', { status: 'completed', note: 'permission probe' }, '修改订单'],
      ['POST', '/api/admin/payment-logs/0/retry', undefined, '重试支付回调'],
      ['POST', '/api/admin/payments', {}, '创建支付方式'],
      ['PUT', '/api/admin/payments', {}, '修改支付方式'],
      ['DELETE', '/api/admin/payments?id=0', undefined, '删除支付方式'],
      ['POST', '/api/admin/redeem-codes', {}, '创建兑换码'],
      ['DELETE', '/api/admin/redeem-codes?id=0', undefined, '删除兑换码'],
      ['POST', '/api/admin/redeem-codes/batch', {}, '批量修改兑换码'],
      ['PUT', '/api/admin/withdrawals/0', {}, '处理提现'],
    ];
    for (const [method, path, data, label] of financialWrites) {
      const member = await api(memberContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const media = await api(mediaContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const anonymous = await fetch(`${BASE}${path}`, {
        method,
        ...(data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
      });
      check(`普通用户${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    // User data, business configuration and agent finance are all super-admin
    // surfaces. Read endpoints are safe to exercise end to end; mutating
    // endpoints only receive invalid payloads after the caller is rejected.
    const sensitiveReads = [
      ['/api/admin/users/export?ids=0', '用户导出'],
      ['/api/admin/settings', '系统设置'],
      ['/api/admin/site-config', '站点配置'],
      ['/api/admin/agents', '代理列表'],
      ['/api/admin/agents/export?type=conversion', '代理导出'],
      ['/api/admin/commissions', '佣金流水'],
      ['/api/admin/referrals', '邀请返利'],
      ['/api/admin/uhd-config', '上游配置'],
    ];
    for (const [path, label] of sensitiveReads) {
      const superResult = await api(superContext.request, path);
      const member = await api(memberContext.request, path);
      const media = await api(mediaContext.request, path);
      const anonymous = await fetch(`${BASE}${path}`);
      check(`超级管理员可读取${label}`, superResult.status === 200, `status=${superResult.status}`);
      check(`普通用户读取${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员读取${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录读取${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    const sensitiveWrites = [
      ['POST', '/api/admin/users/import', {}, '导入用户'],
      ['POST', '/api/admin/settings', {}, '保存系统设置'],
      ['POST', '/api/admin/site-config', {}, '保存站点配置'],
      ['PUT', '/api/admin/agents', {}, '修改代理'],
      ['POST', '/api/admin/uhd-config', {}, '保存上游配置'],
      // Invalid URL and no network access: this only proves the guard runs
      // before request parsing and before any outbound health probe.
      ['POST', '/api/admin/verify-uhd', {}, '检测上游连通性'],
    ];
    for (const [method, path, data, label] of sensitiveWrites) {
      const member = await api(memberContext.request, path, { method, data });
      const media = await api(mediaContext.request, path, { method, data });
      const anonymous = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
      check(`普通用户${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    // Coupon, notification and payment configuration routes used to trust the
    // role embedded in the JWT. These positive probes stay read-only or stop at
    // input validation; they never deliver mail, call Telegram or run renewals.
    const operationalReads = [
      ['/api/admin/coupons', '优惠码列表'],
      ['/api/admin/coupons/usages', '优惠码使用记录'],
      ['/api/admin/notify', '通知配置'],
      ['/api/admin/notify/logs', '通知日志'],
      ['/api/admin/config/recharge', '充值配置'],
      ['/api/admin/auto-renew', '自动续费列表'],
    ];
    for (const [path, label] of operationalReads) {
      const superResult = await api(superContext.request, path);
      const member = await api(memberContext.request, path);
      const media = await api(mediaContext.request, path);
      const anonymous = await fetch(`${BASE}${path}`);
      check(`超级管理员可读取${label}`, superResult.status === 200, `status=${superResult.status}`);
      check(`普通用户读取${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员读取${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录读取${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    const operationalValidationProbes = [
      ['GET', '/api/admin/check-username', undefined, '用户名可用性检查'],
      ['GET', '/api/admin/check-invite-code', undefined, '邀请码检查'],
      ['GET', '/api/admin/coupons/0', undefined, '优惠码详情'],
      ['PUT', '/api/admin/coupons/0', {}, '修改优惠码'],
      ['DELETE', '/api/admin/coupons/0', undefined, '删除优惠码'],
      ['POST', '/api/admin/test-email', {}, '测试邮件'],
    ];
    for (const [method, path, data, label] of operationalValidationProbes) {
      const superResult = await api(superContext.request, path, {
        method,
        ...(data === undefined ? {} : { data }),
      });
      check(`超级管理员${label}通过鉴权后进入参数校验`, superResult.status === 400 || superResult.status === 404, `status=${superResult.status}`);
      const member = await api(memberContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const media = await api(mediaContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const anonymous = await fetch(`${BASE}${path}`, {
        method,
        ...(data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
      });
      check(`普通用户${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    const operationalWriteGuards = [
      ['PUT', '/api/admin/notify/templates', {}, '保存通知模板'],
      ['POST', '/api/admin/notify', {}, '运行通知任务'],
      ['POST', '/api/admin/test-telegram', {}, 'Telegram 测试消息'],
      ['POST', '/api/admin/telegram-webhook', {}, '注册 Telegram Webhook'],
      ['DELETE', '/api/admin/telegram-webhook', undefined, '移除 Telegram Webhook'],
      ['POST', '/api/admin/email-alerts', undefined, '运行邮件提醒扫描'],
      ['POST', '/api/admin/config/recharge', {}, '保存充值配置'],
      ['POST', '/api/admin/auto-renew', undefined, '运行自动续费'],
    ];
    for (const [method, path, data, label] of operationalWriteGuards) {
      const member = await api(memberContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const media = await api(mediaContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const anonymous = await fetch(`${BASE}${path}`, {
        method,
        ...(data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
      });
      check(`普通用户${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    const mediaMe = await api(mediaContext.request, '/api/auth/me');
    check(
      '/api/auth/me 返回 admin/media',
      mediaMe.status === 200 && mediaMe.body?.user?.role === 'admin' && mediaMe.body?.user?.adminRole === 'media',
      JSON.stringify(mediaMe.body?.user && { role: mediaMe.body.user.role, adminRole: mediaMe.body.user.adminRole })
    );

    const allowed = [
      ['/api/admin/notices', '公告'],
      ['/api/admin/docs', '教程'],
      ['/api/admin/doc-categories', '教程分类'],
      ['/api/admin/media-assets', '媒体资产'],
    ];
    for (const [path, label] of allowed) {
      const result = await api(mediaContext.request, path);
      check(`媒体管理员可访问${label}接口`, result.status === 200, `status=${result.status}`);
    }

    const denied = [
      ['/api/admin/dashboard', '仪表盘'],
      ['/api/admin/users', '用户'],
      ['/api/admin/backup', '备份'],
      ['/api/admin/settings', '设置'],
      ['/api/admin/orders', '订单'],
      ['/api/admin/payments', '支付'],
      ['/api/admin/uhd-status', '上游状态'],
      ['/api/admin/health', '健康检查'],
      ['/api/admin/security-events', '安全事件'],
    ];
    for (const [path, label] of denied) {
      const result = await api(mediaContext.request, path);
      check(`媒体管理员被拒绝访问${label}接口`, result.status === 403, `status=${result.status}`);
    }

    const memberDenied = await api(memberContext.request, '/api/admin/notices');
    check('普通用户访问后台接口返回 403', memberDenied.status === 403, `status=${memberDenied.status}`);
    const anonymous = await fetch(`${BASE}/api/admin/notices`);
    check('未登录访问后台接口返回 401', anonymous.status === 401, `status=${anonymous.status}`);

    const expiredIds = await api(superContext.request, '/api/admin/users/expired-ids');
    const expiredKeys = expiredIds.body && typeof expiredIds.body === 'object'
      ? Object.keys(expiredIds.body).sort()
      : [];
    check('超级管理员可读取已到期用户 ID', expiredIds.status === 200
      && expiredKeys.join(',') === 'count,ids,ok'
      && expiredIds.body?.ok === true
      && Array.isArray(expiredIds.body?.ids)
      && expiredIds.body.ids.every(Number.isSafeInteger)
      && expiredIds.body.count === expiredIds.body.ids.length, `status=${expiredIds.status}`);
    check('已到期用户 ID 接口只投影到期非管理员',
      expiredIds.body?.ids?.includes(userIdByName.get('expired'))
      && !expiredIds.body?.ids?.includes(userIdByName.get('active'))
      && !expiredIds.body?.ids?.includes(userIdByName.get('super'))
      && !expiredIds.body?.ids?.includes(userIdByName.get('media')));

    const memberExpiredIds = await api(memberContext.request, '/api/admin/users/expired-ids');
    const mediaExpiredIds = await api(mediaContext.request, '/api/admin/users/expired-ids');
    const anonExpiredIds = await fetch(`${BASE}/api/admin/users/expired-ids`);
    check('普通用户读取已到期用户 ID 返回 403', memberExpiredIds.status === 403, `status=${memberExpiredIds.status}`);
    check('媒体管理员读取已到期用户 ID 返回 403', mediaExpiredIds.status === 403, `status=${mediaExpiredIds.status}`);
    check('未登录读取已到期用户 ID 返回 401', anonExpiredIds.status === 401, `status=${anonExpiredIds.status}`);

    const cappedUsers = await api(superContext.request, '/api/admin/users?page=0&pageSize=10000');
    check('用户列表分页输入有界', cappedUsers.status === 200
      && cappedUsers.body?.page === 1
      && cappedUsers.body?.pageSize === 200
      && Array.isArray(cappedUsers.body?.list)
      && cappedUsers.body.list.length <= 200, `status=${cappedUsers.status} page=${cappedUsers.body?.page} pageSize=${cappedUsers.body?.pageSize}`);

    // Latest user/operations routes now resolve the database role on every
    // request. Read surfaces can be exercised safely while all outbound calls
    // are held by the upstream circuit breaker; mutation surfaces only need the
    // two rejected roles because a super-admin probe would either alter data or
    // start a full sync.
    const latestAdminReads = [
      ['/api/admin/users/2147483647', '单个用户 404 契约', (result) => result.status === 404],
      ['/api/admin/users/frequent-agents', '常用代理列表', (result) => result.status === 200 && Array.isArray(result.body?.list)],
      ['/api/admin/dashboard', '仪表盘', (result) => result.status === 200 && result.body?.stats && Array.isArray(result.body?.recentUsers)],
    ];
    for (const [path, label, validate] of latestAdminReads) {
      const superResult = await api(superContext.request, path);
      const member = await api(memberContext.request, path);
      const media = await api(mediaContext.request, path);
      const anonymous = await fetch(`${BASE}${path}`);
      check(`超级管理员可读取${label}`, validate(superResult), `status=${superResult.status}`);
      check(`普通用户读取${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员读取${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录读取${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    const memberList = await api(superContext.request, '/api/admin/members?page=1&pageSize=1');
    const memberListMember = await api(memberContext.request, '/api/admin/members?page=1&pageSize=1');
    const memberListMedia = await api(mediaContext.request, '/api/admin/members?page=1&pageSize=1');
    const memberListAnonymous = await fetch(`${BASE}/api/admin/members?page=1&pageSize=1`);
    check('超级管理员可读取团队成员且熔断时回退本地镜像',
      memberList.status === 200
      && memberList.body?.source === 'local'
      && memberList.body?.degraded === true
      && Array.isArray(memberList.body?.list)
      && memberList.body.page === 1
      && memberList.body.pageSize === 1,
      `status=${memberList.status} source=${memberList.body?.source}`);
    check('普通用户读取团队成员返回 403', memberListMember.status === 403, `status=${memberListMember.status}`);
    check('媒体管理员读取团队成员返回 403', memberListMedia.status === 403, `status=${memberListMedia.status}`);
    check('未登录读取团队成员返回 401', memberListAnonymous.status === 401, `status=${memberListAnonymous.status}`);

    const latestAdminGuards = [
      ['GET', '/api/admin/health', undefined, '健康检查'],
      ['GET', '/api/admin/tickets', undefined, '后台工单列表'],
      ['GET', '/api/admin/tickets/2147483647', undefined, '后台工单详情'],
      ['POST', '/api/admin/tickets/2147483647', {}, '回复工单'],
      ['PUT', '/api/admin/tickets/2147483647', {}, '更新工单状态'],
      ['PUT', '/api/admin/users', {}, '更新用户'],
      ['POST', '/api/admin/users', {}, '创建用户'],
      ['DELETE', '/api/admin/users', {}, '批量删除用户'],
      ['PUT', '/api/admin/users/0', {}, '更新单个用户'],
      ['DELETE', '/api/admin/users/0', undefined, '删除单个用户'],
      ['POST', '/api/admin/sync-users', undefined, '同步用户'],
      ['POST', '/api/admin/members', {}, '创建团队成员'],
      ['POST', '/api/admin/media-requests/title-blocks/list', {}, '标题限制列表'],
      ['PUT', '/api/admin/media-requests/title-blocks', {}, '创建标题限制'],
      ['DELETE', '/api/admin/media-requests/title-blocks', {}, '删除标题限制'],
      ['POST', '/api/admin/media-requests/user-restrictions/list', {}, '用户限制列表'],
      ['PUT', '/api/admin/media-requests/user-restrictions/2147483647', {}, '创建用户限制'],
      ['DELETE', '/api/admin/media-requests/user-restrictions/2147483647', undefined, '删除用户限制'],
      ['POST', '/api/admin/media-requests/items/2147483647/status', {}, '更新媒体请求状态'],
      ['DELETE', '/api/admin/media-requests/items/2147483647', undefined, '删除媒体请求项'],
      ['DELETE', '/api/admin/media-requests/topics/2147483647', undefined, '删除媒体请求主题'],
    ];
    for (const [method, path, data, label] of latestAdminGuards) {
      const member = await api(memberContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const media = await api(mediaContext.request, path, { method, ...(data === undefined ? {} : { data }) });
      const anonymous = await fetch(`${BASE}${path}`, {
        method,
        ...(data === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
      });
      check(`普通用户${label}返回 403`, member.status === 403, `status=${member.status}`);
      check(`媒体管理员${label}返回 403`, media.status === 403, `status=${media.status}`);
      check(`未登录${label}返回 401`, anonymous.status === 401, `status=${anonymous.status}`);
    }

    const memberCreateValidation = await api(superContext.request, '/api/admin/members', {
      method: 'POST',
      data: {},
    });
    check('超级管理员创建团队成员通过鉴权后进入参数校验',
      memberCreateValidation.status === 400,
      `status=${memberCreateValidation.status}`);

    const mediaRequestLists = [
      ['/api/admin/media-requests/title-blocks/list', '标题限制列表', (result) => result.status === 200 && result.body?.ok === true],
      ['/api/admin/media-requests/user-restrictions/list', '用户限制列表', (result) => result.status === 200 && result.body?.ok === true],
    ];
    for (const [path, label, validate] of mediaRequestLists) {
      const superResult = await api(superContext.request, path, { method: 'POST', data: {} });
      check(`超级管理员可读取${label}`, validate(superResult), `status=${superResult.status}`);
    }

    const ticketList = await api(superContext.request, '/api/admin/tickets?page=1&pageSize=1');
    check('超级管理员可读取后台工单列表',
      ticketList.status === 200 && Array.isArray(ticketList.body?.list) && ticketList.body?.stats,
      `status=${ticketList.status}`);

    const mediaPage = await mediaContext.newPage();
    await mediaPage.goto(`${BASE}/${adminBase}/media-assets`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // Admin pages use the shared shell's header span for the route title; the
    // media-assets content itself intentionally starts with h2/h3 cards rather
    // than adding a duplicate h1. Wait on the actual page landmark and content.
    await mediaPage.locator('main').waitFor({ timeout: 20000 });
    const mediaMainText = await mediaPage.locator('main').innerText();
    check('媒体管理员可打开媒体资产页', mediaMainText.includes('影片与剧集'), mediaMainText.slice(0, 800));
    check('媒体资产页展示配置说明', mediaMainText.includes('配置播放版本、技术参数和外挂字幕'), mediaMainText.slice(0, 800));
    await mediaPage.locator('aside nav').getByText('媒体资产', { exact: true }).waitFor({ timeout: 20000 });
    const mediaMenuText = await mediaPage.locator('aside nav').innerText();
    check('媒体管理员菜单包含允许项', ['媒体资产', '公告管理', '教程管理'].every((text) => mediaMenuText.includes(text)), JSON.stringify(mediaMenuText));
    check('媒体管理员菜单不包含越权项', ['仪表盘', '用户列表', '数据备份', '系统配置', '支付配置'].every((text) => !mediaMenuText.includes(text)), JSON.stringify(mediaMenuText));
    check('媒体管理员不请求上游状态', (await mediaPage.evaluate(() => performance.getEntriesByType('resource').every((entry) => !entry.name.includes('/api/admin/uhd-status')))));

    await mediaPage.goto(`${BASE}/${adminBase}/users`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await mediaPage.waitForURL((url) => url.pathname === `/${adminBase}/media-assets`, { timeout: 20000 });
    check('媒体管理员直接访问用户页会跳回允许页面', mediaPage.url().endsWith(`/${adminBase}/media-assets`), mediaPage.url());

    const superPage = await superContext.newPage();
    await superPage.goto(`${BASE}/${adminBase}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await superPage.locator('main').waitFor({ timeout: 20000 });
    await superPage.locator('aside nav').getByText('用户列表', { exact: true }).waitFor({ timeout: 20000 });
    const superMenuText = await superPage.locator('aside nav').innerText();
    check('超级管理员仍显示完整后台菜单', ['仪表盘', '用户列表', '媒体资产', '公告管理', '教程管理', '系统配置'].every((text) => superMenuText.includes(text)), JSON.stringify(superMenuText));
    check('超级管理员仍可访问仪表盘接口', (await api(superContext.request, '/api/admin/dashboard')).status === 200);

    // A deleted Session row must invalidate the cookie JWT immediately. The
    // proxy checks the row before the route handler, so a 401 here proves the
    // existing cookie cannot survive an explicit per-device revoke.
    const superSessions = db
      .prepare('SELECT id FROM Session WHERE userId = ? AND credentialType = ?')
      .all(userIdByName.get('super'), 'platform');
    check('超级管理员存在可撤销的本地会话', superSessions.length === 1, `sessions=${superSessions.length}`);
    db.prepare('DELETE FROM Session WHERE userId = ? AND credentialType = ?')
      .run(userIdByName.get('super'), 'platform');
    const revokedPlans = await api(superContext.request, '/api/admin/plans');
    check('删除 Session 后旧 JWT 立即失效', revokedPlans.status === 401, `status=${revokedPlans.status}`);

    await mediaPage.close().catch(() => undefined);
    await superPage.close().catch(() => undefined);
    checkUpstreamIsolation({ logStart, check, allowMissingLog: true });
  } finally {
    await browser?.close().catch(() => undefined);
    browser = null;
  }

  db.close();
}

main()
  .catch((error) => {
    failures += 1;
    console.error('admin role access e2e crashed:', error);
  })
  .finally(async () => {
    try {
      const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
      cleanup(db);
      db.close();
    } catch (error) {
      console.error('admin role access cleanup failed:', error);
    }
    await browser?.close().catch(() => undefined);
    releaseUpstreamBlock();
    console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
