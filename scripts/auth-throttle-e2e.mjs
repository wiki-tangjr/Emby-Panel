/**
 * 登录尝试限制 / IP 注册限制 E2E。
 *
 * 后台「安全设置」里的两组开关（密码尝试限制、IP注册限制）过去是纯装饰：写进
 * `SystemSetting` 之后没有任何代码读它们，运营方以为开了防护其实没有。本脚本
 * 守住的是接线之后的真实行为，覆盖接口层与浏览器层：
 *
 * - 开关关闭 = 完全关闭：连错 10 次不锁，而且**一行计数器都不写**（否则每次
 *   登录都要付一次写，等于关不干净）；
 * - 账户维度：达到后台配置的次数即锁，锁定期在**校验密码之前**拒绝（正确密码
 *   也 429），响应带 `Retry-After` 与 `retryAfterMinutes`，并留一条
 *   `login_lockout` 审计事件；
 * - IP 维度是喷洒检测而非同一份计数的副本：同地址对 5 个不同用户名各错 1 次即锁，
 *   或对 4 个用户名共错 12 次（次数预算）也锁 —— 两条路径都要能独立触发；
 * - TOTP 错码与错密码同价，第二因子不能变成更便宜的靶子；
 * - 成功登录清零计数；直接改库把 `lockedUntil` 拨到过去即恢复（不依赖进程重启）；
 * - 注册限制**只计成功注册**：重复用户名被 400 拒绝时计数器不动；
 * - 浏览器层：`/login` 表单渲染服务端文案，并且经 `apiErrorTranslations` 出英文；
 *   后台开关 UI 与库值双向一致（点开→落库 true，关掉→落库 false）。
 *
 * 计数落库不落内存，所以脚本用 node:sqlite 直读直写 `AuthThrottle` 来断言与
 * 拨时间。所有设置行、种子账号、计数器行在结束时快照还原。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' node scripts/auth-throttle-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';
import { gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

/** TEST-NET-3：保留测试网段，绝不会与真实访客地址撞上。 */
const IP_OFF = '203.0.113.11';
const IP_ACCOUNT = '203.0.113.21';
const IP_SPRAY = '203.0.113.31';
const IP_BUDGET = '203.0.113.41';
const IP_TOTP = '203.0.113.51';
const IP_REGISTER = '203.0.113.61';
const ALL_IPS = [IP_OFF, IP_ACCOUNT, IP_SPRAY, IP_BUDGET, IP_TOTP, IP_REGISTER];

/** 服务端文案常量；与 lib/auth-throttle.ts 逐字一致（i18n 靠精确匹配）。 */
const MSG_WRONG = '用户名或密码错误';
const MSG_ACCOUNT_LOCKED = '密码错误次数过多，账户已临时锁定，请稍后再试';
const MSG_IP_LOCKED = '登录尝试过于频繁，请稍后再试';
const MSG_REGISTER_LIMITED = '当前网络注册次数过多，请稍后再试';
const MSG_ACCOUNT_LOCKED_EN =
  'Too many failed attempts. Your account is temporarily locked; please try again later.';

const PASSWORD = 'Thr2026!pass';
const WRONG_PASSWORD = 'Thr2026!wrong';
const ATTEMPTS = 3;
const LOCKOUT_MINUTES = 30;
/** lib/auth-throttle.ts 的 SPRAY_FACTOR，写死在这里以便口径变化时红灯。 */
const SPRAY_FACTOR = 4;

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
// dev server 持有同一个库文件；没有 busy_timeout 时并发写会直接抛 SQLITE_BUSY。
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let activeBrowser = null;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
/** 只在另一个写者持锁时重试；断言级错误照原样抛。 */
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
const run = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args));
const qall = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).all(...args));

/* ---------------- 设置快照 / 还原 ---------------- */
/** 这些键归本脚本独占；跑完必须还原成跑之前的样子（含"本来没有这一行"）。 */
const TOUCHED_KEYS = [
  'enable_login_attempt_limit',
  'login_attempt_limit_count',
  'login_attempt_lockout_duration',
  'enable_ip_register_limit',
  'ip_register_limit_count',
  'ip_register_limit_duration',
  // 注册用例需要跳过邮箱验证码，跑完还原。
  'email_verification_required',
];
const savedSettings = new Map(
  TOUCHED_KEYS.map((key) => [key, q1('select value from SystemSetting where key = ?', key)?.value ?? null]),
);
function setSetting(key, value) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, 0)
     on conflict(key) do update set value = excluded.value`,
    key,
    String(value),
  );
}
function deleteSetting(key) {
  run('delete from SystemSetting where key = ?', key);
}
function loginLimitOn(count = ATTEMPTS, minutes = LOCKOUT_MINUTES) {
  setSetting('enable_login_attempt_limit', 'true');
  setSetting('login_attempt_limit_count', String(count));
  setSetting('login_attempt_lockout_duration', String(minutes));
}
function loginLimitOff() {
  deleteSetting('enable_login_attempt_limit');
  deleteSetting('login_attempt_limit_count');
  deleteSetting('login_attempt_lockout_duration');
}
function registerLimitOn(count, minutes = 60) {
  setSetting('enable_ip_register_limit', 'true');
  setSetting('ip_register_limit_count', String(count));
  setSetting('ip_register_limit_duration', String(minutes));
}
function registerLimitOff() {
  deleteSetting('enable_ip_register_limit');
  deleteSetting('ip_register_limit_count');
  deleteSetting('ip_register_limit_duration');
}

/** 把 TOUCHED_KEYS 写回跑之前的样子（含"本来没有这一行"→删行）。 */
function applySnapshot() {
  for (const [key, value] of savedSettings) {
    if (value === null) deleteSetting(key);
    else setSetting(key, value);
  }
}

let settingsRestored = false;
/**
 * 收尾用的还原，只允许生效一次（信号路径与正常路径都会调，避免重复写）。
 * 中途的"先清场"要走 applySnapshot()：它不能上闩，否则结尾的真正还原会变成空操作。
 */
function restoreSettings() {
  if (settingsRestored) return;
  settingsRestored = true;
  applySnapshot();
}

/* ---------------- 种子 / 清理 ---------------- */
const SEEDED = [
  'zz-thr-off',
  'zz-thr-on',
  'zz-thr-totp',
  'zz-thr-ui',
  'zz-thr-reg1',
  'zz-thr-reg2',
  'zz-thr-reg3',
  'zz-thr-regdup',
];
const emailOf = (name) => `${name}@t.local`;

function deleteUser(name) {
  const row = q1('select id from User where username = ?', name);
  if (!row) return;
  const id = Number(row.id);
  for (const table of ['Session', 'SecurityFlow', 'SecurityChallenge', 'SecurityEvent', 'NotifyLog']) {
    run(`delete from ${table} where userId = ?`, id);
  }
  run('delete from InviteCode where ownerId = ?', id);
  run('delete from User where id = ?', id);
}

/** 计数器行按本脚本用过的主体清；127.0.0.1 的汇总行也一并删（只有本脚本在跑）。 */
function deleteCounters() {
  run("delete from AuthThrottle where id like 'login:zz-thr-%'");
  for (const ip of [...ALL_IPS, '127.0.0.1']) {
    run('delete from AuthThrottle where id = ?', `login-ip:${ip}`);
    run('delete from AuthThrottle where id like ?', `login-ip:${ip}:%`);
    run('delete from AuthThrottle where id = ?', `register-ip:${ip}`);
  }
}

function cleanup() {
  for (const name of SEEDED) deleteUser(name);
  // 喷洒/预算用例打的是不存在的用户名，只会留下计数器行。
  run("delete from AuthThrottle where id like 'login:zz-thr-spray-%' or id like 'login:zz-thr-budget-%'");
  run("delete from VerificationCode where email like 'zz-thr-%'");
  deleteCounters();
}

async function seedUser(name, { totp = false } = {}) {
  deleteUser(name);
  const secret = totp ? randomBase32Secret() : null;
  run(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, totpSecret, totpEnabledAt, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?, ?, ?)`,
    name,
    emailOf(name),
    await bcrypt.hash(PASSWORD, 8),
    PASSWORD,
    secret ? encryptSecret(secret) : null,
    secret ? Date.now() : null,
    Date.now(),
    Date.now(),
  );
  return Number(q1('select id from User where username = ?', name).id);
}

/* ---------------- TOTP（与 lib/totp.ts 同口径） ---------------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function randomBase32Secret() {
  const bytes = crypto.randomBytes(20);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(secret) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of secret.replace(/=+$/g, '').toUpperCase()) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error('bad base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function totpCode(secret, at = new Date()) {
  const counter = Math.floor(at.getTime() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const t = ((hmac[off] & 0x7f) << 24) | (hmac[off + 1] << 16) | (hmac[off + 2] << 8) | hmac[off + 3];
  return String(t % 1000000).padStart(6, '0');
}
function encryptionKey() {
  const source = process.env.TOTP_ENCRYPTION_KEY || process.env.JWT_SECRET || 'super-secret-key-change-me';
  return crypto.scryptSync(source, 'emby-panel:totp:v1', 32);
}
function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((part) => part.toString('base64')).join('.');
}

/* ---------------- HTTP ---------------- */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 一次登录尝试。`ip` 走 `x-forwarded-for`（lib/sessions.ts 的 clientIp 读它），
 * 这样每个用例都能用独立地址，互不污染；不传则等价于本机直连（浏览器段）。
 */
async function tryLogin(username, password, { ip, totpCode: code } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (ip) headers['x-forwarded-for'] = ip;
  let res;
  let text;
  for (let attempt = 1; ; attempt += 1) {
    try {
      res = await fetch(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ username, password, ...(code ? { totpCode: code } : {}) }),
      });
      text = await res.text();
    } catch (error) {
      // dev 内存看门狗重启窗口：连接层错误才重试，HTTP 4xx/5xx 照实报。
      const cause = String(error?.cause?.code || error?.code || error?.message || '');
      if (!/ECONNREFUSED|ECONNRESET|ERR_EMPTY_RESPONSE/.test(cause) || attempt > 4) throw error;
      console.log(`retry(${attempt}) login ${username}: ${cause}`);
      if (!(await waitForDevServer(BASE, { timeoutMs: 90000 }))) throw error;
      continue;
    }
    // dev server 正在重编译时会先吐一张 HTML 错误页；重放是安全的（登录未成功）。
    if (text.startsWith('<!DOCTYPE html') && attempt < 5) {
      console.log(`retry(${attempt}) login ${username}: dev server recompiling`);
      await sleep(1200 * attempt);
      continue;
    }
    break;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, retryAfter: res.headers.get('retry-after') };
}

async function tryRegister({ username, password = PASSWORD, email, ip }) {
  const headers = { 'content-type': 'application/json' };
  if (ip) headers['x-forwarded-for'] = ip;
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ username, password, email }),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

const counterOf = (id) => q1('select attempts, windowStart, lockedUntil from AuthThrottle where id = ?', id);
const accountRow = (username) => counterOf(`login:${username.toLowerCase()}`);
const lockedUntilOf = (id) => {
  const row = counterOf(id);
  return row?.lockedUntil == null ? null : Number(row.lockedUntil);
};

/** 轮询直到条件成立：设置行是后台自动保存写进来的，不是同步的。 */
async function until(label, test, { timeoutMs = 20000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await test();
    if (last === true) return true;
    await sleep(intervalMs);
  }
  return last === true;
}

/* ---------------- 浏览器 ---------------- */
async function adminContext(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const res = await ctx.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  if (res.status() !== 200) throw new Error(`管理员登录失败：${res.status()}`);
  const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  const token = setCookie[0]?.value.split(';')[0].replace(/^token=/, '');
  if (!token) throw new Error('管理员登录没有下发 cookie');
  await ctx.addCookies([{
    name: 'token',
    value: token,
    domain: new URL(BASE).hostname,
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  }]);
  return ctx;
}

/**
 * 后台「安全设置」里某个开关卡片：标题文本 → 同一张卡里的 switch / 输入框。
 * 卡片本身没有稳定标识，只能靠标题文本定位；`filter({ has })` 比 `:has(:text-is())`
 * 稳（后者在部分 Playwright 版本里对嵌套伪类支持不一致）。
 */
/**
 * `#login-username` 在服务端 HTML 里就有，`waitFor` 只能证明"节点在"，证明不了
 * React 已经接管 —— 水合之前操作表单会以两种方式假红：
 *   1. `fill` 写进 DOM 的值会被 hydration 用 state（''）刷回，提交时字段为空
 *      → 路由按"格式错误"回 400，而 400 不计失败次数，锁定阈值永远达不到；
 *   2. 更糟的是 click：没有 onSubmit 拦截，浏览器执行**原生**表单提交
 *      → GET /login 整页跳转，`waitForResponse` 永远等不到那个 POST。
 * 所以门是"form 节点的 React props 里已经挂上 onSubmit 函数"（React 的
 * `__reactProps$` 键在 hydration 提交时才出现），这比 `networkidle`/定时器等
 * 间接信号确定，dev 首编译慢也不会误判。
 */
async function awaitLoginFormHydrated(page, { timeoutMs = 60000 } = {}) {
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  await page.waitForFunction(
    () => {
      const form = document.querySelector('form.public-account-form');
      if (!form) return false;
      const key = Object.keys(form).find((k) => k.startsWith('__reactProps$'));
      return Boolean(key && typeof form[key]?.onSubmit === 'function');
    },
    undefined,
    { timeout: timeoutMs },
  );
}

/**
 * 打开后台「安全设置」。开关的 aria-checked 与两个输入框的值都来自
 * GET /api/admin/site-config 的响应；在响应到达前读到的是**未加载的默认值**
 * （false / 空），会把"UI 与库不一致"变成假红。
 *
 * 注意这里只等"数据到达"，不等值变成 true —— 值是否与库一致仍交给后面的断言
 * 判定，否则门本身就把断言做废了。
 */
async function gotoAdminSecurity(page) {
  const configLoaded = page
    .waitForResponse(
      (res) => res.request().method() === 'GET' && res.url().includes('/api/admin/site-config'),
      { timeout: 90000 },
    )
    .catch(() => undefined);
  await gotoResilient(
    page,
    `${BASE}/admin/settings?tab=security`,
    { waitUntil: 'domcontentloaded', timeout: 90000 },
    { base: BASE },
  );
  await configLoaded;
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
}

function settingsCard(page, title) {
  return page
    .locator('div.space-y-4')
    .filter({ has: page.locator(`div:text-is("${title}")`) })
    .first();
}

async function main() {
  const releaseUpstreamBlock = acquireUpstreamBlock('auth-throttle-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  // 自动保存无关站点设置不能创建或改写运行时上游配置，跑完做字节级比对。
  const uhdConfigPath = `${process.env.PANEL_CONFIG_DIR || `${ROOT}/config`}/uhd.json`;
  const uhdConfigBefore = fs.existsSync(uhdConfigPath) ? fs.readFileSync(uhdConfigPath, 'utf8') : null;

  cleanup();
  applySnapshot(); // 先把库恢复成"跑之前"的状态，各阶段自己写自己需要的开关
  console.log('seeded cleanup done');

  /* ============ 1. 开关关闭 = 完全关闭 ============ */
  loginLimitOff();
  registerLimitOff();
  await seedUser('zz-thr-off');
  for (let i = 0; i < 10; i += 1) {
    const res = await tryLogin('zz-thr-off', WRONG_PASSWORD, { ip: IP_OFF });
    if (i === 9) {
      check('关闭时连错 10 次仍是 401（不锁）', res.status === 401, `status=${res.status}`);
      check('关闭时返回的是普通错误文案', res.data?.error === MSG_WRONG, String(res.data?.error));
    }
  }
  check('关闭时账户维度不写计数器', accountRow('zz-thr-off') === undefined);
  check(
    '关闭时 IP 维度不写计数器',
    qall("select id from AuthThrottle where id like ?", `login-ip:${IP_OFF}%`).length === 0,
  );
  const offOk = await tryLogin('zz-thr-off', PASSWORD, { ip: IP_OFF });
  check('关闭时正确密码可登录', offOk.status === 200, `status=${offOk.status}`);

  /* ============ 2. 账户维度：达限即锁 ============ */
  loginLimitOn();
  await seedUser('zz-thr-on');
  for (let i = 1; i <= ATTEMPTS; i += 1) {
    const res = await tryLogin('zz-thr-on', WRONG_PASSWORD, { ip: IP_ACCOUNT });
    check(
      `第 ${i} 次错误密码返回 401`,
      res.status === 401 && res.data?.error === MSG_WRONG,
      `status=${res.status} error=${res.data?.error}`,
    );
  }
  const lockedRow = accountRow('zz-thr-on');
  check('达限后账户行已上锁', lockedRow != null && Number(lockedRow.lockedUntil) > Date.now(), JSON.stringify(lockedRow));
  check('达限后计数归零（下个窗口从头算）', Number(lockedRow?.attempts) === 0, `attempts=${lockedRow?.attempts}`);
  const remainingMs = Number(lockedRow?.lockedUntil) - Date.now();
  check(
    '锁定时长取自后台配置（30 分钟）',
    Math.abs(remainingMs - LOCKOUT_MINUTES * 60_000) < 60_000,
    `remaining=${Math.round(remainingMs / 60000)}min`,
  );

  const blocked = await tryLogin('zz-thr-on', WRONG_PASSWORD, { ip: IP_ACCOUNT });
  check('锁定期内再试返回 429', blocked.status === 429, `status=${blocked.status}`);
  check('429 带账户锁定文案', blocked.data?.error === MSG_ACCOUNT_LOCKED, String(blocked.data?.error));
  check('429 带 retryAfterMinutes', blocked.data?.retryAfterMinutes === LOCKOUT_MINUTES, String(blocked.data?.retryAfterMinutes));
  check('429 带 Retry-After 头', blocked.retryAfter === String(LOCKOUT_MINUTES * 60), `retry-after=${blocked.retryAfter}`);

  const blockedRight = await tryLogin('zz-thr-on', PASSWORD, { ip: IP_ACCOUNT });
  check('锁定期内正确密码也被拒（先于校验密码）', blockedRight.status === 429, `status=${blockedRight.status}`);

  const uid = Number(q1('select id from User where username = ?', 'zz-thr-on').id);
  const event = q1(
    "select action, status, detail from SecurityEvent where userId = ? and action = 'login_lockout' order by rowid desc limit 1",
    uid,
  );
  check('锁定写入审计事件 login_lockout', event?.action === 'login_lockout' && event?.status === 'failed', JSON.stringify(event));
  check(
    '只记锁定本身，不逐次记失败',
    Number(q1("select count(*) as n from SecurityEvent where userId = ? and action = 'login_lockout'", uid).n) === 1,
  );

  // 换一个地址仍然被锁：账户维度跟地址无关。
  const otherIp = await tryLogin('zz-thr-on', PASSWORD, { ip: '203.0.113.99' });
  check('换 IP 仍然锁（账户维度与地址无关）', otherIp.status === 429, `status=${otherIp.status}`);

  // 不重启进程，只把锁拨到过去 —— 计数落库的设计要求这样做就能恢复。
  run('update AuthThrottle set lockedUntil = ? where id = ?', Date.now() - 1000, 'login:zz-thr-on');
  const recovered = await tryLogin('zz-thr-on', PASSWORD, { ip: IP_ACCOUNT });
  check('锁到期后自动恢复登录', recovered.status === 200, `status=${recovered.status}`);
  check('成功登录清掉账户计数器', accountRow('zz-thr-on') === undefined);
  check(
    '成功登录清掉本地址的配对计数器',
    counterOf(`login-ip:${IP_ACCOUNT}:zz-thr-on`) === undefined,
  );

  /* ============ 3. 失败计数在成功登录后清零 ============ */
  await seedUser('zz-thr-clear');
  SEEDED.push('zz-thr-clear');
  for (let i = 0; i < ATTEMPTS - 1; i += 1) {
    await tryLogin('zz-thr-clear', WRONG_PASSWORD, { ip: IP_ACCOUNT });
  }
  check('未达限时计数器在累加', Number(accountRow('zz-thr-clear')?.attempts) === ATTEMPTS - 1,
    `attempts=${accountRow('zz-thr-clear')?.attempts}`);
  const clearOk = await tryLogin('zz-thr-clear', PASSWORD, { ip: IP_ACCOUNT });
  check('成功登录返回 200', clearOk.status === 200, `status=${clearOk.status}`);
  check('成功登录后计数清零', accountRow('zz-thr-clear') === undefined);
  // 清零之后必须从头计，而不是接着上次的窗口累加 —— 这里再错 1 次就应当是 1。
  const reArm = await tryLogin('zz-thr-clear', WRONG_PASSWORD, { ip: IP_ACCOUNT });
  check('清零后重新从 1 开始计', reArm.status === 401 && Number(accountRow('zz-thr-clear')?.attempts) === 1,
    `status=${reArm.status} attempts=${accountRow('zz-thr-clear')?.attempts}`);

  /* ============ 4. IP 维度：喷洒检测 ============ */
  // 4a. 同地址对 SPRAY_FACTOR+1 个不同用户名各错 1 次 → 锁地址。
  for (let i = 1; i <= SPRAY_FACTOR + 1; i += 1) {
    const res = await tryLogin(`zz-thr-spray-${i}`, WRONG_PASSWORD, { ip: IP_SPRAY });
    check(`喷洒第 ${i} 个用户名返回 401`, res.status === 401, `status=${res.status}`);
  }
  const sprayLock = lockedUntilOf(`login-ip:${IP_SPRAY}`);
  check('喷洒达阈值后地址被锁', sprayLock != null && sprayLock > Date.now(), `lockedUntil=${sprayLock}`);
  const sprayBlocked = await tryLogin('zz-thr-spray-6', WRONG_PASSWORD, { ip: IP_SPRAY });
  check('被锁地址的下一次尝试返回 429', sprayBlocked.status === 429, `status=${sprayBlocked.status}`);
  check('地址锁返回喷洒文案（不是账户锁文案）', sprayBlocked.data?.error === MSG_IP_LOCKED, String(sprayBlocked.data?.error));

  // 4b. 次数预算：distinct 只有 4 个（未达阈值），但总次数达 maxAttempts×SPRAY_FACTOR。
  for (let i = 1; i <= SPRAY_FACTOR; i += 1) {
    for (let j = 0; j < ATTEMPTS; j += 1) {
      await tryLogin(`zz-thr-budget-${i}`, WRONG_PASSWORD, { ip: IP_BUDGET });
    }
  }
  const budgetLock = lockedUntilOf(`login-ip:${IP_BUDGET}`);
  check(
    '次数预算路径也能锁地址（distinct=4 未达阈值）',
    budgetLock != null && budgetLock > Date.now(),
    `lockedUntil=${budgetLock}`,
  );
  const budgetPairs = qall("select id, attempts from AuthThrottle where id like ?", `login-ip:${IP_BUDGET}:%`);
  check('配对行数量等于 distinct 用户名数', budgetPairs.length === SPRAY_FACTOR, `pairs=${budgetPairs.length}`);
  check(
    '地址汇总行是配对行之和而非累加叠加',
    Number(counterOf(`login-ip:${IP_BUDGET}`)?.attempts) === budgetPairs.reduce((s, r) => s + Number(r.attempts), 0),
    `total=${counterOf(`login-ip:${IP_BUDGET}`)?.attempts}`,
  );
  // 配对行自己不能上锁：账户维度已经锁了这些账号，地址行的锁只归汇总行管。
  check(
    '配对行不单独上锁',
    budgetPairs.every((row) => row.lockedUntil == null),
    JSON.stringify(budgetPairs.map((r) => r.lockedUntil)),
  );

  /* ============ 5. TOTP 错码同样计数 ============ */
  const totpSecret = randomBase32Secret();
  await seedUser('zz-thr-totp');
  run(
    'update User set totpSecret = ?, totpEnabledAt = ? where username = ?',
    encryptSecret(totpSecret),
    Date.now(),
    'zz-thr-totp',
  );
  // 理论上 '000000' 有可能正好是本窗口的正确码；避开它，保证三次都是真失败。
  const wrongTotp = totpCode(totpSecret) === '000000' ? '000001' : '000000';
  for (let i = 1; i <= ATTEMPTS; i += 1) {
    const res = await tryLogin('zz-thr-totp', PASSWORD, { ip: IP_TOTP, totpCode: wrongTotp });
    check(`第 ${i} 次错误动态码返回 401`, res.status === 401, `status=${res.status} error=${res.data?.error}`);
  }
  const totpBlocked = await tryLogin('zz-thr-totp', PASSWORD, { ip: IP_TOTP, totpCode: totpCode(totpSecret) });
  check('动态码错满后即使码正确也被锁', totpBlocked.status === 429, `status=${totpBlocked.status}`);

  /* ============ 6. IP 注册限制：只计成功注册 ============ */
  registerLimitOn(2, 60);
  // 跳过邮箱验证码，把断言集中在计数器上（验证码链路由 sessions/security 脚本覆盖）。
  setSetting('email_verification_required', 'false');
  const reg1 = await tryRegister({ username: 'zz-thr-reg1', email: emailOf('zz-thr-reg1'), ip: IP_REGISTER });
  check('第 1 次注册成功', reg1.status === 200, `status=${reg1.status} ${JSON.stringify(reg1.data).slice(0, 120)}`);
  check('注册后计数为 1', Number(counterOf(`register-ip:${IP_REGISTER}`)?.attempts) === 1,
    `attempts=${counterOf(`register-ip:${IP_REGISTER}`)?.attempts}`);
  const reg2 = await tryRegister({ username: 'zz-thr-reg2', email: emailOf('zz-thr-reg2'), ip: IP_REGISTER });
  check('第 2 次注册成功', reg2.status === 200, `status=${reg2.status}`);
  const reg3 = await tryRegister({ username: 'zz-thr-reg3', email: emailOf('zz-thr-reg3'), ip: IP_REGISTER });
  check('第 3 次注册被拒 429', reg3.status === 429, `status=${reg3.status} ${JSON.stringify(reg3.data).slice(0, 120)}`);
  check('注册限制返回自己的文案', reg3.data?.error === MSG_REGISTER_LIMITED, String(reg3.data?.error));
  check('第 3 个账号确实没有建出来', q1('select id from User where username = ?', 'zz-thr-reg3') === undefined);
  check('被拒注册不再累加计数', Number(counterOf(`register-ip:${IP_REGISTER}`)?.attempts) === 2,
    `attempts=${counterOf(`register-ip:${IP_REGISTER}`)?.attempts}`);

  // 换一个地址不受影响：限制是按地址计的，不能株连全站。
  const otherReg = await tryRegister({ username: 'zz-thr-reg4', email: emailOf('zz-thr-reg4'), ip: '203.0.113.62' });
  SEEDED.push('zz-thr-reg4');
  check('其他地址注册不受影响', otherReg.status === 200, `status=${otherReg.status}`);
  ALL_IPS.push('203.0.113.62');

  // 失败的注册（用户名重复）不能把整个 NAT 锁死 —— 只计成功注册的设计点。
  registerLimitOn(5, 60);
  run('delete from AuthThrottle where id = ?', `register-ip:${IP_REGISTER}`);
  const before = Number(counterOf(`register-ip:${IP_REGISTER}`)?.attempts ?? 0);
  for (let i = 0; i < 4; i += 1) {
    const dup = await tryRegister({ username: 'zz-thr-reg1', email: emailOf('zz-thr-reg1'), ip: IP_REGISTER });
    if (i === 0) check('重复用户名注册返回 400', dup.status === 400, `status=${dup.status} ${dup.data?.error}`);
  }
  check(
    '4 次失败注册后计数仍未增加',
    Number(counterOf(`register-ip:${IP_REGISTER}`)?.attempts ?? 0) === before,
    `before=${before} after=${counterOf(`register-ip:${IP_REGISTER}`)?.attempts ?? 0}`,
  );
  const stillAllowed = await tryRegister({ username: 'zz-thr-regdup', email: emailOf('zz-thr-regdup'), ip: IP_REGISTER });
  check('失败注册之后仍可正常注册', stillAllowed.status === 200, `status=${stillAllowed.status}`);

  // 关闭开关后不再限制。
  registerLimitOff();
  run('delete from AuthThrottle where id = ?', `register-ip:${IP_REGISTER}`);
  registerLimitOn(1, 60);
  await tryRegister({ username: 'zz-thr-reg5', email: emailOf('zz-thr-reg5'), ip: IP_REGISTER });
  SEEDED.push('zz-thr-reg5');
  const limited = await tryRegister({ username: 'zz-thr-reg6', email: emailOf('zz-thr-reg6'), ip: IP_REGISTER });
  SEEDED.push('zz-thr-reg6');
  check('阈值 1 时第 2 次注册即被拒', limited.status === 429, `status=${limited.status}`);
  registerLimitOff();
  const unlimited = await tryRegister({ username: 'zz-thr-reg6', email: emailOf('zz-thr-reg6'), ip: IP_REGISTER });
  check('关掉开关后同一地址立刻恢复注册', unlimited.status === 200, `status=${unlimited.status}`);

  // 还原邮箱验证码要求，浏览器段之前把库交回默认状态。
  if (savedSettings.get('email_verification_required') === null) deleteSetting('email_verification_required');
  else setSetting('email_verification_required', savedSettings.get('email_verification_required'));

  /* ============ 7. 浏览器层：/login 表单文案与多语言 ============ */
  loginLimitOn();
  await seedUser('zz-thr-ui');
  // 浏览器直连不带 x-forwarded-for，只走账户维度，不会与上面的地址用例串味。
  activeBrowser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const consoleErrors = [];
  const serverErrors = [];
  /**
   * 本段**故意**提交错误密码，Chromium 会把每个 401/429 响应也记成一条 console
   * error（"Failed to load resource: ... status of 401"）。这类噪声必须容忍，
   * 但不能靠"整类放行"来容忍 —— 那样过滤器就空转了。所以在这里逐条记下我们
   * 自己造成的失败响应，最后要求 console 里的这类噪声**不超过**它，且除它以外
   * 一条都不许有。
   */
  let expectedAuthFailures = 0;
  const trackAuthFailure = (response) => {
    const url = response.url();
    if ([401, 429].includes(response.status())
      && (/\/api\/auth\/login$/.test(url) || /\/api\/auth\/me$/.test(url))) {
      expectedAuthFailures += 1;
    }
  };
  const userCtx = await activeBrowser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  userCtx.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  userCtx.on('response', (response) => {
    trackAuthFailure(response);
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${response.url()}`);
  });
  const page = await userCtx.newPage();
  await gotoResilient(page, `${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await page.locator('#login-username').waitFor({ timeout: 30000 });
  await awaitLoginFormHydrated(page);

  /**
   * 提交一次登录并返回**这一次**的结果。
   *
   * 两个竞态必须避开：
   * 1. 表单是 `{error && <div role="alert">}` 条件渲染，`setError('')` 会卸载旧
   *    节点、`setError(新文案)` 再挂一个全新节点。所以先给现存节点打
   *    `data-stale`，再等一个**没有**该标记的提示 —— 这等于等到本次请求的结果，
   *    而不是上一次的残影（前三次文案完全相同，靠文本比对分辨不出来）。
   * 2. 只等响应不够：`waitForResponse` 到达时 React 还没提交渲染。
   */
  async function submitLogin(username, password) {
    await page.locator('#login-username').fill(username);
    await page.locator('#login-password').fill(password);
    await page.evaluate(() => {
      document.querySelectorAll('[role="alert"]').forEach((el) => el.setAttribute('data-stale', '1'));
    });
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) => res.request().method() === 'POST' && res.url().endsWith('/api/auth/login'),
        { timeout: 60000 },
      ),
      page.locator('button[type="submit"]').first().click(),
    ]);
    const alert = page.locator('[role="alert"]:not([data-stale])').first();
    await alert.waitFor({ timeout: 30000 });
    return { status: response.status(), text: (await alert.innerText()).trim() };
  }

  for (let i = 1; i <= ATTEMPTS; i += 1) {
    const attempt = await submitLogin('zz-thr-ui', WRONG_PASSWORD);
    check(`表单第 ${i} 次错误提示为普通错误文案`, attempt.status === 401 && attempt.text === MSG_WRONG,
      `status=${attempt.status} text=${attempt.text}`);
  }
  const lockedAlert = await submitLogin('zz-thr-ui', WRONG_PASSWORD);
  check('表单第 4 次显示账户锁定文案', lockedAlert.status === 429 && lockedAlert.text === MSG_ACCOUNT_LOCKED,
    `status=${lockedAlert.status} text=${lockedAlert.text}`);
  const rightPasswordAlert = await submitLogin('zz-thr-ui', PASSWORD);
  check('表单在锁定期内即使密码正确也显示锁定文案',
    rightPasswordAlert.status === 429 && rightPasswordAlert.text === MSG_ACCOUNT_LOCKED,
    `status=${rightPasswordAlert.status} text=${rightPasswordAlert.text}`);

  // 多语言：服务端文案是稳定字符串，客户端按精确文本查 apiErrorTranslations。
  await page.evaluate(() => localStorage.setItem('site_locale', 'en'));
  await gotoResilient(page, `${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await page.locator('#login-username').waitFor({ timeout: 30000 });
  await awaitLoginFormHydrated(page);
  // 翻译走 LanguageContext，它读的是 localStorage；水合完成不等于 locale 已切换，
  // 这里再等一手，否则会把"还没换语言"读成"文案没翻译"。
  await page.waitForFunction(() => document.documentElement.lang === 'en', undefined, { timeout: 30000 });
  const enAlert = await submitLogin('zz-thr-ui', PASSWORD);
  check('英文语言下锁定文案被翻译（不是裸中文）', enAlert.text === MSG_ACCOUNT_LOCKED_EN, enAlert.text);
  check('英文语言下页面 lang 已切换', (await page.evaluate(() => document.documentElement.lang)) === 'en');

  /* ============ 8. 浏览器层：后台开关与库值一致 ============ */
  const adminCtx = await adminContext(activeBrowser);
  const adminPage = await adminCtx.newPage();
  adminCtx.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`[admin] ${message.text()}`);
  });
  adminCtx.on('response', (response) => {
    trackAuthFailure(response);
    if (response.status() >= 500) serverErrors.push(`[admin] ${response.status()} ${response.url()}`);
  });
  await gotoAdminSecurity(adminPage);
  const loginCard = settingsCard(adminPage, '密码尝试限制');
  await loginCard.locator('button[role="switch"]').waitFor({ timeout: 60000 });
  const loginSwitch = loginCard.locator('button[role="switch"]');
  check('后台「密码尝试限制」开关渲染为开', (await loginSwitch.getAttribute('aria-checked')) === 'true');
  check('后台尝试次数与库值一致', (await loginCard.getByLabel('尝试次数').inputValue()) === String(ATTEMPTS),
    await loginCard.getByLabel('尝试次数').inputValue());
  check('后台锁定时长与库值一致', (await loginCard.getByLabel('锁定时长 (分钟)').inputValue()) === String(LOCKOUT_MINUTES),
    await loginCard.getByLabel('锁定时长 (分钟)').inputValue());

  // 关掉 → 自动保存落库 false；再开 → true。UI 与库必须双向一致。
  await loginSwitch.click();
  check(
    '关掉开关后库值变 false',
    await until('登录限制关闭落库', async () =>
      q1("select value from SystemSetting where key = 'enable_login_attempt_limit'")?.value === 'false'),
  );
  check('关掉后输入区收起', (await loginCard.getByLabel('尝试次数').count()) === 0);
  // 关掉之后限制真的不再生效（与阶段 1 同源，但这次是从后台 UI 关的）。
  const afterOff = await tryLogin('zz-thr-off', WRONG_PASSWORD, { ip: IP_OFF });
  check('从后台关掉后错误密码回到 401', afterOff.status === 401, `status=${afterOff.status}`);
  await loginSwitch.click();
  check(
    '重新打开后库值变 true',
    await until('登录限制开启落库', async () =>
      q1("select value from SystemSetting where key = 'enable_login_attempt_limit'")?.value === 'true'),
  );
  check('重新打开后输入区展开', (await loginCard.getByLabel('尝试次数').count()) === 1);

  const registerCard = settingsCard(adminPage, 'IP注册限制');
  await registerCard.locator('button[role="switch"]').waitFor({ timeout: 30000 });
  const registerSwitch = registerCard.locator('button[role="switch"]');
  check('后台「IP注册限制」开关渲染为关（库中无该行）', (await registerSwitch.getAttribute('aria-checked')) === 'false');
  await registerSwitch.click();
  check(
    '打开注册限制后库值变 true',
    await until('注册限制开启落库', async () =>
      q1("select value from SystemSetting where key = 'enable_ip_register_limit'")?.value === 'true'),
  );
  check('注册限制默认次数占位为 3', (await registerCard.getByLabel('注册次数').inputValue()) === '3',
    await registerCard.getByLabel('注册次数').inputValue());
  check('注册限制默认时长占位为 60', (await registerCard.getByLabel('限制时长 (分钟)').inputValue()) === '60',
    await registerCard.getByLabel('限制时长 (分钟)').inputValue());
  // 刷新后仍与库一致（不是只在内存里）。
  await gotoAdminSecurity(adminPage);
  await settingsCard(adminPage, 'IP注册限制').locator('button[role="switch"]').waitFor({ timeout: 60000 });
  check(
    '刷新后注册限制开关仍为开',
    (await settingsCard(adminPage, 'IP注册限制').locator('button[role="switch"]').getAttribute('aria-checked')) === 'true',
  );
  check(
    '刷新后登录限制开关仍为开',
    (await settingsCard(adminPage, '密码尝试限制').locator('button[role="switch"]').getAttribute('aria-checked')) === 'true',
  );

  // adminCtx 的 console 记录带 `[admin] ` 前缀，正则要能同时吃到两种写法。
  const AUTH_NOISE = /^(?:\[admin\] )?Failed to load resource: the server responded with a status of (401|429)\b/i;
  const noisyConsole = consoleErrors.filter(
    (line) => !/favicon|Download the React DevTools/i.test(line) && !AUTH_NOISE.test(line),
  );
  check('过程没有控制台报错', noisyConsole.length === 0, noisyConsole.slice(0, 3).join(' | '));
  const authNoise = consoleErrors.filter((line) => AUTH_NOISE.test(line)).length;
  check(
    '401/429 控制台噪声全部来自本段自己的失败请求',
    authNoise > 0 && authNoise <= expectedAuthFailures,
    `noise=${authNoise} tracked=${expectedAuthFailures}`,
  );
  check('过程没有 5xx', serverErrors.length === 0, serverErrors.slice(0, 3).join(' | '));

  await activeBrowser.close();
  activeBrowser = null;

  /* ============ 9. 收尾 ============ */
  restoreSettings();
  cleanup();
  const leftovers = Number(q1("select count(*) as n from User where username like 'zz-thr-%'").n);
  check('种子账号已清理', leftovers === 0, `leftovers=${leftovers}`);
  const counterLeft = Number(q1("select count(*) as n from AuthThrottle where id like '%zz-thr-%' or id like 'register-ip:203.0.113.%'").n);
  check('计数器行已清理', counterLeft === 0, `leftovers=${counterLeft}`);
  const settingsLeft = qall(
    `select key, value from SystemSetting where key in (${TOUCHED_KEYS.map(() => '?').join(', ')})`,
    ...TOUCHED_KEYS,
  );
  const expectedLeft = TOUCHED_KEYS.filter((key) => savedSettings.get(key) !== null);
  check(
    '设置行已还原成跑之前的状态',
    settingsLeft.length === expectedLeft.length &&
      settingsLeft.every((row) => String(row.value) === String(savedSettings.get(row.key))),
    JSON.stringify(settingsLeft),
  );
  const uhdConfigAfter = fs.existsSync(uhdConfigPath) ? fs.readFileSync(uhdConfigPath, 'utf8') : null;
  check('后台自动保存没有改动上游配置文件', uhdConfigAfter === uhdConfigBefore);

  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  return failures === 0 ? 0 : 1;
}

/**
 * `process.exit()` 不会跑 `.finally()`，所以浏览器句柄与还原都必须在 exit 之前完成；
 * 信号路径同样走这里，避免中断时留下 headless Chrome 或脏设置。
 */
async function finish(code) {
  try {
    if (activeBrowser) await activeBrowser.close();
  } catch {
    /* already gone */
  }
  activeBrowser = null;
  try {
    restoreSettings();
    cleanup();
  } catch (error) {
    console.error('cleanup failed:', error);
  }
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    console.log(`\n收到 ${signal}，收尾中…`);
    finish(130);
  });
}

main()
  .then((code) => finish(code))
  .catch((error) => {
    console.error('脚本异常退出：', error);
    finish(1);
  });
