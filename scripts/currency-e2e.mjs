/**
 * 后台「货币设置」两个键 → 全站每一个金额点位的接线 E2E。
 *
 * 背景：`currency_symbol` / `currency_unit` 此前是**死开关**，而且假得有两层——
 * ① 这两个键不在 `site-config` 的 isPublic 白名单里，`/api/public/config` 从不下发，
 * 于是 `app/pricing/page.tsx` 那行 `config.currency_symbol || '$'` 永远拿到
 * `undefined`，运营者在后台改成 `€` 前台一个字符都不变；② 设置页把默认符号渲染成
 * `¥`，定价页回落到 `$`，同一个「从没配过」的状态两个页面给两种符号。
 * 接线后由 `lib/currency.ts`（纯函数，前后端共用）+ `lib/currency-server.ts`
 * （服务端查库）+ `lib/use-wallet-symbol.ts`（浏览器带模块级缓存的 hook）统一派生。
 * 本脚本守住接线之后的真实行为。
 *
 * 覆盖面：
 * - **缺行回落**：两个键都不存在时，定价页 / 用户中心 / 后台一律 `¥` + `CNY` + 脚注
 *   「以上价格以人民币计」，且 `/api/public/config` 里就是**缺行**（默认值只在渲染层
 *   回落，不写回库）。后台两个输入框显示的也是 `¥` / `CNY` —— 界面显示什么，
 *   生效行为就是什么。
 * - **配置生效**：种子 `€` / `EUR` 后，定价卡价、年付行、用户中心余额、套餐卡、
 *   资金明细、兑换码、邀请返利、订阅记录、后台六处全部跟着变。
 * - **网关实收刻意不跟随**：充值弹窗的 `充值金额 (人民币)` 标签与 `¥10/¥30/¥50/¥70`
 *   预设、易支付确认徽章 `¥10.00`、人民币上限提示都是常量。收的是
 *   CNY 却标 `€` 是说谎，所以这条"不变"和上面的"变"同等重要。
 * - **混币订单**：`Order.amount` 不是单一币种。`plan_purchase` 走钱包符号，
 *   `recharge` 走 `¥`（网关实收），`recharge` + `details.gateway === 'crypto'`
 *   又回到钱包符号。三行并排断言，任何一行归错类都会红。
 * - **服务端货币**：在 `/user/redeem` 用 UI 生成一张 5 面值的余额卡密，验证
 *   `getCurrencyDisplay()` 拼出的 `details.description` 含 `€5.00`、Order 写了
 *   `redeem_generate` 且 `amount = -5`、余额同步扣减。这是服务端读配置的唯一测点。
 * - **后台 UI 双向编辑**：在设置页把 `€`→`£`、`EUR`→`GBP`，等「已保存」指示器
 *   落定，再验库里 isPublic=1、`/api/public/config` 暴露、前台脚注变成
 *   「以上价格以英镑计」、后台用户抽屉标签变成 `钱包余额 (GBP)`。
 *   同时断言运行时 `uhd.json` 内容一字未改（无关设置不得写上游凭据）。
 * - **历史不被追溯改写**：符号从 `€` 改成 `£` 之后，后台卡密列表显示 `£5`
 *   （跟随当前配置），但那张卡密订单里冻结的 `description` 仍是 `€5.00`。
 * - **黑白模式**：用户中心 `.user-shell` 与后台 `main` 内无「冻结色」（前景色两态
 *   相同而背景明显变化 = 硬编码 `text-white` 没有 `.light` 覆盖），两态对比度都过线。
 *   定价页刻意跳过：它是上游的深色营销页，`text-white` 是设计本身。
 * - **响应式**：390 / 834 / 1440 三档无横向溢出。
 * - **控制台与网络**：全程零 console error、零失败响应、零上游触达。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *     node --no-warnings scripts/currency-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { installTelegramSettingsGuards } from './lib/telegram-settings.mjs';
import { fetchJsonResilient, gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';
import { warmPaths } from './lib/warm-routes.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio, luminance } from './lib/color.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const UHD_CONFIG = path.join(process.env.PANEL_CONFIG_DIR || path.join(ROOT, 'config'), 'uhd.json');
const SHOTS = process.env.SHOTS_DIR || '/tmp/currency-shots';
/**
 * 跑测期间的「原始设置快照」。跨进程自愈用：上一轮被 SIGKILL / OOM 打断时兜底
 * guard 来不及跑，库里会留下 `currency_symbol=€` 这类夹具残值 —— 而运营者本来
 * 就可以合法地配任何符号，残值**没有内在判据**可认，只能落盘还原。
 */
const HEAL_SNAPSHOT = '/tmp/currency-e2e-snapshot.json';

const PREFIX = 'zz-cur-';
const PASS = 'Currency2026!pass';
const HASH = bcrypt.hashSync(PASS, 8);
const DAY = 86_400_000;
/** 让 /user/* 真正渲染而不是被门槛页顶替：planId + 未到期 + 有流量。 */
const PLAN_ID = Number(process.env.CURRENCY_PLAN_ID || 2);
const PLAN_TRAFFIC_GB = 700;
/**
 * 种子余额。生成一张 5 面值卡密后应变成 45 —— 这个差值同时验证了
 * `/api/redeem/generate` 真的在同一个事务里扣了钱。
 */
const SEED_BALANCE = 50;

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

/** 本脚本会改动的全部键（只有这两个，别的一律不碰）。 */
const TOUCHED_KEYS = ['currency_symbol', 'currency_unit'];

/**
 * 易支付换算的期望值。`recharge_usd2cny` 与 `fee_rate` 在库里都是**缺行**，
 * 走 `DEFAULT_USD2CNY = 7.2` 与 `feePercent = 0`（PaymentMethod id 1「支付宝」），
 * 所以 $10 → ¥72.00。这条刻意不跟随货币设置。
 */
const EPAY_CNY_FOR_10CNY = '10.00';

/** 三条种子订单，刻意各踩一条币种分支（见 `orderAmountSymbol`）。 */
const SEED_ORDERS = [
  { amount: 4, type: 'plan_purchase', details: { planName: 'China 优化版' }, ageDays: 5 },
  { amount: 50, type: 'recharge', details: {}, ageDays: 3 },
  { amount: 10, type: 'recharge', details: { gateway: 'crypto' }, ageDays: 1 },
];

const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
// dev server 会并发写同一个库；没有 busy_timeout 时 SQLite 直接抛 database is locked。
db.exec('PRAGMA busy_timeout = 15000');

/**
 * 套餐是后台可配置数据，不是上游旧快照的常量。验收必须读取当前公开目录，
 * 否则人民币套餐调整后会把真实产品误判成失败（旧脚本曾硬编码 $1.2/$4/...）。
 */
function formatPlanPrice(value) {
  const number = Number(value);
  return Number.isFinite(number) && number % 1 === 0 ? number.toFixed(0) : number.toFixed(1);
}
function formatDurationLabel(days) {
  const value = Number(days) || 0;
  if (value <= 0) return '长期';
  if (value % 365 === 0) return `${value / 365} 年`;
  if (value % 30 === 0) return `${value / 30} 个月`;
  return `${value} 天`;
}
const PLAN_PRICES = db.prepare(
  `select id, price, yearlyPrice, duration
     from Plan
    where isActive = 1 and cycle in ('month', 'quarter', 'year')
    order by sortOrder asc, id asc`,
).all().map((row) => ({
  id: Number(row.id),
  rawMonthly: Number(row.price),
  monthly: formatPlanPrice(row.price),
  rawYearly: row.yearlyPrice == null ? null : Number(row.yearlyPrice),
  yearly: row.yearlyPrice == null ? null : formatPlanPrice(row.yearlyPrice),
  duration: Number(row.duration) || 0,
  durationLabel: formatDurationLabel(row.duration),
}));
if (PLAN_PRICES.length === 0) {
  throw new Error('currency-e2e requires at least one active public plan');
}

let checks = 0;
let failures = 0;
let activeBrowser = null;
const failedNames = [];
/** UI 生成的卡密，清场时按 code 精确删（RedeemCode 没有 ownerId 列）。 */
const generatedCodes = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    failedNames.push(name);
  }
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function withLockRetry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try { return fn(); } catch (error) {
      if (error?.code !== 'ERR_SQLITE_ERROR' || error?.errcode !== 5 || attempt > 8) throw error;
      console.log(`retry(${attempt}) ${label}: ${error.errstr}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * attempt);
    }
  }
}
const run = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args));
const qa = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).all(...args));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settingValue = (key) => q1('select value from SystemSetting where key = ?', key)?.value ?? null;
const settingRows = () => Number(q1('select count(*) as n from SystemSetting').n);

/* --------------------------- 设置快照 / 还原 --------------------------- */
function healPreviousRun() {
  let snap;
  try {
    snap = JSON.parse(fs.readFileSync(HEAL_SNAPSHOT, 'utf8'));
  } catch {
    return; // 没有快照：上一轮正常结束（或从没跑过），无需自愈
  }
  const ownerPid = Number(snap?.pid);
  // signal 0 只做存在性检查，不发真信号。持有者还活着说明有别的跑测正在进行，
  // 绝不能抢它的快照（否则那一轮的还原会被我们改掉）。
  let alive = false;
  if (Number.isInteger(ownerPid) && ownerPid > 0 && ownerPid !== process.pid) {
    try { process.kill(ownerPid, 0); alive = true; } catch { alive = false; }
  }
  if (alive) {
    console.log(`NOTE 检测到另一个跑测仍在进行（pid ${ownerPid}），本轮不自愈、不覆盖其快照`);
    return;
  }
  const saved = snap?.settings;
  if (saved && typeof saved === 'object') {
    for (const [key, row] of Object.entries(saved)) {
      if (!row) run('delete from SystemSetting where key = ?', key);
      else run(
        `insert into SystemSetting (key, value, isPublic) values (?, ?, ?)
         on conflict(key) do update set value = excluded.value, isPublic = excluded.isPublic`,
        key, String(row.value), Number(row.isPublic) ? 1 : 0,
      );
    }
    console.log(`heal 上一轮跑测被打断（pid ${ownerPid} 已不在），按其快照还原 ${Object.keys(saved).length} 个设置键`);
  }
  purgeSeedUsers();
  console.log(`heal 已清掉上一轮残留的 ${PREFIX}* 种子账号与其订单/卡密`);
}

/** 读出一行的 value 与 isPublic；缺行返回 null（还原时等价于删除）。 */
function readSettingRow(key) {
  const row = q1('select value, isPublic from SystemSetting where key = ?', key);
  return row ? { value: row.value, isPublic: row.isPublic ? 1 : 0 } : null;
}

/**
 * 写一个键。**isPublic=1 是必须的**：`/api/public/config` 只 `where: { isPublic: true }`，
 * 直接插库的行默认不公开，前台就永远看不到种子配置，所有断言都会在"符号没变"上假绿。
 * 走后台保存路径时 isPublic 由 `site-config` 的白名单置 1，脚本绕过了那条路径，
 * 所以必须自己补上。
 */
function setSetting(key, value) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
     on conflict(key) do update set value = excluded.value, isPublic = 1`,
    key, String(value),
  );
}
function deleteSetting(key) {
  run('delete from SystemSetting where key = ?', key);
}
function applySnapshot() {
  for (const [key, row] of savedSettings) {
    if (!row) deleteSetting(key);
    else run(
      `insert into SystemSetting (key, value, isPublic) values (?, ?, ?)
       on conflict(key) do update set value = excluded.value, isPublic = excluded.isPublic`,
      key, String(row.value), row.isPublic,
    );
  }
}

/**
 * 删掉所有种子用户及其子表数据。`RedeemCode` 没有 ownerId 列，UI 生成的卡密
 * 只能按 code 删 —— 先从该用户 `redeem_generate` 订单的 details 里把 code 挖出来，
 * 再删卡密、再删订单、最后删用户。顺序不能反（Order 有外键指向 User）。
 */
function purgeSeedUsers() {
  const ids = qa('select id from User where username like ?', `${PREFIX}%`).map((r) => Number(r.id));
  for (const id of ids) {
    let codes = [];
    try {
      codes = qa(
        `select json_extract(details, '$.code') as code from "Order"
         where userId = ? and type = 'redeem_generate'`, id,
      ).map((r) => r.code).filter(Boolean);
    } catch {
      codes = []; // 极老的 SQLite 没有 JSON1：generatedCodes 兜底
    }
    for (const code of [...codes, ...generatedCodes]) {
      run('delete from RedeemCode where code = ?', code);
    }
    for (const [table, column] of CHILD_TABLES) run(`delete from "${table}" where "${column}" = ?`, id);
    run('delete from InviteCode where ownerId = ?', id);
    run('delete from MediaFavorite where userId = ?', id);
    run('delete from MediaPlaybackState where userId = ?', id);
  }
  run('delete from User where username like ?', `${PREFIX}%`);
  for (const code of generatedCodes) run('delete from RedeemCode where code = ?', code);
  generatedCodes.length = 0;
  run('delete from NotifyLog where userId not in (select id from User)');
}

/** 删用户前必须先删子表：Session / Order 等都有外键。 */
const CHILD_TABLES = [
  ['Session', 'userId'], ['SecurityFlow', 'userId'], ['SecurityChallenge', 'userId'],
  ['SecurityEvent', 'userId'], ['NotifyLog', 'userId'], ['Order', 'userId'],
  ['CommissionLog', 'inviteeId'], ['CouponUsage', 'userId'],
];
healPreviousRun();

/**
 * 本轮是否持有快照的所有权。只有持有者才在还原时删除它 —— 否则并发跑测下后到的
 * 那一轮会把先到那一轮的还原依据删掉，让先到的那一轮留下残值。
 */
let ownsHealSnapshot = false;

function writeHealSnapshot(saved) {
  const obj = Object.fromEntries(saved);
  try {
    const prev = JSON.parse(fs.readFileSync(HEAL_SNAPSHOT, 'utf8'));
    const prevPid = Number(prev?.pid);
    if (Number.isInteger(prevPid) && prevPid > 0 && prevPid !== process.pid) {
      let alive = false;
      try { process.kill(prevPid, 0); alive = true; } catch { alive = false; }
      if (alive) {
        console.log(`NOTE 快照归另一轮跑测所有（pid ${prevPid} 仍在），本轮只读不写、结束时不删除`);
        return;
      }
    }
  } catch {
    // 没有快照或读不出来：本轮取得所有权，继续往下写。
  }
  try {
    fs.writeFileSync(HEAL_SNAPSHOT, JSON.stringify({
      pid: process.pid, savedAt: Date.now(), settings: obj,
    }, null, 2));
    ownsHealSnapshot = true;
  } catch (error) {
    console.log(`NOTE 快照落盘失败（自愈将不可用，但不影响本轮判定）：${error?.message}`);
  }
}

const savedSettings = new Map(TOUCHED_KEYS.map((key) => [key, readSettingRow(key)]));
writeHealSnapshot(savedSettings);

/* -------------------------------- 种子 -------------------------------- */
/**
 * 种子用户。**email 必填**：`RechargeButton.handleClick()` 见到 `!user.email`
 * 会 toast 拒绝并跳 `/user/security`，充值弹窗根本不开 —— 那样所有弹窗断言都会
 * 在"等不到 dialog"上超时，报出来的还是定位器错误，看不出真因。
 */
function seedUser(username) {
  const now = Date.now();
  run(
    `insert into User
       (username, email, password, plainPassword, role, balance, commissionBalance,
        planId, trafficUsed, trafficLimit, expireDate, autoRenew, allowDownload,
        createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', ?, 0, ?, 0, ?, ?, 0, 0, ?, ?)`,
    username, `${username}@t.local`, HASH, PASS, SEED_BALANCE,
    PLAN_ID, PLAN_TRAFFIC_GB, now + 30 * DAY, now, now,
  );
  return Number(q1('select id from User where username = ?', username).id);
}

/**
 * 直插订单。`createdAt` 必须是 **ms 整数**：Prisma 的 SQLite connector 把
 * DateTime 存成毫秒数，插 ISO 字符串会让 `orderBy: createdAt desc` 排序错乱
 * （模板取自 scripts/load-failure-check.mjs:112，已实测可被 Prisma 正常读回）。
 */
function insertOrder(userId, { amount, type, details }, createdAtMs) {
  return Number(run(
    'insert into "Order" (userId, amount, type, status, details, createdAt) values (?, ?, ?, ?, ?, ?)',
    userId, amount, type, 'success', details ? JSON.stringify(details) : null, createdAtMs,
  ).lastInsertRowid);
}

function cleanup() {
  purgeSeedUsers();
}

/* --------------------------------- HTTP --------------------------------- */
async function call(p, { method = 'POST', body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = `token=${cookie}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + p, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

function pickTokenCookie(setCookie) {
  const hit = setCookie.find((value) => value.startsWith('token='));
  return hit ? hit.split(';')[0].replace(/^token=/, '') : null;
}

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, rememberMe: true }),
  });
  const setCookie = (res.headers.getSetCookie?.() ?? []);
  const token = pickTokenCookie(setCookie);
  if (!token) {
    throw new Error(`${username} 登录没有下发 token cookie（status=${res.status}，set-cookie 共 ${setCookie.length} 个）`);
  }
  return token;
}

/**
 * 读 `/api/public/config`（前台唯一的数据来源）。
 *
 * 用 `fetchJsonResilient` 而不是裸 `res.json()`：dev 惰性编译重编译这条路由时会
 * 非原子地重写 manifest，撞上就回一个 **HTML** 500 页，`res.json()` 抛
 * `Unexpected token '<'` 把整个脚本炸穿（已跑完的断言全部丢失，只剩 catch 兜底
 * 那 1 条"失败"，且没有任何 FAIL 行可看）。该端点自己的 try/catch 产出的是
 * **JSON** 业务错误，那种情况照样立刻抛 —— 重试只针对编译竞态。
 */
async function publicConfig() {
  return fetchJsonResilient(`${BASE}/api/public/config`, {
    base: BASE,
    log: (msg) => console.log('NOTE ' + msg),
  });
}

/**
 * 预编译本脚本要用的路由。dev 按路由惰性编译，冷编译能到 8s 以上。
 *
 * 为什么必须预热 **POST**：首次命中某路由会先编译再处理请求，而编译会把**在飞的
 * 请求体流**冲掉 —— handler 里 `await request.json()` 拿到空串，抛 SyntaxError，
 * 路由返回 500。GET 没有请求体所以不受影响。末段会在设置页打字触发 1s 防抖
 * 自动保存（POST site-config + uhd-config），冷编译就正好撞在那两个 POST 上，
 * 前端把 500 记成 console.error，于是「无 console 报错」报红。
 *
 * 预热一律用**无 cookie 的 POST**：handler 都先 requireAdmin() / 校验字段再读 body，
 * 会在鉴权或 400 处短路，零副作用。
 */
async function warmRoutes() {
  if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
  for (const p of [
    '/api/auth/login', '/api/admin/site-config', '/api/admin/uhd-config',
    '/api/redeem/generate',
  ]) {
    await call(p, { body: {} }).catch(() => undefined);
  }
  await warmPaths(BASE, [
    // 接口（无 cookie → 401/403 短路，只为触发编译）
    '/api/public/config', '/api/public/plans', '/api/auth/me', '/api/shop/pay-info',
    '/api/shop/all-orders', '/api/shop/orders', '/api/redeem/my-codes',
    '/api/user/invites', '/api/admin/users', '/api/admin/orders',
    '/api/admin/redeem-codes', '/api/admin/plans', '/api/admin/dashboard',
    '/api/admin/uhd-status',
    // 页面
    '/pricing', '/user', '/user/subscription/plans', '/user/subscription/records',
    '/user/fund-orders', '/user/redeem', '/user/invite',
    '/admin', '/admin/settings?tab=site', '/admin/users', '/admin/orders',
    '/admin/products', '/admin/redeem-codes',
  ]);
}

/* -------------------------------- 浏览器 -------------------------------- */
async function launch() {
  activeBrowser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    // 系统代理会把 127.0.0.1 的请求也劫走（跑测里踩过：页面一直转圈，表现成定位器
    // 超时而不是"连不上"），所以强制不走代理。
    args: ['--no-proxy-server', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb'],
  });
  return activeBrowser;
}

/**
 * 新建一个带会话 cookie 的上下文。
 *
 * `theme` 与 `site_locale` 都用 addInitScript 预置：next-themes 的
 * `attribute="class"` 会在首次绘制前把它落到 `<html class>` 上，于是不存在
 * "先按暗色渲染再翻成亮色"的闪烁窗口；`site_locale` 必须是 `'zh'` ——
 * `context/LanguageContext.tsx` 的 `isLocale` 只认 zh|zh-TW|en|ko|ja，
 * 而只有简体中文那条定价脚注声明了币种（含 `{unit}` 占位符）。
 *
 * **一个 browser 全程复用、context 串行开关**：这台机器发热敏感，同时只允许一个
 * 活动页面。主题切换走 `localStorage.setItem + reload` 而不是新开 context。
 */
async function newContext(browser, token, { width = 1440, height = 950, theme = 'dark' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  await ctx.addInitScript(([t]) => {
    try {
      // 只在**首次**播种 theme：D 节会在同一个 context 里把它翻成 light 再 reload。
      // 每次导航都写回 dark 的话，`<html>` 上永远挂着 dark，那几条「light 模式下
      // 无冻结色 / 对比度过线」就全是在暗色 DOM 上测出来的**假绿**。
      if (!localStorage.getItem('theme')) localStorage.setItem('theme', t);
      localStorage.setItem('site_locale', 'zh');
    } catch { /* opaque origin */ }
  }, [theme]);
  await ctx.addCookies([{
    name: 'token', value: token, domain: new URL(BASE).hostname,
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  await ctx.addInitScript(COLOR_PROBE_INIT);
  return ctx;
}

/** 装监听：console error / pageerror / 4xx-5xx / 任何上游出站。 */
function watch(page, sink, tag = '') {
  page.on('console', (m) => {
    if (m.type() === 'error') sink.consoleErrors.push(`${tag}${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', (e) => sink.consoleErrors.push(`${tag}PAGEERROR ${String(e).slice(0, 200)}`));
  page.on('response', (res) => {
    if (res.status() >= 400) sink.failedResponses.push(`${tag}${res.status()} ${res.url().replace(BASE, '')}`);
  });
  page.on('request', (r) => {
    if (/uhdnow\.com|\/owner\/member/.test(r.url())) sink.upstreamHits.push(r.url());
  });
}

/* ------------------------------ 页面锚点 ------------------------------ */

/**
 * 离开设置页之前，等它的自动保存**真的落定**。
 *
 * 为什么必须有这一步：设置页是 1s 防抖自动保存，打完字后那条 POST 还在飞行中。
 * 此时一旦导航或关页，浏览器会**中止**该请求，dev 服务端读到的请求体就是被截断的
 * 空串 —— handler 抛 `SyntaxError`，被兜底 catch 记成 500，前端再打出保存失败，
 * 于是「无 console 报错」报红。
 *
 * 判据是等到指示器明确落在「已保存」，而不是只看"当前没在飞"：保存失败后前端会在
 * 3s 后再发一次重试 POST，只等"静默"会在重试起飞前放行，导航照样截断它。
 * 超时不硬失败：万一真停在「保存失败」，放行让 console 断言去判真伪。
 */
async function waitForAutoSaveSettled(page, { timeoutMs = 30000 } = {}) {
  if (page.isClosed()) return;
  if (!new URL(page.url(), BASE).pathname.startsWith('/admin/settings')) return;
  await page.locator('span:text-is("已保存")').first().waitFor({ timeout: timeoutMs }).catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => undefined);
}

/** 轮询直到条件成立：后台 1s 防抖自动保存不是同步落库的。 */
/**
 * 轮询直到 `test()` 给出**真值**，并把该值原样带出。
 *
 * 不能只认字面量 `true`：后台那几处轮询返回的是现场内容（表格行的单元格数组、
 * 订单号→金额的映射、整行文本），只认 `true` 会让它们**永远超时**，而失败详情
 * 打印出来是一个 `false`，排查时看不到任何现场 —— 五处后台断言一起红就是这么来的。
 * 返回 `false`/`null`/`''` 都算「还没到」，继续轮询。
 */
async function until(label, test, { timeoutMs = 30000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await test();
    if (last) return last;
    await sleep(intervalMs);
  }
  console.log(`until 超时: ${label}`);
  return last;
}

async function goto(page, p, anchor) {
  await gotoResilient(page, `${BASE}${p}`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  if (anchor) await page.locator(anchor).first().waitFor({ timeout: 60000 });
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => undefined);
}

const h1 = (text) => `h1:text-is("${text}")`;
// /admin/settings 的页头是 <h2>，不是 <h1>：整站后台只有这一页例外。
const h2 = (text) => `h2:text-is("${text}")`;

/** 范围内是否存在一处**逐字相同**的文本（getByText exact 会归一空白）。 */
async function hasText(scope, text) {
  return (await scope.getByText(text, { exact: true }).count()) > 0;
}

/* --------------------------- 表格行读取器 --------------------------- */
/**
 * 资金明细的金额按**订单号**取，不按全局文本搜。
 *
 * 三条种子订单的金额分别是 4 / 50 / 10，全局搜 `€4.00` 会同时命中"别的 4"，
 * 而按 `#<id>` 定位再读同一张卡里的 `p.font-mono`，才真正验证了"这一行用的是
 * 这个符号"——也就是 `orderAmountSymbol()` 的逐行判币逻辑。
 */
async function fundRowAmount(page, orderId) {
  return page.evaluate((id) => {
    const hit = [...document.querySelectorAll('p.font-medium')]
      .find((p) => p.textContent.trim().startsWith(`#${id} `));
    if (!hit) return null;
    const amt = hit.parentElement?.parentElement?.querySelector('p.font-mono');
    return amt ? amt.textContent.trim() : null;
  }, orderId);
}

/** 后台订单表的金额单元格（`{symbol} {amount}`，**中间有空格**）。 */
async function adminOrderCells(page, orderId) {
  return page.evaluate((id6) => {
    const row = [...document.querySelectorAll('tbody tr')]
      .find((r) => r.textContent.includes(`#${id6}`));
    return row ? [...row.querySelectorAll('td')].map((td) => td.innerText.trim()) : null;
  }, String(orderId).padStart(6, '0'));
}

/** 后台首页「最近订单」的金额（`+{symbol}{amount}`，**中间没有空格**）。 */
async function adminRecentAmounts(page) {
  return page.evaluate(() => {
    const out = {};
    for (const p of document.querySelectorAll('p')) {
      const m = /^#(\d+)$/.exec(p.textContent.trim());
      if (!m) continue;
      const card = p.closest('div.rounded-xl');
      const span = card ? card.querySelector('span[class*="text-emerald"]') : null;
      if (span) out[m[1]] = span.textContent.trim();
    }
    return out;
  });
}

/**
 * 后台用户表「钱包余额」单元格，按**表头列名**定位。
 *
 * 这一格的结构是 `<div class="flex items-center gap-1"><span>{symbol}</span>{balance}</div>`：
 * 符号与金额是**兄弟节点**，中间有 `gap-1`（4px）的真实间距，所以视觉上就是
 * `€ 45.00`，`innerText` 归一空白后也读作 `€ 45.00`。逐字串匹配 `€45.00`（无空格）
 * 会红在一个**并不存在的 bug** 上 —— 移动端卡片
 * （`<div class="font-bold">{symbol}{balance}</div>`）与后台首页最近订单 `+€4.00`
 * 才是紧贴的，两处口径不同，不能互相套用。
 *
 * 因此这里按结构读：符号 span、金额文本、以及那格 `column-gap` 各取各的 ——
 * 既验符号跟随货币设置，也验金额是扣费后的值，还顺带证明那个空格是**设计间距**
 * 而不是 innerText 的测量假象。
 */
async function adminUserBalanceCell(page, username) {
  return page.evaluate((uname) => {
    const table = document.querySelector('div[class*="md:block"] table');
    if (!table) return null;
    const headers = [...table.querySelectorAll('thead th')]
      .map((th) => th.innerText.replace(/\s+/g, ' ').trim());
    const col = headers.findIndex((h) => h.includes('钱包余额'));
    if (col < 0) return { error: '找不到「钱包余额」列', headers };
    const row = [...table.querySelectorAll('tbody tr')].find((r) => r.textContent.includes(uname));
    if (!row) return null;
    const td = row.querySelectorAll('td')[col];
    if (!td) return null;
    const box = td.querySelector('div') || td;
    const span = box.querySelector('span');
    const symbol = span ? span.textContent.trim() : '';
    const text = td.innerText.replace(/\s+/g, ' ').trim();
    return {
      symbol,
      number: text.slice(symbol.length).trim(),
      text,
      gap: getComputedStyle(box).columnGap,
    };
  }, username);
}

/** 后台用户表（桌面表格）里那一行的纯文本。 */
async function adminUserRowText(page, username) {
  return page.evaluate((uname) => {
    const rows = [...document.querySelectorAll('div[class*="md:block"] table tbody tr')];
    const row = rows.find((r) => r.textContent.includes(uname));
    return row ? row.innerText.replace(/\s+/g, ' ').trim() : null;
  }, username);
}

/* ------------------------------ 定价页断言 ------------------------------ */
/**
 * 定价页的卡片：月付走 `formatPlanPrice`（整数不带小数、其余一位小数），
 * 年付或有效期完全按当前后台 Plan 行断言。套餐是可配置数据，不能把上游旧美元快照
 * 写进测试；当前 staging 的真实套餐是人民币月卡/季卡/年卡。
 */
async function assertPricingPrices(page, symbol, label) {
  const scope = page.locator('section.pricing-plans');
  await scope.waitFor({ timeout: 60000 });
  for (const plan of PLAN_PRICES) {
    check(`${label}：定价页月付 ${symbol}${plan.monthly}`,
      await hasText(scope, `${symbol}${plan.monthly}`));
    if (plan.yearly) {
      check(`${label}：定价页年付「年付 ${symbol}${plan.yearly} / 年」`,
        await hasText(scope, `年付 ${symbol}${plan.yearly} / 年`));
    } else {
      check(`${label}：定价页有效期「有效期: ${plan.durationLabel}」`,
        await hasText(scope, `有效期: ${plan.durationLabel}`));
    }
  }
}

/** 定价页脚注：`{unit}` 由 `localizeCurrencyWord()` 换成中文币种名。 */
async function assertPricingFootnote(page, word, label) {
  const scope = page.locator('section.pricing-plans');
  const want = `以上价格以${word}计。所有套餐功能一致，仅流量与线路不同。`;
  const actual = await scope.locator('p').last().innerText().catch(() => '');
  check(`${label}：定价页脚注说「以${word}计」`, actual.trim() === want, actual.trim().slice(0, 80));
}

/**
 * 用户中心「订阅服务」页：套餐卡月付/年付 + 脚注 + 余额条。
 *
 * `unitCode` 是**原始单位码**（`EUR` / `GBP`）而不是中文币种名：这一页的脚注在
 * 上游渲染的就是 `以上价格以USD计`（直接吐配置里的单位码），与 `/pricing` 那句
 * 硬编码「美元」的文案是**两种不同口径**。`/pricing` 必须走 `localizeCurrencyWord()`
 * 把 `{unit}` 换成币种名（否则运营者改成 EUR 后仍说美元，同一屏两种口径）；
 * 这一页照搬上游的单位码即可 —— 期望「欧元」才是把两处口径混为一谈的假红。
 */
async function assertPlansPage(page, symbol, unitCode, balanceText, label) {
  await goto(page, '/user/subscription/plans', h1('订阅服务'));
  for (const plan of PLAN_PRICES) {
    check(`${label}：套餐卡月付 ${symbol}${plan.monthly}`,
      await hasText(page, `${symbol}${plan.monthly}`));
    if (plan.yearly) {
      check(`${label}：套餐卡年付「年付 ${symbol}${plan.yearly} / 年」`,
        await hasText(page, `年付 ${symbol}${plan.yearly} / 年`));
    }
  }
  const wantNote = `以上价格以${unitCode}计 · 所有套餐功能完全一致，仅流量与线路有差异`;
  check(`${label}：订阅页脚注跟着单位码变成「以${unitCode}计」（上游口径，非中文币种名）`,
    await hasText(page, wantNote),
    (await page.locator('p.text-center.text-xs').first().innerText().catch(() => '')).slice(0, 80));
  check(`${label}：订阅页余额条显示 ${balanceText}`, await hasText(page, balanceText));
}

/* ------------------------------ 充值弹窗 ------------------------------ */
/**
 * 充值弹窗是**刻意不跟随**货币设置的那一处：`充值金额 (USD)` 标签、
 * `$10/$30/$50/$70` 预设、超限提示 `$70` 全是常量，易支付徽章 `¥72.00`
 * 是网关实收。收的是 CNY 却标 `€` 是说谎，所以这条"不变"和别处的"变"同等重要。
 *
 * 顺带守住 `dismissible={false}`：遮罩点击不许关掉一个填了一半的充值单，
 * 但 Esc 与右上角关闭按钮必须能关。
 */
async function assertRechargeDialog(page, label) {
  await page.locator('#btn-recharge').click();
  const dialog = page.locator('div[role="dialog"]').filter({ hasText: '账户充值' });
  await dialog.waitFor({ timeout: 60000 });
  await page.locator('div[role="dialog"] [data-slot="dialog-title"]').first()
    .waitFor({ timeout: 30000 }).catch(() => undefined);

  check(`${label}：充值弹窗标题是「账户充值」`, await hasText(dialog, '账户充值'));
  check(`${label}：金额标签使用人民币`,
    await hasText(dialog, '充值金额 (人民币)'));
  for (const preset of [10, 30, 50, 70]) {
    check(`${label}：预设按钮是 ¥${preset}`, await hasText(dialog, `¥${preset}`));
  }
  // 易支付网关和充值本金现在都使用人民币；当前种子支付方式不收手续费。
  const badge = dialog.locator('span.font-mono').first();
  const badgeText = (await badge.innerText().catch(() => '')).trim();
  check(`${label}：易支付确认徽章是人民币实收 ¥${EPAY_CNY_FOR_10CNY}`,
    badgeText === `¥${EPAY_CNY_FOR_10CNY}`, badgeText);

  // 人民币上限是 1000000，使用超过上限的输入验证提示。
  const custom = dialog.locator('input[placeholder="其他金额"]');
  await custom.fill('1000001');
  check(`${label}：超限提示使用人民币上限`,
    await hasText(dialog, '单笔充值金额不能超过 ¥1,000,000'));
  await custom.fill('');

  const overlay = page.locator('div[aria-hidden="true"].fixed.inset-0').first();
  check(`${label}：充值弹窗有遮罩层`, await overlay.count() > 0);
  await overlay.click({ position: { x: 12, y: 12 }, force: true });
  await page.waitForTimeout(400);
  check(`${label}：点遮罩不关闭充值弹窗（dismissible=false，不许丢半张单）`,
    await dialog.isVisible());
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
  check(`${label}：Esc 能关闭充值弹窗`, !(await dialog.isVisible()));

  // 弹窗关闭 300ms 后才重置内部状态，立刻重开会读到上一轮的值。
  await page.waitForTimeout(600);
  await page.locator('#btn-recharge').click();
  await dialog.waitFor({ timeout: 30000 });
  await dialog.locator('[data-slot="dialog-close"]').click();
  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
  check(`${label}：右上角关闭按钮能关闭充值弹窗`, !(await dialog.isVisible()));
  await page.waitForTimeout(500);
}

/* ============================== 主流程 ============================== */
async function main() {
  // 上游零触达闸门必须**先于一切**装上：后面会打开 /admin，那个页面挂载时会打
  // /api/admin/dashboard 与 /api/admin/uhd-status，其中上游相关的是服务端直调。
  const releaseUpstreamBlock = acquireUpstreamBlock('currency-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const uhdBefore = fs.existsSync(UHD_CONFIG) ? fs.readFileSync(UHD_CONFIG, 'utf8') : null;
  const logStart = logMark();

  fs.mkdirSync(SHOTS, { recursive: true });
  applySnapshot(); // 先回到"跑之前的样子"，避免上一轮被 SIGKILL 留下的残值影响判定
  cleanup();
  await warmRoutes();

  const rowsBefore = settingRows();
  const ordersBefore = Number(q1('select count(*) as n from "Order"').n);
  console.log(`起跑设置行数 ${rowsBefore}、订单行数 ${ordersBefore}，本次会触碰 ${TOUCHED_KEYS.length} 个键`);
  // 设置键集是持续增长的产品配置，不再把某个历史时点的 26 行写死成契约。
  // 真正要守的是：本轮触碰的两个键按 value/isPublic 精确还原，且总行数不变。
  check('起跑时 SystemSetting 行数可读（用于结尾严格比对）',
    Number.isInteger(rowsBefore) && rowsBefore > 0, `实际 ${rowsBefore}`);

  const sink = { consoleErrors: [], failedResponses: [], upstreamHits: [] };

  /* ============ 种子：一个用户 + 三条各踩一条币种分支的订单 ============ */
  const username = `${PREFIX}${Date.now().toString(36)}`;
  const userId = seedUser(username);
  // 让夹具订单稳定排在共享开发库中已有订单之前，避免后台「最近订单取前 5」
  // 被旧数据挤出。仍保留三条订单之间的确定性排序，不改变后台业务语义。
  const latestOrderCreatedAt = Number(
    q1('select coalesce(max(createdAt), 0) as maxCreatedAt from "Order"').maxCreatedAt || 0,
  );
  const orderBase = Math.max(Date.now(), latestOrderCreatedAt + 60_000);
  const orderIds = SEED_ORDERS.map((order, i) =>
    insertOrder(userId, order, orderBase + (SEED_ORDERS.length - i) * 10),
  );
  const [planOrderId, epayOrderId, cryptoOrderId] = orderIds;
  console.log('seeded user', userId, username, 'orders', orderIds.join(','));

  const userToken = await login(username, PASS);
  const adminToken = await login(ADMIN_USER, ADMIN_PASS);

  // `let`：第 F 节关闭浏览器后要把它置回 null，兜底 teardown 才不会拿着死句柄。
  let browser = await launch();

  /* ================= A. 两个键都缺行 → 全站回落 `¥` / `CNY` / 人民币 ================= */
  deleteSetting('currency_symbol');
  deleteSetting('currency_unit');
  const cfgA = await publicConfig();
  check('A：/api/public/config 里 currency_symbol 是**缺行**（默认值只在渲染层回落，不写回库）',
    !('currency_symbol' in cfgA), JSON.stringify(cfgA.currency_symbol));
  check('A：/api/public/config 里 currency_unit 是**缺行**',
    !('currency_unit' in cfgA), JSON.stringify(cfgA.currency_unit));

  const ctxA = await newContext(browser, userToken, { theme: 'dark' });
  const pageA = await ctxA.newPage();
  watch(pageA, sink, '[A-user] ');
  await goto(pageA, '/pricing', h1('选择适合你的方案'));
  await assertPricingPrices(pageA, '¥', 'A');
  await assertPricingFootnote(pageA, '人民币', 'A');
  await pageA.screenshot({ path: `${SHOTS}/01-pricing-default.png`, fullPage: true });

  await goto(pageA, '/user', h1('仪表盘'));
  check('A：用户中心余额显示 ¥50.00（缺行回落人民币默认值）',
    await hasText(pageA, '¥50.00'));
  check('A：用户中心余额卡的标签仍是「账户余额」', await hasText(pageA, '账户余额'));

  const adminCtxA = await newContext(browser, adminToken, { theme: 'dark' });
  const adminA = await adminCtxA.newPage();
  watch(adminA, sink, '[A-admin] ');
  await goto(adminA, '/admin/settings?tab=site', h2('站点设置'));
  const unitInputA = adminA.locator('input[placeholder="CNY"]');
  const symbolInputA = adminA.locator('input[placeholder="¥"]');
  check('A：后台「货币符号」输入框显示 ¥（与前台人民币默认值同源）',
    (await symbolInputA.inputValue()) === '¥', await symbolInputA.inputValue().catch(() => ''));
  check('A：后台「货币单位」输入框显示 CNY',
    (await unitInputA.inputValue()) === 'CNY', await unitInputA.inputValue().catch(() => ''));
  await waitForAutoSaveSettled(adminA);
  await adminCtxA.close();
  await ctxA.close();

  /* ================= B. 种子 `€` / `EUR` → 全站跟着变，网关实收不变 ================= */
  setSetting('currency_symbol', '€');
  setSetting('currency_unit', 'EUR');
  const cfgB = await publicConfig();
  check('B：/api/public/config 下发了 currency_symbol=€（isPublic 白名单生效）',
    cfgB.currency_symbol === '€', JSON.stringify(cfgB.currency_symbol));
  check('B：/api/public/config 下发了 currency_unit=EUR',
    cfgB.currency_unit === 'EUR', JSON.stringify(cfgB.currency_unit));
  check('B：直接插库的两个键 isPublic=1（否则前台永远读不到，断言会假绿）',
    TOUCHED_KEYS.every((key) => Number(readSettingRow(key)?.isPublic) === 1));

  // 钱包符号在 `lib/use-wallet-symbol.ts` 里是**模块级缓存**，改配置后必须开新
  // context 才能读到新值 —— 复用旧 context 会得到"符号没变"的假红。
  const ctxB = await newContext(browser, userToken, { theme: 'dark' });
  const pageB = await ctxB.newPage();
  watch(pageB, sink, '[B-user] ');

  await goto(pageB, '/pricing', h1('选择适合你的方案'));
  await assertPricingPrices(pageB, '€', 'B');
  await assertPricingFootnote(pageB, '欧元', 'B');
  await pageB.screenshot({ path: `${SHOTS}/02-pricing-eur.png`, fullPage: true });

  await goto(pageB, '/user', h1('仪表盘'));
  check('B：用户中心余额显示 €50.00', await hasText(pageB, '€50.00'));
  check('B：用户中心不再出现 ¥50.00', !(await hasText(pageB, '¥50.00')));

  await assertPlansPage(pageB, '€', 'EUR', '€50.00', 'B');

  // 充值按钮只长在 plans 页的 BalanceSlab 上：必须在本页测，导航走了就再也找不到。
  await assertRechargeDialog(pageB, 'B');

  await goto(pageB, '/user/fund-orders', h1('资金明细'));
  check('B：套餐单（plan_purchase）走钱包符号 €4.00',
    (await fundRowAmount(pageB, planOrderId)) === '€4.00',
    String(await fundRowAmount(pageB, planOrderId)));
  check('B：易支付充值单走网关实收 ¥50.00（不跟随货币设置）',
    (await fundRowAmount(pageB, epayOrderId)) === '¥50.00',
    String(await fundRowAmount(pageB, epayOrderId)));
  check('B：数字货币充值单回到钱包符号 €10.00',
    (await fundRowAmount(pageB, cryptoOrderId)) === '€10.00',
    String(await fundRowAmount(pageB, cryptoOrderId)));
  check('B：资金明细里没有 €50.00（把网关实收误判成钱包单位的典型症状）',
    !(await hasText(pageB, '€50.00')));
  await pageB.screenshot({ path: `${SHOTS}/03-fund-orders-mixed.png`, fullPage: true });

  await goto(pageB, '/user/subscription/records', h1('订阅记录'));
  check('B：订阅记录（只有 plan_purchase）显示 €4.00', await hasText(pageB, '€4.00'));
  check('B：订阅记录里没有 ¥50.00（充值单不属于这个列表）', !(await hasText(pageB, '¥50.00')));

  /* ---- 服务端货币：用 UI 生成一张 5 面值的余额卡密 ---- */
  await goto(pageB, '/user/redeem', h1('兑换码'));
  const prefixSpan = pageB.locator('input[placeholder="1.00"]')
    .locator('xpath=preceding-sibling::span[1]');
  check('B：生成卡密的面额输入框前缀是 €',
    (await prefixSpan.innerText().catch(() => '')).trim() === '€',
    await prefixSpan.innerText().catch(() => ''));
  await pageB.locator('input[placeholder="1.00"]').fill('5');
  await pageB.getByRole('button', { name: '扣费生成' }).click();
  const genMsg = pageB.getByText('卡密已生成。', { exact: true }).first();
  await genMsg.waitFor({ timeout: 60000 });
  check('B：生成卡密成功提示已本地化', await genMsg.isVisible());
  // 前端成功提示只显示本地化结果，不再拼接卡号；从刚写入的订单里取卡号，
  // 比继续依赖一条已经删除的后端展示文案更接近真实契约。
  const generated = await until('刚生成的卡密写入订单', () => {
    try {
      const row = q1(
        `select json_extract(details, '$.code') as code from "Order"
         where userId = ? and type = 'redeem_generate' order by id desc limit 1`, userId);
      return row?.code || false;
    } catch {
      return false;
    }
  }, { timeoutMs: 20000 });
  check('B：生成卡密成功并落库 16 位卡号', /^[0-9A-F]{16}$/.test(generated || ''), String(generated || '').slice(0, 60));
  if (generated) generatedCodes.push(generated);

  check('B：卡密列表显示 €5.00（formatWalletAmount 两位小数）',
    await until('卡密列表出现 €5.00', async () => hasText(pageB, '€5.00'), { timeoutMs: 20000 }));

  const balanceAfter = Number(q1('select balance from User where id = ?', userId).balance);
  check('B：生成卡密真的从余额里扣了 5（50 → 45）', balanceAfter === 45, `库里是 ${balanceAfter}`);
  const genOrder = q1(
    `select amount, type, details from "Order" where userId = ? and type = 'redeem_generate'`, userId);
  check('B：写了一条 redeem_generate 订单且金额是 -5',
    genOrder && Number(genOrder.amount) === -5 && genOrder.type === 'redeem_generate',
    JSON.stringify(genOrder && { amount: genOrder.amount, type: genOrder.type }));
  const genDetails = (() => { try { return JSON.parse(genOrder.details || '{}'); } catch { return {}; } })();
  check('B：订单 details.description 冻结了服务端读到的符号「€5.00」',
    String(genDetails.description || '').includes('€5.00'), String(genDetails.description));
  const codeRow = generated ? q1('select type, value from RedeemCode where code = ?', generated) : null;
  check('B：RedeemCode 落库为 balance / 面值 5',
    codeRow && codeRow.type === 'balance' && Number(codeRow.value) === 5, JSON.stringify(codeRow));
  await pageB.screenshot({ path: `${SHOTS}/04-redeem-eur.png`, fullPage: true });

  await goto(pageB, '/user', h1('仪表盘'));
  check('B：扣费后用户中心余额显示 €45.00',
    await until('余额显示 €45.00', async () => hasText(pageB, '€45.00'), { timeoutMs: 20000 }));
  await goto(pageB, '/user/invite', h1('邀请返利'));
  check('B：邀请返利页的佣金也带 €（没有硬编码 ¥ 残留）',
    await hasText(pageB, '€0.00'));

  /* ---- 后台六处 ---- */
  const adminCtxB = await newContext(browser, adminToken, { theme: 'dark' });
  const adminB = await adminCtxB.newPage();
  watch(adminB, sink, '[B-admin] ');

  await goto(adminB, '/admin/orders', h1('订单管理'));
  const todayRevenue = await until('后台订单今日收入显示自定义单位', async () => {
    const value = await adminB.getByText('今日收入', { exact: true }).locator('..').locator('h3').innerText();
    return value.startsWith('€') ? value : false;
  }, { timeoutMs: 30000 });
  check('B：后台订单今日收入跟随钱包符号 €', todayRevenue.startsWith('€'), todayRevenue);
  for (const [id, want, what] of [
    [planOrderId, '€ 4.00', '套餐单'],
    [epayOrderId, '¥ 50.00', '易支付充值单'],
    [cryptoOrderId, '€ 10.00', '数字货币充值单'],
  ]) {
    const cells = await adminOrderCells(adminB, id);
    check(`B：后台订单表${what}的金额单元格是「${want}」（符号与数字之间**有空格**）`,
      Array.isArray(cells) && cells[3] === want, JSON.stringify(cells && cells[3]));
  }
  const genCells = await until('后台订单表出现 redeem_generate 行', async () => {
    const rows = await adminB.evaluate(() => [...document.querySelectorAll('tbody tr')]
      .map((r) => [...r.querySelectorAll('td')].map((td) => td.innerText.trim())));
    return rows.find((c) => c[2] === 'redeem_generate') || false;
  }, { timeoutMs: 20000 });
  check('B：后台订单表 redeem_generate 行是「€ -5.00」（负数也走钱包符号）',
    Array.isArray(genCells) && genCells[3] === '€ -5.00', JSON.stringify(genCells && genCells[3]));
  await adminB.screenshot({ path: `${SHOTS}/05-admin-orders.png`, fullPage: true });

  await goto(adminB, '/admin', h1('概览仪表盘'));
  for (const label of ['总收入', '代理今日收入']) {
    const value = await until(`后台${label}显示自定义单位`, async () => {
      const text = await adminB.getByText(label, { exact: true }).locator('..').locator('h3').innerText();
      return text.startsWith('€') ? text : false;
    }, { timeoutMs: 30000 });
    check(`B：后台${label}跟随钱包符号 €`, value.startsWith('€'), value);
  }
  const recent = await until('后台首页最近订单渲染出金额', async () => {
    const map = await adminRecentAmounts(adminB);
    return Object.keys(map).length >= 3 ? map : false;
  }, { timeoutMs: 30000 });
  check('B：后台首页最近订单 套餐单 +€4.00（无空格）',
    recent?.[planOrderId] === '+€4.00', JSON.stringify(recent?.[planOrderId]));
  check('B：后台首页最近订单 易支付充值 +¥50.00（网关实收）',
    recent?.[epayOrderId] === '+¥50.00', JSON.stringify(recent?.[epayOrderId]));
  check('B：后台首页最近订单 数字货币充值 +€10.00',
    recent?.[cryptoOrderId] === '+€10.00', JSON.stringify(recent?.[cryptoOrderId]));

  await goto(adminB, '/admin/referrals', h1('邀请返利'));
  const totalCommission = await until('后台邀请返利总额显示自定义单位', async () => {
    const value = await adminB.getByText('总返利金额', { exact: true }).locator('..').locator('h3').innerText();
    return value.startsWith('€') ? value : false;
  }, { timeoutMs: 30000 });
  check('B：后台邀请返利总额跟随钱包符号 €', totalCommission.startsWith('€'), totalCommission);

  await goto(adminB, '/admin/redeem-codes', h1('兑换码配置'));
  check('B：后台卡密面值显示 €5（formatCodeValue 不做 toFixed）',
    await until('卡密面值 €5', async () => hasText(adminB, '€5'), { timeoutMs: 20000 }));

  await goto(adminB, '/admin/products', h1('订阅配置'));
  for (const plan of PLAN_PRICES) {
    check(`B：后台订阅配置显示 €${plan.rawMonthly} / 月`,
      await hasText(adminB, `€${plan.rawMonthly} / 月`));
    check(`B：后台订阅配置显示 ${plan.rawYearly == null ? '未设置年付价' : `€${plan.rawYearly} / 年`}`,
      await hasText(adminB, plan.rawYearly == null ? '未设置年付价' : `€${plan.rawYearly} / 年`));
  }

  // 深链 ?user_id= 是必须的：不带它时页面挂载就会 POST /api/admin/sync-users，
  // 上游被闸门拦下 → 前端记一条 console.error →「无 console 报错」报红。
  await goto(adminB, `/admin/users?user_id=${userId}`, h1('用户管理'));
  await until('后台用户表渲染出种子账号那一行', async () => {
    const text = await adminUserRowText(adminB, username);
    return text && text.includes(username) ? text : false;
  }, { timeoutMs: 30000 });
  const balanceCell = await until('后台用户表余额单元格读出符号与金额', async () => {
    const cell = await adminUserBalanceCell(adminB, username);
    return cell && cell.symbol && cell.number ? cell : false;
  }, { timeoutMs: 30000 });
  check('B：后台用户表余额是 € 45.00（符号跟随货币设置、金额是扣费后的值，gap-1 是设计间距）',
    balanceCell?.symbol === '€' && balanceCell?.number === '45.00' && balanceCell?.gap === '4px',
    JSON.stringify(balanceCell));

  const rowLoc = adminB.locator('div[class*="md:block"] table tbody tr')
    .filter({ hasText: username }).first();
  await rowLoc.locator('button[aria-label="用户操作"]').click();
  await adminB.getByText('编辑资料', { exact: true }).first().click();
  const editDialog = adminB.locator('[aria-label="编辑用户"]');
  await editDialog.waitFor({ timeout: 30000 });
  const dialogText = (await editDialog.innerText()).replace(/\s+/g, ' ');
  check('B：后台编辑用户弹窗标签是「钱包余额 (EUR)」', dialogText.includes('钱包余额 (EUR)'),
    dialogText.slice(0, 160));
  check('B：后台编辑用户弹窗标签是「返利佣金 (EUR)」', dialogText.includes('返利佣金 (EUR)'));
  await adminB.screenshot({ path: `${SHOTS}/06-admin-edit-dialog.png` });
  await adminB.keyboard.press('Escape');
  await adminB.waitForTimeout(400);
  await waitForAutoSaveSettled(adminB);

  /* ================= C. 后台 UI 双向编辑：€ → £，EUR → GBP ================= */
  // 走真实运营路径（在设置页打字 → 1s 防抖自动保存），不是脚本直接写库，
  // 所以它同时验证了 isPublic 白名单：后台存完前台才看得到。
  await goto(adminB, '/admin/settings?tab=site', h2('站点设置'));
  const symbolInput = adminB.locator('input[placeholder="¥"]');
  const unitInput = adminB.locator('input[placeholder="CNY"]');
  check('C：设置页此刻显示上一轮种下的 €', (await symbolInput.inputValue()) === '€',
    await symbolInput.inputValue().catch(() => ''));
  await symbolInput.fill('£');
  await unitInput.fill('GBP');
  await waitForAutoSaveSettled(adminB);
  const savedC = await until('后台自动保存把 £ / GBP 写进库', () => (
    settingValue('currency_symbol') === '£'
    && settingValue('currency_unit') === 'GBP'
    && TOUCHED_KEYS.every((key) => Number(readSettingRow(key)?.isPublic) === 1)
  ), { timeoutMs: 40000 });
  check('C：后台编辑后自动保存落库（value 与 isPublic=1 都对）', savedC,
    JSON.stringify({ s: settingValue('currency_symbol'), u: settingValue('currency_unit') }));
  const cfgC = await publicConfig();
  check('C：/api/public/config 暴露 £ / GBP',
    cfgC.currency_symbol === '£' && cfgC.currency_unit === 'GBP',
    JSON.stringify({ s: cfgC.currency_symbol, u: cfgC.currency_unit }));
  const uhdMid = fs.existsSync(UHD_CONFIG) ? fs.readFileSync(UHD_CONFIG, 'utf8') : null;
  check('C：自动保存无关设置后，上游配置文件一字未改', uhdMid === uhdBefore);
  await adminB.screenshot({ path: `${SHOTS}/07-admin-settings-gbp.png`, fullPage: true });
  await adminCtxB.close();

  const ctxC = await newContext(browser, userToken, { theme: 'dark' });
  const pageC = await ctxC.newPage();
  watch(pageC, sink, '[C-user] ');
  await goto(pageC, '/pricing', h1('选择适合你的方案'));
  await assertPricingFootnote(pageC, '英镑', 'C');
  await assertPricingPrices(pageC, '£', 'C');
  await goto(pageC, '/user/redeem', h1('兑换码'));
  check('C：卡密列表跟着当前配置显示 £5.00',
    await until('卡密列表出现 £5.00', async () => hasText(pageC, '£5.00'), { timeoutMs: 20000 }));
  const frozenDesc = String((() => {
    try {
      return JSON.parse(q1(
        `select details from "Order" where userId = ? and type = 'redeem_generate'`, userId).details || '{}').description;
    } catch { return ''; }
  })());
  check('C：历史订单里冻结的 description 仍是「€5.00」（符号改动不追溯改写历史）',
    frozenDesc.includes('€5.00') && !frozenDesc.includes('£'), frozenDesc);
  await pageC.screenshot({ path: `${SHOTS}/08-user-redeem-gbp.png`, fullPage: true });

  const adminCtxC = await newContext(browser, adminToken, { theme: 'dark' });
  const adminC = await adminCtxC.newPage();
  watch(adminC, sink, '[C-admin] ');
  await goto(adminC, '/admin/redeem-codes', h1('兑换码配置'));
  check('C：后台卡密面值跟着变成 £5',
    await until('卡密面值 £5', async () => hasText(adminC, '£5'), { timeoutMs: 20000 }));
  await goto(adminC, `/admin/users?user_id=${userId}`, h1('用户管理'));
  await until('后台用户表渲染出种子账号那一行', async () => {
    const text = await adminUserRowText(adminC, username);
    return text && text.includes(username) ? text : false;
  }, { timeoutMs: 30000 });
  const rowLocC = adminC.locator('div[class*="md:block"] table tbody tr')
    .filter({ hasText: username }).first();
  await rowLocC.locator('button[aria-label="用户操作"]').click();
  await adminC.getByText('编辑资料', { exact: true }).first().click();
  const editDialogC = adminC.locator('[aria-label="编辑用户"]');
  await editDialogC.waitFor({ timeout: 30000 });
  const dialogTextC = (await editDialogC.innerText()).replace(/\s+/g, ' ');
  check('C：后台编辑用户弹窗标签跟着变成「钱包余额 (GBP)」',
    dialogTextC.includes('钱包余额 (GBP)'), dialogTextC.slice(0, 160));
  await adminC.keyboard.press('Escape');
  await adminC.waitForTimeout(400);
  await adminCtxC.close();

  /* ============ D. 黑白模式：无冻结色 + 两态对比度都过线 ============ */
  /**
   * 「冻结色」= 前景色两态完全相同、而它背后的背景明显变了。这正是用户报的那类
   * bug：硬编码 `text-white` 没有 `.light` 覆盖，暗色下正常、亮色下白字压白底。
   * 压在饱和主色上的白字是**合法**的（两态都该是白的），所以判据必须带"背景确实
   * 变了"这一半，否则主色按钮会被误报。
   *
   * 定价页刻意跳过：它是上游的深色营销页，`text-white` 是设计本身。
   */
  const themeRuns = {};
  const rechargeThemeRuns = {};
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') {
      // next-themes 的 storageKey 默认就是 'theme'；改完必须 reload 才重新挂 class。
      await pageC.evaluate(() => localStorage.setItem('theme', 'light'));
      await goto(pageC, '/user', h1('仪表盘'));
    } else {
      await goto(pageC, '/user', h1('仪表盘'));
    }
    const applied = (await pageC.evaluate(() => document.documentElement.className)).includes(theme);
    check(`D：${theme} 主题已应用到 <html class>`, applied,
      await pageC.evaluate(() => document.documentElement.className));
    // 作用域到 `.user-shell`：页面级采集会把 Header/Footer 的文案一起算进来。
    themeRuns[theme] = await pageC.evaluate(collectRuns, '.user-shell');
    check(`D：${theme} 模式下用户中心采集到了文字（不是在测一个空壳）`,
      themeRuns[theme].length >= 30, `runs=${themeRuns[theme].length}`);
    await pageC.screenshot({ path: `${SHOTS}/09-user-${theme}.png`, fullPage: true });

    // 首屏之外再把充值弹窗纳入同一轮主题采集。这个弹窗此前只在暗色 B 段
    // 打开过，若浅色下有硬编码文字就会漏网；复用当前 context 与 page，
    // 不新增浏览器，也不会扩大测试规模。
    await goto(pageC, '/user/subscription/plans', h1('订阅服务'));
    await pageC.locator('#btn-recharge').click();
    const rechargeDialog = pageC.locator('div[role="dialog"]').filter({ hasText: '账户充值' });
    await rechargeDialog.waitFor({ timeout: 60000 });
    rechargeThemeRuns[theme] = await rechargeDialog.evaluate(collectRuns);
    check(`D：${theme} 模式下充值弹窗采集到了文字（不是在测一个空壳）`,
      rechargeThemeRuns[theme].length >= 12, `runs=${rechargeThemeRuns[theme].length}`);
    await pageC.screenshot({ path: `${SHOTS}/09-recharge-${theme}.png`, fullPage: true });
    await pageC.keyboard.press('Escape');
    await rechargeDialog.waitFor({ state: 'hidden', timeout: 10000 });
    await pageC.waitForTimeout(400);
  }

  const darkByText = new Map();
  for (const r of themeRuns.dark) {
    const k = `${r.text}@${r.x},${r.y}`;
    if (!darkByText.has(k)) darkByText.set(k, r);
  }
  const stuck = [];
  for (const light of themeRuns.light) {
    const dark = darkByText.get(`${light.text}@${light.x},${light.y}`);
    if (!dark) continue;
    const fgSame = dark.crgba.slice(0, 3).join(',') === light.crgba.slice(0, 3).join(',');
    const bgMoved = luminance(dark.bgrgba) - luminance(light.bgrgba);
    if (fgSame && Math.abs(bgMoved) > 0.15) {
      stuck.push(`${light.text}(fg=${light.color} bgL暗=${luminance(dark.bgrgba).toFixed(2)} bgL亮=${luminance(light.bgrgba).toFixed(2)})`);
    }
  }
  check('D：用户中心无「文字颜色未跟随主题切换」问题', stuck.length === 0, stuck.slice(0, 8).join(' | '));

  const darkRechargeByText = new Map();
  for (const r of rechargeThemeRuns.dark) {
    const k = `${r.text}@${r.x},${r.y}`;
    if (!darkRechargeByText.has(k)) darkRechargeByText.set(k, r);
  }
  const stuckRecharge = [];
  for (const light of rechargeThemeRuns.light) {
    const dark = darkRechargeByText.get(`${light.text}@${light.x},${light.y}`);
    if (!dark) continue;
    const fgSame = dark.crgba.slice(0, 3).join(',') === light.crgba.slice(0, 3).join(',');
    const bgMoved = luminance(dark.bgrgba) - luminance(light.bgrgba);
    if (fgSame && Math.abs(bgMoved) > 0.15) {
      stuckRecharge.push(`${light.text}(fg=${light.color} bgL暗=${luminance(dark.bgrgba).toFixed(2)} bgL亮=${luminance(light.bgrgba).toFixed(2)})`);
    }
  }
  check('D：充值弹窗无「文字颜色未跟随主题切换」问题', stuckRecharge.length === 0,
    stuckRecharge.slice(0, 8).join(' | '));

  for (const theme of ['dark', 'light']) {
    const bad = [];
    for (const r of themeRuns[theme]) {
      const ratio = contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba);
      // 与 theme-sweep 同口径的"肯定坏了"线：装饰性小字与禁用态在上游也低于 3.0，
      // 2.0 以下才是真的读不出来。
      if (ratio < 2.0) bad.push(`${r.text}=${ratio.toFixed(2)}`);
    }
    check(`D：${theme} 模式下用户中心文字对比度不低于 2.0`, bad.length === 0, bad.slice(0, 8).join(' | '));
    const badRecharge = [];
    for (const r of rechargeThemeRuns[theme]) {
      const ratio = contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba);
      if (ratio < 2.0) badRecharge.push(`${r.text}=${ratio.toFixed(2)}`);
    }
    check(`D：${theme} 模式下充值弹窗文字对比度不低于 2.0`, badRecharge.length === 0,
      badRecharge.slice(0, 8).join(' | '));
    if (theme === 'light') {
      const nearWhite = themeRuns.light.filter((r) => {
        const fg = composite(r.crgba, r.bgrgba);
        return luminance(fg) > 0.85 && luminance(r.bgrgba) > 0.6;
      });
      check('D：亮色模式下用户中心没有近白色正文压在浅背景上', nearWhite.length === 0,
        nearWhite.slice(0, 8).map((r) => r.text).join(' | '));
      const nearWhiteRecharge = rechargeThemeRuns.light.filter((r) => {
        const fg = composite(r.crgba, r.bgrgba);
        return luminance(fg) > 0.85 && luminance(r.bgrgba) > 0.6;
      });
      check('D：亮色模式下充值弹窗没有近白色正文压在浅背景上', nearWhiteRecharge.length === 0,
        nearWhiteRecharge.slice(0, 8).map((r) => r.text).join(' | '));
    }
  }

  /* ============ E. 响应式：390 / 834 / 1440 无横向溢出 ============ */
  for (const [width, height, label] of [[390, 844, 'mobile(390)'], [834, 1112, 'tablet(834)'], [1440, 950, 'desktop(1440)']]) {
    await pageC.setViewportSize({ width, height });
    await goto(pageC, '/pricing', h1('选择适合你的方案'));
    const overflow = await pageC.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      plans: (document.querySelector('section.pricing-plans')?.scrollWidth || 0)
        - (document.querySelector('section.pricing-plans')?.clientWidth || 0),
    }));
    check(`E：${label} 定价页无横向溢出`, overflow.doc <= 1 && overflow.plans <= 1,
      JSON.stringify(overflow));
    await pageC.screenshot({ path: `${SHOTS}/10-pricing-${width}.png`, fullPage: true });
  }
  await pageC.setViewportSize({ width: 1440, height: 950 });
  await ctxC.close();

  /* ============ F. 收尾：控制台 / 网络 / 上游 ============ */
  const IGNORE_CONSOLE = /favicon|Failed to load resource|hydrat/i;
  const consoleErrors = sink.consoleErrors.filter((m) => !IGNORE_CONSOLE.test(m));
  check('F：全程无 console 报错', consoleErrors.length === 0, consoleErrors.slice(0, 6).join(' | '));
  check('F：全程无 4xx/5xx 响应', sink.failedResponses.length === 0, sink.failedResponses.slice(0, 6).join(' | '));
  check('F：浏览器没有向上游发出任何请求', sink.upstreamHits.length === 0, sink.upstreamHits.slice(0, 3).join(' | '));

  // 日志切片在浏览器关闭**之后**再读，避免漏掉仍在飞行中的服务端上游请求。
  await browser.close();
  browser = null;
  activeBrowser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  /* ============ G. 还原与清场 ============ */
  restoreSettingsOnce();
  cleanup();
  check('G：种子账号已清零',
    Number(q1(`select count(*) as n from User where username like '${PREFIX}%'`).n) === 0);
  check('G：种子订单已清零（回到起跑行数）',
    Number(q1('select count(*) as n from "Order"').n) === ordersBefore,
    `现在 ${q1('select count(*) as n from "Order"').n}，起跑 ${ordersBefore}`);
  check('G：本轮生成的卡密已删掉',
    Number(q1('select count(*) as n from RedeemCode').n) === 0,
    `RedeemCode 还剩 ${q1('select count(*) as n from RedeemCode').n} 行`);
  const leftover = TOUCHED_KEYS.filter((key) => {
    const expected = savedSettings.get(key);
    const actual = readSettingRow(key);
    if (!expected) return actual !== null;
    return !actual || actual.value !== expected.value || actual.isPublic !== expected.isPublic;
  });
  check('G：设置键集还原成跑之前的样子（value 与 isPublic 都还原）',
    leftover.length === 0, JSON.stringify(leftover));
  check('G：设置总行数回到跑之前', settingRows() === rowsBefore,
    `现在 ${settingRows()}，跑之前 ${rowsBefore}`);
  const uhdAfter = fs.existsSync(UHD_CONFIG) ? fs.readFileSync(UHD_CONFIG, 'utf8') : null;
  check('G：后台自动保存没有改动上游配置文件', uhdAfter === uhdBefore);
  check('G：自愈快照已删除', !fs.existsSync(HEAL_SNAPSHOT));

  return failures;
}

/**
 * 还原只允许生效一次（信号路径与正常路径都会调）。中途清场要走无上闩的
 * applySnapshot()：闸门不能装在还原函数之外的清理上，否则结尾还原会变成空操作。
 */
let settingsRestored = false;
function restoreSettingsOnce() {
  if (settingsRestored) return;
  settingsRestored = true;
  applySnapshot();
  // 还原真的落地了，快照的使命就结束了。仅当本轮持有所有权时才删：并发场景下
  // 后到的那一轮没写过快照，若它也来删，就等于把先到那一轮的还原依据抢走。
  if (ownsHealSnapshot) {
    try {
      fs.rmSync(HEAL_SNAPSHOT, { force: true });
    } catch (error) {
      console.log(`NOTE 快照删除失败：${error?.message}`);
    }
  }
}

/**
 * `process.exit()` 不跑 `.finally()`，SIGINT/SIGTERM 更是直接终止，所以浏览器句柄、
 * 设置还原与种子清理必须同时挂在信号与退出两条路径上（`once` 保证幂等）。
 * `installTelegramSettingsGuards` 名字带 telegram，但它就是个通用的
 * 「信号/退出兜底还原」工具，本脚本借它守自己这批键。
 */
const restoreOnce = installTelegramSettingsGuards(
  () => {
    restoreSettingsOnce();
    try { cleanup(); } catch (error) { console.error('cleanup failed:', error); }
  },
  {
    asyncTeardown: async () => {
      try { if (activeBrowser) await activeBrowser.close(); } catch { /* already gone */ }
      activeBrowser = null;
    },
  },
);

async function finish(code) {
  try {
    if (activeBrowser) await activeBrowser.close();
  } catch { /* already gone */ }
  activeBrowser = null;
  try {
    restoreOnce();
  } catch (error) {
    console.error('restore failed:', error);
  }
  process.exit(code);
}

main()
  .then((fails) => {
    console.log(`\n${checks - fails}/${checks} 项检查通过${fails ? `，${fails} 项失败` : ''}`);
    console.log(`${checks - fails}/${checks} passed`);
    if (fails) console.log(`失败项：${failedNames.join(' | ')}`);
    return finish(fails ? 1 : 0);
  })
  .catch(async (error) => {
    failures += 1;
    console.error('脚本异常退出：', error);
    // Playwright 的 Call log 只说"在等谁"，不说"在哪个页面等"，所以崩溃时把
    // 所有还开着的页面打出来 —— 这是区分"页面没渲染"与"页面没水合"的唯一线索。
    try {
      if (activeBrowser) {
        for (const context of activeBrowser.contexts()) {
          for (const p of context.pages()) console.error(`  [page] ${p.url()} closed=${p.isClosed()}`);
        }
      }
    } catch { /* 诊断本身不许再抛 */ }
    console.log(`\n${checks - failures}/${checks} 项检查通过，${failures} 项失败`);
    // 这里必须是 `failures`：汇总行是 verify.mjs 用 /项检查通过|passed/ 抓的，
    // 写成未定义的 `fails` 会在 catch 分支里再抛一次 ReferenceError，
    // 把"脚本异常"变成"脚本异常 + 二次崩溃"，连失败项都打不出来。
    console.log(`${checks - failures}/${checks} passed`);
    console.log(`失败项：${failedNames.join(' | ')}`);
    await finish(1);
  });
