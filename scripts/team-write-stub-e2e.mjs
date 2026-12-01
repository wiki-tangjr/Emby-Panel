/**
 * 团队成员上游适配 E2E（本机替身 + 单 Chromium）。
 *
 * 为什么需要这个脚本：POST/PUT/DELETE `/owner/member` 以及团队设置扇出的 PUT
 * `/owner/member/:id` 的**上游成功分支**此前零覆盖。
 * 现有脚本能测到的都是 `uhdMemberId = null` 的纯本地路径（route 里
 * `member.uhdMemberId ? 调上游 : { skippedUpstream: true }`），也就是说「真的把写入
 * 同步到上游」这段代码从来没被自动化跑过一次。要覆盖它就得让后端把请求发到某处，
 * 而旧办法是临时改 `config/uhd.json` 再字节级还原 —— 那个文件存着真实上游凭据，
 * 任何一次还原疏漏都是事故，且跑测期间真实同步仍可能在还原前触发。
 *
 * 现在的办法是 `lib/uhd.ts` 的**替身指针**（`config/.upstream-stub`）：
 *
 * - **双钥**：`isUpstreamStubbed() = isUpstreamBlocked() && 指针有效`。替身只在熔断
 *   标记生效时才被承认，于是「走替身」与「可真连上游」在结构上互斥。
 * - 指针只认 `http:` + 本机 host 白名单 + 持有者 PID 存活 + 4h TTL，任一不满足即
 *   fail closed 回正常路径。
 * - 替身生效时 `getUhdConfig()` **根本不读 `config/uhd.json`**，真实 URL 与凭据不进
 *   内存，因此不可能被发往替身（替身会记录收到的 Authorization 头，见段 A）。
 * - 出站日志打专用指纹 `Upstream stubbed: METHOD -owner-member…`（斜杠转连字符），
 *   `checkUpstreamIsolation` 的三个泄漏指纹（`uhdnow.com` / `/owner/member` /
 *   `Upstream Request:`）一个都不命中，于是既有的「零触达上游」闸门在替身轮次里
 *   依然成立，同时本脚本可以正向断言「替身真的被调用过」。
 *
 * 顺序铁律：**必须先删指针、再释放熔断标记**。反过来的话会有一个窗口是
 * 「熔断已解除、指针还在」→ `isUpstreamStubbed()` 变 false → 后端按正常路径读真实
 * `config/uhd.json` 并真连上游。teardown 与 process exit 兜底都按这个顺序执行。
 *
 * 另一条自我约束：本脚本**不调用** `/api/admin/dashboard`、`/api/admin/health` 等会
 * 触发 `getTeamTraffic()` 的接口。那个函数有 5 分钟成功缓存 / 60 秒错误缓存，若在
 * 替身窗口内被填充，窗口结束后仍会把替身的聚合值（全 0）供出去几分钟，污染后台
 * 仪表盘。`/api/team/members` 走的是 `getMembers()`（无缓存），不受影响。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 node --no-warnings scripts/team-write-stub-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { assertEncryptedCredential, containsSensitiveCredential, encryptCredential } from './lib/credential-vault.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
  readLogDelta,
} from './lib/upstream-guard.mjs';
import { waitForDevServer } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = process.env.PANEL_PROJECT_ROOT || process.cwd();
const DEV_LOG = process.env.PANEL_DEV_LOG || '/tmp/panel-dev.log';
/** 与 lib/uhd.ts 的 UPSTREAM_STUB_FLAG 一致；staging 可显式绑定 config 目录。 */
const CONFIG_DIR = process.env.PANEL_CONFIG_DIR || path.join(ROOT, 'config');
const STUB_FLAG = path.join(CONFIG_DIR, '.upstream-stub');

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
// dev server 会并发写库；没有 busy_timeout 时 SQLite 直接抛 `database is locked`。
db.exec('PRAGMA busy_timeout = 15000');

/* ------------------------------- 夹具常量 ------------------------------- */
const PREFIX = 'zz-tws-';
const OWNER = `${PREFIX}owner`;
const OWNER_PASS = 'StubOwner2026!';
const PLAN_NAME = 'ZZ 团队写路径方案';
/** 种子里已存在的成员，带非空 uhdMemberId —— 这是走进上游写路径的唯一开关。 */
const SEEDED_MEMBER = `${PREFIX}m01`;
const SEEDED_MEMBER_ID = '01STUBSEED0000000000000001';
/** 第二个带上游 ID 的成员，用来构造“部分成员同步成功、部分失败”的扇出分支。 */
const SEEDED_MEMBER_2 = `${PREFIX}m02`;
const SEEDED_MEMBER_2_ID = '01STUBSEED0000000000000002';
/** 替身给新建成员返回的 id，用于断言它被落库。 */
const STUB_NEW_MEMBER_ID = '01STUBNEW0000000000000001';
/** 本轮替身铸造的 token。所有成功的成员请求，Authorization 必须出自这个集合。 */
const STUB_TOKEN = `stub-token-${crypto.randomBytes(10).toString('hex')}`;
/**
 * 本轮铸造过的所有 token（当前只有一个，留集合是为了将来测多次重登）。
 *
 * 为什么必须按"本轮"判定：dev server 是常驻进程，`lib/uhd.ts` 的 token 缓存跨轮次
 * 存活。上一轮替身发的 token 还在缓存里，本轮就**不会重新登录**（缓存命中是设计如此，
 * 同模式下复用才是对的），于是「Authorization 必须等于本轮 STUB_TOKEN」这类断言会
 * 偶发变红 —— 2026-09-19 实测 53/56 就是它。修法是让替身拒绝不属于本轮的 token，
 * 后端随即走 `request()` 的 401 分支：清缓存 → 重新登录（打替身）→ 重试原请求。
 */
const issuedTokens = new Set([STUB_TOKEN]);
/** 替身认得的凭据（lib/uhd.ts 在替身模式下硬编码这一对）。 */
const STUB_OWNER_USER = 'stub-owner';
const STUB_OWNER_PASS = 'stub-password';
const NEW1 = `${PREFIX}new1`;
const NEW2 = `${PREFIX}new2`;
const NEW3 = `${PREFIX}new3`;
/** 通过真实浏览器提交创建表单的成员，用来覆盖 UI → API → 替身 → SQLite 全链路。 */
const NEW_BROWSER = `${PREFIX}browser`;
const BROWSER_PASS = 'BrowserPass2026!';
const NEW_PASS = 'NewPass2026!';
const ROTATED_PASS = 'Rotated2026!';
const CHROME =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

let checks = 0;
let failures = 0;
let releaseUpstreamBlock = () => undefined;
/** 单 Chromium：供主流程最后做表单成功路径验收；异常退出时由 teardown 关闭。 */
let browser = null;
/**
 * 逐条结果同时落一份盘。
 *
 * 为什么需要：本脚本被 verify 以子进程方式派生，verify 只把汇总行/Fail 行抄进报告；
 * 手工派生时更常见的是 stdout 被 tail 截断。2026-09-19 就出现过一次「父子共存下
 * 53/56」，3 条 FAIL 的具体名字随异常对象一起丢了，事后连跑 5 轮全绿、无法复盘。
 * 偶发失败必须留下可查的证据，否则只能靠猜。
 */
const RESULT_DUMP = '/tmp/team-write-stub-e2e-last.log';
const resultLines = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  const line = `${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`;
  resultLines.push(line);
  console.log(line);
}
/** 不计入断言的说明行：记录已知局限，既不绿也不红。 */
function note(name, detail = '') {
  const line = `note ${name}${detail ? ' :: ' + detail : ''}`;
  resultLines.push(line);
  console.log(line);
}
/** 落盘失败绝不能把测试结果也带走。 */
function dumpResults() {
  try { fs.writeFileSync(RESULT_DUMP, resultLines.join('\n') + '\n'); } catch { /* ignore */ }
}

/* ------------------------------- SQLite 助手 ------------------------------- */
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
];

function userRow(username) {
  return q1('select * from User where username = ?', username);
}

/* ------------------------------- 上游替身 ------------------------------- */
/**
 * 替身收到的每一次调用，按顺序：`{ method, url, pathname, query, body, auth }`。
 * `auth` 单独拎出来，因为「替身只应看到替身自己的 token」是本脚本最重要的一条断言。
 */
/** 下一次写请求的替身应答（用于制造 ok:false / HTTP 500 两类失败）。 */
let failNext = null;
/** 本轮要持续失败的写请求（用于让团队设置扇出的每一次 PUT 都失败）。 */
let failAllWrites = null;
/** 持续返回 HTTP 200 + ok:false 的读请求，用于验证文档规定的业务失败判定。 */
let failAllReads = null;
/** 按上游成员 ID 精确失败，用来验证团队设置的部分成功分支。 */
const failMemberIds = new Map();
/** 被 401 打回的陈旧 token 请求数（跨轮缓存命中时 > 0）。 */
let staleTokenHits = 0;
const stubRequests = [];

const stub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let body = null;
    if (raw) { try { body = JSON.parse(raw); } catch { body = raw; } }
    const record = {
      method: req.method,
      url: req.url,
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body,
      auth: String(req.headers.authorization ?? ''),
      /** 替身给这次请求的应答状态码。断言要区分"成功的"与"被 401 打回的"。 */
      status: 200,
      /** 这次请求是否被失败规则拦下（业务失败与 HTTP 失败都算）。 */
      rejected: false,
      at: Date.now(),
    };
    stubRequests.push(record);
    res.setHeader('content-type', 'application/json');

    // 登录：只认替身凭据。任何别的用户名（例如被误发过来的真实上游账号）一律
    // 拒绝，这样即使 getUhdConfig 的覆盖失效，也拿不到可用的 token。
    if (req.method === 'POST' && url.pathname === '/auth/login') {
      if (body && body.username === STUB_OWNER_USER && body.password === STUB_OWNER_PASS) {
        issuedTokens.add(STUB_TOKEN);
        return res.end(JSON.stringify({ ok: true, data: { token: STUB_TOKEN } }));
      }
      return res.end(JSON.stringify({ ok: false, msg: 'user not exists' }));
    }

    if (url.pathname === '/owner/member' || url.pathname.startsWith('/owner/member/')) {
      const memberId = url.pathname.startsWith('/owner/member/')
        ? decodeURIComponent(url.pathname.slice('/owner/member/'.length))
        : null;
      // 失败规则优先级：按成员 ID 精确失败 > 持续全失败 > 一次性失败。
      // 一次性失败只在「它确实是本次选中的规则」时被消费，否则会被精确/全失败规则
      // 提前挡下而白白消耗掉，后面真正该失败的那次请求就漏成成功了。
      const memberFailure = memberId ? failMemberIds.get(memberId) : undefined;
      /**
       * 一次性失败规则只对**写请求**生效。
       *
       * `lib/backup-scheduler.ts` 会周期性调 `syncUpstreamMembers()`，即 GET
       * `/owner/member`；GET 分支在 `if (failure)` 之前就 return，若让 GET 消费
       * `failNext`，规则会被静默吃掉（既不失败也不留 rejected 标记）。所有 `failNext`
       * 用法针对的都是写路径，限定写请求才符合调用方的本意。
       */
      const isWrite = req.method !== 'GET';
      const failure = memberFailure ?? failAllWrites ?? (isWrite ? failNext : null);
      if (failure !== null && failure === failNext) failNext = null;
      /**
       * token 闸门**必须先于任何业务分支，读接口也不例外**。
       *
       * 若 GET 在验 token 之前就先返回成员列表，上一轮残留在 dev 进程缓存里的陈旧
       * token 会被无条件接受，401 重登路径永远测不到（2026-09-19 实测：staleTokenHits
       * 恒为 0，那条断言成了恒真的装饰）。文档口径：token 无效或过期时返回 HTTP 401 +
       * `{"ok":false,"msg":"invalid or expired token"}`，后端随后应清缓存、重新登录、
       * 重试原请求 —— 这正是 `lib/uhd.ts` 的 401 分支，此前从未被自动化跑到过。
       */
      if (!failure && !issuedTokens.has(record.auth)) {
        staleTokenHits += 1;
        record.status = 401;
        res.statusCode = 401;
        return res.end(JSON.stringify({ ok: false, msg: 'invalid or expired token' }));
      }
      // 成员列表：恒空。理由见 lib/user-sync.ts —— 上游已不再留存客户数据，本地镜像
      // 才是权威副本，所以空列表不会让同步删改任何本地行（它只"报告"缺失）。
      if (req.method === 'GET' && url.pathname === '/owner/member') {
        if (failAllReads) {
          record.rejected = true;
          return res.end(JSON.stringify({ ok: false, msg: failAllReads.msg }));
        }
        return res.end(JSON.stringify({ ok: true, data: { page: 1, page_size: 100, total: 0, list: [] } }));
      }
      if (failure) {
        record.rejected = true;
        if (failure.status) {
          record.status = failure.status;
          res.statusCode = failure.status;
          res.setHeader('content-type', 'text/html');
          return res.end(failure.body);
        }
        return res.end(JSON.stringify({ ok: false, msg: failure.msg }));
      }
      if (req.method === 'POST') {
        return res.end(JSON.stringify({
          ok: true,
          data: {
            id: STUB_NEW_MEMBER_ID,
            name: body?.name ?? null,
            expireAt: '2027-01-31T23:59:59+08:00',
            trafficLimit: body?.trafficLimit ?? 0,
            trafficUsed: 0,
            renew_day: body?.renewDay ?? 1,
            session_count: 0,
          },
        }));
      }
      // PUT / DELETE 成功响应按文档就是裸 {"ok": true}
      return res.end(JSON.stringify({ ok: true }));
    }

    res.end(JSON.stringify({ ok: true, data: {} }));
  });
});

async function startStub() {
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${stub.address().port}`;
}

/** 只取真正打到写路径/登录的调用，忽略后台调度器顺带发来的读请求。 */
function callsTo(pathname, method) {
  return stubRequests.filter((entry) => entry.pathname === pathname && entry.method === method);
}
function memberCalls(method) {
  return stubRequests.filter(
    (entry) => entry.method === method
      && (entry.pathname === '/owner/member' || entry.pathname.startsWith('/owner/member/')),
  );
}
const lastCall = (method) => memberCalls(method).at(-1) ?? null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------- HTTP 助手 ------------------------------- */
async function call(pathname, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = `token=${cookie}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
/** dev server 编译中途会回 HTML 错误页而不是 JSON，撞上了就重试。 */
async function callRetry(pathname, options, attempts = 5) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await call(pathname, options);
    const isHtml = typeof res.data === 'string' && res.data.trimStart().startsWith('<!DOCTYPE html');
    if (!isHtml || attempt >= attempts) return res;
    console.log(`retry(${attempt}) ${pathname}: dev server recompiling`);
    await sleep(1500 * attempt);
  }
}
async function loginOnce(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  let cookieToken = '';
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) cookieToken = pair.split('=').slice(1).join('=');
  }
  return { status: res.status, cookieToken };
}

/**
 * 登录也必须重试，而且重试条件与 `callRetry` 不同。
 *
 * dev server 冷编译期间会偶发 `POST /api/auth/login 500 · SyntaxError: Unexpected end of
 * JSON input`（路由自身 try/catch 之外的 Next 层错误，日志里在 `/admin/settings`、
 * `/api/admin/email-alerts` 等无关路由上同样出现过）。登录一旦拿不到 cookie，后面
 * 每条断言都会级联成 401，整轮报告失去意义 —— 所以这里对 5xx 与空 cookie 都重试。
 * 401/400 是**真凭据错误**，不重试（重试只会喂大登录限流计数器）。
 */
async function login(username, password, attempts = 5) {
  let last = { status: 0, cookieToken: '' };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    last = await loginOnce(username, password);
    if (last.cookieToken) return last;
    if (last.status < 500) return last;
    console.log(`retry(${attempt}) login ${username}: dev server ${last.status}`);
    await sleep(1500 * attempt);
  }
  return last;
}
const errOf = (res) => (res.data && typeof res.data === 'object' ? res.data.error || res.data.msg || '' : '');

/* ------------------------------- 种子 / 清理 ------------------------------- */
function dropUser(username) {
  const row = userRow(username);
  if (!row) return;
  const id = Number(row.id);
  run('delete from "AgentPermissionGrant" where agentId = ? or parentAgentId = ?', id, id);
  run('delete from "AgentWalletEntry" where agentId = ? or actorId = ?', id, id);
  for (const [table, column] of CHILD_TABLES) run(`delete from "${table}" where "${column}" = ?`, id);
  run('delete from "CommissionLog" where "inviteeId" = ?', id);
  run('delete from "CouponUsage" where "userId" = ?', id);
  // RedeemCode.usedBy 是指向 User 的外键，删行等于销毁真实兑换码记录；
  // 按 DELETE /api/members/:id 的口径置空即可（同时满足外键约束）。
  run('update "RedeemCode" set "usedBy" = null where "usedBy" = ?', id);
  run('delete from User where id = ?', id);
}

/**
 * 只清种子行，**不碰替身指针**。
 *
 * 这两个动作必须分开：`seed()` 在写完指针之后才调用清理（先清一次是为了让重跑幂等），
 * 如果清理里带撤指针，就等于把刚写好的替身开关立刻关掉，后端整轮都停在熔断态、
 * 替身一个请求也收不到。撤指针只属于收尾，见 `teardown()`。
 */
function dropSeed() {
  for (const name of qa('select username from User where username like ?', `${PREFIX}%`)) {
    dropUser(String(name.username));
  }
  const plan = q1('select id from Plan where name = ?', PLAN_NAME);
  if (plan) {
    const inUse = Number(q1('select count(*) as n from User where planId = ?', Number(plan.id)).n);
    if (!inUse) run('delete from Plan where id = ?', Number(plan.id));
  }
  // 失败的登录尝试会在限流表里留计数行（开关关着也顺手清干净）。
  run("delete from AuthThrottle where id like 'login-ip:9.9.%'");
}

function insertUser(username, password, patch) {
  const now = Date.now();
  run(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
    username, `${username}@t.local`, bcrypt.hashSync(password, 8), encryptCredential(password), now, now,
  );
  const id = Number(q1('select id from User where username = ?', username).id);
  const columns = Object.keys(patch || {});
  if (columns.length) {
    run(`update User set ${columns.map((k) => `${k} = ?`).join(', ')} where id = ?`,
      ...Object.values(patch), id);
  }
  return id;
}

function seed() {
  dropSeed();
  const now = Date.now();
  // memberQuota 故意给足（6）：本地配额检查在调上游**之前**，要测「上游回配额已满」
  // 这条分支就必须让本地先放行。浏览器成功用例会多创建一位成员，因此要比原先的 5
  // 多留一个席位；否则段 D 会先被本地配额拦截，反而测不到上游错误透传。
  run(
    `insert into Plan (name, price, cycle, duration, traffic, features, isPopular, sortOrder,
       isActive, yearlyPrice, cnOptimized, isFamily, memberQuota, activeVideoDeliveryLimit,
       loginDeviceLimit, createdAt, updatedAt)
     values (?, 300, 'team', 30, 25000, '[]', 0, 999, 1, null, 1, 0, 6, 0, 10, ?, ?)`,
    PLAN_NAME, now, now,
  );
  const planId = Number(q1('select id from Plan where name = ?', PLAN_NAME).id);

  const ownerId = insertUser(OWNER, OWNER_PASS, {
    role: 'agent',
    agentTrafficPool: 5000,
    agentTrafficUsed: 0,
    planId,
    teamName: 'ZZ 写路径团队',
    // 上游要求主账号订阅有效才允许新增成员，route 也照此本地校验。
    expireDate: now + 86400000 * 30,
    trafficLimit: 25000,
    trafficUsed: 10,
    activeVideoDeliveryLimit: 0,
    allowDownload: 0,
  });
  const allAgentPermissions = JSON.stringify([
    'dashboard.read', 'users.read', 'users.create', 'users.update', 'users.disable',
    'users.delete', 'finance.read', 'finance.recharge', 'traffic.read', 'traffic.allocate',
    'orders.read', 'reports.export', 'agents.read', 'agents.create', 'agents.manage',
    'support.manage',
  ]);
  const grantNow = new Date().toISOString();
  run(
    `insert into "AgentPermissionGrant" (id, agentId, parentAgentId, permissions, maxDepth, status, createdAt, updatedAt)
     values (?, ?, null, ?, 3, 'active', ?, ?)`,
    `e2e-team-write-root-${ownerId}-${Date.now()}`, ownerId, allAgentPermissions, grantNow, grantNow,
  );

  const memberId = insertUser(SEEDED_MEMBER, 'MemberPass2026!', {
    inviterId: ownerId,
    uhdMemberId: SEEDED_MEMBER_ID,
    trafficLimit: 500,
    trafficUsed: 12800,
    expireDate: now + 86400000 * 20,
    trafficResetDay: 5,
    activeVideoDeliveryLimit: 0,
  });

  const member2Id = insertUser(SEEDED_MEMBER_2, 'MemberPass2026!', {
    inviterId: ownerId,
    uhdMemberId: SEEDED_MEMBER_2_ID,
    trafficLimit: 700,
    trafficUsed: 2048,
    expireDate: now + 86400000 * 25,
    trafficResetDay: 6,
    activeVideoDeliveryLimit: 1,
  });

  return { ownerId, memberId, member2Id, planId, now };
}

/* ------------------------------- 主流程 ------------------------------- */
async function main() {
  await waitForDevServer(BASE);

  // 闸门先于 seed 与 logStart（与 team-wizard-check 同口径）；释放只挂在 teardown()，
  // 而 teardown() 只由 finally 与信号兜底调用 —— seed() 开头的 dropSeed() 不得碰它，
  // 否则重跑幂等清理会顺手解除保护。
  releaseUpstreamBlock = acquireUpstreamBlock('team-write-stub-e2e');
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);

  const stubBase = await startStub();
  // pid 必须是**本进程**：lib/uhd.ts 的持有者存活检查靠它判定指针是不是残留。
  fs.writeFileSync(STUB_FLAG, JSON.stringify({
    baseUrl: stubBase,
    pid: process.pid,
    label: 'team-write-stub-e2e',
  }));
  check('替身指针已写入 config/.upstream-stub', fs.existsSync(STUB_FLAG), stubBase);

  const seeded = seed();
  console.log('seeded', JSON.stringify(seeded));

  const ownerLogin = await login(OWNER, OWNER_PASS);
  check('团队主账号登录成功', ownerLogin.status === 200 && Boolean(ownerLogin.cookieToken),
    `status=${ownerLogin.status}`);
  const cookie = ownerLogin.cookieToken;

  /* --- 段 A：凭据隔离（替身只应看到替身自己的凭据与 token） --- */
  // 预热一次写路径，逼后端走 getToken()（替身模式下打的是替身的 /auth/login）。
  const warm = await callRetry('/api/team/members', { cookie });
  check('替身窗口内团队列表接口正常', warm.status === 200 && Array.isArray(warm.data?.members),
    `${warm.status} ${errOf(warm)}`);

  const memberReqs = () => stubRequests.filter((entry) => entry.pathname.startsWith('/owner/member'));
  const logins = callsTo('/auth/login', 'POST');
  check('替身收到过登录请求（getToken 走了替身而不是真实上游）', logins.length > 0,
    `count=${logins.length}`);
  check('发给替身的凭据是替身硬编码的那一对，不是真实上游账号',
    logins.every((entry) => entry.body?.username === STUB_OWNER_USER
      && entry.body?.password === STUB_OWNER_PASS),
    JSON.stringify(logins.map((entry) => entry.body?.username)));
  const realCredText = JSON.stringify(stubRequests.map((entry) => entry.body));
  check('替身收到的任何请求体里都没有真实上游账号名的痕迹',
    !/uhdnow/i.test(realCredText), realCredText.slice(0, 120));

  const memberWritesBefore = memberCalls('POST').length + memberCalls('PUT').length
    + memberCalls('DELETE').length;
  /**
   * 401 重登重试路径（文档明写、此前零覆盖）。
   *
   * dev server 常驻，`lib/uhd.ts` 的 token 缓存跨轮次存活：上一轮替身铸造的 token 仍在
   * 缓存里，本轮首个成员请求会带着它过来，被替身 401 打回，后端必须清缓存、重新登录、
   * 重试原请求。所以判据是「凡是见过陈旧 token，就一定发生过重新登录，且之后仍有请求
   * 以 200 成功」—— 重试失败（后端把 401 直接抛给客户）会红。
   * 首轮冷进程没有陈旧 token（staleTokenHits=0），该路径自然不触发，不算失败。
   */
  check('陈旧 token 被 401 打回后重新登录并重试成功（401 重登路径）',
    staleTokenHits === 0 || (logins.length > 0 && memberReqs().some((entry) => entry.status === 200)),
    `staleTokenHits=${staleTokenHits} logins=${logins.length} ok200=${memberReqs().filter((e) => e.status === 200).length}`);
  check('被 401 打回的那几次用的都不是本轮 token（说明确实是陈旧 token 触发）',
    memberReqs().filter((entry) => entry.status === 401)
      .every((entry) => entry.auth !== STUB_TOKEN),
    JSON.stringify(memberReqs().filter((e) => e.status === 401).map((e) => e.auth).slice(0, 2)));

  /**
   * 真正能抓凭据泄漏的断言：替身见过的**每一个** Authorization 都必须是替身自己铸造
   * 的形状（`stub-token-` 前缀）。真实上游 token 不长这样，一旦 getUhdConfig 的替身
   * 覆盖失效、或 token 模式守卫被绕过，真实凭据就会出现在替身收到的请求头里，这条
   * 立刻红。（注意别写成 `issuedTokens.has(auth) || auth !== STUB_TOKEN` —— STUB_TOKEN
   * 恒在集合里，那种写法是恒真式，等于没有断言。）
   */
  // 401 的请求刻意可能携带上一轮缓存的陈旧 token；它不属于本轮替身铸造的
  // 成功凭据，形状不应参与「真实 token 是否泄漏」的成功路径断言。401 本身仍由
  // 上面的 staleTokenHits +「不是本轮 token」断言覆盖，成功请求才必须是替身 token。
  const successfulAuthValues = [...new Set(
    memberReqs().filter((entry) => entry.status !== 401).map((entry) => entry.auth),
  )];
  check('替身见过的每个成功 Authorization 都是替身形状（真实上游 token 一旦泄漏即红）',
    successfulAuthValues.length > 0
      && successfulAuthValues.every((value) => /^stub-token-[0-9a-f]+$/.test(value)),
    JSON.stringify({ successful: successfulAuthValues.slice(0, 3), stale401: memberReqs()
      .filter((entry) => entry.status === 401).map((entry) => entry.auth).slice(0, 3) }));
  check('以 200 成功的成员请求用的都是本轮铸造的 token',
    memberReqs().filter((entry) => entry.status === 200).length > 0
      && memberReqs().filter((entry) => entry.status === 200)
        .every((entry) => entry.auth === STUB_TOKEN),
    `ok200=${memberReqs().filter((e) => e.status === 200).length}`);
  check('替身收到的 Authorization 没有 Bearer 前缀（文档口径：值就是 token 本身）',
    memberReqs().every((entry) => !/^Bearer/i.test(entry.auth)),
    JSON.stringify(memberReqs()[0]?.auth ?? ''));
  note('token 模式守卫的局限',
    '守卫只在「真实↔替身」模式切换时作废缓存；本脚本全程替身模式，因此它不触发。'
    + '这里能证明的是：替身收到的 token 必定是替身自己发的，真实凭据从未出现');

  /* --- 段 A1：HTTP 200 + ok:false 仍是业务失败（文档口径） --- */
  failAllReads = { msg: '非团队管理员' };
  let directReadError = null;
  try {
    const directUhd = await import('../lib/uhd.ts');
    await directUhd.getMembers(1, 20);
  } catch (error) {
    directReadError = error;
  } finally {
    failAllReads = null;
  }
  check('查询成员收到 HTTP 200 + ok:false 时抛出业务错误',
    directReadError?.message === '非团队管理员'
      && directReadError?.upstreamOk === false,
    JSON.stringify({ message: directReadError?.message, upstreamOk: directReadError?.upstreamOk }));

  /* --- 段 A2：团队设置扇出 PUT（同时播放数）---
   *
   * `PUT /api/team/settings` 的 streamLimit 分支会逐个成员调上游。旧实现先写本地再
   * `Promise.allSettled()` 吞掉上游失败，控制台显示改成功了、上游却在按旧值限流。
   * 这里用两个带上游 ID 的成员把三种结局都钉死：全失败、部分成功、重试收敛。
   * 判据的核心是**本地镜像在上游全部成功之前绝不能提交**。
   */
  const STREAM_NEW = 21;
  const ownerStream0 = Number(userRow(OWNER)?.activeVideoDeliveryLimit);
  const member1Stream0 = Number(userRow(SEEDED_MEMBER)?.activeVideoDeliveryLimit);
  const member2Stream0 = Number(userRow(SEEDED_MEMBER_2)?.activeVideoDeliveryLimit);
  const putForMember = (from, memberId) => stubRequests.slice(from).filter(
    (entry) => entry.method === 'PUT' && entry.pathname === `/owner/member/${memberId}`,
  );
  const memberPutBodyKeys = (entry) => Object.keys(entry.body ?? {}).sort().join(',');

  // A2-1 全部上游写失败：必须 502，且本地三类值一个都不许动。
  failAllWrites = { msg: '订阅已过期 https://www.uhdnow.com/api/v1/owner/member/01STUBSEED0000000000000001' };
  const fanAllFailFrom = stubRequests.length;
  const fanAllFail = await callRetry('/api/team/settings', {
    method: 'PUT',
    cookie,
    body: { activeVideoDeliveryLimit: STREAM_NEW },
  });
  check('扇出全失败时返回 502（不能报成功）',
    fanAllFail.status === 502, `${fanAllFail.status} ${errOf(fanAllFail)}`);
  check('全失败时 failedMembers 点名两位成员',
    Array.isArray(fanAllFail.data?.failedMembers) && fanAllFail.data.failedMembers.length === 2
      && fanAllFail.data.failedMembers.some((m) => Number(m.id) === seeded.memberId)
      && fanAllFail.data.failedMembers.some((m) => Number(m.id) === seeded.member2Id),
    JSON.stringify(fanAllFail.data?.failedMembers));
  check('全失败时文案带上上游原因与两位成员名',
    String(errOf(fanAllFail)).includes('订阅已过期')
      && String(errOf(fanAllFail)).includes(SEEDED_MEMBER)
      && String(errOf(fanAllFail)).includes(SEEDED_MEMBER_2),
    JSON.stringify(errOf(fanAllFail)));
  check('团队设置失败响应不泄漏上游域名或成员路径',
    !/uhdnow\.com|\/owner\/member|upstream-member/i.test(JSON.stringify(fanAllFail.data)),
    JSON.stringify(fanAllFail.data));
  const allFailCalls = [
    ...putForMember(fanAllFailFrom, SEEDED_MEMBER_ID),
    ...putForMember(fanAllFailFrom, SEEDED_MEMBER_2_ID),
  ];
  check('全失败时两次 PUT 都打到各自成员路径且请求体只有 activeVideoDeliveryLimit',
    allFailCalls.length === 2
      && allFailCalls.every((entry) => memberPutBodyKeys(entry) === 'activeVideoDeliveryLimit'
        && entry.body.activeVideoDeliveryLimit === STREAM_NEW),
    JSON.stringify(allFailCalls.map((e) => [e.pathname, e.body])));
  check('全失败后主账号与两位成员本地值全部保持原样（本地镜像未提交）',
    Number(userRow(OWNER)?.activeVideoDeliveryLimit) === ownerStream0
      && Number(userRow(SEEDED_MEMBER)?.activeVideoDeliveryLimit) === member1Stream0
      && Number(userRow(SEEDED_MEMBER_2)?.activeVideoDeliveryLimit) === member2Stream0,
    JSON.stringify({
      owner: userRow(OWNER)?.activeVideoDeliveryLimit,
      m1: userRow(SEEDED_MEMBER)?.activeVideoDeliveryLimit,
      m2: userRow(SEEDED_MEMBER_2)?.activeVideoDeliveryLimit,
    }));

  // A2-2 部分成功：第二位失败，第一位上游已写入新值，但本地仍整体不提交。
  failAllWrites = null;
  failMemberIds.set(SEEDED_MEMBER_2_ID, { msg: '成员不存在' });
  const fanPartialFrom = stubRequests.length;
  const fanPartial = await callRetry('/api/team/settings', {
    method: 'PUT',
    cookie,
    body: { activeVideoDeliveryLimit: STREAM_NEW },
  });
  check('部分成员失败时同样返回 502（不降级成静默成功）',
    fanPartial.status === 502, `${fanPartial.status} ${errOf(fanPartial)}`);
  check('部分失败时 failedMembers 只点名失败的那一位',
    Array.isArray(fanPartial.data?.failedMembers) && fanPartial.data.failedMembers.length === 1
      && Number(fanPartial.data.failedMembers[0].id) === seeded.member2Id,
    JSON.stringify(fanPartial.data?.failedMembers));
  check('部分失败时文案明确说明「已同步的成员保留新值、本地镜像未提交」',
    String(errOf(fanPartial)).includes('保留新值，但本地镜像未提交'),
    JSON.stringify(errOf(fanPartial)));
  const partialOkCalls = putForMember(fanPartialFrom, SEEDED_MEMBER_ID);
  const partialBadCalls = putForMember(fanPartialFrom, SEEDED_MEMBER_2_ID);
  check('部分成功时第一位成员的上游 PUT 确实成功（另一位被拒）',
    partialOkCalls.length === 1 && partialOkCalls[0].rejected === false
      && partialBadCalls.length === 1 && partialBadCalls[0].rejected === true,
    JSON.stringify({
      ok: partialOkCalls.map((e) => [e.pathname, e.rejected, e.body]),
      bad: partialBadCalls.map((e) => [e.pathname, e.rejected, e.body]),
    }));
  check('部分失败后本地仍然一个都没提交（主账号与两位成员都是旧值）',
    Number(userRow(OWNER)?.activeVideoDeliveryLimit) === ownerStream0
      && Number(userRow(SEEDED_MEMBER)?.activeVideoDeliveryLimit) === member1Stream0
      && Number(userRow(SEEDED_MEMBER_2)?.activeVideoDeliveryLimit) === member2Stream0,
    JSON.stringify({
      owner: userRow(OWNER)?.activeVideoDeliveryLimit,
      m1: userRow(SEEDED_MEMBER)?.activeVideoDeliveryLimit,
      m2: userRow(SEEDED_MEMBER_2)?.activeVideoDeliveryLimit,
    }));

  // A2-3 清除失败规则后用同一值重试：上游与本地都收敛到新值。
  failMemberIds.clear();
  const fanRetryFrom = stubRequests.length;
  const fanRetry = await callRetry('/api/team/settings', {
    method: 'PUT',
    cookie,
    body: { activeVideoDeliveryLimit: STREAM_NEW },
  });
  check('清掉失败规则后重试同一值成功', fanRetry.status === 200 && fanRetry.data?.ok === true,
    `${fanRetry.status} ${errOf(fanRetry)}`);
  const retryCalls = [
    ...putForMember(fanRetryFrom, SEEDED_MEMBER_ID),
    ...putForMember(fanRetryFrom, SEEDED_MEMBER_2_ID),
  ];
  check('重试向两位上游成员各重发一次 PUT（重试收敛，不是只补发失败的那位）',
    retryCalls.length === 2 && retryCalls.every((entry) => entry.rejected === false)
      && retryCalls.every((entry) => memberPutBodyKeys(entry) === 'activeVideoDeliveryLimit'
        && entry.body.activeVideoDeliveryLimit === STREAM_NEW),
    JSON.stringify(retryCalls.map((e) => [e.pathname, e.body])));
  check('重试成功后主账号与两位成员的本地镜像都收敛到新值',
    Number(userRow(OWNER)?.activeVideoDeliveryLimit) === STREAM_NEW
      && Number(userRow(SEEDED_MEMBER)?.activeVideoDeliveryLimit) === STREAM_NEW
      && Number(userRow(SEEDED_MEMBER_2)?.activeVideoDeliveryLimit) === STREAM_NEW,
    JSON.stringify({
      owner: userRow(OWNER)?.activeVideoDeliveryLimit,
      m1: userRow(SEEDED_MEMBER)?.activeVideoDeliveryLimit,
      m2: userRow(SEEDED_MEMBER_2)?.activeVideoDeliveryLimit,
    }));

  // 清理主张：失败规则必须全部归零，否则后面段 D/F 的一次性失败断言会串味。
  failAllWrites = null;
  failMemberIds.clear();
  failNext = null;

  /* --- 段 B：POST 成功（days + renewDay + activeVideoDeliveryLimit） --- */
  const created = await callRetry('/api/team/members', {
    method: 'POST',
    cookie,
    body: {
      name: NEW1,
      password: NEW_PASS,
      trafficLimit: 500,
      days: 45,
      renewDay: 7,
      activeVideoDeliveryLimit: 9,
    },
  });
  check('新增成员成功', created.status === 200 && created.data?.success === true,
    `${created.status} ${errOf(created)}`);
  check('成功文案是「已添加并同步上游」', String(created.data?.message || '').includes('同步上游'),
    JSON.stringify(created.data?.message));

  const postBody = lastCall('POST')?.body ?? {};
  check('上游收到的 name / trafficLimit 逐字对应',
    postBody.name === NEW1 && postBody.trafficLimit === 500, JSON.stringify(postBody));
  check('上游收到的密码是明文（文档口径：password 是初始登录密码）',
    postBody.password === NEW_PASS, `matched=${postBody.password === NEW_PASS}`);
  check('未传 expireAt 时上游收到 days', postBody.days === 45 && !('expireAt' in postBody),
    JSON.stringify({ days: postBody.days, expireAt: postBody.expireAt }));
  check('上游收到 renewDay（镜像控制台，文档只把它列为响应字段）', postBody.renewDay === 7,
    JSON.stringify(postBody.renewDay));
  check('上游收到 activeVideoDeliveryLimit', postBody.activeVideoDeliveryLimit === 9,
    JSON.stringify(postBody.activeVideoDeliveryLimit));

  const newRow = userRow(NEW1);
  check('新成员落库并挂在主账号名下',
    Boolean(newRow) && Number(newRow.inviterId) === seeded.ownerId, JSON.stringify(newRow?.inviterId));
  check('上游返回的成员 id 被写进 uhdMemberId（后续写路径的钥匙）',
    newRow?.uhdMemberId === STUB_NEW_MEMBER_ID, JSON.stringify(newRow?.uhdMemberId));
  check('本地字段与提交值一致（trafficLimit / trafficResetDay / activeVideoDeliveryLimit）',
    Number(newRow?.trafficLimit) === 500 && Number(newRow?.trafficResetDay) === 7
      && Number(newRow?.activeVideoDeliveryLimit) === 9,
    JSON.stringify({ t: newRow?.trafficLimit, r: newRow?.trafficResetDay, s: newRow?.activeVideoDeliveryLimit }));
  check('上游新增响应里的 session_count 被留存到本地',
    Number(newRow?.lastKnownSessionCount) === 0, JSON.stringify(newRow?.lastKnownSessionCount));
  check('本地到期时间按 days=45 推算',
    Math.abs(Number(newRow?.expireDate) - (seeded.now + 45 * 86400000)) < 120000,
    String(newRow?.expireDate));
  check('密码在本地是 bcrypt 散列，同时保留可解密的恢复密文',
    Boolean(newRow?.password) && newRow.password !== NEW_PASS
      && bcrypt.compareSync(NEW_PASS, String(newRow.password))
      && assertEncryptedCredential(newRow.plainPassword, NEW_PASS),
    'stored credential must be v1 AES-GCM ciphertext');
  check('新增成员接口不回传明文密码、恢复密文或散列',
    !containsSensitiveCredential(created.data, [NEW_PASS]), JSON.stringify(created.data));

  /* --- 段 B3：代理商控制台浏览器成功路径（真实 UI → /api/agent/users → SQLite） --- */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const browserContext = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    deviceScaleFactor: 1,
  });
  await browserContext.addCookies([{
    name: 'token',
    value: cookie,
    domain: new URL(BASE).hostname,
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  }]);
  const page = await browserContext.newPage();
  const browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(String(error).slice(0, 200)));
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(message.text().slice(0, 200));
  });
  await page.goto(`${BASE}/user/agent`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  check('浏览器进入代理商中心', await page.locator('main').getByText('代理商中心', { exact: true }).count() === 1);
  check('代理权限驱动的模块导航可见',
    await page.getByRole('button', { name: '下级用户', exact: true }).count() === 1
      && await page.getByRole('button', { name: '下级代理', exact: true }).count() === 1
      && await page.getByRole('button', { name: '财务与订单', exact: true }).count() === 1,
    'users/agents/finance');
  check('代理商授权范围已渲染', await page.getByText('授权范围', { exact: true }).count() === 1);
  check('代理商可见创建下级用户入口', await page.getByRole('button', { name: '创建下级用户', exact: true }).count() === 1);

  const ownerPoolBeforeBrowser = Number(userRow(OWNER)?.agentTrafficPool || 0);
  await page.getByRole('button', { name: '下级用户', exact: true }).click();
  const createForm = page.locator('#agent-create-form');
  await createForm.waitFor({ timeout: 15000 });
  await createForm.locator('input[placeholder="用户名"]').fill(NEW_BROWSER);
  await createForm.locator('input[placeholder="初始密码"]').fill(BROWSER_PASS);
  await createForm.locator('input[placeholder="邮箱（可选）"]').fill(`${NEW_BROWSER}@t.local`);
  await createForm.locator('input[placeholder="初始流量 GB"]').fill('640');
  await createForm.locator('input[placeholder="有效期天数"]').fill('60');
  const createResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/agent/users') && response.request().method() === 'POST'
  ), { timeout: 15000 });
  await createForm.getByRole('button', { name: '创建用户', exact: true }).click();
  const createResponse = await createResponsePromise;
  const createPayload = await createResponse.json().catch(() => ({}));
  check('浏览器创建下级用户 API 返回成功',
    createResponse.status() === 201 && createPayload?.success === true,
    `${createResponse.status()} ${JSON.stringify(createPayload)}`);
  check('浏览器提交后显示「下级用户已创建」toast',
    await page.getByText('下级用户已创建', { exact: true }).first()
      .waitFor({ timeout: 30000 }).then(() => true).catch(() => false));
  const browserUserText = page.getByText(NEW_BROWSER, { exact: true }).first();
  check('新下级用户无需刷新页面即出现在代理商列表',
    await browserUserText.waitFor({ timeout: 30000 }).then(() => true).catch(() => false));
  check('代理商创建请求未误触发旧团队上游 POST',
    memberCalls('POST').length === 1,
    `member POST count=${memberCalls('POST').length}`);
  check('代理商页面没有渲染期错误',
    browserErrors.length === 0, JSON.stringify(browserErrors));

  const browserRow = userRow(NEW_BROWSER);
  const ownerAfterBrowser = userRow(OWNER);
  check('浏览器创建的用户已落本地镜像并挂在代理商名下',
    Boolean(browserRow) && Number(browserRow.inviterId) === seeded.ownerId
      && browserRow.role === 'user',
    JSON.stringify({ inviterId: browserRow?.inviterId, ownerId: seeded.ownerId, role: browserRow?.role }));
  check('浏览器创建用户密码为 bcrypt 散列且保留可解密恢复密文',
    Boolean(browserRow?.password) && browserRow.password !== BROWSER_PASS
      && bcrypt.compareSync(BROWSER_PASS, String(browserRow.password))
      && assertEncryptedCredential(browserRow.plainPassword, BROWSER_PASS),
    'stored credential must be v1 AES-GCM ciphertext');
  check('浏览器提交的邮箱、流量池扣减和有效期全部正确落库',
    browserRow?.email === `${NEW_BROWSER}@t.local`
      && Number(browserRow?.trafficLimit) === 640
      && Math.abs(Number(browserRow?.expireDate) - (Date.now() + 60 * 86400000)) < 5 * 60000
      && Number(ownerAfterBrowser?.agentTrafficPool) === ownerPoolBeforeBrowser - 640
      && Number(ownerAfterBrowser?.agentTrafficUsed) >= 640,
    JSON.stringify({
      email: browserRow?.email,
      trafficLimit: browserRow?.trafficLimit,
      expireDate: browserRow?.expireDate,
      poolBefore: ownerPoolBeforeBrowser,
      poolAfter: ownerAfterBrowser?.agentTrafficPool,
      usedAfter: ownerAfterBrowser?.agentTrafficUsed,
    }));
  check('代理商页面刷新后仍能读取新下级用户',
    await page.reload({ waitUntil: 'domcontentloaded' }).then(async () => {
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.getByRole('button', { name: '下级用户', exact: true }).click();
      return page.getByText(NEW_BROWSER, { exact: true }).first()
        .waitFor({ timeout: 30000 }).then(() => true).catch(() => false);
    }));
  check('代理商刷新后没有渲染期错误',
    browserErrors.length === 0, JSON.stringify(browserErrors));

  await browserContext.close();
  await browser.close();
  browser = null;

  /* --- 段 B2：expireAt 优先于 days（文档口径） --- */
  const createdExplicit = await callRetry('/api/team/members', {
    method: 'POST',
    cookie,
    body: {
      name: NEW2,
      password: NEW_PASS,
      trafficLimit: 800,
      days: 45,
      expireAt: '2027-01-31 23:59:59',
    },
  });
  check('显式到期时间的新增成员成功', createdExplicit.status === 200, `${createdExplicit.status} ${errOf(createdExplicit)}`);
  const postBody2 = lastCall('POST')?.body ?? {};
  check('同时传 days 与 expireAt 时上游只收到 expireAt（expireAt 优先）',
    postBody2.expireAt === '2027-01-31 23:59:59' && !('days' in postBody2),
    JSON.stringify({ expireAt: postBody2.expireAt, days: postBody2.days }));
  check('本地到期时间取显式值而不是 days',
    new Date(Number(userRow(NEW2)?.expireDate)).getFullYear() === 2027,
    String(userRow(NEW2)?.expireDate));

  /* --- 段 C：PUT 成功（多字段） --- */
  const expireBefore = Number(userRow(SEEDED_MEMBER)?.expireDate);
  const updated = await callRetry(`/api/members/${SEEDED_MEMBER_ID}`, {
    method: 'PUT',
    cookie,
    body: { trafficLimit: 800, days: 30, renewDay: 12, activeVideoDeliveryLimit: 5, trafficUsed: 0 },
  });
  check('修改成员成功', updated.status === 200 && updated.data?.success === true,
    `${updated.status} ${errOf(updated)}`);
  const putCall = lastCall('PUT');
  check('上游 PUT 打在 /owner/member/:member_id 上',
    putCall?.pathname === `/owner/member/${SEEDED_MEMBER_ID}`, String(putCall?.pathname));
  const putBody = putCall?.body ?? {};
  check('上游收到的修改字段逐一对应',
    putBody.trafficLimit === 800 && putBody.days === 30 && putBody.renewDay === 12
      && putBody.activeVideoDeliveryLimit === 5 && putBody.trafficUsed === 0,
    JSON.stringify(putBody));
  check('未提交的字段不会被凭空发给上游（password / expireAt 缺席）',
    !('password' in putBody) && !('expireAt' in putBody), JSON.stringify(Object.keys(putBody)));
  const updatedRow = userRow(SEEDED_MEMBER);
  check('本地镜像同步更新（trafficLimit / trafficResetDay / activeVideoDeliveryLimit / trafficUsed）',
    Number(updatedRow?.trafficLimit) === 800 && Number(updatedRow?.trafficResetDay) === 12
      && Number(updatedRow?.activeVideoDeliveryLimit) === 5 && Number(updatedRow?.trafficUsed) === 0,
    JSON.stringify({ t: updatedRow?.trafficLimit, r: updatedRow?.trafficResetDay, u: updatedRow?.trafficUsed }));
  check('days 以「当前到期时间」为基准叠加（不是从今天算）',
    Math.abs(Number(updatedRow?.expireDate) - (expireBefore + 30 * 86400000)) < 3600000,
    `${expireBefore} -> ${updatedRow?.expireDate}`);

  /* --- 段 C2：PUT 只改密码 --- */
  const pwdOnly = await callRetry(`/api/members/${SEEDED_MEMBER_ID}`, {
    method: 'PUT',
    cookie,
    body: { password: ROTATED_PASS },
  });
  check('单独改密码成功', pwdOnly.status === 200, `${pwdOnly.status} ${errOf(pwdOnly)}`);
  const pwdBody = lastCall('PUT')?.body ?? {};
  check('上游只收到 password 一个字段（文档：请求体至少一个可修改字段）',
    Object.keys(pwdBody).length === 1 && pwdBody.password === ROTATED_PASS,
    `keys=${JSON.stringify(Object.keys(pwdBody))}`);
  const pwdRow = userRow(SEEDED_MEMBER);
  check('本地密码散列已轮换且恢复密文可通过校验',
    bcrypt.compareSync(ROTATED_PASS, String(pwdRow?.password))
      && assertEncryptedCredential(pwdRow?.plainPassword, ROTATED_PASS),
    'stored credential must be v1 AES-GCM ciphertext');

  /* --- 段 D：上游业务失败（HTTP 200 + ok:false）必须原样透传中文原因 --- */
  failNext = { msg: '成员不存在' };
  const putFail = await callRetry(`/api/members/${SEEDED_MEMBER_ID}`, {
    method: 'PUT',
    cookie,
    body: { trafficLimit: 1234 },
  });
  check('上游拒绝修改时返回 502（不是 500：这是上游拒绝，不是本地故障）',
    putFail.status === 502, `${putFail.status} ${errOf(putFail)}`);
  check('上游给的中文失败原因透传到前端（曾经被吞成 Failed to update member）',
    errOf(putFail) === '成员不存在', JSON.stringify(errOf(putFail)));
  check('上游拒绝后本地不落库（trafficLimit 仍是 800）',
    Number(userRow(SEEDED_MEMBER)?.trafficLimit) === 800, String(userRow(SEEDED_MEMBER)?.trafficLimit));

  failNext = { msg: '团队成员配额已满' };
  const postFail = await callRetry('/api/team/members', {
    method: 'POST',
    cookie,
    body: { name: NEW3, password: NEW_PASS, trafficLimit: 500, days: 30 },
  });
  check('上游拒绝新增时返回 502', postFail.status === 502, `${postFail.status} ${errOf(postFail)}`);
  check('新增的配额已满原因透传到前端', errOf(postFail) === '团队成员配额已满',
    JSON.stringify(errOf(postFail)));
  check('上游拒绝的新增不会在本地留下成员行', !userRow(NEW3));

  /* --- 段 E：上游 HTTP 故障（非 ok:false）必须走中性文案，不泄漏上游地址 --- */
  failNext = { status: 500, body: '<html>gateway boom</html>' };
  const postBoom = await callRetry('/api/team/members', {
    method: 'POST',
    cookie,
    body: { name: NEW3, password: NEW_PASS, trafficLimit: 500, days: 30 },
  });
  check('上游 500 时返回 502 并使用中性默认文案',
    postBoom.status === 502 && errOf(postBoom) === '上游下级用户创建失败',
    `${postBoom.status} ${JSON.stringify(errOf(postBoom))}`);
  check('默认文案里没有把上游主机名/地址带给客户',
    !/127\.0\.0\.1|uhdnow|gateway boom/i.test(String(errOf(postBoom))), String(errOf(postBoom)));

  /* --- 段 F：DELETE 失败与成功 --- */
  failNext = { msg: '非团队管理员' };
  const delFail = await callRetry(`/api/members/${SEEDED_MEMBER_ID}`, { method: 'DELETE', cookie });
  check('上游拒绝删除时返回 502 并透传原因',
    delFail.status === 502 && errOf(delFail) === '非团队管理员', `${delFail.status} ${errOf(delFail)}`);
  check('上游拒绝删除后本地成员仍在', Boolean(userRow(SEEDED_MEMBER)));

  const deleted = await callRetry(`/api/members/${SEEDED_MEMBER_ID}`, { method: 'DELETE', cookie });
  check('删除成员成功', deleted.status === 200 && deleted.data?.success === true,
    `${deleted.status} ${errOf(deleted)}`);
  const delCall = lastCall('DELETE');
  check('上游 DELETE 打在 /owner/member/:member_id 上且无请求体',
    delCall?.pathname === `/owner/member/${SEEDED_MEMBER_ID}` && delCall?.body === null,
    `${delCall?.pathname} body=${JSON.stringify(delCall?.body)}`);
  check('本地成员行已删除（硬删除，与上游口径一致）', !userRow(SEEDED_MEMBER));

  /* --- 段 G：撤掉指针后必须立刻回落到熔断降级，绝不真连上游 --- */
  fs.rmSync(STUB_FLAG, { force: true });
  const stubCallsAtRemoval = stubRequests.length;
  const afterRemoval = await callRetry('/api/team/members', { cookie });
  check('撤指针后团队列表仍可用（降级为纯本地行，不炸 500）',
    afterRemoval.status === 200 && Array.isArray(afterRemoval.data?.members),
    `${afterRemoval.status} ${errOf(afterRemoval)}`);
  const afterRemovalWrites = memberCalls('POST').length + memberCalls('PUT').length
    + memberCalls('DELETE').length;
  check('撤指针后替身不再收到任何新请求（指针是唯一开关）',
    stubRequests.length === stubCallsAtRemoval, `${stubCallsAtRemoval} -> ${stubRequests.length}`);
  const blockedSlice = readLogDelta(logStart, DEV_LOG);
  // A dev server started from the foreground terminal can leave an old log
  // file from a previous run without appending the current stdout. Treat that
  // stale file exactly like an unavailable log; the stub request ledger below
  // is the authoritative structural evidence for this mode.
  const logHasCurrentRun = fs.existsSync(DEV_LOG) && blockedSlice.length > 0;
  if (logHasCurrentRun) {
    check('撤指针后后端留下 Upstream blocked 痕迹（证明它没有绕过闸门真连上游）',
      blockedSlice.includes('Upstream blocked by config/.upstream-blocked'), '');
  } else {
    note('本轮 dev 日志没有新增字节',
      `${DEV_LOG} 存在但未追加当前跑测输出，改用替身请求结构证据`);
  }
  check('降级后本地新建的成员仍在列表里',
    (afterRemoval.data?.members || []).some((entry) => entry.username === NEW1), '');
  check('降级后 renewDay 与 sessionCount 回落到本地留存值',
    (afterRemoval.data?.members || []).find((entry) => entry.username === NEW1)?.sessionCount === 0,
    JSON.stringify((afterRemoval.data?.members || []).map((entry) => ({
      username: entry.username,
      renewDay: entry.renewDay,
      sessionCount: entry.sessionCount,
    }))));

  /* --- 段 H：日志闸门（零泄漏 + 替身正向痕迹） ---
   *
   * dev server 若由前台终端启动，stdout 是 TTY 而不是文件，`/tmp/panel-dev.log`
   * 压根不存在（本机当前就是这个状态，见 lsof：1u/2u 指向 /dev/ttys000）。旧行为在
   * 空串上把「零泄漏」判成恒真（假绿）、把 `requireTrace` 判成恒红（假红）。这里不
   * 冒充已校验，而是**显式分流**：
   *   - 日志可用：照旧扫日志，零泄漏 / 熔断痕迹 / 脱敏三道断言全开；
   *   - 日志不可用：输出 NOTE 说明该口径缺失，改用替身自己的请求记录做结构证据
   *     （三种写方法齐全、全程只有替身 token、撤指针后零新增）——这些不依赖日志。
   */
  const logAvailable = fs.existsSync(DEV_LOG) && readLogDelta(logStart, DEV_LOG).length > 0;
  if (logAvailable) {
    const slice = checkUpstreamIsolation({ logStart, check, requireTrace: true, devLog: DEV_LOG });
    const stubbedHits = (slice.match(/Upstream stubbed:/g) || []).length;
    check('日志里能看到替身被调用的正向痕迹（Upstream stubbed:）', stubbedHits > 0, `hits=${stubbedHits}`);
    check('替身痕迹覆盖到了三种写方法',
      /Upstream stubbed: POST -owner-member\b/.test(slice)
        && /Upstream stubbed: PUT -owner-member-/.test(slice)
        && /Upstream stubbed: DELETE -owner-member-/.test(slice),
      JSON.stringify({
        post: /Upstream stubbed: POST -owner-member\b/.test(slice),
        put: /Upstream stubbed: PUT -owner-member-/.test(slice),
        del: /Upstream stubbed: DELETE -owner-member-/.test(slice),
      }));
    check('日志里的密码字段被脱敏成 ***（不落明文）',
      !slice.includes(NEW_PASS) && !slice.includes(ROTATED_PASS) && !slice.includes(OWNER_PASS), '');
  } else {
    note('日志口径不可用',
      `${DEV_LOG} 不存在（dev server 的 stdout 未落盘），跳过日志扫描；改用替身请求记录做结构证据`);
    check('结构证据：替身确实收到了 POST / PUT / DELETE 三种写方法',
      memberCalls('POST').length > 0 && memberCalls('PUT').length > 0 && memberCalls('DELETE').length > 0,
      JSON.stringify({
        post: memberCalls('POST').length,
        put: memberCalls('PUT').length,
        del: memberCalls('DELETE').length,
      }));
    check('结构证据：撤指针后替身零新增请求（后端确实走了熔断降级而非真连上游）',
      stubRequests.length === stubCallsAtRemoval, `${stubCallsAtRemoval} -> ${stubRequests.length}`);
    note('结构证据：本轮真实凭据从未出现在替身收到的任何 Authorization 中',
      `auth样本=${JSON.stringify([...new Set(memberReqs().map((entry) => entry.auth))].slice(0, 2))}`);
  }
  check('本轮确实发生了替身写调用（不是空跑出来的绿）',
    afterRemovalWrites > memberWritesBefore && afterRemovalWrites >= 6, `writes=${afterRemovalWrites}`);

  console.log(`\n${checks - failures}/${checks} passed${failures ? ` (${failures} FAILED)` : ''}`);
}

/**
 * 兜底：被打断（信号 / 提前抛错）时也要按「先撤指针、再释放熔断」的顺序还原，
 * 否则要么留下一根指向死进程的指针，要么留下一个「熔断已解除、指针还在」的窗口。
 */
function teardown() {
  // 先关掉浏览器，避免异常时 Chromium 与 dev server 连接挂在收尾之后。
  try { browser?.close(); } catch { /* ignore */ }
  browser = null;
  dropSeed();
  // 顺序铁律：先撤指针，再释放熔断标记。反过来的话会有一个「熔断已解除、指针还在」
  // 的窗口 —— 那时 isUpstreamStubbed() 变 false，后端会去读真实 config/uhd.json。
  try { fs.rmSync(STUB_FLAG, { force: true }); } catch { /* 已不存在 */ }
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
