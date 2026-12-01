/**
 * 后台「注册安全」邮箱策略 E2E：Gmail 多别名限制 + 邮箱后缀白名单。
 *
 * 这两个开关此前是纯装饰：写进 `SystemSetting` 之后没有任何代码读它们，运营方
 * 以为挡住了别名号与名单外后缀，其实一个都没挡。本脚本守住接线之后的真实行为：
 *
 * - 开关关闭 = 完全关闭（键不存在时界面渲染为关，行为也必须是关，不发明默认值）；
 * - Gmail 别名按**归一化后是否已被占用**判断：首个 `zzepa@gmail.com` 能注册，
 *   之后 `zz.ep.a@gmail.com` / `zzepa+tag@gmail.com` / `zzepa@googlemail.com`
 *   都被拒（`googlemail.com` 视作 `gmail.com`）；非 Gmail 后缀完全不受影响；
 * - 精确重复邮箱仍返回它自己的「邮箱已被注册」，不被别名文案顶替（检查顺序）；
 * - 白名单：名单内放行、名单外拒；解析容错（`;`/中文逗号/空白/前导 `@`/大小写）；
 *   **名单为空 = 全部拒绝**（fail closed，界面写的就是"在名单中的才允许"）；
 * - `/api/public/config` 派生 `register_email_domains` 交给前端下拉，开关关时该键
 *   不存在（不公开内部开关键本身）；
 * - `/api/auth/send-code` 对匿名请求同样拦（被名单挡掉的邮箱不该先白收一封验证码），
 *   但**带会话的改绑邮箱不受白名单约束**（那不属于"注册安全"）；
 * - 管理员建号不受这两个开关约束（设置开关的人就是运营方自己）；
 * - 浏览器层：`/signup` 下拉被限定为名单内后缀且默认选中项被自动纠正、英文 locale
 *   下文案经 `apiErrorTranslations` 被翻译、后台开关 UI 与库值双向一致、
 *   白名单开着但名单为空时页面出现红色警示（这是个能把注册整体打死的配置陷阱）。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' node scripts/email-policy-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';
import { fetchJsonResilient, gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = process.env.PANEL_PROJECT_ROOT || process.cwd();
const MAIL_SPOOL = process.env.MAIL_SPOOL_DIR || `${ROOT}/.mail-spool`;
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

/** context/LanguageContext.tsx 的 htmlLanguage：localStorage 值 → <html lang>。 */
const HTML_LANG = { zh: 'zh-CN', 'zh-TW': 'zh-TW', en: 'en', ko: 'ko', ja: 'ja' };

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

/** 与 lib/email-policy.ts 逐字一致（i18n 靠精确文本匹配，改一个字这里就该红）。 */
const MSG_GMAIL_ALIAS = '该 Gmail 别名邮箱已被注册';
const MSG_DOMAIN = '当前邮箱后缀不允许注册';
const MSG_EMAIL_TAKEN = '邮箱已被注册';
const MSG_GMAIL_ALIAS_EN = 'That Gmail alias is already registered.';

/** 这些用户名/邮箱必须让注册**能成功**，所以全程避开所有限制类开关。 */
const PASSWORD = 'Ep2026!pass';
const PREFIX = 'zz-ep-';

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
const ADMIN_PATH = String(q1("select value from SystemSetting where key = 'admin_path'")?.value || 'admin').replace(/^\/+|\/+$/g, '') || 'admin';

/* ---------------- 设置快照 / 还原 ---------------- */
/**
 * 本脚本独占这些键。前四个是"必须处于关闭态"的环境前置（否则注册被别的规则挡掉，
 * 断言会读到假信号）；后三个才是被测开关。跑完全部还原成跑之前的样子（含"本来没有
 * 这一行"→删行）。
 */
const TOUCHED_KEYS = [
  'block_gmail_aliases',
  'enable_email_whitelist',
  'email_whitelist_domains',
  'email_verification_required',
  'stop_registration',
  'register_invite_required',
  'enable_force_invite',
  'enable_ip_register_limit',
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

/** 把 TOUCHED_KEYS 写回快照；无上闩，中途清场与结尾还原都用它。 */
function applySnapshot() {
  for (const [key, value] of savedSettings) {
    if (value === null) deleteSetting(key);
    else setSetting(key, value);
  }
}

/** 注册必须能成功的前置：验证码关掉、注册没停、不强制邀请码、不按 IP 限流。 */
function enableRegistration() {
  setSetting('email_verification_required', 'false');
  deleteSetting('stop_registration');
  deleteSetting('register_invite_required');
  deleteSetting('enable_force_invite');
  deleteSetting('enable_ip_register_limit');
}
function gmailAliasOn() {
  setSetting('block_gmail_aliases', 'true');
}
function gmailAliasOff() {
  deleteSetting('block_gmail_aliases');
}
function whitelistOn(domains) {
  setSetting('enable_email_whitelist', 'true');
  if (domains === undefined) setSetting('email_whitelist_domains', '');
  else setSetting('email_whitelist_domains', domains);
}
function whitelistOff() {
  deleteSetting('enable_email_whitelist');
  deleteSetting('email_whitelist_domains');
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
  run('delete from InviteCode where ownerId = ?', id);
  run('delete from User where id = ?', id);
}
/** 直接按邮箱删：注册失败/成功都可能留行，别名用例还会用不同用户名占同一邮箱。 */
function deleteByEmail(email) {
  const row = q1('select id from User where email = ?', email);
  if (!row) return;
  const id = Number(row.id);
  for (const table of USER_CHILD_TABLES) {
    run(`delete from \`${table}\` where userId = ?`, id);
  }
  run('delete from InviteCode where ownerId = ?', id);
  run('delete from User where id = ?', id);
}
/** 兜底：cleanup 还会按前缀 LIKE 扫一遍，这份名单只用于可读性。 */
const SEEDED = [
  'zz-ep-g1', 'zz-ep-g2', 'zz-ep-g3', 'zz-ep-g4', 'zz-ep-g5', 'zz-ep-q1',
  'zz-ep-w1', 'zz-ep-w2', 'zz-ep-w3', 'zz-ep-w4', 'zz-ep-w5',
  'zz-ep-ui1', 'zz-ep-ui2', 'zz-ep-adm1', 'zz-ep-nomail',
];
const SEEDED_EMAILS = [
  'zzepa@gmail.com', 'zz.ep.a@gmail.com', 'zz.ep.a+tag@gmail.com', 'zzepa+tag@gmail.com',
  'zzepa@googlemail.com', 'zzepq1@qq.com', 'zzepw1@qq.com', 'zzepw2@gmail.com',
  'zzepw2@qq.com', 'zzepw3@163.com', 'zz-ep-adm1@gmail.com', 'zz-ep-code@gmail.com',
];
function cleanup() {
  for (const name of SEEDED) deleteUser(name);
  // 按前缀兜底扫：注册成功的号用户名各不相同，静态名单容易漏。
  for (const row of qall(`select username from User where username like '${PREFIX}%'`)) deleteUser(row.username);
  for (const email of SEEDED_EMAILS) deleteByEmail(email);
  for (const row of qall("select email from User where email like 'zzep%'")) deleteByEmail(row.email);
  run(`delete from VerificationCode where email like 'zz-ep-%' or email like 'zzep%'`);
  // 「登录态改绑不受白名单约束」那条会真的走到 sendEmail；dev 下 SMTP 未配置，
  // lib/mail.ts 会把信落盘到 .mail-spool（已 gitignore），跑完清掉自己产生的那些。
  const spool = MAIL_SPOOL;
  if (fs.existsSync(spool)) {
    for (const file of fs.readdirSync(spool)) {
      if (file.includes('zz-ep-')) fs.rmSync(`${spool}/${file}`, { force: true });
    }
  }
}

/* ---------------- HTTP ---------------- */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** dev 内存看门狗重启窗口与重编译窗口都要能重试；HTTP 4xx 照实报。 */
async function postJson(path, body, { headers = {}, attempts = 5 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetch(`${BASE}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      if (text.startsWith('<!DOCTYPE html') && attempt < attempts) {
        console.log(`retry(${attempt}) POST ${path}: dev server recompiling`);
        await sleep(1200 * attempt);
        continue;
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
      return { status: res.status, data, headers: res.headers };
    } catch (error) {
      lastError = error;
      const cause = String(error?.cause?.code || error?.code || error?.message || '');
      if (!/ECONNREFUSED|ECONNRESET|ERR_EMPTY_RESPONSE/.test(cause) || attempt >= attempts) throw error;
      console.log(`retry(${attempt}) POST ${path}: ${cause}`);
      if (!(await waitForDevServer(BASE, { timeoutMs: 90000 }))) throw error;
    }
  }
  throw lastError;
}

const tryRegister = (username, email) => postJson('/api/auth/register', { username, password: PASSWORD, email });
const tryRegisterNoEmail = (username) => postJson('/api/auth/register', { username, password: PASSWORD });
const userCountByEmail = (email) =>
  Number(q1('select count(*) as n from User where email = ?', email)?.n ?? 0);
const settingValue = (key) => q1('select value from SystemSetting where key = ?', key)?.value ?? null;

// 用 fetchJsonResilient 而不是裸 res.json()：dev 惰性编译重编译 /api/public/config 时
// 会非原子地重写 manifest，撞上就回一个 HTML 500 页，res.json() 抛 `Unexpected token '<'`
// 把整个脚本炸穿（2026-09-20 在 app-downloads-e2e 注入轮实测：已跑的 112 条断言全丢）。
// 该端点自身 try/catch 产出的是 JSON 业务错误，那种情况照样立刻抛——重试只针对编译竞态。
async function publicConfig() {
  return fetchJsonResilient(`${BASE}/api/public/config`, {
    base: BASE,
    log: (msg) => console.log('NOTE ' + msg),
  });
}

/** 轮询直到条件成立：设置行由后台 1s 防抖自动保存写入，不是同步的。 */
async function until(label, test, { timeoutMs = 25000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await test();
    if (last === true) return true;
    await sleep(intervalMs);
  }
  console.log(`until 超时: ${label}`);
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
  // 不能盲取 setCookie[0]：登录响应里若还有别的 cookie（顺序不保证），拿错一个
  // 就等于带着无效会话进后台 —— `proxy.ts` 把无 token 的 `/admin/*` 一律 307 到
  // `/admin/login`，于是后面的开关卡片"永远等不到"，表现成 60s 定位器超时而不是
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
 * 预编译本脚本要用的路由。
 *
 * 为什么用 admin 上下文的 `request`：`/admin/*` 在 `proxy.ts` 里对无 token 的请求
 * 直接 307，页面路由压根不会被编译；带上管理员 cookie 才能真的编译到
 * `/admin/settings`。全程只用 GET —— POST `/api/auth/send-code` 会真写验证码行、
 * POST `/api/auth/register` 会真建号，拿它们预热等于自己制造垃圾数据。
 *
 * GET 预热对 POST 同样有效：dev 的编译单位是**路由**而不是方法（实测
 * `GET /api/admin/plans` compile 56ms → 紧随的 `POST` 同路由 compile 2ms）。
 * 所以页面路由必须带 cookie 才编译得到，API 路由用不带 cookie 的 GET 就够。
 *
 * `uhd-config` 与 GET `/api/admin/site-config` 是设置页挂载就会打的三个接口；
 * 而末段点开关会触发设置页的**自动保存**（POST site-config + POST uhd-config），
 * 冷编译窗口会把在飞的请求体冲掉 → 500 → 前端 `console.error('Auto-save failed')`
 * → 打红「后台控制台没有错误」。所以这两个 POST 端点也要预热（详见
 * `subscription-switch-policy-e2e.mjs` 的 `warmRoutes()` 注释）。
 *
 * **这两个预热刻意不用 `adminCtx.request.post`**：`/api/admin/uhd-config` 的 POST
 * 有管理员 cookie 的合法 POST 会修改上游配置；预热不能用写接口冒险，
 * 也不能让 `site-config` 的 POST 真写库。
 * 这里用裸 `fetch`（无 cookie），请求在 `requireAdmin()` 处 403 返回，走不到写盘。
 */
async function warmRoutes(adminCtx) {
  const paths = [
    '/signup',
    '/login',
    '/api/public/config',
    '/api/auth/me',
    `/${ADMIN_PATH}/settings?tab=security`,
    '/api/admin/site-config',
    '/api/admin/uhd-config',
  ];
  for (const path of paths) {
    await adminCtx.request.get(BASE + path, { timeout: 180000 }).catch(() => undefined);
  }
  // 匿名 POST：只触发编译（403 返回），绝不带管理员 cookie。
  for (const p of ['/api/admin/site-config', '/api/admin/uhd-config']) {
    await fetch(BASE + p, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => undefined);
  }
}

/**
 * `#signup-username` 在服务端 HTML 里就有，`waitFor` 只能证明"节点在"。水合之前
 * 操作表单会以两种方式假红：`fill` 的值被 hydration 用 state（''）刷回；`click`
 * 提交按钮没有 onSubmit 拦截 → 原生表单提交整页跳转。所以门是"form 节点的
 * React props 里已经挂上 onSubmit 函数"（`__reactProps$` 在 hydration 提交时才有）。
 */
async function awaitSignupFormHydrated(page, { timeoutMs = 60000 } = {}) {
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  await page.waitForFunction(
    () => {
      const form = document.querySelector('form.public-account-form');
      if (!form) return false;
      const key = Object.keys(form).find((k) => k.startsWith('__reactProps$'));
      return Boolean(key && typeof key === 'string' && typeof form[key]?.onSubmit === 'function');
    },
    undefined,
    { timeout: timeoutMs },
  );
}

/**
 * 打开后台「安全设置」，并等到 `cardTitle` 那张卡片的开关真的渲染出来。
 *
 * 只等 `GET /api/admin/site-config` 到达是不够的：那只证明"客户端发起了请求"，
 * 不证明 React 已经把设置树渲染出来（水合中 / 冷编译中都会卡在这一步）。以前是
 * 调用方各自 `waitFor({timeout:60000})`，超时后只知道"没等到"，看不出是被弹回
 * `/admin/login` 还是页面根本没水合。这里把等待和诊断收在一处，并允许一次重导航
 * —— dev 冷编译 `/admin/settings` 实测要 2.2s render，排在负载后面会更久。
 */
async function gotoAdminSecurity(page, cardTitle) {
  for (let attempt = 1; ; attempt += 1) {
    const configLoaded = page
      .waitForResponse(
        (res) => res.request().method() === 'GET' && res.url().includes('/api/admin/site-config'),
        { timeout: 90000 },
      )
      .catch(() => undefined);
    await gotoResilient(
      page, `${BASE}/${ADMIN_PATH}/settings?tab=security`,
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
 * 卡片没有稳定标识，只能靠标题文本定位。
 *
 * 不能用 `div.space-y-4` 之类的**外层容器**：「注册安全」那组的容器是
 * `<section class="space-y-4">`（「频率限制」那组才是 div），而且一个 section
 * 里塞了 4 张卡片、4 个 `role="switch"`，命中外层就等于命中一片开关。
 * 这里从标题文本向上找**最近的含开关的祖先**，得到的正是那一张卡片行，
 * 里面的 switch / textarea 各自唯一。
 */
function settingsCard(page, title) {
  return page.locator(
    `xpath=//div[normalize-space()="${title}"]/ancestor::*[.//button[@role="switch"]][1]`,
  );
}

/**
 * 标题所在的整个设置区块（`<section class="space-y-4">`）。
 * 「允许的邮箱后缀」那个 textarea 是白名单卡片行的**兄弟**节点，不在卡片行里，
 * 只能退到 section 级取；注册安全这一个 section 内 textarea 恰好唯一。
 */
function settingsSection(page, title) {
  return page.locator(`xpath=//div[normalize-space()="${title}"]/ancestor::section[1]`);
}

/**
 * 空名单红色警示的出现次数。
 * 文案在 `<p><span>…</span></p>` 里，`getByText` 会同时命中 span 与外层 p
 * （恒为 2），所以只数内层 span —— 这才是"有几条警示"。
 */
async function warningCount(page) {
  return page.locator('span:text("邮箱后缀白名单已开启，但允许的邮箱后缀为空")').count();
}

async function gotoSignup(page, { locale } = {}) {
  if (locale) {
    // 翻译走 LanguageContext，它读 localStorage 的 site_locale；必须先在同源页面上
    // 写好再导航，否则 about:blank 上写不进去（跨源）。
    if (page.url() === 'about:blank') {
      await gotoResilient(page, `${BASE}/signup`, { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
    }
    await page.evaluate((value) => localStorage.setItem('site_locale', value), locale);
  }
  for (let attempt = 1; ; attempt += 1) {
    await gotoResilient(page, `${BASE}/signup`, { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
    try {
      await page.locator('#signup-username').waitFor({ timeout: 60000 });
      await awaitSignupFormHydrated(page);
      break;
    } catch (error) {
      // 水合门等不到就等于表单点不动，后面每条断言都会以「locator 超时」的形式
      // 炸掉、且看不出原因。重新导航一次（这次编译产物已就绪）；仍失败就照原样
      // 抛出去 —— 不许把真故障洗成"抖动"。
      if (attempt >= 2) throw error;
      console.log(`retry(${attempt}) 注册页水合门超时，重新导航一次：${page.url()}`);
    }
  }
  if (locale) {
    // 水合完成不等于 locale 已切换，这里再等一手，否则会把"还没换语言"读成"文案没翻译"。
    // 等的是 htmlLanguage[locale]：存储值 zh 对应的 <html lang> 是 zh-CN，不是 zh。
    const expectedLang = HTML_LANG[locale];
    await page.waitForFunction(
      (expected) => document.documentElement.lang === expected, expectedLang, { timeout: 30000 },
    );
  }
}

/**
 * 提交注册表单。邮箱验证开启时验证码输入框带 `required`（浏览器原生校验会在
 * onSubmit 之前拦下提交），所以填 6 位占位；邮箱验证关闭时这些控件不存在，脚本
 * 只提交用户名、密码和可选邀请码。
 */
async function submitSignup(page, { username, local, domain }) {
  const select = page.locator('form.public-account-form select');
  await page.locator('#signup-username').fill(username);
  await page.locator('#signup-password').fill(PASSWORD);
  if (await select.count()) {
    if (domain) await select.selectOption(domain);
    await page.locator('#signup-email-local').fill(local);
    await page.locator('#signup-email-code').fill('123456');
  }
  await page.locator('button[type="submit"]').click();
  // `[role="alert"]` 在整页上不唯一：Next 自带的 `#__next-route-announcer__`
  // 也是 `role="alert"`，而且文本恒为空。不限定范围的话 waitFor 会在表单错误
  // 渲染之前就命中那个 announcer，读到空串（表现为"文案没翻译"的假红）。
  const alert = page.locator('form.public-account-form [role="alert"]');
  await alert.waitFor({ timeout: 60000 });
  // 元素出现 ≠ 文本已写入，再等一手非空。
  await page.waitForFunction(
    () => (document.querySelector('form.public-account-form [role="alert"]')?.textContent ?? '').trim().length > 0,
    undefined,
    { timeout: 30000 },
  );
  return { text: (await alert.textContent())?.trim() ?? '' };
}

async function main() {
  const releaseUpstreamBlock = acquireUpstreamBlock('email-policy-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  // 自动保存无关站点设置不能创建或改写运行时上游配置，跑完做字节级比对。
  const uhdConfigPath = `${process.env.PANEL_CONFIG_DIR || `${ROOT}/config`}/uhd.json`;
  const uhdConfigBefore = fs.existsSync(uhdConfigPath) ? fs.readFileSync(uhdConfigPath, 'utf8') : null;

  cleanup();
  applySnapshot();
  enableRegistration();
  console.log('cleanup + registration enabled');

  /* ============ 1. 开关全关 = 完全关闭 ============ */
  gmailAliasOff();
  whitelistOff();
  check('前置：三个策略键都不在库里', TOUCHED_KEYS.slice(0, 3).every((k) => settingValue(k) === null));

  const offBase = await tryRegister('zz-ep-g1', 'zzepa@gmail.com');
  check('关闭时 Gmail 正常注册成功', offBase.status === 200, `status=${offBase.status} ${JSON.stringify(offBase.data)}`);
  // 关掉之后别名变体也必须能注册（"关就是关"的反例断言）：加点、+tag、googlemail 全放行。
  const offAlias = await tryRegister('zz-ep-g2', 'zz.ep.a+tag@gmail.com');
  check('关闭时 Gmail 别名变体也能注册', offAlias.status === 200, `status=${offAlias.status} ${JSON.stringify(offAlias.data)}`);
  const offOtherDomain = await tryRegister('zz-ep-q1', 'zzepq1@qq.com');
  check('关闭时任意邮箱后缀都能注册', offOtherDomain.status === 200, `status=${offOtherDomain.status}`);
  const noEmail = await tryRegisterNoEmail('zz-ep-nomail');
  check('邮箱验证关闭时可不填邮箱直接注册', noEmail.status === 200, `status=${noEmail.status} ${JSON.stringify(noEmail.data)}`);
  check('无邮箱注册账号的 email 保持为空', q1("select email from User where username = 'zz-ep-nomail'")?.email == null);

  const cfgOff = await publicConfig();
  check('关闭时 public config 不暴露 register_email_domains', cfgOff.register_email_domains === undefined,
    String(cfgOff.register_email_domains));
  check('关闭时 public config 明确返回邮箱验证关闭', cfgOff.register_email_verification_required === 'false',
    String(cfgOff.register_email_verification_required));
  check('关闭时 public config 不暴露内部开关键',
    cfgOff.enable_email_whitelist === undefined && cfgOff.email_whitelist_domains === undefined);

  /* ============ 2. Gmail 多别名限制 ============ */
  gmailAliasOn();
  check('开关落库为 true', settingValue('block_gmail_aliases') === 'true');

  // zzepa@gmail.com 已占用归一化键 gmail:zzepa，下面三种写法都是同一个键。
  const dotVariant = await tryRegister('zz-ep-g3', 'zz.ep.a@gmail.com');
  check('加点变体被拒', dotVariant.status === 400 && dotVariant.data?.error === MSG_GMAIL_ALIAS,
    `status=${dotVariant.status} error=${dotVariant.data?.error}`);
  check('被拒时不建号', userCountByEmail('zz.ep.a@gmail.com') === 0);

  const plusVariant = await tryRegister('zz-ep-g3', 'zzepa+tag@gmail.com');
  check('+tag 变体被拒', plusVariant.status === 400 && plusVariant.data?.error === MSG_GMAIL_ALIAS,
    `status=${plusVariant.status} error=${plusVariant.data?.error}`);

  const googlemail = await tryRegister('zz-ep-g3', 'zzepa@googlemail.com');
  check('googlemail.com 视同 gmail.com 一并被拒',
    googlemail.status === 400 && googlemail.data?.error === MSG_GMAIL_ALIAS,
    `status=${googlemail.status} error=${googlemail.data?.error}`);

  const dupExact = await tryRegister('zz-ep-g4', 'zzepa@gmail.com');
  check('精确重复邮箱仍报「邮箱已被注册」（不被别名文案顶替）',
    dupExact.status === 400 && dupExact.data?.error === MSG_EMAIL_TAKEN,
    `error=${dupExact.data?.error}`);

  const otherDomain = await tryRegister('zz-ep-g5', 'zzepw2@gmail.com');
  check('未被占用的 Gmail 地址仍可注册（不误伤真人）', otherDomain.status === 200,
    `status=${otherDomain.status} ${JSON.stringify(otherDomain.data)}`);
  const nonGmail = await tryRegister('zz-ep-w1', 'zzepw1@qq.com');
  check('非 Gmail 后缀完全不受别名规则影响', nonGmail.status === 200, `status=${nonGmail.status}`);

  gmailAliasOff();
  const aliasAfterOff = await tryRegister('zz-ep-g3', 'zz.ep.a@gmail.com');
  check('关掉开关后同一个别名变体又能注册（关就是关）', aliasAfterOff.status === 200,
    `status=${aliasAfterOff.status} ${JSON.stringify(aliasAfterOff.data)}`);
  deleteUser('zz-ep-g3');

  /* ============ 3. 邮箱后缀白名单 ============ */
  gmailAliasOff();
  whitelistOn('qq.com; 163.com, @Gmail.COM  Outlook.com');
  check('白名单开关落库为 true', settingValue('enable_email_whitelist') === 'true');

  const cfgOn = await publicConfig();
  check('public config 派生出 register_email_domains（保留后台输入顺序）',
    cfgOn.register_email_domains === '@qq.com,@163.com,@gmail.com,@outlook.com',
    String(cfgOn.register_email_domains));

  const allowed = await tryRegister('zz-ep-w3', 'zzepw3@163.com');
  check('名单内后缀放行', allowed.status === 200, `status=${allowed.status} ${JSON.stringify(allowed.data)}`);
  const blocked = await tryRegister('zz-ep-w2', 'zzepw2@proton.me');
  check('名单外后缀被拒', blocked.status === 400 && blocked.data?.error === MSG_DOMAIN,
    `status=${blocked.status} error=${blocked.data?.error}`);
  check('被拒时不建号', userCountByEmail('zzepw2@proton.me') === 0);
  // 大小写与前导 @ 都要能对上（解析容错，运营手写名单时几乎一定会带 @）。
  const caseVariant = await tryRegister('zz-ep-w2', 'zzepw2@QQ.COM');
  check('名单匹配大小写不敏感', caseVariant.status === 200, `status=${caseVariant.status} ${JSON.stringify(caseVariant.data)}`);

  // 名单为空 = 全部拒绝（fail closed）。这是界面文案的字面含义，也是设置页红色
  // 警示存在的原因；静默放行等于开关是假的。
  whitelistOn('');
  const emptyList = await tryRegister('zz-ep-w4', 'zzepw9@qq.com');
  check('名单为空时全部拒绝（fail closed）',
    emptyList.status === 400 && emptyList.data?.error === MSG_DOMAIN,
    `status=${emptyList.status} error=${emptyList.data?.error}`);
  const cfgEmpty = await publicConfig();
  check('名单为空时不派生 register_email_domains（前端保持默认四选一并显示警示）',
    cfgEmpty.register_email_domains === undefined);

  whitelistOff();
  // 换个没用过的用户名：上面 zz-ep-w2 已经注册成功，重名会先命中「用户名已被使用」，
  // 那条文案会把本断言要看的"后缀放行"顶掉。
  const afterWhitelistOff = await tryRegister('zz-ep-w5', 'zzepw2@proton.me');
  check('关掉白名单后任意后缀恢复放行', afterWhitelistOff.status === 200,
    `status=${afterWhitelistOff.status} ${JSON.stringify(afterWhitelistOff.data)}`);

  /* ============ 4. send-code：匿名拦、登录态改绑不拦 ============ */
  whitelistOn('qq.com');
  const codeBlocked = await postJson('/api/auth/send-code', { email: 'zz-ep-code@gmail.com' });
  check('匿名发码：名单外后缀被拒', codeBlocked.status === 400 && codeBlocked.data?.error === MSG_DOMAIN,
    `status=${codeBlocked.status} error=${codeBlocked.data?.error}`);
  check('匿名发码被拒时不写验证码行',
    Number(q1("select count(*) as n from VerificationCode where email = 'zz-ep-code@gmail.com'").n) === 0);

  // 整个脚本只用一个 headless 浏览器（机器易过热，不并发开多个）。
  activeBrowser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    // `--no-proxy-server` 不是可选项：这台机器开着系统代理（scutil --proxy 显示
    // 127.0.0.1:7897 的 HTTP/HTTPS/SOCKS 全开），Chromium 默认继承系统代理，而
    // 脚本里 Node 侧的 fetch 不继承 —— 于是同一个脚本会"接口都通、页面偶发卡死"。
    // 其余 20 个浏览器脚本都带这个参数，本脚本此前是唯一漏网的（也正是唯一偶发红的那个）。
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const adminCtxForCode = await adminContext(activeBrowser);
  // 预热必须在浏览器阶段之前：dev 是按路由惰性编译的，`/signup` 与
  // `/admin/settings` 冷编译分别实测 7.9s / 2.2s（render），排在 verify 尾部时
  // 还叠着前一百多个请求的负载，足以把 60s 的定位器超时吃穿。预热用的是
  // 只读 GET（匿名 403 / 带 cookie 200 都能触发编译），不改任何状态。
  await warmRoutes(adminCtxForCode);
  const boundRes = await adminCtxForCode.request.post(`${BASE}/api/auth/send-code`, {
    data: { email: 'zz-ep-adm1@gmail.com' },
  });
  const boundBody = await boundRes.json().catch(() => null);
  check('登录态改绑邮箱不受白名单约束（不属于注册安全）',
    boundBody?.error !== MSG_DOMAIN, `status=${boundRes.status()} error=${boundBody?.error}`);

  // 管理员建号同样不受约束：设置开关的人就是运营方自己，拦他等于拦自己。
  // 这里只能做**代码层**断言：POST /api/admin/users 会调 uhdClient.createMember()
  // 真打上游，任何走它的用例都违反"上游零触达"铁律（脚本结尾还要复核一遍）。
  // 所以断言的是"注册策略没有被接进后台建号路由"，即那条路径压根不读这两个开关。
  const adminUsersRoute = fs.readFileSync(`${ROOT}/app/api/admin/users/route.ts`, 'utf8');
  check('管理员建号路由未接入邮箱策略（不受白名单约束）',
    !/lib\/email-policy/.test(adminUsersRoute));
  const adminMembersRoute = fs.readFileSync(`${ROOT}/app/api/admin/members/route.ts`, 'utf8');
  check('后台子账号路由同样未接入邮箱策略', !/lib\/email-policy/.test(adminMembersRoute));
  // 反向断言：策略确实被接进了自助注册与匿名发码两条路径（防止"两边都没接"
  // 也能让上面两条通过）。
  const registerRoute = fs.readFileSync(`${ROOT}/app/api/auth/register/route.ts`, 'utf8');
  const sendCodeRoute = fs.readFileSync(`${ROOT}/app/api/auth/send-code/route.ts`, 'utf8');
  check('自助注册路由已接入邮箱策略', /lib\/email-policy/.test(registerRoute));
  check('发码路由已接入邮箱策略', /lib\/email-policy/.test(sendCodeRoute));
  whitelistOff();

  /* ============ 5. 浏览器层：注册页下拉 + 英文文案 ============ */
  // The UI assertions below intentionally exercise the enabled branch. The
  // earlier API assertions cover the disabled branch where email controls are
  // absent and the payload omits email/code.
  setSetting('email_verification_required', 'true');
  await until('邮箱验证开关开启', async () => settingValue('email_verification_required') === 'true');
  const consoleErrors = [];
  const ctx = await activeBrowser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  ctx.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  // 5a. 白名单开着：下拉被限定为名单内后缀，默认选中项自动纠正。
  whitelistOn('163.com, outlook.com');
  await until('白名单落库', async () => settingValue('enable_email_whitelist') === 'true');
  await gotoSignup(page);
  const select = page.locator('form.public-account-form select');
  await select.waitFor({ timeout: 30000 });
  await until('下拉被名单限定', async () =>
    (await select.locator('option').allTextContents()).join(',') === '@163.com,@outlook.com');
  const options = (await select.locator('option').allTextContents()).map((t) => t.trim());
  check('注册页下拉被限定为名单内后缀', JSON.stringify(options) === JSON.stringify(['@163.com', '@outlook.com']),
    JSON.stringify(options));
  check('默认选中项被纠正到名单内（不会提交一个必被拒的后缀）',
    ['@163.com', '@outlook.com'].includes(await select.inputValue()), await select.inputValue());

  // 5b. 白名单关掉、Gmail 别名开着：下拉恢复默认四选一，且英文文案被翻译。
  whitelistOff();
  gmailAliasOn();
  await until('白名单键已删', async () => settingValue('enable_email_whitelist') === null);
  // 归一化键 gmail:zzepa 仍被 zz-ep-g1 占用（阶段 1 建的号还在）。
  await gotoSignup(page, { locale: 'en' });
  const defaultOptions = (await select.locator('option').allTextContents()).map((t) => t.trim());
  check('白名单关闭后下拉恢复默认四选一',
    JSON.stringify(defaultOptions) === JSON.stringify(['@qq.com', '@gmail.com', '@163.com', '@outlook.com']),
    JSON.stringify(defaultOptions));

  const enAlert = await submitSignup(page, { username: 'zz-ep-ui1', local: 'zz.ep.a', domain: '@gmail.com' });
  check('英文语言下别名文案被翻译（不是裸中文）', enAlert.text === MSG_GMAIL_ALIAS_EN, enAlert.text);
  check('英文语言下页面 lang 已切换', (await page.evaluate(() => document.documentElement.lang)) === 'en');
  check('被拒时没有把号建出来', Number(q1("select count(*) as n from User where username = 'zz-ep-ui1'").n) === 0);

  // 中文下是同一条服务端文案（证明翻译表匹配的是精确文本，而非改写了服务端串）。
  await gotoSignup(page, { locale: 'zh' });
  const zhAlert = await submitSignup(page, { username: 'zz-ep-ui1', local: 'zz.ep.a', domain: '@gmail.com' });
  check('中文下显示服务端原文案（证明翻译表匹配的是精确文本，没改写服务端串）',
    zhAlert.text === MSG_GMAIL_ALIAS, zhAlert.text);

  // 本段故意提交会被 400 拒掉的表单，Chromium 把每个失败响应记成一条 console
  // error。记账式容忍：每条都必须是这类噪声，其余零容忍（写成
  // `length === 0 || noise > 0` 等于恒真，什么都拦不住）。
  // 401 不是本脚本造成的：Header 在公开页也会打 /api/auth/me，未登录必然 401，
  // 这是站点既有行为（参考 legacy-dashboard-redirect-check.mjs 的噪声白名单）。
  // 但**不许**写成 `/400|401|\d{3}/` 这种宽到能吞掉真错误的正则。
  const NOISE_RE = /400|401|Bad Request|Unauthorized/i;
  const unexpected = consoleErrors.filter((text) => !NOISE_RE.test(text));
  check('注册页控制台只有预期的 400/401 噪声', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
  check('预期的 400 噪声确实出现过（门没白装）',
    consoleErrors.some((text) => /400|Bad Request/i.test(text)),
    `consoleErrors=${consoleErrors.length}`);

  /* ============ 6. 浏览器层：后台开关与库双向一致 + 空名单警示 ============ */
  const adminPage = await adminCtxForCode.newPage();
  const adminErrors = [];
  adminCtxForCode.on('console', (message) => {
    if (message.type() === 'error') adminErrors.push(`[admin] ${message.text()}`);
  });
  // 阶段 5 结尾把白名单键删掉了，而本阶段要断言"UI 与库一致"，所以先把库设成
  // 本段期望的初值（两个开关都开、名单 163.com, outlook.com）。
  gmailAliasOn();
  whitelistOn('163.com, outlook.com');
  await gotoAdminSecurity(adminPage, 'Gmail多别名限制');

  const gmailCard = settingsCard(adminPage, 'Gmail多别名限制');
  const gmailSwitch = gmailCard.locator('button[role="switch"]');
  check('后台「Gmail多别名限制」渲染为开（与库一致）',
    (await gmailSwitch.getAttribute('aria-checked')) === 'true');
  await gmailSwitch.click();
  check('点关后库值变 false',
    await until('gmail 关闭落库', async () => settingValue('block_gmail_aliases') === 'false'));
  await gmailSwitch.click();
  check('点开后库值变 true',
    await until('gmail 开启落库', async () => settingValue('block_gmail_aliases') === 'true'));

  const whitelistSwitch = settingsCard(adminPage, '邮箱后缀白名单').locator('button[role="switch"]');
  await whitelistSwitch.waitFor({ timeout: 30000 });
  const domainsInput = settingsSection(adminPage, '邮箱后缀白名单').locator('textarea');
  await domainsInput.waitFor({ timeout: 30000 });
  check('后台「邮箱后缀白名单」渲染为开（与库一致）',
    (await whitelistSwitch.getAttribute('aria-checked')) === 'true');
  check('名单输入框渲染（与库一致）', (await domainsInput.inputValue()) === '163.com, outlook.com',
    await domainsInput.inputValue());
  check('此时不显示空名单警示', await warningCount(adminPage) === 0);

  // 本段前置里两个开关都已经是开，所以"点一下就等它变 true"是写反的：
  // 必须走 关 → 等 false → 开 → 等 true 一整圈，才真的测到了双向落库。
  await whitelistSwitch.click();
  check('点关后白名单库值变 false',
    await until('白名单关闭落库', async () => settingValue('enable_email_whitelist') === 'false'));
  await whitelistSwitch.click();
  check('点开后白名单库值变 true',
    await until('白名单开启落库', async () => settingValue('enable_email_whitelist') === 'true'));
  await domainsInput.fill('');
  check('清空名单后落库为空串',
    await until('名单清空落库', async () => settingValue('email_whitelist_domains') === ''));
  await adminPage.locator('span:text("邮箱后缀白名单已开启，但允许的邮箱后缀为空")').first()
    .waitFor({ timeout: 30000 });
  check('白名单开着且名单为空时出现红色警示', await warningCount(adminPage) === 1,
    String(await warningCount(adminPage)));
  await domainsInput.fill('qq.com, 163.com');
  check('填入名单后警示消失', await until('警示消失', async () => (await warningCount(adminPage)) === 0));
  check('填入的名单已落库',
    await until('名单落库', async () => settingValue('email_whitelist_domains') === 'qq.com, 163.com'));

  // 刷新后仍与库一致（不是只在内存里）。
  await gotoAdminSecurity(adminPage, '邮箱后缀白名单');
  check('刷新后开关仍为开',
    (await settingsCard(adminPage, '邮箱后缀白名单').locator('button[role="switch"]').getAttribute('aria-checked')) === 'true');
  check('刷新后名单仍与库一致',
    (await settingsSection(adminPage, '邮箱后缀白名单').locator('textarea').inputValue()) === 'qq.com, 163.com');
  check('刷新后无空名单警示', await warningCount(adminPage) === 0);
  check('后台控制台没有错误', adminErrors.length === 0, adminErrors.slice(0, 3).join(' | '));

  // 关掉两个开关，把库还原成"没开过"的状态（还原由 restoreSettings 兜底）。
  // 按当前 aria-checked 决定是否点击：前面刚刷新过页面，硬点一下有可能把
  // 已经是 false 的开关又打开。
  for (const [title, key] of [['邮箱后缀白名单', 'enable_email_whitelist'], ['Gmail多别名限制', 'block_gmail_aliases']]) {
    const sw = settingsCard(adminPage, title).locator('button[role="switch"]');
    if ((await sw.getAttribute('aria-checked')) === 'true') await sw.click();
    await until(`${key} 关闭落库`, async () => settingValue(key) === 'false');
  }

  /* ============ 7. 收尾断言 ============ */
  restoreSettingsOnce();
  cleanup();
  check('种子账号已清零',
    Number(q1(`select count(*) as n from User where username like '${PREFIX}%'`).n) === 0);
  check('种子验证码已清零',
    Number(q1(`select count(*) as n from VerificationCode where email like 'zz-ep%' or email like 'zzep%'`).n) === 0);
  const leftover = TOUCHED_KEYS.filter((key) => {
    const expected = savedSettings.get(key);
    const actual = settingValue(key);
    return (expected === null ? actual !== null : actual !== expected);
  });
  check('设置键集还原成跑之前的样子', leftover.length === 0, JSON.stringify(leftover));

  const uhdConfigAfter = fs.existsSync(uhdConfigPath) ? fs.readFileSync(uhdConfigPath, 'utf8') : null;
  check('后台自动保存没有改动上游配置文件', uhdConfigAfter === uhdConfigBefore);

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

/** `process.exit()` 不跑 `.finally()`，所以浏览器句柄与还原都必须在 exit 之前完成。 */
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
    // Playwright 的 Call log 只说"在等谁"，不说"在哪个页面等"。同一个脚本在
    // verify 里偶发超时，页面 URL 是区分「注册页没水合」还是「后台设置页没渲染
    // 出卡片」的唯一线索，所以崩溃时把所有还开着的页面打出来。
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
