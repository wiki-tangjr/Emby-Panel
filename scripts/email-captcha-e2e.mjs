/**
 * 后台「注册安全 → 邮箱验证码」(`enable_email_captcha`) 死开关接线 E2E。
 *
 * 这个键此前是纯装饰：写进 `SystemSetting` 之后没有任何代码读它。界面承诺
 * 「开启后用户购买完订阅后需要绑定邮箱时通过验证码验证」，而 `PUT
 * /api/auth/profile` 能**不经任何验证码**直接改写 `User.email` —— 拿到 cookie
 * 的请求就能把恢复邮箱换成攻击者的地址，再走「恢复账户」重置密码。本脚本守住
 * 接线之后的真实行为：
 *
 * - 开关关闭 = 完全关闭（键不存在时界面渲染为关，行为也必须是关，不发明默认值）；
 *   显式 `false` 同样放行，两条口径都断言（"关就是关"的反例）；
 * - 开关打开：无码拒、格式错拒、错码拒且**不写库**、对码放行且码一次性消费
 *   （重放同一张码改另一个地址必被拒）；
 * - 地址未变化时不要码（只改用户名/密码的资料表单会回显当前邮箱，索码会打死正常路径）；
 * - 清空邮箱不要码（承诺管的是"绑定"，不是"解绑"；唯一性检查已排除改成别人的地址）；
 * - 防爆破：同一 (用户, 目标地址) 连错 5 次后锁 5 分钟，锁期内**连正确的码也拒**
 *   （锁先于校验，攻击者拿不到任何信号）；计数按地址隔离，换个目标地址不受牵连；
 * - 大小写归一化：混合大小写地址也能用发给小写地址的那张码通过（否则永远匹配不上）；
 * - 检查顺序：唯一性先于验证码 —— 探测"邮箱已被占用"不该白烧一张码；
 * - 向导路径不受这个开关影响：`/user/security` 的绑定/换绑走 SecurityFlow，
 *   本来就三步验证，源码里不许出现 `enable_email_captcha`（否则关掉开关就等于
 *   把向导也变成可选）；
 * - 浏览器层：后台开关与库值双向一致（点开→库 true，点关→库 false），
 *   `config/uhd.json` 未被自动保存改动，后台控制台无错误。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' node scripts/email-captcha-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { inspectMailTestSink } from './lib/mail-test-sink.mjs';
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
import { COLOR_PROBE_INIT, composite, contrastRatio } from './lib/color.mjs';

const ROOT = process.env.PANEL_PROJECT_ROOT || process.cwd();
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  process.env.PLAYWRIGHT_EXECUTABLE_PATH
  || '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

/** 与 lib/email-bind-captcha.ts 逐字一致（i18n 靠精确文本匹配，改一个字这里就该红）。 */
const MSG_REQUIRED = '请先通过邮箱验证码验证';
const MSG_FORMAT = '请输入 6 位验证码';
const MSG_INVALID = '验证码无效或已过期';
const MSG_LOCKED = '验证码错误次数过多，请稍后再试';
const MSG_TAKEN = '该邮箱已被其他账号使用';

const PASSWORD = 'Ec2026!pass';
const PREFIX = 'zz-ec-';
const KEY = 'enable_email_captcha';
/** 与 lib/email-bind-captcha.ts 的 counterId 同构。 */
const counterId = (userId, email) => `email-bind:${userId}:${email}`;

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let activeBrowser = null;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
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
const run = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args));
const qall = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).all(...args));

/* ---------------- 设置快照 / 还原 ---------------- */
/**
 * 本脚本独占这两个键：被测开关，以及必须处于关闭态的环境前置
 * （`email_verification_required` 影响的是注册路由，本脚本不注册，但设置页自动
 * 保存会把整份可见设置写回，快照必须覆盖它才不会被结尾还原漏掉）。
 */
const TOUCHED_KEYS = [KEY, 'email_verification_required'];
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
const settingValue = (key) => q1('select value from SystemSetting where key = ?', key)?.value ?? null;

function applySnapshot() {
  for (const [key, value] of savedSettings) {
    if (value === null) deleteSetting(key);
    else setSetting(key, value);
  }
}
const captchaOn = () => setSetting(KEY, 'true');
const captchaOff = () => deleteSetting(KEY);

/* ---------------- 落盘自愈 ----------------
 * 跑测被打断（SIGKILL / 会话回收）时兜底 guard 来不及执行，库里会留下被改成
 * `true` 的开关与种子账号。危险的不是脏数据本身，而是下一轮会把它当成"跑之前的
 * 原值"备份进 savedSettings、结束时再原样写回 —— 残值就此永久留在 dev 库里。
 * 所以跑测开始即落盘（含持有者 PID），正常还原后删除；下一轮发现快照还在且持有者
 * 已不在，就按快照精确还原。
 */
const SNAPSHOT_PATH = '/tmp/email-captcha-e2e-snapshot.json';
function healStaleSnapshot() {
  if (!fs.existsSync(SNAPSHOT_PATH)) return;
  let snap = null;
  try { snap = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8')); } catch { snap = null; }
  if (!snap) { fs.rmSync(SNAPSHOT_PATH, { force: true }); return; }
  let ownerAlive = false;
  try { process.kill(Number(snap.pid), 0); ownerAlive = true; } catch (e) { ownerAlive = e?.code === 'EPERM'; }
  if (ownerAlive) {
    console.log(`发现另一轮在跑的快照（pid=${snap.pid}），本轮不接管、不覆盖`);
    return;
  }
  console.log(`发现被打断的脏状态（pid=${snap.pid} 已不在），按快照自愈`);
  for (const [key, value] of Object.entries(snap.settings || {})) {
    if (value === null) deleteSetting(key); else setSetting(key, value);
  }
  for (const name of snap.users || []) deleteUser(name);
  for (const id of snap.counters || []) run('delete from AuthThrottle where id = ?', id);
  fs.rmSync(SNAPSHOT_PATH, { force: true });
}
function writeSnapshot(userNames, counterIds) {
  fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify({
    pid: process.pid,
    at: new Date().toISOString(),
    settings: Object.fromEntries(savedSettings),
    users: userNames,
    counters: counterIds,
  }, null, 2), 'utf8');
}

/* ---------------- 种子 / 清理 ---------------- */
/** `Order` 是 SQLite 保留字，裸写会语法错，所以下面所有表名都加反引号。 */
const USER_CHILD_TABLES = ['Session', 'SecurityFlow', 'SecurityChallenge', 'SecurityEvent', 'NotifyLog', 'Order'];

function deleteUser(name) {
  const row = q1('select id from User where username = ?', name);
  if (!row) return;
  const id = Number(row.id);
  for (const table of USER_CHILD_TABLES) {
    run(`delete from \`${table}\` where userId = ?`, id);
  }
  run(`delete from AuthThrottle where id like 'email-bind:${id}:%'`);
  run('delete from User where id = ?', id);
}
const emailOf = (name) => `${name.replace(/-/g, '')}@t.local`;
const SEEDED = ['zz-ec-a', 'zz-ec-b', 'zz-ec-c', 'zz-ec-d'];
function cleanup() {
  for (const name of SEEDED) deleteUser(name);
  for (const row of qall(`select username from User where username like '${PREFIX}%'`)) deleteUser(row.username);
  run(`delete from VerificationCode where email like 'zzec%'`);
  run(`delete from AuthThrottle where id like 'email-bind:%'`);
  // dev 下 SMTP 未配置，lib/mail.ts 把信落盘到 .mail-spool（已 gitignore）；
  // 清掉本轮产生的那些，别把别的脚本的留存件一起删了。
  const spool = `${ROOT}/.mail-spool`;
  if (fs.existsSync(spool)) {
    for (const file of fs.readdirSync(spool)) {
      if (file.includes('zz-ec-') || file.includes('zzec')) fs.rmSync(`${spool}/${file}`, { force: true });
    }
  }
}

/** 直插账号，不走注册路由：本脚本被测的是"已登录用户改邮箱"，不是注册。 */
function seedUser(name, email) {
  deleteUser(name);
  const now = Date.now();
  run(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
    name,
    email ?? null,
    bcrypt.hashSync(PASSWORD, 8),
    PASSWORD,
    now,
    now,
  );
  return Number(q1('select id from User where username = ?', name).id);
}

/* ---------------- HTTP ---------------- */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** dev 内存看门狗重启窗口与重编译窗口都要能重试；HTTP 4xx 照实报。 */
async function callJson(method, path, { body, token, attempts = 5 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(token ? { cookie: `token=${token}` } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      let data;
      try { data = text ? JSON.parse(text) : null; } catch { data = text.slice(0, 300); }
      if (res.status >= 500 && attempt < attempts) { await sleep(400 * attempt); continue; }
      return { status: res.status, data };
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      console.log(`retry(${attempt}) ${method} ${path}: ${error.message}`);
      await sleep(600 * attempt);
    }
  }
  throw lastError;
}

/** 登录只下发 cookie，不回 token 字段；从 set-cookie 里捞。 */
async function loginToken(name, password = PASSWORD) {
  // Next dev may rebuild this route on its first POST. During that narrow
  // window the request can receive a transient 500 (or a 200 without the
  // Set-Cookie header) even though the same credentials succeed immediately
  // afterwards. Retry only those transport/renderer symptoms; a real 4xx is
  // an authentication failure and must fail the test without masking it.
  let last = { status: 0, body: '' };
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    let res;
    try {
      res = await fetch(`${BASE}/api/auth/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: name, password }),
      });
    } catch (error) {
      if (attempt === 8) {
        throw new Error(`登录请求失败：${name} ${error.message}`, { cause: error });
      }
      console.log(`retry(${attempt}) 登录 ${name}: ${error.message}`);
      await sleep(350 * attempt);
      continue;
    }

    const body = await res.text();
    last = { status: res.status, body: body.slice(0, 300) };
    for (const entry of res.headers.getSetCookie?.() || []) {
      const [pair] = entry.split(';');
      if (pair.trim().startsWith('token=')) return pair.split('=').slice(1).join('=');
    }
    if (res.status < 500) {
      // 4xx responses are deterministic authentication/validation failures.
      // A 2xx without Set-Cookie is the only HTTP success treated as transient.
      if (res.status !== 200) {
        throw new Error(
          `登录没有下发 token cookie：${name} status=${res.status} body=${last.body}`,
        );
      }
    }
    if (attempt < 8) {
      console.log(`retry(${attempt}) 登录 ${name}: status=${res.status} 未下发 token cookie`);
      await sleep(350 * attempt);
    }
  }
  throw new Error(`登录没有下发 token cookie：${name} status=${last.status} body=${last.body}`);
}

const putProfile = (token, body) => callJson('PUT', '/api/auth/profile', { body, token });
const sendCode = (token, email) => callJson('POST', '/api/auth/send-code', { body: { email }, token });
const latestCode = (email) =>
  q1('select code from VerificationCode where email = ? order by createdAt desc limit 1', email)?.code ?? null;
const emailOf_user = (name) => q1('select email from User where username = ?', name)?.email ?? null;
const counterOf = (id) => q1('select attempts, lockedUntil from AuthThrottle where id = ?', id) ?? null;

async function until(label, test, { timeoutMs = 25000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`until 超时：${label}`);
    await sleep(intervalMs);
  }
}

/* ---------------- 后台 UI ---------------- */
async function adminContext(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  // `window.__px.rgba`：后台卡片的颜色不少是 `oklch(... / a)` 与渐变，
  // 直接解析计算值字符串会把 oklch 的 L/C/h 当成 R/G/B 读（见 lib/color.mjs 头注）。
  await ctx.addInitScript(COLOR_PROBE_INIT);
  const res = await ctx.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  if (res.status() !== 200) throw new Error(`管理员登录失败：${res.status()}`);
  const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  // 不能盲取 setCookie[0]：登录响应里若还有别的 cookie（顺序不保证），拿错一个
  // 就等于带着无效会话进后台，后面的开关卡片"永远等不到"，表现成定位器超时而不是
  // 一条明确的登录失败。这里按名字挑 `token=`。
  const tokenCookie = setCookie.find((h) => h.value.startsWith('token='));
  const token = tokenCookie?.value.split(';')[0].replace(/^token=/, '');
  if (!token) throw new Error(`管理员登录没有下发 token cookie（set-cookie 共 ${setCookie.length} 个）`);
  await ctx.addCookies([{
    name: 'token', value: token, domain: new URL(BASE).hostname,
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  return ctx;
}

/**
 * 预编译本脚本要用的路由。`/admin/*` 在 proxy.ts 里对无 token 的请求直接 307，
 * 页面路由压根不会被编译；带上管理员 cookie 才能真的编译到 /admin/settings。
 * 全程只用 GET —— POST send-code 会真写验证码行，拿它预热等于自己制造垃圾数据。
 * `site-config` / `uhd-config` 的 POST 刻意用**裸 fetch（无 cookie）**：设置页点
 * 开关会触发自动保存，冷编译窗口会把在飞的请求体冲掉 → 500 → 前端 console.error
 * → 打红「后台控制台没有错误」；带 cookie 的有效 POST 会真修改上游配置，
 * 预热必须在未鉴权状态下完成。
 */
async function warmRoutes(adminCtx) {
  for (const path of ['/admin/settings?tab=security', '/api/admin/site-config', '/api/admin/uhd-config']) {
    await adminCtx.request.get(BASE + path, { timeout: 180000 }).catch(() => undefined);
  }
  for (const p of ['/api/admin/site-config', '/api/admin/uhd-config']) {
    await fetch(BASE + p, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }).catch(() => undefined);
  }
}

async function gotoAdminSecurity(page, cardTitle) {
  for (let attempt = 1; ; attempt += 1) {
    const configLoaded = page
      .waitForResponse(
        (res) => res.request().method() === 'GET' && res.url().includes('/api/admin/site-config'),
        { timeout: 90000 },
      )
      .catch(() => undefined);
    await gotoResilient(
      page, `${BASE}/admin/settings?tab=security`,
      { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE },
    );
    await configLoaded;
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
    try {
      await settingsCard(page, cardTitle).locator('button[role="switch"]').waitFor({ timeout: 60000 });
      return;
    } catch (error) {
      const url = page.url();
      const bounced = url.includes('/admin/login');
      if (attempt >= 2) {
        throw new Error(
          `后台设置页等不到「${cardTitle}」的开关（attempt=${attempt}, url=${url}, ` +
          `${bounced ? '会话被弹回登录页：token cookie 无效或已过期' : '页面未渲染出设置卡片'}）`,
          { cause: error },
        );
      }
      console.log(`retry(${attempt}) 后台设置页没渲染出「${cardTitle}」（url=${url}），重新导航一次`);
    }
  }
}

/**
 * 卡片没有稳定标识，只能靠标题文本定位。不能用外层容器：「注册安全」这一个
 * section 里塞了 4 张卡片、4 个 `role="switch"`，命中外层就等于命中一片开关。
 * 这里从标题文本向上找**最近的含开关的祖先**，得到的正是那一张卡片行。
 */
function settingsCard(page, title) {
  return page.locator(
    `xpath=//div[normalize-space()="${title}"]/ancestor::*[.//button[@role="switch"]][1]`,
  );
}

/** WCAG AA 正文线。卡片标题实测 13.96:1（暗）/16.4:1（浅），说明文字 7.59/5.64。 */
const MIN_TITLE_RATIO = 4.5;
const MIN_HELP_RATIO = 4.5;

/**
 * 页面内探针：从卡片向上找**第一个真正画了东西的祖先**，返回它的首个颜色停靠点
 * 以及标题/说明文字的计算前景色。全部经 `window.__px.rgba` 归一化，
 * 所以 `oklch(... / 0.88)`、`rgba()`、`#hex` 都落在同一个 sRGB 刻度上。
 *
 * 为什么不能只读卡片自己的 `backgroundColor`：`.admin-shell .bg-white` 在暗色下
 * 是用 `linear-gradient` 重绘的（globals.css:1964），`background-color` 保持透明，
 * 读出来是 `rgba(0, 0, 0, 0)` —— 看着像"卡片没背景"，其实是渐变在画。
 */
const THEME_PROBE = (el) => {
  const firstColor = (css) => {
    const m = /rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}|oklch\([^)]*\)|oklab\([^)]*\)|hsla?\([^)]*\)/.exec(css || '');
    return m ? window.__px.rgba(m[0]) : null;
  };
  let painted = null;
  let node = el;
  while (node && node !== document.documentElement) {
    const s = getComputedStyle(node);
    if (s.backgroundImage && s.backgroundImage !== 'none') {
      const c = firstColor(s.backgroundImage);
      if (c) { painted = { css: s.backgroundImage, color: c }; break; }
    }
    if (s.backgroundColor && s.backgroundColor !== 'rgba(0, 0, 0, 0)') {
      painted = { css: s.backgroundColor, color: window.__px.rgba(s.backgroundColor) };
      break;
    }
    node = node.parentElement;
  }
  const title = el.querySelector('div.text-base');
  const help = el.querySelector('div.text-sm');
  const short = (css) => (css && css.length > 60 ? css.slice(0, 60) + '…' : css);
  return {
    htmlClass: document.documentElement.className,
    paintedCss: painted ? short(painted.css) : 'none',
    bg: painted ? painted.color : [0, 0, 0, 0],
    pageBg: window.__px.rgba(getComputedStyle(document.body).backgroundColor) || [0, 0, 0, 1],
    titleCss: title ? getComputedStyle(title).color : null,
    helpCss: help ? getComputedStyle(help).color : null,
    title: title ? window.__px.rgba(getComputedStyle(title).color) : [0, 0, 0, 0],
    help: help ? window.__px.rgba(getComputedStyle(help).color) : [0, 0, 0, 0],
  };
};

async function main() {
  const releaseUpstreamBlock = acquireUpstreamBlock('email-captcha-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const sink = inspectMailTestSink((key) => q1('select value from SystemSetting where key = ?', key)?.value);
  check('本地邮件观测点安全', sink.safe, sink.detail);
  if (!sink.safe) throw new Error('拒绝向未验证的邮件服务器发送测试邮件');
  const logStart = logMark();

  // 自动保存无关站点设置不能创建或改写运行时上游配置，跑完做字节级比对。
  const uhdConfigPath = `${process.env.PANEL_CONFIG_DIR || `${ROOT}/config`}/uhd.json`;
  const uhdConfigBefore = fs.existsSync(uhdConfigPath) ? fs.readFileSync(uhdConfigPath, 'utf8') : null;

  healStaleSnapshot();
  cleanup();
  writeSnapshot(SEEDED, []);
  await waitForDevServer(BASE);
  console.log('cleanup done, dev server up');

  const idA = seedUser('zz-ec-a', 'zzeca@t.local');
  const idB = seedUser('zz-ec-b', 'zzebc@t.local');
  const idC = seedUser('zz-ec-c', null);
  const idD = seedUser('zz-ec-d', 'zzecd@t.local');
  writeSnapshot(SEEDED, [counterId(idA, 'zzecb@t.local')]);
  const tokenA = await loginToken('zz-ec-a');
  const tokenB = await loginToken('zz-ec-b');
  const tokenC = await loginToken('zz-ec-c');
  const tokenD = await loginToken('zz-ec-d');
  console.log('4 个种子账号已登录');

  /* ============ 0. 静态契约：接线点与口径 ============ */
  const profileSrc = fs.readFileSync(`${ROOT}/app/api/auth/profile/route.ts`, 'utf8');
  const flowSrc = fs.readFileSync(`${ROOT}/lib/security-flow.ts`, 'utf8');
  const captchaSrc = fs.readFileSync(`${ROOT}/lib/email-bind-captcha.ts`, 'utf8');
  check('profile 路由确实调用了验证码消费', profileSrc.includes('consumeEmailBindCode('));
  check('验证码消费发生在写库之前',
    profileSrc.indexOf('consumeEmailBindCode(') < profileSrc.indexOf('prisma.user.update('));
  // 向导路径（SecurityFlow）本来就三步验证，它不许读这个键：否则运营者关掉开关
  // 就等于把「绑定邮箱」向导也变成可选，那是把安全降级藏在一个注册类开关后面。
  check('SecurityFlow 不依赖 enable_email_captcha（向导恒为三步验证）',
    !flowSrc.includes('enable_email_captcha'));
  check('开关口径是 === true（关就是关，不发明默认值）',
    captchaSrc.includes(`row?.value === 'true'`));
  check('锁定文案是稳定字符串（i18n 靠精确文本匹配，不许插值）',
    !MSG_LOCKED.includes('${') && captchaSrc.includes(`export const MSG_CODE_LOCKED = '${MSG_LOCKED}'`));

  /* 服务端文案靠**精确文本**查 `apiErrorTranslations`（app/pub/form-copy.ts）；
   * 漏一个 locale 不会报错，而是静默把裸中文渲染给英/韩/日用户 —— 用户报过
   * 「切语言有些文案没跟着变」，同一类问题的 i18n 版本。这里静态点名三条新文案
   * 在四个非中文 locale 里都有译文，新增文案忘了补译就会红。 */
  const formCopySrc = fs.readFileSync(`${ROOT}/app/pub/form-copy.ts`, 'utf8');
  for (const msg of [MSG_REQUIRED, MSG_FORMAT, MSG_INVALID, MSG_LOCKED]) {
    const occurrences = formCopySrc.split(`'${msg}':`).length - 1;
    check(`「${msg}」在四个非中文 locale 都有译文`, occurrences >= 4, `出现 ${occurrences} 次`);
  }

  /* ============ 1. 关闭 = 完全关闭 ============ */
  captchaOff();
  check('前置：开关键不在库里', settingValue(KEY) === null);

  const offRes = await putProfile(tokenA, { email: 'zzeca-off@t.local' });
  check('关闭时无码改邮箱放行', offRes.status === 200 && emailOf_user('zz-ec-a') === 'zzeca-off@t.local',
    `status=${offRes.status} ${JSON.stringify(offRes.data)}`);
  check('关闭时不需要任何验证码行', latestCode('zzeca-off@t.local') === null);

  setSetting(KEY, 'false');
  const offFalse = await putProfile(tokenA, { email: 'zzeca@t.local' });
  check('显式 false 同样放行（两条口径一致）',
    offFalse.status === 200 && emailOf_user('zz-ec-a') === 'zzeca@t.local',
    `status=${offFalse.status} ${JSON.stringify(offFalse.data)}`);

  /* ============ 2. 打开：拒与放 ============ */
  captchaOn();
  check('开关落库为 true', settingValue(KEY) === 'true');

  const noCode = await putProfile(tokenA, { email: 'zzecb@t.local' });
  check('打开时无码被拒', noCode.status === 400 && noCode.data?.error === MSG_REQUIRED,
    `status=${noCode.status} error=${noCode.data?.error}`);
  check('被拒时不写库', emailOf_user('zz-ec-a') === 'zzeca@t.local', String(emailOf_user('zz-ec-a')));

  const shortCode = await putProfile(tokenA, { email: 'zzecb@t.local', code: '12345' });
  check('5 位码按格式拒（不查库）', shortCode.status === 400 && shortCode.data?.error === MSG_FORMAT,
    `status=${shortCode.status} error=${shortCode.data?.error}`);
  const letters = await putProfile(tokenA, { email: 'zzecb@t.local', code: 'abcdef' });
  check('非数字码按格式拒', letters.status === 400 && letters.data?.error === MSG_FORMAT);
  const spaced = await putProfile(tokenA, { email: 'zzecb@t.local', code: '000 000' });
  check('带空格的码先去空白再判格式', spaced.status === 400 && spaced.data?.error !== MSG_FORMAT,
    `error=${spaced.data?.error}`);
  // 格式错在比对之前就返回，不该烧掉爆破预算；只有真去比对过的才计数。
  // 上面三条格式错都不计数，这一条（'000 000' 去空白后是合法的 6 位）计第 1 次。
  check('格式错不计入爆破计数，比对过的才计', counterOf(counterId(idA, 'zzecb@t.local'))?.attempts === 1,
    JSON.stringify(counterOf(counterId(idA, 'zzecb@t.local'))));

  const wrong = await putProfile(tokenA, { email: 'zzecb@t.local', code: '000000' });
  check('错码被拒', wrong.status === 400 && wrong.data?.error === MSG_INVALID,
    `status=${wrong.status} error=${wrong.data?.error}`);
  check('错码不写库', emailOf_user('zz-ec-a') === 'zzeca@t.local');
  check('错码累计计入爆破计数', counterOf(counterId(idA, 'zzecb@t.local'))?.attempts === 2,
    JSON.stringify(counterOf(counterId(idA, 'zzecb@t.local'))));

  // 唯一性先于验证码：探测"邮箱已被占用"不该白烧一张码。
  const taken = await putProfile(tokenA, { email: 'zzebc@t.local', code: '000000' });
  check('占用邮箱返回唯一性文案而非验证码文案',
    taken.status === 400 && taken.data?.error === MSG_TAKEN,
    `error=${taken.data?.error}`);

  const sent = await sendCode(tokenA, 'zzecb@t.local');
  check('登录态发码成功', sent.status === 200, `status=${sent.status} ${JSON.stringify(sent.data)}`);
  const code1 = latestCode('zzecb@t.local');
  check('验证码已落库', Boolean(code1) && /^\d{6}$/.test(String(code1)), String(code1));

  const ok = await putProfile(tokenA, { email: 'zzecb@t.local', code: code1 });
  check('带对码放行并写库', ok.status === 200 && emailOf_user('zz-ec-a') === 'zzecb@t.local',
    `status=${ok.status} ${JSON.stringify(ok.data)} email=${emailOf_user('zz-ec-a')}`);
  check('成功后验证码被一次性消费', latestCode('zzecb@t.local') === null);
  check('成功后爆破计数被清掉', counterOf(counterId(idA, 'zzecb@t.local')) === null);

  const replay = await putProfile(tokenA, { email: 'zzecb2@t.local', code: code1 });
  check('重放同一张码被拒', replay.status === 400 && replay.data?.error === MSG_INVALID,
    `error=${replay.data?.error}`);
  check('重放不写库', emailOf_user('zz-ec-a') === 'zzecb@t.local');

  /* ============ 3. 不需要码的两条正常路径 ============ */
  const sameAddress = await putProfile(tokenA, { email: 'zzecb@t.local' });
  check('地址未变化时不要码（资料表单回显当前邮箱）',
    sameAddress.status === 200, `status=${sameAddress.status} ${JSON.stringify(sameAddress.data)}`);
  const usernameOnly = await putProfile(tokenA, { username: 'zz-ec-a', email: 'zzecb@t.local' });
  check('只改用户名+回显邮箱不被挡', usernameOnly.status === 200,
    `status=${usernameOnly.status} ${JSON.stringify(usernameOnly.data)}`);
  const cleared = await putProfile(tokenC, { email: '' });
  check('清空邮箱不要码（承诺管的是绑定不是解绑）', cleared.status === 200,
    `status=${cleared.status} ${JSON.stringify(cleared.data)}`);

  /* ============ 4. 大小写归一化 ============ */
  const mixedSent = await sendCode(tokenC, 'zzecc-mixed@t.local');
  check('混合大小写地址发码成功', mixedSent.status === 200, `status=${mixedSent.status}`);
  // 发码路由先小写再存，profile 也必须小写后再比，否则这张码永远匹配不上。
  check('发码按小写落库', latestCode('zzecc-mixed@t.local') !== null);
  const mixedCode = latestCode('zzecc-mixed@t.local');
  const mixed = await putProfile(tokenC, { email: '  ZZECC-Mixed@t.local  ', code: mixedCode });
  check('混合大小写+首尾空格也能用同一张码通过',
    mixed.status === 200 && emailOf_user('zz-ec-c') === 'zzecc-mixed@t.local',
    `status=${mixed.status} email=${emailOf_user('zz-ec-c')} ${JSON.stringify(mixed.data)}`);
  check('写库的是归一化后的小写地址', emailOf_user('zz-ec-c') === 'zzecc-mixed@t.local');

  /* ============ 5. 防爆破 ============ */
  // 换个目标地址：计数按 (用户, 地址) 隔离，第 4 节用过的 zzecb 不受牵连。
  await sendCode(tokenB, 'zzeclock@t.local');
  const goodCode = latestCode('zzeclock@t.local');
  check('锁定用例的对码已就位', Boolean(goodCode));
  for (let i = 1; i <= 5; i += 1) {
    await putProfile(tokenB, { email: 'zzeclock@t.local', code: '000000' });
  }
  check('连错 5 次后计数到顶', counterOf(counterId(idB, 'zzeclock@t.local'))?.attempts === 5,
    JSON.stringify(counterOf(counterId(idB, 'zzeclock@t.local'))));
  check('计数到顶时写入 lockedUntil',
    counterOf(counterId(idB, 'zzeclock@t.local'))?.lockedUntil != null);

  const locked = await putProfile(tokenB, { email: 'zzeclock@t.local', code: '000000' });
  check('第 6 次起被锁（429）', locked.status === 429 && locked.data?.error === MSG_LOCKED,
    `status=${locked.status} error=${locked.data?.error}`);
  check('锁定响应带剩余分钟数（文案本身不插值）',
    Number(locked.data?.retry_after_minutes) >= 1 && Number(locked.data?.retry_after_minutes) <= 5,
    String(locked.data?.retry_after_minutes));
  // 锁先于校验：攻击者拿不到"码对不对"的任何信号。
  const lockedGood = await putProfile(tokenB, { email: 'zzeclock@t.local', code: goodCode });
  check('锁期内连正确的码也拒', lockedGood.status === 429 && lockedGood.data?.error === MSG_LOCKED,
    `status=${lockedGood.status} error=${lockedGood.data?.error}`);
  check('锁期内不写库', emailOf_user('zz-ec-b') === 'zzebc@t.local', String(emailOf_user('zz-ec-b')));
  check('锁期内不再消耗验证码行', latestCode('zzeclock@t.local') === goodCode);

  // 计数按地址隔离：同一用户换一个目标地址不受上一把锁牵连。
  await sendCode(tokenB, 'zzecfree@t.local');
  const freeCode = latestCode('zzecfree@t.local');
  const isolated = await putProfile(tokenB, { email: 'zzecfree@t.local', code: freeCode });
  check('换个目标地址不被上一把锁牵连', isolated.status === 200 && emailOf_user('zz-ec-b') === 'zzecfree@t.local',
    `status=${isolated.status} ${JSON.stringify(isolated.data)}`);

  // 窗口滑走后自动解锁（模拟 5 分钟过去，不真等）。
  run('update AuthThrottle set windowStart = ?, lockedUntil = null where id = ?',
    Date.now() - 6 * 60 * 1000, counterId(idB, 'zzeclock@t.local'));
  // 锁定期那张码还在（没被消耗），重发会再插一行；同一地址两行的 createdAt 可能
  // 落在同一毫秒，latestCode 取到哪一行就不确定了 —— 先清旧行，断言才是确定的。
  run("delete from VerificationCode where email = 'zzeclock@t.local'");
  await sendCode(tokenB, 'zzeclock@t.local');
  const afterWindow = latestCode('zzeclock@t.local');
  check('解锁用例拿到了新签发的一张码', Boolean(afterWindow));
  const unlocked = await putProfile(tokenB, { email: 'zzeclock@t.local', code: afterWindow });
  check('窗口滑走后自动解锁并可正常绑定',
    unlocked.status === 200 && emailOf_user('zz-ec-b') === 'zzeclock@t.local',
    `status=${unlocked.status} ${JSON.stringify(unlocked.data)}`);
  check('解锁成功后计数清零', counterOf(counterId(idB, 'zzeclock@t.local')) === null);

  /* ============ 6. 未登录与越权 ============ */
  const anon = await callJson('PUT', '/api/auth/profile', { body: { email: 'zzecanon@t.local' } });
  check('匿名改邮箱被拒（401）', anon.status === 401, `status=${anon.status}`);
  check('匿名请求没有写库', emailOf_user('zz-ec-d') === 'zzecd@t.local');
  const cross = await putProfile(tokenD, { email: 'zzecb@t.local' });
  check('别人的已验证地址仍被唯一性挡住（码不能跨账号复用）',
    cross.status === 400 && cross.data?.error === MSG_TAKEN, `error=${cross.data?.error}`);
  // 码证明的是"你能读那个信箱"，所以它只对**签发时的那个地址**有效：
  // 拿一张发给 X 的码去绑 Y 必须失败（否则一张码就能横扫任意地址）。
  await sendCode(tokenA, 'zzecax@t.local');
  const aCode = latestCode('zzecax@t.local');
  check('跨地址盗用的那张码确实已签发', Boolean(aCode));
  const wrongTarget = await putProfile(tokenD, { email: 'zzecdx@t.local', code: aCode });
  check('发给 X 的码不能用来绑定 Y（码与目标地址绑定）',
    wrongTarget.status === 400 && wrongTarget.data?.error === MSG_INVALID,
    `status=${wrongTarget.status} error=${wrongTarget.data?.error}`);
  check('跨地址盗用没有写库', emailOf_user('zz-ec-d') === 'zzecd@t.local',
    String(emailOf_user('zz-ec-d')));
  check('跨地址盗用没有消耗掉那张码', latestCode('zzecax@t.local') === aCode);

  /* ============ 7. 后台 UI 与库值双向一致 ============ */
  activeBrowser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--no-proxy-server', '--disable-dev-shm-usage'],
  });
  const adminCtx = await adminContext(activeBrowser);
  await warmRoutes(adminCtx);
  const page = await adminCtx.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    consoleErrors.push(`${msg.text()} @ ${msg.location?.()?.url || ''}`);
  });

  captchaOn();
  await gotoAdminSecurity(page, '邮箱验证码');
  const card = settingsCard(page, '邮箱验证码');
  const sw = card.locator('button[role="switch"]');
  check('库为 true 时后台开关显示为开', (await sw.getAttribute('aria-checked')) === 'true',
    String(await sw.getAttribute('aria-checked')));
  check('卡片文案与界面承诺一致',
    (await card.innerText()).includes('开启后用户购买完订阅后需要绑定邮箱时通过验证码验证'));

  await sw.click();
  await until('后台点关后库值变 false', () => settingValue(KEY) === 'false', { timeoutMs: 30000 });
  check('后台点关 → 库值 false（双向一致）', settingValue(KEY) === 'false');
  check('点关后 aria-checked=false', (await sw.getAttribute('aria-checked')) === 'false');

  // 关掉之后行为必须立刻跟着变（界面渲染就是规格）。
  const uiOff = await putProfile(tokenD, { email: 'zzecui-off@t.local' });
  check('后台点关后无码改邮箱立刻放行', uiOff.status === 200 && emailOf_user('zz-ec-d') === 'zzecui-off@t.local',
    `status=${uiOff.status} ${JSON.stringify(uiOff.data)}`);

  await sw.click();
  await until('后台点开后库值变 true', () => settingValue(KEY) === 'true', { timeoutMs: 30000 });
  check('后台点开 → 库值 true（双向一致）', settingValue(KEY) === 'true');
  const uiOn = await putProfile(tokenD, { email: 'zzecui-on@t.local' });
  check('后台点开后无码改邮箱立刻被拒', uiOn.status === 400 && uiOn.data?.error === MSG_REQUIRED,
    `status=${uiOn.status} error=${uiOn.data?.error}`);

  /* ---- 明暗两个主题下这张卡片都得可读 ----
   *
   * 用户报过"切主题时有些文字颜色还没切过来"，所以这里不是走过场：
   * ① 用**后台自己的主题切换 UI**（`HeaderControls` 的明暗切换按钮）切，不手动
   *    `classList.toggle('dark')` —— next-themes 才是主题的唯一事实来源，手动
   *    改类名既不会加 `light` 类，也会被 provider 刷回，测出来的是一幅假画面
   *    （上一版正是这样，两条断言因此常年误报）；
   * ② 背景取**实际绘制的那一层**：暗色下卡片走 `.admin-shell .bg-white` 的
   *    `linear-gradient`（`background-color` 恒为透明），只读 backgroundColor
   *    会得到 `rgba(0,0,0,0)` 而判"没背景"；
   * ③ 除了对比度过线，还要求**同一行文字的前景与背景在两个主题之间都真的变了**
   *    —— "文字没跟着主题走"的确切表现就是前景冻结不动。
   */
  // 主题是用户偏好，跑完必须切回进来时的样子，不能把别人的后台留在浅色模式。
  const readTheme = () => page.evaluate(() =>
    (document.documentElement.classList.contains('light') ? 'light' : 'dark'));
  const themeBefore = await readTheme();
  const themeSamples = {};
  for (const theme of ['light', 'dark']) {
    // The button label describes the *next* theme, not the theme we want to
    // sample. Only click when the page is not already in the requested state;
    // this keeps the check correct for either system preference or persisted
    // user preference and avoids looking for an impossible title in light mode.
    if (await readTheme() !== theme) {
      await page.locator('.theme-toggle-button').first().click();
      await page.waitForFunction(
        (t) => document.documentElement.classList.contains(t), theme, { timeout: 20000 },
      );
    }
    // 主题切换带 view-transition，等它落定再取计算值。
    await page.waitForTimeout(400);
    const raw = await card.evaluate(THEME_PROBE);
    const bg = composite(raw.bg, raw.pageBg);
    const ink = (fg) => contrastRatio(composite(fg, bg), bg);
    themeSamples[theme] = { raw, bg, titleRatio: ink(raw.title), helpRatio: ink(raw.help) };
    const s0 = themeSamples[theme];
    check(`${theme} 主题下标题清晰可读（对比度 ≥ ${MIN_TITLE_RATIO}）`,
      s0.titleRatio >= MIN_TITLE_RATIO,
      `${s0.titleRatio.toFixed(2)}:1 title=${raw.titleCss} over ${raw.paintedCss}`);
    check(`${theme} 主题下说明文字清晰可读（对比度 ≥ ${MIN_HELP_RATIO}）`,
      s0.helpRatio >= MIN_HELP_RATIO,
      `${s0.helpRatio.toFixed(2)}:1 help=${raw.helpCss} over ${raw.paintedCss}`);
    check(`${theme} 主题下卡片有实际绘制的背景`, raw.bg[3] > 0, raw.paintedCss);
  }
  const diff = (a, b) => a.some((v, i) => Math.abs(v - b[i]) > 2);
  check('切主题时卡片背景真的跟着变（不是冻结的深色）',
    diff(themeSamples.light.bg, themeSamples.dark.bg),
    `${JSON.stringify(themeSamples.light.bg)} vs ${JSON.stringify(themeSamples.dark.bg)}`);
  check('切主题时标题文字颜色真的跟着变',
    diff(themeSamples.light.raw.title, themeSamples.dark.raw.title),
    `${themeSamples.light.raw.titleCss} vs ${themeSamples.dark.raw.titleCss}`);
  check('切主题时说明文字颜色真的跟着变',
    diff(themeSamples.light.raw.help, themeSamples.dark.raw.help),
    `${themeSamples.light.raw.helpCss} vs ${themeSamples.dark.raw.helpCss}`);
  if (await readTheme() !== themeBefore) {
    await page.locator('.theme-toggle-button').first().click();
    await page.waitForFunction(
      (t) => document.documentElement.classList.contains(t), themeBefore, { timeout: 20000 },
    ).catch(() => undefined);
  }

  await page.close();
  await adminCtx.close();
  await activeBrowser.close();
  activeBrowser = null;

  const noisy = consoleErrors.filter((line) => !line.includes('/api/admin/uhd-status'));
  check('后台控制台没有错误', noisy.length === 0, noisy.slice(0, 3).join(' | '));

  /* ============ 8. 收尾 ============ */
  const uhdConfigAfter = fs.existsSync(uhdConfigPath) ? fs.readFileSync(uhdConfigPath, 'utf8') : null;
  check('后台自动保存没有改动上游配置文件', uhdConfigAfter === uhdConfigBefore);

  cleanup();
  applySnapshot();
  fs.rmSync(SNAPSHOT_PATH, { force: true });
  const leftover = TOUCHED_KEYS.filter((key) => {
    const expected = savedSettings.get(key);
    const actual = settingValue(key);
    return expected === null ? actual !== null : actual !== expected;
  });
  check('设置键集还原成跑之前的样子', leftover.length === 0, JSON.stringify(leftover));
  check('种子账号已清干净',
    qall(`select username from User where username like '${PREFIX}%'`).length === 0);
  check('验证码行已清干净', qall("select email from VerificationCode where email like 'zzec%'").length === 0);
  check('爆破计数行已清干净', qall("select id from AuthThrottle where id like 'email-bind:%'").length === 0);

  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  return failures === 0 ? 0 : 1;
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
}

/** process.exit() 不跑 .finally()，所以浏览器句柄与还原都必须在 exit 之前完成。 */
async function finish(code) {
  try {
    if (activeBrowser) await activeBrowser.close();
  } catch {
    /* already gone */
  }
  activeBrowser = null;
  try {
    restoreSettingsOnce();
    cleanup();
    if (code === 0) fs.rmSync(SNAPSHOT_PATH, { force: true });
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
  .catch(async (error) => {
    console.error('脚本异常退出：', error);
    // Playwright 的 Call log 只说"在等谁"，不说"在哪个页面等"，所以崩溃时把
    // 所有还开着的页面打出来。
    try {
      if (activeBrowser) {
        for (const context of activeBrowser.contexts()) {
          for (const page of context.pages()) {
            console.error(`  [page] ${page.url()} closed=${page.isClosed()}`);
          }
        }
      }
    } catch { /* 诊断本身不许再抛 */ }
    await finish(1);
  });
