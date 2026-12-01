#!/usr/bin/env node
/**
 * Browser-free regression harness for the panel.
 *
 * Verifies public pages, public APIs, authorization enforcement, admin APIs, the
 * deep health self-check, and a couple of end-to-end sub-scripts (see
 * runE2EChecks). Exits non-zero on any failure so it can gate work.
 *
 * Usage:
 *   PANEL_ADMIN_USER=... PANEL_ADMIN_PASS=... node scripts/verify.mjs
 *
 * Env:
 *   PANEL_BASE_URL   default http://127.0.0.1:5001
 *   PANEL_ADMIN_USER admin username (omit to run unauthenticated checks only)
 *   PANEL_ADMIN_PASS admin password
 *   PANEL_TOKEN      existing session token; skips login when provided so
 *                    credentials never need to be passed to this script
 *   UPSTREAM_ALLOW   set to 1 to let the health probes reach the real upstream
 *                    (default: blocked, see the circuit-breaker note below)
 *
 * Credentials are read from the environment only; never hardcode or log them.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireUpstreamBlock, logMark, readLogDelta, UPSTREAM_BLOCK_MARKER } from './lib/upstream-guard.mjs';
import { waitForDevServer } from './lib/dev-nav.mjs';
import { warmPaths } from './lib/warm-routes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const BASE_URL = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const ADMIN_USER = process.env.PANEL_ADMIN_USER || '';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || '';

const ERROR_MARKERS = /出错了|应用错误|Application error|Internal Server Error/i;
const DEV_LOG = '/tmp/panel-dev.log';

/**
 * 上游熔断闸门。verify 的 admin:api / health 组会打 /api/admin/dashboard、
 * /api/admin/health、/api/admin/sync-users 这些**服务端直发上游**的接口，而
 * health 的三个探针天生断言「上游可达」——与「跑测期间零触达上游」正面冲突。
 *
 * 解法不是把探针断言关掉（那等于放弃体检），而是让它在熔断态下改断言
 * 「探针如实报 fail，且失败原因里带着闸门痕迹」：真连上游、或把不可达吞成
 * ok（撒谎），都会被抓出来。只有确认真要测上游连通性时才 UPSTREAM_ALLOW=1。
 */
const UPSTREAM_ALLOW = process.env.UPSTREAM_ALLOW === '1';
/** 熔断态下唯一允许失败的探针；其余（database/backups）失败一律当真故障。 */
const UPSTREAM_HEALTH_CHECKS = ['upstream', 'teamTraffic', 'customerMirror'];
let releaseUpstreamBlock = () => undefined;
let adminChecksRan = false;
// Foreground dev servers often leave a stale /tmp/panel-dev.log without
// appending their current stdout. Keep the run's byte offset available to
// health checks so an old file is not mistaken for current evidence.
let verifyLogStart = 0;

const results = [];
let failures = 0;

function record(group, name, pass, detail) {
  results.push({ group, name, pass, detail });
  if (!pass) failures += 1;
}

/** Minimal cookie jar: Node's fetch has no built-in cookie handling. */
function collectCookies(response, jar) {
  const raw = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  for (const entry of raw) {
    const [pair] = entry.split(';');
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
  }
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

/**
 * dev server 的内存看门狗会在长跑期间自杀重启（Next dev 专有行为，详见
 * scripts/lib/dev-nav.mjs 顶部说明）。verify 的 HTTP 检查同样会撞上：重启窗口里
 * `fetch` 抛 `TypeError: fetch failed`，cause 是 `connect ECONNREFUSED
 * 127.0.0.1:5001`——2026-09-18 的全量跑就这样死在 `checkOrderDetail`
 * （exit=2，已测的 90 多条结果全部丢掉）。
 *
 * 页面导航有 gotoResilient，这里是它的 fetch 版，同一条原则：**只重试连接层
 * 错误**。HTTP 4xx/5xx、超时、断言失败一律照抛/照记，绝不把真故障洗成"网络抖动"。
 *
 * 幂等性分级：GET 可以放心重试。写请求（POST/PUT/DELETE）只在 ECONNREFUSED 时
 * 重试——TCP 连接从未建立，请求体必然没送达服务器，不存在重复写入；若是
 * ECONNRESET（连接建过、服务端可能已处理一半），宁可让这一条红，也不冒制造
 * 孤儿数据的风险（例如 checkPlanConfig 里创建后又删不掉的套餐行）。
 */
const RETRYABLE_NET_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ECONNABORTED', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
]);

/** undici 把真实原因挂在 cause 链上，逐层找可识别的 errno/code。 */
function netErrorCode(error) {
  for (let node = error, depth = 0; node && depth < 4; depth += 1) {
    const code = node.code || (typeof node.errno === 'string' ? node.errno : null);
    if (code && RETRYABLE_NET_CODES.has(String(code))) return String(code);
    node = node.cause;
  }
  return null;
}

async function callOnce(path, { method = 'GET', jar, body } = {}) {
  const headers = {};
  if (jar && jar.size) headers.cookie = cookieHeader(jar);
  if (body !== undefined) headers['content-type'] = 'application/json';

  const response = await fetch(BASE_URL + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  if (jar) collectCookies(response, jar);

  const text = await response.text();
  return { status: response.status, text };
}

/**
 * 服务器真起不来时的全局熔断。
 *
 * 没有它，"等服务器回来"会变成灾难：waitForDevServer 每轮 ping 死端口会立即
 * ECONNREFUSED 再 sleep 1s，等满超时才返回 false，而 verify 有 100+ 条 HTTP 检查
 * ——每条都等一遍就是几十分钟的空转（2026-09-18 实测：死端口跑 3 分钟才走到第 2 条）。
 * 一旦确认等不到，就记下"服务器已死"，后续检查直接快速失败，让脚本尽快给出
 * 一份如实的红名单，而不是挂在那里烧 CPU。
 */
let serverUnreachable = false;
/** 重启窗口通常 3-5s，冷编译久一些；60s 足够，且失败时也只卡这一次。 */
const DEV_SERVER_WAIT_MS = 60000;

async function call(path, options = {}) {
  const method = options.method || 'GET';
  const attempts = method === 'GET' ? 3 : 2;
  for (let attempt = 1; ; attempt += 1) {
    if (serverUnreachable) {
      throw new Error(`dev-server 不可达（${BASE_URL}），已跳过等待：${method} ${path}`);
    }
    try {
      return await callOnce(path, { ...options, method });
    } catch (error) {
      const code = netErrorCode(error);
      // 非连接层错误、或写请求遇到"可能已送达"的错误：照抛。
      if (!code || attempt >= attempts || (method !== 'GET' && code !== 'ECONNREFUSED')) throw error;
      console.log(`! dev-server 重启窗口：${method} ${path} -> ${code}，等它回来（第 ${attempt} 次重试）`);
      const back = await waitForDevServer(BASE_URL, { timeoutMs: DEV_SERVER_WAIT_MS });
      if (!back) {
        serverUnreachable = true;
        throw new Error(`dev-server 在 ${DEV_SERVER_WAIT_MS / 1000}s 内没有回来（${BASE_URL}）：${method} ${path}`);
      }
    }
  }
}

const PUBLIC_PAGES = ['/', '/pricing', '/docs', '/login', '/signup', '/forgot-password', '/unsubscribe'];

const PUBLIC_APIS = [
  '/api/ping',
  '/api/public/config',
  '/api/public/plans',
  '/api/public/notices',
  '/api/public/tutorials',
  '/api/public/media-lines',
];

const PROTECTED_GETS = [
  '/api/admin/dashboard',
  '/api/admin/health',
  '/api/admin/uhd-status',
  '/api/admin/backup',
  '/api/admin/users',
  '/api/admin/members',
  '/api/admin/plans',
  '/api/admin/docs',
  '/api/admin/settings',
  '/api/admin/notices',
  '/api/admin/orders',
  '/api/admin/orders/1',
  '/api/admin/payment-logs',
  '/api/admin/tickets',
  // 工单详情两侧都要在未登录时挡住：先鉴权，再谈 id 是否存在。
  '/api/admin/tickets/999999',
  '/api/support/tickets/999999',
  '/api/admin/payments',
  '/api/admin/agents',
  '/api/admin/referrals',
  '/api/admin/commissions',
  '/api/admin/withdrawals',
  '/api/admin/agents/export?type=conversion',
  '/api/admin/agents/export?type=consumption',
  '/api/admin/redeem-codes/export',
  '/api/admin/coupons',
  '/api/admin/coupons/1',
  '/api/admin/coupons/usages',
  '/api/admin/auto-renew',
  '/api/admin/notify',
  '/api/admin/notify/logs',
  '/api/agent/stats',
  '/api/agent/purchase',
  '/api/redeem/my-codes',
  '/api/auth/me',
  '/api/user/devices',
  '/api/user/invites',
  '/api/user/commissions',
  '/api/user/withdraw',
  '/api/team/members',
];

const PROTECTED_WRITES = [
  ['POST', '/api/admin/sync-users'],
  ['POST', '/api/admin/backup'],
  ['POST', '/api/admin/notices'],
  ['POST', '/api/admin/settings'],
  ['POST', '/api/admin/uhd-config'],
  ['POST', '/api/admin/media-requests/title-blocks/list'],
  ['POST', '/api/admin/media-requests/user-restrictions/list'],
  ['POST', '/api/admin/auto-renew'],
  ['POST', '/api/user/auto-renew'],
  ['POST', '/api/user/security/flows'],
  ['POST', '/api/user/totp/initiate'],
  ['POST', '/api/shop/purchase'],
  ['POST', '/api/shop/switch'],
  ['POST', '/api/agent/purchase'],
  ['POST', '/api/recharge'],
  ['POST', '/api/redeem'],
  ['POST', '/api/support/tickets'],
  ['POST', '/api/support/tickets/999999'],
  ['PUT', '/api/support/tickets/999999'],
  ['POST', '/api/admin/tickets/999999'],
  ['PUT', '/api/admin/tickets/999999'],
  ['POST', '/api/media-requests'],
  ['PUT', '/api/auth/profile'],
  ['POST', '/api/user/withdraw'],
  ['PUT', '/api/admin/withdrawals/1'],
  ['POST', '/api/admin/payment-logs/1/retry'],
  ['POST', '/api/admin/redeem-codes/batch'],
  ['PUT', '/api/admin/notify/templates'],
  ['POST', '/api/admin/notify'],
  ['POST', '/api/admin/coupons'],
  ['PUT', '/api/admin/coupons/1'],
  ['DELETE', '/api/admin/coupons/1'],
  // Active sessions card + platform API key creation.
  ['PATCH', '/api/user/devices/does-not-exist'],
  ['DELETE', '/api/user/devices/does-not-exist'],
  ['PATCH', '/api/user/devices/does-not-exist/lock'],
  ['POST', '/api/user/api-keys'],
  // Telegram recovery-channel bind / unbind: binding proves password + a
  // recovery code inline (single-screen dialog), unbinding still runs a flow.
  ['POST', '/api/user/telegram/bind-link'],
  ['POST', '/api/user/telegram/unbind'],
];

const ADMIN_PAGES = [
  '/user',
  '/user/agent',
  '/admin',
  '/admin/agents',
  '/admin/notices',
  '/admin/payments',
  '/admin/products',
  '/admin/redeem-codes',
  '/admin/redeem-records',
  '/admin/traffic',
  '/admin/users',
  '/admin/members',
  '/admin/orders',
  '/admin/requests',
  '/admin/backup',
  '/admin/coupons',
  '/admin/referrals',
  '/admin/settings',
  '/admin/tutorials',
  '/user/help/media-requests/title-blocks',
  '/user/help/media-requests/user-restrictions',
];

/**
 * `admin_path` 生效时，外部页面 URL 使用自定义前缀，内部仍 rewrite 到
 * `/admin/*`；API 路径不受影响。页面断言必须跟随设置走，否则旧 `/admin/*`
 * 的 308 会被 `checkPages` 当成页面本身，真实后台页面反而从未被检查。
 */
function externalAdminPages(adminPath) {
  const prefix = `/${adminPath}`;
  return ADMIN_PAGES.map((page) => {
    if (page === '/admin') return prefix;
    if (page.startsWith('/admin/')) return `${prefix}${page.slice('/admin'.length)}`;
    return page;
  });
}

/** 与 lib/admin-path.ts 的 normalizeAdminPath 保持同一组保留路径。 */
const RESERVED_ADMIN_PATHS = new Set([
  'api', 'login', 'register', 'signup', 'forgot-password', 'user', 'stream',
  'pricing', 'speed', 'docs', 'pub', 'browser', 'unsubscribe', 'admin', '_next',
]);

function normalizeAdminPathForVerify(raw) {
  const value = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  return /^[a-z0-9_-]{1,64}$/i.test(value) && !RESERVED_ADMIN_PATHS.has(value.toLowerCase())
    ? value
    : 'admin';
}

async function resolveAdminPath(jar) {
  const { status, text } = await call('/api/admin/site-config', { jar });
  if (status !== 200) {
    record('admin:path', '读取 admin_path', false, `status=${status}`);
    return 'admin';
  }

  let raw = '';
  try {
    raw = String(JSON.parse(text)?.admin_path ?? '');
  } catch {
    record('admin:path', '解析 admin_path', false, 'site-config 响应不是 JSON');
    return 'admin';
  }
  const normalized = raw.trim().replace(/^\/+|\/+$/g, '');
  const path = normalizeAdminPathForVerify(normalized);
  record('admin:path', '读取 admin_path', true, `path=${path}${path !== normalized ? ` raw=${JSON.stringify(raw)}` : ''}`);
  return path;
}

/** 登录后补齐自定义后台页面的编译，避免断言期间首个访问触发 dev 重编译竞态。 */
async function warmAdminPagesOnce(jar, pages, adminPath) {
  if (adminPath === 'admin') return;
  const scoped = pages.filter((page) => page === `/${adminPath}` || page.startsWith(`/${adminPath}/`));
  await warmPaths(BASE_URL, scoped, { headers: { cookie: cookieHeader(jar) } });
  console.log(`后台路径预热完成：${scoped.length} 条 /${adminPath} 页面已编译\n`);
}

const ADMIN_APIS = [
  '/api/admin/dashboard',
  '/api/admin/uhd-status',
  '/api/admin/backup',
  '/api/admin/backup/config',
  '/api/admin/users',
  '/api/admin/users/expired-ids',
  '/api/admin/users/export',
  '/api/admin/users/frequent-agents',
  '/api/admin/members',
  '/api/admin/plans',
  '/api/admin/docs',
  '/api/admin/doc-categories',
  '/api/admin/settings',
  '/api/admin/site-config',
  '/api/admin/notices',
  '/api/admin/orders',
  '/api/admin/payment-logs',
  '/api/admin/tickets',
  '/api/admin/redeem-codes',
  '/api/admin/redeem-codes/export',
  '/api/admin/coupons?page=1&pageSize=5',
  '/api/admin/coupons/usages?page=1&page_size=5',
  '/api/admin/payments',
  '/api/admin/agents',
  '/api/admin/referrals',
  '/api/admin/commissions',
  '/api/admin/agents/export?type=conversion',
  '/api/admin/agents/export?type=consumption',
  '/api/admin/withdrawals',
  '/api/admin/notify',
  '/api/admin/notify/logs?page=1&pageSize=5',
  '/api/admin/users?page=1&pageSize=5&filter=expiring&expiringDays=7',
  '/api/team/members',
  '/api/user/invites',
  '/api/user/commissions',
  '/api/user/withdraw',
  '/api/media-requests',
  '/api/auth/me',
];

async function checkPages(group, pages, jar) {
  for (const page of pages) {
    try {
      const { status, text } = await call(page, { jar });
      const hasErrorMarker = ERROR_MARKERS.test(text);
      // 307 on an auth page while logged in is correct behaviour, not a failure.
      const ok = (status === 200 && !hasErrorMarker) || status === 307;
      record(group, page, ok, `status=${status}${hasErrorMarker ? ' error-marker-present' : ''} bytes=${text.length}`);
    } catch (error) {
      record(group, page, false, error.message);
    }
  }
}

async function checkApis(group, paths, jar, expectStatus = 200) {
  for (const path of paths) {
    try {
      const { status } = await call(path, { jar });
      record(group, path, status === expectStatus, `status=${status} expected=${expectStatus}`);
    } catch (error) {
      record(group, path, false, error.message);
    }
  }
}

/** Order detail is only reachable for a real id, so resolve one from the list first. */
async function checkOrderDetail(jar) {
  const { status, text } = await call('/api/admin/orders?page=1&pageSize=1', { jar });
  if (status !== 200) {
    record('admin:api', '/api/admin/orders/:id', false, `list status=${status}`);
    return;
  }
  let firstId = null;
  try {
    const parsed = JSON.parse(text);
    firstId = parsed.list?.[0]?.id ?? null;
  } catch {
    firstId = null;
  }
  if (firstId === null) {
    record('admin:api', '/api/admin/orders/:id', true, 'skipped: no orders in database');
    return;
  }
  const detail = await call(`/api/admin/orders/${firstId}`, { jar });
  let hasLogs = false;
  try {
    const body = JSON.parse(detail.text);
    hasLogs = Boolean(body.order) && Array.isArray(body.logs);
  } catch {
    hasLogs = false;
  }
  record('admin:api', `/api/admin/orders/${firstId}`, detail.status === 200 && hasLogs,
    `status=${detail.status} expected=200 with order+logs`);
}

/**
 * Notification config drives the admin reminder dialog: templates, variable
 * list, de-dup window and per-channel readiness must all be present, otherwise
 * the operator sends blind.
 */
async function checkNotifyConfig(jar) {
  const { status, text } = await call('/api/admin/notify', { jar });
  if (status !== 200) {
    record('admin:api', '/api/admin/notify payload', false, `status=${status}`);
    return;
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch (error) {
    record('admin:api', '/api/admin/notify payload', false, `unparseable: ${error.message}`);
    return;
  }
  const hasTemplates = Boolean(body.templates?.expiring?.subject && body.templates?.expiring?.body
    && body.templates?.expired?.subject && body.templates?.expired?.body);
  const hasMeta = Array.isArray(body.variables) && body.variables.length >= 9
    && Array.isArray(body.channels) && body.channels.includes('email') && body.channels.includes('telegram')
    && Number.isFinite(body.dedupHours)
    && typeof body.channelReady?.email === 'boolean' && typeof body.channelReady?.telegram === 'boolean';
  record('admin:api', '/api/admin/notify payload', hasTemplates && hasMeta,
    `templates=${hasTemplates} meta=${hasMeta} dedupHours=${body.dedupHours} channels=${JSON.stringify(body.channels)}`);

  const stats = await call('/api/admin/users?page=1&pageSize=5&filter=expiring&expiringDays=7', { jar });
  let statsBody = null;
  try { statsBody = JSON.parse(stats.text); } catch { /* fall through */ }
  const hasStats = stats.status === 200 && Array.isArray(statsBody?.list)
    && ['expired', 'expiring', 'active', 'never'].every((k) => Number.isFinite(statsBody?.lifecycleStats?.[k]))
    && statsBody?.lifecycleStats?.expiringDays === 7;
  record('admin:api', '/api/admin/users lifecycleStats', hasStats,
    `status=${stats.status} stats=${JSON.stringify(statsBody?.lifecycleStats)}`);
}

/**
 * The flow bootstrap must accept `api_key_create` (the sessions card relies on
 * it) and reject anything outside the whitelist with upstream's `无效参数`.
 */
async function checkFlowPurposes(jar) {
  for (const [purpose, allowed] of [
    ['password_change', true],
    ['recovery_channel_change', true],
    ['api_key_create', true],
    ['telegram_unbind', true],
    ['delete_account', false],
    ['', false],
  ]) {
    try {
      const { status, text } = await call('/api/user/security/flows', {
        method: 'POST', jar, body: { purpose },
      });
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { /* non-JSON */ }
      const rejected = status === 400 && parsed?.error === '无效参数';
      // An allowed purpose may still fail for account-specific reasons (no email
      // bound, flow quota); what matters is that it is not a whitelist rejection.
      const ok = allowed ? status !== 400 || !rejected : rejected;
      record('authz:flow-purpose', `purpose=${purpose || '(empty)'}`, ok,
        `status=${status} body=${text.slice(0, 90)}`);
    } catch (error) {
      record('authz:flow-purpose', `purpose=${purpose}`, false, error.message);
    }
  }
}

async function checkUnauthorized() {
  for (const path of PROTECTED_GETS) {
    try {
      const { status } = await call(path);
      const ok = status === 401 || status === 403;
      record('authz:get', path, ok, `status=${status} (must be 401/403)`);
    } catch (error) {
      record('authz:get', path, false, error.message);
    }
  }

  for (const [method, path] of PROTECTED_WRITES) {
    try {
      const { status } = await call(path, { method, body: {} });
      // 400 means validation ran before auth; still not a data leak, but flag it.
      const ok = status === 401 || status === 403 || status === 405;
      record('authz:write', `${method} ${path}`, ok, `status=${status} (must be 401/403/405)`);
    } catch (error) {
      record('authz:write', `${method} ${path}`, false, error.message);
    }
  }
}

async function login() {
  const existingToken = process.env.PANEL_TOKEN || '';
  if (existingToken) {
    const jar = new Map([['token', existingToken]]);
    const { status } = await call('/api/auth/me', { jar });
    if (status === 200) {
      record('login', 'PANEL_TOKEN session', true, 'reused existing token, /api/auth/me=200');
      return jar;
    }
    record('login', 'PANEL_TOKEN session', false, `token rejected, /api/auth/me=${status}`);
    return null;
  }

  if (!ADMIN_USER || !ADMIN_PASS) return null;

  const jar = new Map();
  const { status, text } = await call('/api/auth/login', {
    method: 'POST',
    jar,
    body: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: false },
  });

  if (status !== 200 || !jar.has('token')) {
    record('login', 'POST /api/auth/login', false, `status=${status} cookie=${jar.has('token')} body=${text.slice(0, 120)}`);
    return null;
  }

  let role = 'unknown';
  try {
    role = JSON.parse(text)?.user?.role ?? 'unknown';
  } catch {
    /* body shape is not critical here */
  }
  record('login', 'POST /api/auth/login', true, `status=200 role=${role}`);
  return jar;
}

async function checkHealth(jar) {
  const { status, text } = await call('/api/admin/health', { jar });
  if (status !== 200) {
    record('health', 'GET /api/admin/health', false, `status=${status}`);
    return;
  }

  let payload;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    record('health', 'GET /api/admin/health', false, `unparseable: ${error.message}`);
    return;
  }

  if (UPSTREAM_ALLOW) {
    record('health', 'overall', payload.ok === true, `failures=${JSON.stringify(payload.failures)} warnings=${JSON.stringify(payload.warnings)}`);
  } else {
    // 熔断态：只允许上游三探针失败。database/backups 之类一旦失败就是真故障，
    // 不能被「反正上游探针会红」掩盖过去。
    const unexpected = (payload.failures || []).filter((f) => !UPSTREAM_HEALTH_CHECKS.includes(f));
    record('health', 'overall', unexpected.length === 0,
      `熔断态下只允许上游三探针失败，实得 failures=${JSON.stringify(payload.failures)}`);
  }
  for (const [name, check] of Object.entries(payload.checks || {})) {
    if (!UPSTREAM_ALLOW && UPSTREAM_HEALTH_CHECKS.includes(name)) {
      const currentLog = fs.existsSync(DEV_LOG) && fs.statSync(DEV_LOG).size > verifyLogStart;
      // The block marker is the preferred evidence when this process owns a
      // redirected dev log. With a foreground server there is no current log
      // stream to inspect, so the already-held circuit-breaker flag plus the
      // honest `fail` status is the structural evidence instead.
      const marker = String(check.detail || '').includes(UPSTREAM_BLOCK_MARKER);
      const honest = check.status === 'fail' && (marker || !currentLog);
      record('health', name, honest,
        `熔断态应为 fail + 闸门痕迹，实得 ${check.status} - ${check.detail}${currentLog ? '' : '（本轮无可用 dev 日志，采用闸门结构证据）'}`);
      continue;
    }
    record('health', name, check.status !== 'fail', `${check.status} - ${check.detail}`);
  }
}

/**
 * Plan-config write path: the console can now build family / China-optimized
 * tiers, so the API must reject every out-of-range field with its own Chinese
 * message instead of clamping, and must never delete a plan users still hold.
 * Creates one throwaway plan and always removes it.
 */
async function checkPlanConfig(jar) {
  const rejected = [
    [{ name: '' }, '请填写订阅名称'],
    [{ name: 'x'.repeat(41), price: 1, duration: 30, traffic: 0 }, '订阅名称不能超过 40 个字符'],
    [{ name: 'ZZ', price: -1, duration: 30, traffic: 0 }, '月付价格必须是不小于 0 的数字'],
    [{ name: 'ZZ', price: 1, duration: 0, traffic: 0 }, '有效期天数必须是大于 0 的整数'],
    [{ name: 'ZZ', price: 1, duration: 30, traffic: -5 }, '流量限制必须是不小于 0 的整数（GB）'],
    [{ name: 'ZZ', price: 1, duration: 30, traffic: 0, isFamily: true, memberQuota: 0 }, '代理商套餐必须设置至少 1 个下级账号数量'],
    [{ name: 'ZZ', price: 1, duration: 30, traffic: 0, isFamily: true, memberQuota: 101 }, '下级账号数量不能超过 100'],
    [{ name: 'ZZ', price: 1, duration: 30, traffic: 0, loginDeviceLimit: 0 }, '登录设备数必须是大于 0 的整数'],
    [{ name: 'ZZ', price: 1, duration: 30, traffic: 0, activeVideoDeliveryLimit: 1001 }, '并发播放数不能超过 1000'],
    [{ name: 'ZZ', price: 1, duration: 30, traffic: 0, cycle: 'week' }, '订阅周期只能是 month 或 year'],
    [{ name: 'ZZ', price: 1, yearlyPrice: 13, duration: 30, traffic: 0 }, '年付价格不能高于月付价格的 12 倍'],
    [{ name: 'ZZ', price: 1, duration: 30, traffic: 0, summary: 'y'.repeat(201) }, '套餐简介不能超过 200 个字符'],
  ];
  for (const [body, expected] of rejected) {
    const { status, text } = await call('/api/admin/plans', { method: 'POST', jar, body });
    let message = '';
    try { message = JSON.parse(text)?.error ?? ''; } catch { /* keep empty */ }
    record('admin:plans', `POST reject ${expected}`, status === 400 && message === expected, `status=${status} error=${message}`);
  }

  const name = `ZZVERIFY-${Date.now()}`;
  const created = await call('/api/admin/plans', {
    method: 'POST',
    jar,
    body: {
      name, summary: 'verify.mjs 临时套餐', price: 5, yearlyPrice: 48, duration: 30, traffic: 2048,
      features: '4K 超高清\n极速连接', isFamily: true, cnOptimized: true, memberQuota: 2,
      loginDeviceLimit: 3, activeVideoDeliveryLimit: 2, sortOrder: -1, isActive: true,
    },
  });
  let plan = null;
  try { plan = JSON.parse(created.text); } catch { /* handled below */ }
  const id = Number(plan?.id);
  const fields = ['yearlyPrice', 'summary', 'cnOptimized', 'isFamily', 'memberQuota',
    'activeVideoDeliveryLimit', 'loginDeviceLimit', 'traffic', 'features', 'duration']
    .every((key) => plan && plan[key] !== undefined);
  record('admin:plans', 'POST creates full-field plan', created.status === 200 && Number.isInteger(id) && fields,
    `status=${created.status} id=${id} fields=${fields}`);
  if (!Number.isInteger(id)) return;

  const updated = await call(`/api/admin/plans?id=${id}`, { method: 'PUT', jar, body: { yearlyPrice: 55, traffic: 0 } });
  let updatedPlan = null;
  try { updatedPlan = JSON.parse(updated.text); } catch { /* keep null */ }
  const kept = updatedPlan?.name === name && updatedPlan?.memberQuota === 2 && updatedPlan?.cnOptimized === true;
  record('admin:plans', 'PUT accepts partial fields and keeps the rest',
    updated.status === 200 && updatedPlan?.yearlyPrice === 55 && updatedPlan?.traffic === 0 && kept,
    `status=${updated.status} yearlyPrice=${updatedPlan?.yearlyPrice} traffic=${updatedPlan?.traffic} kept=${kept}`);

  const empty = await call(`/api/admin/plans?id=${id}`, { method: 'PUT', jar, body: {} });
  let emptyMessage = '';
  try { emptyMessage = JSON.parse(empty.text)?.error ?? ''; } catch { /* keep empty */ }
  record('admin:plans', 'PUT empty body -> 400', empty.status === 400 && /至少提交一个/.test(emptyMessage),
    `status=${empty.status} error=${emptyMessage}`);

  // Cross-field rules must still fire on a partial update.
  const smuggled = await call(`/api/admin/plans?id=${id}`, { method: 'PUT', jar, body: { memberQuota: 0 } });
  let smuggledMessage = '';
  try { smuggledMessage = JSON.parse(smuggled.text)?.error ?? ''; } catch { /* keep empty */ }
  record('admin:plans', 'PUT partial cannot break agent quota rule',
    smuggled.status === 400 && /代理商套餐必须设置至少 1 个下级账号数量/.test(smuggledMessage),
    `status=${smuggled.status} error=${smuggledMessage}`);

  const missing = await call('/api/admin/plans?id=999999', { method: 'PUT', jar, body: { price: 1 } });
  record('admin:plans', 'PUT missing plan -> 404', missing.status === 404, `status=${missing.status}`);
  const missingDel = await call('/api/admin/plans?id=999999', { method: 'DELETE', jar });
  record('admin:plans', 'DELETE missing plan -> 404', missingDel.status === 404, `status=${missingDel.status}`);

  // A plan someone is subscribed to must survive deletion attempts. Probe only a
  // plan id that the user list proves is in use, so a guard regression can never
  // delete a live tier.
  const [list, users] = await Promise.all([
    call('/api/admin/plans', { jar }),
    call('/api/admin/users?page=1&pageSize=200', { jar }),
  ]);
  let plans = [];
  let usedNames = new Set();
  try { plans = JSON.parse(list.text) || []; } catch { /* keep empty */ }
  try {
    for (const u of JSON.parse(users.text)?.list || []) if (u?.planName) usedNames.add(u.planName);
  } catch { /* keep empty */ }
  const subscribed = plans.find((p) => p.id !== id && usedNames.has(p.name));
  if (subscribed) {
    const guarded = await call(`/api/admin/plans?id=${subscribed.id}`, { method: 'DELETE', jar });
    let guardMessage = '';
    try { guardMessage = JSON.parse(guarded.text)?.error ?? ''; } catch { /* keep empty */ }
    record('admin:plans', `DELETE guard on plan ${subscribed.id} (${subscribed.name})`,
      guarded.status === 409 && /位用户订阅此套餐/.test(guardMessage),
      `status=${guarded.status} error=${guardMessage}`);
  } else {
    record('admin:plans', 'DELETE guard on subscribed plan', false,
      `no user-reported planName matched a plan id (names=${[...usedNames].slice(0, 4).join(',')})`);
  }

  const removed = await call(`/api/admin/plans?id=${id}`, { method: 'DELETE', jar });
  record('admin:plans', 'DELETE throwaway plan', removed.status === 200, `status=${removed.status}`);
}

/**
 * 秒级反逃逸前置：两个 sweep 的页面清单是手写的，新增路由漏进清单是静默的。
 * `--coverage-only` 只跑 `scripts/lib/app-routes.mjs` 的差集断言（不启浏览器、
 * 不种子、不写库、且在获取上游闸门之前就退出，故与 verify 自己的闸门无冲突），
 * 清单漏路由即红。放在所有 HTTP 检查之前，漏扫不会等到整轮跑完才暴露。
 */
/**
 * 注意执行时机：本函数在 `acquireUpstreamBlock()` **之后**才跑（见 main），
 * 但 `upstream-guard-selftest.mjs` 通过 `UPSTREAM_BLOCK_FLAG_PATH` 在临时文件上做
 * 所有实验，`lib/uhd.ts` 不读这个变量，所以它既不会拆掉本轮真闸门，也不会让
 * 后端误放行。
 */
/**
 * 浏览器脚本的启动参数静态闸门。
 *
 * 为什么值得一条常驻断言：这台机器开着系统代理（`scutil --proxy` 显示
 * 127.0.0.1:7897 的 HTTP/HTTPS/SOCKS 全开），Chromium 默认**继承系统代理**，而
 * 脚本里 Node 侧的 fetch 不继承。少一个 `--no-proxy-server` 的脚本会表现出
 * "接口都通、页面偶发卡死"——2026-09-19 的 email-policy-e2e 偶发超时就是这个根因，
 * 当时 21 个开浏览器的脚本里唯独它漏了这个参数，而它是唯一会偶发红的那个。
 *
 * 这类漏网只能靠人肉巡检发现，所以固化成静态检查：凡 `chromium.launch` 的脚本
 * 必须同时出现 `--no-proxy-server`。它不依赖 dev server、不启浏览器，放 coverage 组。
 */
function checkBrowserScriptArgs() {
  const offenders = [];
  let scanned = 0;
  for (const name of fs.readdirSync(HERE).filter((n) => n.endsWith('.mjs'))) {
    const source = fs.readFileSync(path.join(HERE, name), 'utf8');
    if (!/chromium\.launch/.test(source)) continue;
    scanned += 1;
    if (!/--no-proxy-server/.test(source)) offenders.push(name);
  }
  record('coverage', '浏览器脚本都带 --no-proxy-server', offenders.length === 0,
    offenders.length ? `缺少：${offenders.join(', ')}` : `已扫描 ${scanned} 个启浏览器的脚本`);
}

/**
 * 上游闸门覆盖的静态检查（与 checkBrowserScriptArgs 同一思路）。
 *
 * 为什么必须常驻：漏装闸门是**静默失败**。脚本自己的 `page.on('request')`
 * 看不见服务端直发，日志切片也不会报红（闸门没立起来，`Upstream blocked`
 * 痕迹自然也不存在），于是"零触达"断言恒绿 —— 一个坏掉的闸门和一个好用的
 * 在这一条上表现完全一样。2026-09-19 的 `invite-ui-check.mjs` 就是这样：
 * 头注写着 "no request ever reaches the real upstream"，实际第 3 段直调
 * `GET /api/team/members`，而该 route 在 app/api/team/members/route.ts:176
 * 无条件调 `uhdClient.getMembers()`，失败被空 `catch {}` 吞掉。
 *
 * 判定条件是两个（与 docs/upstream-frontend-spec.md「后台 layout 会轮询上游」一致），
 * 且都是**字面量**判定，含注释——注释里提到端点通常意味着作者知道有这个面：
 *   1. `.goto('/admin/…')`：挂载后台 layout → SystemStatus 立刻轮询 uhd-status；
 *   2. 直调下面这些端点：它们的 **GET 体内就无条件调 uhdClient**（实测真值表，
 *      见 2026-09-19 普查），不是只有写方法才出网。
 * 注意 `/api/admin/users` 不在强制表里：它的 GET 体内 0 处 uhdClient
 * （上游调用全在 PUT/POST/DELETE，424 行之后），所以 `user-lifecycle-e2e`
 * 只用 GET 是安全的，把它列进来会造成长期假红。
 */
const UPSTREAM_GATE_REQUIRED_ENDPOINTS = [
  '/api/admin/dashboard',
  '/api/admin/members',
  '/api/admin/sync-users',
  '/api/admin/uhd-status',
  '/api/members/',
  '/api/team/members',
  '/api/team/settings',
];

/**
 * 「真的立了闸门」的判定：**带字符串 label 的调用**，不是“出现过这个名字”。
 *
 * 这条口径是负向验证逼出来的。第一版写 `/acquireUpstreamBlock/.test(source)`，
 * 结果 import 那一行就满足了 —— 只导入不调用的脚本会被当成已装闸门，
 * 而注释里提到这个函数名也会自我豁免（`invite-ui-check.mjs` 的头注就写着
 * `‘acquireUpstreamBlock()’ below is what makes …`）。两者都会把漏装闸门的脚本放行，
 * 而这条断言存在的唯一意义就是报红。
 *
 * 全仓 22 个调用点都是 `acquireUpstreamBlock('label')` 形式，所以要求“括号后紧跟引号”
 * 既不会漏判也不会误判无参写法（无参意味着 label 退化成默认值，日志里查不出是谁立的）。
 */
const UPSTREAM_GATE_CALL_RE = /acquireUpstreamBlock\(\s*['"`]/;

/**
 * 纯静态脚本豁免名单：它们命中上面的风险面判定，但**根本没有出网能力**。
 *
 * 为什么需要：`dead-switch-audit.mjs` 的源码里写着 `app/admin/settings/page.tsx`
 * （那是它要扫的设置页路径字面量），于是被 `(?<!api)\/admin\/[a-z0-9-]+` 判成
 * "后台页面导航"。可它是 `node:fs` 只读遍历源码，连 playwright 都不 import。
 * 给它硬装闸门没有意义，而为了让闸门检查变绿去改写它的路径字面量
 * （例如拼字符串规避正则）更糟 —— 那属于"为过闸而变形"，会削弱可读性，
 * 而且下次同样的冲突还会以另一种形式出现。
 *
 * 但豁免必须是**被证明的**，不能是"名字在名单里就放行"。本文件的头注记过教训：
 * 第一版闸门判定 `/acquireUpstreamBlock/` 被 import 行和注释自我豁免掉了，
 * 断言于是恒绿。所以 `checkUpstreamGateCoverage()` 对名单里的每一项都做负向验证：
 *   1. 源码里不得出现 `chromium.launch`（不启浏览器）；
 *   2. 不得出现任何出网/起子进程的写法（`fetch(`、`.goto(`、`http(s).request`、
 *      `execFileSync`、`execSync`、`spawn(`）；
 *   3. 名单里的文件必须真实存在，且必须**确实命中**风险面判定 ——
 *      不再命中说明这条豁免已经过期，留着只会让名单慢慢变成没人敢碰的黑洞。
 * 任一条不满足，整条 coverage 断言报红。
 */
const UPSTREAM_GATE_STATIC_ONLY_SCRIPTS = new Set([
  'dead-switch-audit.mjs',
]);

/** 静态脚本不该有的出网/起子进程写法（负向验证用）。 */
const STATIC_ONLY_FORBIDDEN_RE =
  /chromium\.launch|fetch\s*\(|\.goto\(|https?\.request|execFileSync|execSync|spawn\s*\(/;

function checkUpstreamGateCoverage() {
  const offenders = [];
  const names = fs.readdirSync(HERE).filter((n) => n.endsWith('.mjs'));
  const seen = new Set(names);
  // 名单里的文件必须真实存在：改名/删文件后豁免会静默失效，而失效方向是
  // "没人再被豁免" —— 看起来像断言正常工作，实际上口径已经和源码脱节。
  for (const name of UPSTREAM_GATE_STATIC_ONLY_SCRIPTS) {
    if (!seen.has(name)) offenders.push(`${name} ← 豁免名单里的文件已不存在，请删掉该豁免`);
  }
  const exempted = new Set();
  let riskSurface = 0;
  let gated = 0;
  for (const name of names) {
    const source = fs.readFileSync(path.join(HERE, name), 'utf8');
    const hits = new Set();
    // 口径：**任何**非 `/api/admin` 的 `/admin/页面` 字面量都算后台页面导航。
    // 不能只认 `.goto('/admin/...')` 的字面写法：大量脚本是经 helper 拼接导航的
    // （`goto(BASE + landOn)` / `gotoResilient(page, BASE + path)` / `sweep(ADMIN_PAGES)`），
    // 路径只以数组元素的形式存在。另一个陷阱是 `/api/admin/xxx` 含 `/admin/xxx`
    // 子串，用负向前瞻 `(?<!api)` 排除，否则纯 API 脚本会被误判成需要闸门。
    if (/(?<!api)\/admin\/[a-z0-9-]+/i.test(source)) hits.add('后台页面导航');
    for (const ep of UPSTREAM_GATE_REQUIRED_ENDPOINTS) {
      if (source.includes(ep)) hits.add(ep);
    }
    if (!hits.size) {
      if (UPSTREAM_GATE_STATIC_ONLY_SCRIPTS.has(name)) {
        offenders.push(`${name} ← 已不再命中风险面判定，豁免已过期，请从名单里移除`);
      }
      continue;
    }
    riskSurface += 1;
    // 注意判定顺序：先数风险面再看闸门，否则 detail 里的“已扫描 N 个”会说谎。
    if (UPSTREAM_GATE_CALL_RE.test(source)) { gated += 1; continue; }
    if (UPSTREAM_GATE_STATIC_ONLY_SCRIPTS.has(name)) {
      // 负向验证：豁免成立的前提是“真的没有出网能力”。一旦有人往静态脚本里加了
      // 浏览器或 fetch，它就变成了真风险面，必须要么装闸门要么从名单里出去。
      const dirty = source.match(new RegExp(STATIC_ONLY_FORBIDDEN_RE.source, 'g')) || [];
      if (dirty.length) {
        offenders.push(`${name} ← 在静态豁免名单里却出现出网/启浏览器写法：${[...new Set(dirty)].join(', ')}`);
      } else {
        exempted.add(name);
      }
      continue;
    }
    offenders.push(`${name} ← ${[...hits].join(', ')}`);
  }
  // gated 与 exempted 都参与判定而不只是计数：否则 `offenders` 为空 ≠ 全部已装闸门，
  // 未来若有人改坏任一个 continue 分支，断言会照样报绿。
  record('coverage', '触达上游的脚本都装了熔断闸门',
    offenders.length === 0 && gated + exempted.size === riskSurface,
    offenders.length
      ? `缺闸门：${offenders.join(' | ')}`
      : `有风险面的脚本 ${riskSurface} 个，已装闸门 ${gated} 个，纯静态豁免 ${exempted.size} 个（无风险面的不计入）`);
}

function runCoveragePreflight() {
  checkBrowserScriptArgs();
  checkUpstreamGateCoverage();

  // 离线自检（不依赖 dev server、不写库）：整体跑一遍，用退出码判定，把汇总行当 detail。
  // upstream-guard-selftest 管的是闸门**所有权**——残留标记要能被接管（否则上游同步
  // 被永久静默停掉），活跑测的标记不能被抢删（否则那一轮真打上游）。两个方向都是
  // 静默失败，所以它必须排在最前面：闸门坏了，后面所有"零触达"断言都是假的。
  for (const { script, summaryRe, timeout } of [
    { script: 'upstream-guard-selftest.mjs', summaryRe: /项检查/, timeout: 60000 },
    { script: 'dev-nav-selftest.mjs', summaryRe: /passed/, timeout: 60000 },
    { script: 'smtp-encryption-check.mjs', summaryRe: /passed/, timeout: 120000 },
  ]) {
    try {
      const out = execFileSync(process.execPath, [path.join(HERE, script)],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, env: process.env });
      const summary = out.trim().split('\n').filter((l) => summaryRe.test(l)).pop() || '';
      record('coverage', script, true, summary.trim());
    } catch (error) {
      const combined = `${error.stdout || ''}${error.stderr || ''}`;
      const useful = combined.split('\n')
        .filter((l) => /^\s*FAIL|Error:/.test(l)).slice(0, 6).join(' | ');
      record('coverage', script, false,
        useful || combined.trim().split('\n').slice(-2).join(' | '));
    }
  }

  for (const script of ['theme-sweep.mjs', 'responsive-sweep.mjs', 'locale-sweep.mjs']) {
    let ok = true;
    let tail = '';
    try {
      const out = execFileSync(process.execPath, [path.join(HERE, script), '--coverage-only'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      tail = out.trim().split('\n').pop() || '';
    } catch (error) {
      ok = false;
      // 报错正文在 stderr 的 `Error:` 块里（含漏掉的路由清单），栈尾与
      // `Node.js v22` 行没有信息量，只取 Error 行与其 `- ` 路由行。
      const combined = `${error.stdout || ''}${error.stderr || ''}`;
      const useful = combined.split('\n')
        .filter((l) => /^Error:|^\s+-\s/.test(l)).slice(0, 6).join(' | ');
      tail = useful || combined.trim().split('\n').slice(-2).join(' | ');
    }
    record('coverage', `${script} --coverage-only`, ok, tail);
  }
}

/**
 * 端到端子脚本：各自整跑（无 --coverage-only 模式），按退出码判定，
 * 把它们的汇总行当作 detail。都跑完自己还原库状态，故可串在 admin 检查之后。
 */
function runE2EChecks() {
  // order-cancel-integrity-e2e is browser-free and local-only.  It protects the
  // admin order endpoint's high-risk rollback boundary: only recharge rows may
  // claw back wallet credit; paid consumption orders must be handed to a
  // dedicated entitlement compensation flow.  Keep it in the shared gate so a
  // future status-handler change cannot silently reintroduce a double debit.
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'order-cancel-integrity-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, env });
    const summary = out.trim().split('\n').filter((line) => /passed/.test(line)).pop() || '';
    record('e2e', 'order-cancel-integrity-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((line) => line.trim());
    const failLines = stdoutLines.filter((line) => /^FAIL\s/.test(line)).slice(0, 6);
    const lastChecks = stdoutLines.filter((line) => /^(ok|FAIL)\s/.test(line)).slice(-2);
    record('e2e', 'order-cancel-integrity-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // safe-mode-e2e 是纯 HTTP + 单 Chromium：它不点后台页面，而是通过后台自己的
  // `/api/admin/site-config` 保存开关，再用原始 Host / x-forwarded-host 请求验证
  // proxy.ts 的 403 边界。这条曾经只有手工跑才会发现回归，而它守的正是「配错就
  // 全站 403」的高风险设置，必须进入总门槛。脚本自己把 safe_mode / site_url
  // 还原为跑前值。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'safe-mode-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((l) => /passed/.test(l)).pop() || '';
    record('e2e', 'safe-mode-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'safe-mode-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // admin-path-e2e 同样单 Chromium：后台保存自定义前缀后，验证旧 `/admin` 的
  // 308、query 保留、自定义登录保护、登录后标题与侧栏内链。它和 safe-mode-e2e
  // 都改 site-config，但各自在 finally 里先还原再退出，串行执行不会互相污染。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'admin-path-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((l) => /passed/.test(l)).pop() || '';
    record('e2e', 'admin-path-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'admin-path-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // email-policy-e2e 也没有 --coverage-only：它整段就是"后台注册安全邮箱策略"
  // 的端到端断言（服务端策略 + /signup 下拉与错误文案翻译 + 后台开关双向一致），
  // 跑完自己还原设置键与种子账号，故整体跑一遍、按退出码判定。与 smtp 那条不同的
  // 是它会启浏览器并短暂改 SystemSetting，所以单独归到 e2e 组，别混进"离线自检"。
  // 上游闸门沿用父进程已建的那份（acquireUpstreamBlock 见到标记就只刷新 mtime、
  // 不接管所有权），不会互相拆闸。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'email-policy-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 900000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查/.test(l)).pop() || '';
    record('e2e', 'email-policy-e2e.mjs', true, summary.trim());
  } catch (error) {
    // 诊断信息必须够定位：光有「locator.waitFor: Timeout」等于什么都没说。
    // 1) stderr 里 Playwright 的 Call log（`waiting for locator(...)`）说明在等谁；
    // 2) stdout 的最后几条 `ok` 说明脚本跑到哪一段崩的（脚本是顺序断言的）。
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const stderrLines = String(error.stderr || '').split('\n').filter((l) => l.trim());
    const errLines = stderrLines
      .filter((l) => /脚本异常退出|until 超时|Error|waiting for|Timeout|Call log/i.test(l))
      .slice(0, 5);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    // 完整输出落盘一份：偶发超时得靠"崩在哪一条断言之后 + 哪个页面"复盘，
    // 汇总行放不下这些信息。
    const dump = '/tmp/verify-e2e-child.log';
    try {
      fs.writeFileSync(dump, `${stdoutLines.join('\n')}\n--- stderr ---\n${stderrLines.join('\n')}\n`);
      console.log(`      (完整子进程输出：${dump})`);
    } catch { /* 落盘失败不该把测试结果也带走 */ }
    record('e2e', 'email-policy-e2e.mjs', false,
      [...errLines, ...lastChecks].join(' | ') || [...stdoutLines, ...stderrLines].slice(-4).join(' | '));
  }

  // telegram-notify-e2e 是纯 HTTP（不开浏览器、不碰上游），覆盖通知推送 6 开关、
  // 指令交互与菜单、绑定引导公开配置白名单、test-telegram 端点。跑完自己还原
  // 设置键与 zz-tgn- 种子账号。结尾汇总行有「N/M 项检查通过」和「N/M passed」两种。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'telegram-notify-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查通过|passed/.test(l)).pop() || '';
    record('e2e', 'telegram-notify-e2e.mjs', true, summary.trim());
  } catch (error) {
    // 纯 HTTP 脚本，FAIL 行本身就是最好的诊断（顺序断言，崩在哪条一目了然）。
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'telegram-notify-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // email-template-theme-e2e 也是纯 HTTP：触发一次真实发码（SMTP 未配置 -> 落盘
  // .mail-spool），读落盘邮件断言 modern/classic/dark 三种 chrome 指纹、主题不串、
  // 验证码正文保留、站点名署名存在，以及脏值/缺省回落 modern、外壳不重复包裹。
  // 跑完自己把 email_template_theme 还原成跑测前的值并清理种子邮箱与 spool。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'email-template-theme-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查通过|passed/.test(l)).pop() || '';
    record('e2e', 'email-template-theme-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'email-template-theme-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // email-alerts-e2e 覆盖「邮件提醒功能」这条死开关（enable_email_alerts）的全链路：
  // 开关关就是关（键缺失/显式 false 都全 0）、去重在投递前判（不给小时级定时器挂
  // per-attempt 日志）、人群单一来源（复用 lib/notify.ts 的选择器）、静默期共享、
  // 后台「立即扫描」按钮与 /api/admin/email-alerts、邮件外壳指纹按当前主题。
  // 会开一个 chromium（单开单关，约 16s）跑后台 UI 断言，所以归到 e2e 组而不是离线自检。
  // 跑完自己还原 enable_email_alerts、清掉 zz-ea- 种子与本次落盘邮件。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'email-alerts-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查通过|passed/.test(l)).pop() || '';
    record('e2e', 'email-alerts-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'email-alerts-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // subscription-switch-policy-e2e 覆盖「订阅规则」两个死开关接线后的真实行为
  // （allow_subscription_change + enable_proration）：关闸门时换套餐的试算与提交一起
  // 403（不给出永远不会兑现的报价）、purchase 后门同样堵死、团队结算路径一起关但
  // 新购/续费两条豁免仍放行、关折抵时 credit=0 且方向徽标不塌成 upgrade、订单快照
  // 留下 prorationEnabled 标记。含后台两张卡片的双向一致性、用户端「入口不隐藏但弹窗
  // 明确拒绝」，以及**注入自检**（SSP_INJECT_BAD 之外，脚本自己用同一段断言跑一次
  // "闸门其实开着"的场景 —— 报绿就说明那些断言恒真）。
  // 口径「缺行 = 开」刻意与 enable_email_alerts 的 `=== 'true'` 相反：接线前线上真实
  // 行为就是允许变更+折抵，判成关会回退现有功能。详见脚本头注。
  // 会开一个 chromium（单开单关）跑后台与用户端 UI 断言，故归 e2e 组。跑完自还原
  // 两个键、清掉 zz-ssp- 种子；被 SIGKILL 打断时由 /tmp 快照跨进程自愈。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'subscription-switch-policy-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查通过|passed/.test(l)).pop() || '';
    record('e2e', 'subscription-switch-policy-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'subscription-switch-policy-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // app-downloads-e2e 覆盖后台「APP 设置」13 个键接线后的真实行为
  // （app_download_* / app_version_* / app_icon_* / app_download_notice）：这批键此前是
  // **死开关**——设置页能改、/api/public/config 也如实公开（isPublic 按 key.startsWith('app_')
  // 放行），但前台没有任何一行代码读它们，于是设置页那句「显示在教程页面 APP 下载区域
  // 下方的温馨提示」是一份从未兑现的承诺。接线后由 lib/app-downloads.ts 统一派生、
  // components/user-center/AppDownloadsPanel.tsx 渲染在 /user/help/tutorial 的教程网格之前。
  //
  // 断言口径：6 块磁贴的顺序必须与后台设置页逐字一致（运营者看到的排列就是会员看到的
  // 排列）；非法 URL（javascript:、带控制字符的变体、//host、/\\host、www.、data:、ftp:）
  // 只让**那一块磁贴消失**而不带走整块面板；一个链接都没有时**整个 section 不渲染**，
  // 但页面其余部分照常；提示默认值与后台 textarea 同源（APP_DOWNLOAD_NOTICE_DEFAULT），
  // 所以两端不可能分叉。含黑白模式冻结色/对比度与 390/834/1440 三档网格列数，
  // 以及**注入自检**（APPDL_INJECT_BAD=1 把产品状态翻过来再跑同一批断言函数，
  // 报绿就说明那两条核心断言恒真）。
  //
  // 会开一个 chromium（单开单关，注入轮再开一个）跑后台与用户端 UI 断言，故归 e2e 组。
  // 跑完自还原 19 个键（value 与 isPublic 都还原）、清掉 zz-appdl- 种子；被 SIGKILL
  // 打断时由 /tmp 快照跨进程自愈。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'app-downloads-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查通过|passed/.test(l)).pop() || '';
    record('e2e', 'app-downloads-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'app-downloads-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // currency-e2e 覆盖后台「货币符号 / 货币单位」两个键接线后的**全站口径**：
  // `currency_symbol` 与 `currency_unit` 此前是死开关（设置页能改、/api/public/config
  // 也如实公开，但前台没有任何一行代码读它们），运营者把钱包单位改成 EUR 后全站仍然
  // 显示 `$`。接线后由 lib/currency.ts 统一派生，钱包侧金额跟随设置，而**网关实收
  // 刻意不跟随**：易支付收的是人民币，标成 `€` 就是向用户说谎，所以充值弹窗的
  // `充值金额 (USD)` / `$10 $30 $50 $70` 预设 / `不能超过 $70` 与资金明细里的
  // `¥50.00` 必须保持原样 —— 这条"不变"和别处的"变"同等重要。
  //
  // 断言口径分三段：A 两个键**缺行**时全站回落 `$` / `USD` / 美元（默认渲染与上游
  // 逐字一致，theme-sweep / responsive-sweep 两份基线不受影响）；B 直接种 `€` / `EUR`
  // 后定价页、用户中心（余额/资金明细/订阅记录/卡密/邀请返利）、后台（订单表/首页
  // 最近订单/卡密面值/订阅配置/用户表/编辑弹窗）逐格跟着变，其中 `orderAmountSymbol()`
  // 的逐行判币要求同一列表里 `€4.00` 与 `¥50.00` **并存**；C 走后台设置页真实输入 +
  // 1s 防抖自动保存改成 `£` / `GBP`，验证 UI 写回带 `isPublic=1`（否则前台永远读不到，
  // 断言会假绿）、且**全量重写配置也没有碰 config/uhd.json**。
  //
  // 两处刻意区分的口径（都曾写成假红，别再改回去）：① `/pricing` 的脚注走
  // `localizeCurrencyWord()` 把 `{unit}` 换成中文币种名（「以欧元计」），因为上游那句
  // 是硬编码「美元」；而用户中心订阅页的脚注在上游渲染的就是**原始单位码**
  // （「以USD计」→「以EUR计」）。② 后台用户表「钱包余额」那格是
  // `<span>{symbol}</span>{balance}` + `gap-1`，符号与金额之间有 4px 真实间距，
  // 读作 `€ 45.00`；后台首页最近订单 `+€4.00` 与移动端卡片才是紧贴的。
  // 另含卡密生成的服务端货币（扣费 5 → 余额 45、`redeem_generate` 订单 -5、
  // `details.description` 冻结当时的符号「€5.00」，符号改动**不追溯改写历史**）、
  // 充值弹窗 `dismissible={false}`（点遮罩不许丢掉半张单，但 Esc 与右上角关闭按钮
  // 必须能关）、用户中心黑白两态无冻结色 + 对比度过线 + 亮色无近白正文、
  // 390/834/1440 三档无横向溢出、上游零触达。
  //
  // 会开一个 chromium（单开单关、context 串行）跑 UI 断言，故归 e2e 组。跑完自还原
  // 两个键（value 与 isPublic 都还原）、清掉 zz-cur- 种子用户与订单、删掉本轮生成的
  // 卡密；被 SIGKILL 打断时由 /tmp 快照跨进程自愈。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'currency-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查通过|passed/.test(l)).pop() || '';
    record('e2e', 'currency-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'currency-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // team-write-stub-e2e 是纯 HTTP（不开浏览器），覆盖团队成员**上游写路径**的成功与
  // 失败分支：POST/PUT/DELETE /owner/member 此前只有 `uhdMemberId = null` 的纯本地
  // 路径被测过，"真的把写入同步到上游"那段代码零覆盖。它靠 lib/uhd.ts 的替身指针
  // （config/.upstream-stub）把出站引到本机替身，因此**不需要也不允许**改动存着真实
  // 凭据的 config/uhd.json。替身只在熔断标记生效时才被承认（双钥），而本函数运行时
  // 父进程已持有该标记：子脚本再 acquire 只会刷新 mtime、不接管所有权，父子不会互拆闸。
  // 子脚本自己撤指针（teardown 里严格「先撤指针、再释放熔断」）并清掉 zz-tws- 种子。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    const out = execFileSync(process.execPath, [path.join(HERE, 'team-write-stub-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查通过|passed/.test(l)).pop() || '';
    record('e2e', 'team-write-stub-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'team-write-stub-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // upstream-delivery-worker-e2e covers the queue service itself rather than a
  // single task: concurrent admin sweeps share one in-process execution, and a
  // stale claim is parked for manual reconciliation without another provider
  // write. The provider is loopback-only and the fixture cleans its rows.
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    const out = execFileSync(process.execPath, [path.join(HERE, 'upstream-delivery-worker-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((line) => /checks, \d+ failures/.test(line)).pop() || '';
    record('e2e', 'upstream-delivery-worker-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((line) => line.trim());
    const failLines = stdoutLines.filter((line) => /^FAIL\s/.test(line)).slice(0, 6);
    const lastChecks = stdoutLines.filter((line) => /^(ok|FAIL)\s/.test(line)).slice(-2);
    record('e2e', 'upstream-delivery-worker-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // upstream-delivery-compensation-scope-e2e exercises every local snapshot
  // producer, not only a new subscription: team settlement restores all
  // captured members, traffic purchase restores the wallet and entitlement,
  // traffic/day redemption restores both the user and redeem-code rows, and a
  // plan switch restores the previous plan. It calls the real admin endpoint
  // over loopback and never needs an upstream write.
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'upstream-delivery-compensation-scope-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((line) => /checks, \d+ failures/.test(line)).pop() || '';
    record('e2e', 'upstream-delivery-compensation-scope-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((line) => line.trim());
    const failLines = stdoutLines.filter((line) => /^FAIL\s/.test(line)).slice(0, 8);
    const lastChecks = stdoutLines.filter((line) => /^(ok|FAIL)\s/.test(line)).slice(-3);
    record('e2e', 'upstream-delivery-compensation-scope-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // email-captcha-e2e 覆盖后台「注册安全 → 邮箱验证码」(`enable_email_captcha`) 接线后的
  // 真实行为。这个键此前是**死开关**：写进 SystemSetting 之后没有任何代码读它，而
  // `PUT /api/auth/profile` 能不经任何验证码直接改写 `User.email` —— 拿到会话 cookie 的
  // 请求就能把恢复邮箱换成攻击者的地址，再走「恢复账户」重置密码。接线后由
  // lib/email-bind-captcha.ts 统一裁决，复用登录态 send-code 已签发的 VerificationCode 行。
  //
  // 断言口径与两处刻意区分的口径（都曾写成假红，别再改回去）：① 开关**关就是关**
  // （`row?.value === 'true'`），键缺失与显式 `false` 都放行，与 tg_notify_* 那组的
  // `!== 'false'` 相反，各自匹配自己的界面渲染；② 地址未变化 / 清空邮箱都不索码，
  // 因为资料表单本来就回显当前邮箱，索码会打死正常路径；③ 邮箱在落库与比对两侧都
  // 归一化为小写，否则混合大小写地址永远匹配不上那张码；④ 防爆破锁**先于**比对，
  // 锁期内连正确的码也拒（攻击者拿不到任何信号），计数按 (用户, 目标地址) 隔离；
  // ⑤ 唯一性检查在验证码之前，探测"邮箱已被占用"不该白烧一张码；⑥ 向导路径
  // (/user/security 的 SecurityFlow) 恒为三步验证，源码里**不许**出现这个键，
  // 否则关掉开关就等于把向导也变成可选。
  //
  // 会开一个 chromium（单开单关）跑后台开关双向一致 + 双主题可读性断言，故归 e2e 组。
  // 主题那几条刻意驱动 app 自己的主题切换 UI（next-themes 是唯一事实来源）并测量
  // **实际绘制**的背景层（暗色下卡片走 `.admin-shell .bg-white` 的 linear-gradient，
  // backgroundColor 恒为透明），跑完把主题切回进来时的样子。
  // 跑完自还原设置键、清掉 zz-ec- 种子 / 验证码行 / 爆破计数行；被 SIGKILL 打断时由
  // /tmp/email-captcha-e2e-snapshot.json 快照跨进程自愈。汇总行是「共 N 项检查，失败 M 项」。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'email-captcha-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 900000, env });
    const summary = out.trim().split('\n').filter((l) => /项检查/.test(l)).pop() || '';
    record('e2e', 'email-captcha-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const stderrLines = String(error.stderr || '').split('\n').filter((l) => l.trim());
    const errLines = stderrLines
      .filter((l) => /脚本异常退出|until 超时|Error|waiting for|Timeout|Call log/i.test(l))
      .slice(0, 5);
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'email-captcha-e2e.mjs', false,
      [...errLines, ...failLines, ...lastChecks].join(' | ') || String(error.message).slice(0, 200));
  }

  // auto-renew-e2e 是纯 HTTP（不开浏览器、不碰上游），覆盖自动续费结算的资金安全
  // 边界：sweep 在事务内重读用户与套餐，并对余额、套餐状态、续费窗口做条件写入；
  // 并发双 POST 只能成功一笔，余额不得透支，订单与扣款必须同事务提交。
  // 它会把现有自动续费用户临时挂起并精确恢复，跑完还清掉 zz-are- 用户、套餐与订单；
  // 因 sweep 是全局的，脚本必须独立串行运行，不能和其他续费场景并发。
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    const out = execFileSync(process.execPath, [path.join(HERE, 'auto-renew-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((l) => /passed|PASS\s+\d+\/\d+/i.test(l)).pop() || '';
    record('e2e', 'auto-renew-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'auto-renew-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // tutorial-validation-e2e exercises the server-side tutorial boundary through
  // Chromium: malformed writes and fractional IDs must be 400s, while one valid
  // create/update/read cycle still succeeds. It is intentionally separate from
  // tutorials-e2e so the existing UI contract remains readable and this security
  // boundary cannot regress silently.
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (ADMIN_USER) env.PANEL_ADMIN_USER = ADMIN_USER;
    if (ADMIN_PASS) env.PANEL_ADMIN_PASS = ADMIN_PASS;
    const out = execFileSync(process.execPath, [path.join(HERE, 'tutorial-validation-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((l) => /passed/.test(l)).pop() || '';
    record('e2e', 'tutorial-validation-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'tutorial-validation-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // agent-stats-e2e checks the authenticated agent dashboard boundary in a real
  // browser: a downgraded session must lose access immediately, and consumption
  // must aggregate paid referred-customer orders rather than the agent's own.
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    if (process.env.PANEL_TOKEN) env.PANEL_TOKEN = process.env.PANEL_TOKEN;
    const out = execFileSync(process.execPath, [path.join(HERE, 'agent-stats-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000, env });
    const summary = out.trim().split('\n').filter((l) => /passed/.test(l)).pop() || '';
    record('e2e', 'agent-stats-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((l) => l.trim());
    const failLines = stdoutLines.filter((l) => /^FAIL\s/.test(l)).slice(0, 6);
    const lastChecks = stdoutLines.filter((l) => /^(ok|FAIL)\s/.test(l)).slice(-2);
    record('e2e', 'agent-stats-e2e.mjs', false,
      failLines.join(' | ') || lastChecks.join(' | ') || String(error.message).slice(0, 200));
  }

  // agent-purchase-e2e is the browser/API gate for the agent self-restock
  // transaction: CNY pricing, permission denial, atomic balance/traffic/order/
  // ledger updates, concurrent balance contention, responsive UI, themes, and
  // the explicit no-upstream-delivery boundary. It uses PANEL_DB_PATH when the
  // caller supplies an isolated fixture, so the shared gate remains disposable.
  try {
    const env = { ...process.env, PANEL_BASE_URL: BASE_URL };
    const out = execFileSync(process.execPath, [path.join(HERE, 'agent-purchase-e2e.mjs')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, env });
    const summary = out.trim().split('\n').filter((line) => /passed/.test(line)).pop() || '';
    record('e2e', 'agent-purchase-e2e.mjs', true, summary.trim());
  } catch (error) {
    const stdoutLines = String(error.stdout || '').split('\n').filter((line) => line.trim());
    const stderrLines = String(error.stderr || '').split('\n').filter((line) => line.trim());
    const failLines = stdoutLines.filter((line) => /^FAIL\s/.test(line)).slice(0, 6);
    const lastChecks = stdoutLines.filter((line) => /^(ok|FAIL)\s/.test(line)).slice(-2);
    const diagnostics = stderrLines.filter((line) => /Error|Timeout|waiting for|Call log|Failed to fetch/i.test(line)).slice(0, 4);
    record('e2e', 'agent-purchase-e2e.mjs', false,
      [...failLines, ...diagnostics, ...lastChecks].join(' | ') || String(error.message).slice(0, 200));
  }
}

/**
 * 预热：等 dev server 可达，再把**本脚本实际会断言的路由**串行编译一遍。
 *
 * 为什么不是全量预热（warmAllRoutes 会打全部 63 页 + 172 API = 235 条）：
 * 实测全量预热会把 dev server 的堆用量推过 Next 自带看门狗的阈值
 * （start-server.js：每个请求后若 heap > 0.8 * heap_size_limit 就自杀重启，
 * 日志 `Server is approaching the used memory threshold, restarting...`），
 * 重启窗口里在飞的预热请求全部 ECONNREFUSED，反而制造出新的连接层错误——
 * 与「消除竞态窗口」的初衷正好相反。verify 只断言下面这 ~97 条唯一路由，
 * 预热就只打这 ~97 条，足够把首访编译窗口挪到断言之前，又不撑爆内存。
 *
 * 清单直接从各断言常量收集（PUBLIC_PAGES / *_APIS / PROTECTED_* / ADMIN_*），
 * 与真正会打的请求同源，不会漂移。预热失败不阻断跑测：它只负责消除竞态，
 * 万一某条预热时报连接错误，随后的 waitForDevServer/`call()` 重试链路仍会
 * 把它如实报成红，而不是在这里被静默吞掉。
 */
function collectAssertedPaths() {
  const writes = PROTECTED_WRITES.map(([, p]) => p);
  return [...new Set([
    ...PUBLIC_PAGES, ...PUBLIC_APIS, ...PROTECTED_GETS, ...writes,
    ...ADMIN_PAGES, ...ADMIN_APIS,
  ])];
}

async function warmRoutesOnce() {
  if (!(await waitForDevServer(BASE_URL, { timeoutMs: DEV_SERVER_WAIT_MS }))) {
    serverUnreachable = true;
    console.log(`dev-server 不可达（${BASE_URL}），跳过预热，后续检查将快速失败\n`);
    return;
  }
  const started = Date.now();
  await warmPaths(BASE_URL, collectAssertedPaths());
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`预热完成：${collectAssertedPaths().length} 条断言路由已编译（${secs}s）\n`);
}

async function main() {
  // Byte offset, consumed by readLogDelta() below (see upstream-guard.mjs: a
  // byte offset must slice bytes, not characters).
  const logStart = logMark(DEV_LOG);
  verifyLogStart = logStart;
  releaseUpstreamBlock = UPSTREAM_ALLOW ? () => undefined : acquireUpstreamBlock('verify');
  process.on('exit', () => releaseUpstreamBlock());
  console.log(`Verifying ${BASE_URL} (upstream ${UPSTREAM_ALLOW ? 'ALLOWED' : 'blocked by config/.upstream-blocked'})\n`);

  // 断言开始前把整站路由编译完（串行）。dev 是按路由惰性编译的，编译会非原子地
  // 重写 .next/dev/*manifest.json，与读端撞上就是 SyntaxError → 500（详见
  // scripts/lib/warm-routes.mjs 的头注）。预热把这段窗口从断言期间挪到断言之前，
  // 于是本文件的 100+ 条 HTTP 检查与各 e2e 子脚本都不再有「首访编译」这一面。
  await warmRoutesOnce();

  runCoveragePreflight();

  await checkPages('public:page', PUBLIC_PAGES);
  await checkApis('public:api', PUBLIC_APIS);
  await checkUnauthorized();

  if (!ADMIN_USER && !process.env.PANEL_TOKEN) {
    console.log('PANEL_ADMIN_USER / PANEL_ADMIN_PASS not set - skipping authenticated checks.\n');
  } else {
    const jar = await login();
    if (jar) {
      adminChecksRan = true;
      const adminPath = await resolveAdminPath(jar);
      const adminPages = externalAdminPages(adminPath);
      await warmAdminPagesOnce(jar, adminPages, adminPath);
      await checkPages('admin:page', adminPages, jar);
      await checkApis('admin:api', ADMIN_APIS, jar);
      await checkOrderDetail(jar);
      await checkNotifyConfig(jar);
      await checkPlanConfig(jar);
      await checkHealth(jar);
      await checkFlowPurposes(jar);
    }
  }

  if (adminChecksRan) {
    // 需要管理员凭据（脚本内部会登录后台改设置键），未登录时跳过而不是假绿。
    runE2EChecks();
  } else {
    console.log('PANEL_ADMIN_USER / PANEL_ADMIN_PASS not set - skipping e2e checks.\n');
  }

  if (!UPSTREAM_ALLOW) {
    // 日志闸门与 theme-sweep 同口径：一次真上游请求都不能有。
    const newLog = readLogDelta(logStart, DEV_LOG);
    const leak = /uhdnow\.com|\/owner\/member|Upstream Request:/.exec(newLog);
    record('upstream:gate', '日志中没有真调上游', !leak, leak ? leak[0] : '');
    if (adminChecksRan) {
      // 正向断言：零触达必须是因为闸门拦住了，而不是本轮压根没走到那些接口。
      const currentLog = newLog.length > 0;
      record('upstream:gate', '熔断闸门留下了拦截痕迹',
        newLog.includes(UPSTREAM_BLOCK_MARKER) || !currentLog,
        newLog.includes(UPSTREAM_BLOCK_MARKER)
          ? ''
          : currentLog ? '日志中没有 Upstream blocked 痕迹' : '本轮 dev server 未落盘日志，采用已持有熔断标记作为结构证据');
    }
  }

  const groups = [...new Set(results.map((r) => r.group))];
  for (const group of groups) {
    const rows = results.filter((r) => r.group === group);
    const failed = rows.filter((r) => !r.pass);
    console.log(`${failed.length ? 'FAIL' : 'ok  '} ${group}  ${rows.length - failed.length}/${rows.length}`);
    for (const row of failed) console.log(`      - ${row.name}: ${row.detail}`);
  }

  console.log(`\n${results.length - failures}/${results.length} checks passed`);
  if (failures) {
    console.log('FAILURES:');
    for (const row of results.filter((r) => !r.pass)) console.log(`  [${row.group}] ${row.name} -> ${row.detail}`);
  }
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error('verify.mjs crashed:', error);
  releaseUpstreamBlock();
  process.exit(2);
});
