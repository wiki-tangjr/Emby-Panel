/**
 * 自动邮件提醒（`enable_email_alerts`）E2E —— lib/email-alerts.ts + /api/admin/email-alerts。
 *
 * 背景：后台「邮箱设置 → 通知与测试 → 邮件提醒功能」此前是**死开关**：界面承诺
 * 「开启后用户订阅即将到期（7天内）或流量不足（低于20%）时会收到邮件通知」，
 * 但没有任何定时任务读这个键，只有运营者手动去通知中心点发送才会发。接线后由
 * 小时级 sweep 自动执行，本脚本守住接线之后的真实行为：
 *
 * - 关就是关：键不存在 / 为 false 时 `enabled=false`，其余计数全 0，不选人不发信
 *   也不写审计行（后台渲染是 `=== 'true'`，与 tg_notify_* 的 `!== 'false'` 口径相反）；
 * - 开后：到期窗口内 / 流量剩余 <20% 的种子用户真的收到邮件（SMTP 未配置时落盘
 *   `.mail-spool`，与 email-template-theme-e2e 同一观测点），并写 `NotifyLog(sent)`；
 * - 未绑邮箱只计数（skippedNoEmail）、管理员豁免、超窗用户不命中；
 * - **二次扫描全被去重且不新增审计行** —— 这是本轮设计的核心：定时器必须在投递前
 *   自行去重，不能把 runNotification 的 per-attempt 日志（含 skipped）挂上小时级循环，
 *   否则每个已通知用户每小时多一行「N 小时内已发送过」，审计表被自己的去重记录淹没；
 * - 静默期与手动通知**共享**（同一个 template+channel+status='sent' 口径）；
 * - 自动提醒用的是运营者在通知中心编辑的同一套模板（改 `notify_traffic_low_body`
 *   后 sweep 发出来的就是改后的文案，不存在第二份硬编码）；
 * - 手动杠杆把操作人记进 `sentBy`（定时器那条路径为 null = 系统自动）；
 * - 发送记录接口回传完整模板标签表（含 TG 事件 / 安全通知），按这些模板能筛得出来，
 *   且每行带服务端解析的 `templateLabel`（此前前端二元三元式把非 expiring 行全显示成「已到期」）；
 * - 后台 UI：开关状态与库值一致、卡片文案里的 7天/20% 与接口回传的 window 一致、
 *   「立即扫描邮件提醒」按钮两种结果都有明确 toast（含"开关未开启"这条）。
 *
 * 人群选择是**全库**的（这是产品语义，不是测试缺陷），所以计数断言一律用
 * 「≥ 种子数」或对种子 id 做精确断言，不对全库总数做等值断言；跑前会报告库里
 * 有多少非种子用户命中窗口（其中带邮箱的会被真实发信，属正常行为）。
 *
 * 需要 127.0.0.1:5001 上的 dev server，且 SMTP 未配置（否则会真发外网邮件）。
 * 运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *     node --no-warnings scripts/email-alerts-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { inspectMailTestSink } from './lib/mail-test-sink.mjs';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { installTelegramSettingsGuards } from './lib/telegram-settings.mjs';
import { gotoResilient } from './lib/dev-nav.mjs';
import { assertTimerRegistered } from './lib/timer-runtime.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = process.env.PANEL_PROJECT_ROOT || process.cwd();
const SPOOL = process.env.MAIL_SPOOL_DIR || path.join(ROOT, '.mail-spool');
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

const PREFIX = 'zz-ea-';
const PASS = 'EaNotify2026!';
const FAKE_HASH = '$2a$08$fakefakefakefakefakefakefakefakefakefakefakefakefakefa';
const DAY = 86_400_000;
/** 与 lib/notify.ts 的 LIFECYCLE_* 逐字一致：界面写的承诺就是这两个数。 */
const EXPIRY_DAYS = 7;
const LOW_RATIO = 0.2;
/** 自定义模板标记：证明 sweep 用的是运营者编辑后的模板而非第二份硬编码。 */
const MARKER = 'MARKER-ZZEA-7788';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
// dev server 会并发写同一个库；没有 busy_timeout 时 SQLite 直接抛 database is locked。
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let activeBrowser = null;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/** 不计入断言的说明行：用于「观测点不存在所以这条测不了」，不能伪装成绿。 */
function note(name, detail = '') {
  console.log(`note ${name}${detail ? ' :: ' + detail : ''}`);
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

/* ------------------------------- HTTP ------------------------------- */
async function call(p, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = `token=${cookie}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + p, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
/**
 * dev 编译期噪声的判据：**响应体不是 JSON**。
 *
 * `call()` 会把解析失败的原始文本原样留在 `data` 里，所以"不是 JSON"意味着
 * 我们拿到的是 Next 编译中途的东西，而不是任何 route handler 的真实输出：
 *   - HTML 错误页（实测并发冷编译窗口会返回 404 + 完整 HTML 文档，24 发中 2 次）；
 *   - 空 body（`JSON.parse('')` 抛的正是 `Unexpected end of JSON input`）；
 *   - 500 + `SyntaxError: Unexpected end of JSON input`：Next dev renderer 在负载下
 *     写 `.next` 产物时的已知间歇故障，同一 URL 下一次就正常
 *     （scripts/passkey-ui-check.mjs:372 有同类记录）。
 *
 * 反过来，**只要 body 是 JSON 就照原样返回**——包括我们自己路由的 500
 * `{"error": ...}`，那是真故障，重试只会把红洗成绿。
 */
function isCompileNoise(res) {
  return typeof res.data === 'string';
}

async function callRetry(p, options, attempts = 5) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await call(p, options);
    if (!isCompileNoise(res) || attempt >= attempts) return res;
    console.log(`retry(${attempt}) ${p}: dev server recompiling (status=${res.status})`);
    await sleep(1200 * attempt);
  }
}

/**
 * 跑前预热：dev 按路由惰性编译，冷编译 0.4-1s，且 Next 在这个窗口写 `.next`
 * 会间歇抛 SyntaxError，让**首个**请求吃到 500（本脚本 2026-09-19 实测：
 * `/api/admin/email-alerts` 首编译 808ms → 500，紧接的同一请求 46ms → 403）。
 * 匿名空 POST 只触发编译并返回 403，不写库、不发信，是安全的探针。
 * 预热放在 seed 之前：它必须早于任何会打这个端点的断言。
 *
 * 末段那三条 admin 端点也要预热，原因见 `subscription-switch-policy-e2e.mjs`
 * 的 `warmRoutes()`：设置页的自动保存是**两条 POST**（site-config + uhd-config），
 * 浏览器第一次打上去正好撞冷编译 → 请求体被冲掉 → 500 → 前端记
 * `console.error('Auto-save failed')`。本脚本同时断言「后台页面无 console 报错」
 * 与「后台页面无 4xx/5xx 响应」，所以那个 500 会**同时**打红两条。
 *
 * **只能用匿名 POST**（`call` 默认不带 cookie）：`/api/admin/uhd-config` 的 POST
 * 即使 body 为空也会 `fs.writeFileSync` 把 `config/uhd.json` 整个清空 —— 带管理员
 * cookie 预热等于亲手删掉运营者配好的上游地址与凭据。匿名请求在 `requireAdmin()`
 * 处就 403 返回，根本走不到写文件那一行。
 */
async function warmRoutes() {
  await callRetry('/api/admin/email-alerts', { method: 'POST' });
  await callRetry('/api/admin/site-config', { method: 'POST', body: {} });
  await callRetry('/api/admin/uhd-config', { method: 'POST', body: {} });
}
async function login(username, password) {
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

/* ------------------------------- 设置键 ------------------------------- */
const TOUCHED_KEYS = [
  'enable_email_alerts', 'notify_dedup_hours', 'site_url',
  'notify_expiring_subject', 'notify_expiring_body',
  'notify_traffic_low_subject', 'notify_traffic_low_body',
];
const savedSettings = new Map();
for (const key of TOUCHED_KEYS) {
  const row = q1('select value, isPublic from SystemSetting where key = ?', key);
  savedSettings.set(key, row ? { value: row.value, isPublic: row.isPublic } : null);
}
function upsertSetting(key, value, isPublic = 0) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, ?)
     on conflict(key) do update set value = excluded.value, isPublic = excluded.isPublic`,
    key, value, isPublic,
  );
}
function deleteSetting(key) { run('delete from SystemSetting where key = ?', key); }
let settingsRestored = false;
function restoreSettings() {
  if (settingsRestored) return;
  settingsRestored = true;
  for (const [key, original] of savedSettings) {
    if (original === null) deleteSetting(key);
    else upsertSetting(key, original.value, original.isPublic);
  }
}
// 被 SIGINT / SIGTERM 打断时也要还原：installTelegramSettingsGuards 本质是
// 「退出/信号兜底跑一次 restore」的通用 helper（user-lifecycle-e2e 同样这样用）。
installTelegramSettingsGuards(restoreSettings, {
  asyncTeardown: async () => { if (activeBrowser) await activeBrowser.close().catch(() => {}); },
});

/* ------------------------------- 种子 / 清理 ------------------------------- */
/** 子表列名不统一（userId / inviteeId / usedBy），所以按表给列名。 */
const CHILD_TABLES = [
  ['NotifyLog', 'userId'], ['Session', 'userId'], ['InviteCode', 'ownerId'],
  ['Order', 'userId'], ['WithdrawRequest', 'userId'], ['CommissionLog', 'inviterId'],
  ['TelegramBindToken', 'userId'], ['SecurityEvent', 'userId'],
  ['SecurityChallenge', 'userId'], ['SecurityFlow', 'userId'], ['Passkey', 'userId'],
];
const seededIds = [];
function seedUser(username, fields = {}) {
  run(
    `insert into User
       (username, email, password, role, balance, commissionBalance, autoRenew,
        telegramId, expireDate, trafficLimit, trafficUsed, trafficResetDay, planId,
        createdAt, updatedAt)
     values (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?,
             strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    username,
    fields.email === undefined ? `${username}@t.local` : fields.email,
    fields.passwordHash ?? FAKE_HASH,
    fields.role ?? 'user',
    fields.balance ?? 0,
    fields.commissionBalance ?? 0,
    fields.telegramId ?? null,
    fields.expireDate ?? null,
    fields.trafficLimit ?? null,
    fields.trafficUsed ?? null,
    fields.trafficResetDay ?? null,
    fields.planId ?? null,
  );
  const id = Number(q1('select id from User where username = ?', username).id);
  seededIds.push(id);
  return id;
}
function cleanup() {
  const ids = qa('select id from User where username like ?', `${PREFIX}%`).map((r) => Number(r.id));
  for (const id of [...new Set([...ids, ...seededIds])]) {
    for (const [table, column] of CHILD_TABLES) run(`delete from "${table}" where "${column}" = ?`, id);
    run('delete from "CommissionLog" where "inviteeId" = ?', id);
    run('delete from "CouponUsage" where "userId" = ?', id);
  }
  run('delete from User where username like ?', `${PREFIX}%`);
  run('delete from NotifyLog where userId not in (select id from User)');
  // 只清自己产生的落盘邮件（.mail-spool 里还有别的脚本 / 真实验证码的存档）。
  if (fs.existsSync(SPOOL)) {
    for (const file of fs.readdirSync(SPOOL)) {
      if (file.includes(PREFIX)) fs.rmSync(path.join(SPOOL, file), { force: true });
    }
  }
  restoreSettings();
}

/* ------------------------------- spool 观测 ------------------------------- */
const sanitize = (v) => v.replace(/[^a-zA-Z0-9._@-]/g, '_');
function spoolFiles(email) {
  if (!fs.existsSync(SPOOL)) return [];
  const suffix = `-${sanitize(email)}.json`;
  return fs.readdirSync(SPOOL).filter((f) => f.endsWith(suffix)).sort();
}
function readSpool(email, index = -1) {
  const files = spoolFiles(email);
  const name = files[index < 0 ? files.length + index : index];
  return name ? JSON.parse(fs.readFileSync(path.join(SPOOL, name), 'utf8')) : null;
}
/** 发信是 await 的，但落盘 fs 写有微秒级延迟，轮询比 sleep 稳。 */
async function waitForSpool(email, { count = 1, timeout = 20000 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (spoolFiles(email).length >= count) return readSpool(email);
    if (Date.now() >= deadline) return null;
    await sleep(120);
  }
}

/* ------------------------------- 库里的人群 ------------------------------- */
function dbCandidates(now = Date.now()) {
  const rows = qa(
    `select id, username, email, expireDate, trafficLimit, trafficUsed
       from User where role <> 'admin'`,
  );
  const expiring = rows.filter((u) => u.expireDate != null && u.expireDate > now && u.expireDate <= now + EXPIRY_DAYS * DAY);
  const low = rows.filter((u) => {
    const limitMb = (u.trafficLimit || 0) * 1024;
    return limitMb > 0 && Math.min(1, Math.max(0, (u.trafficUsed || 0) / limitMb)) >= 1 - LOW_RATIO;
  });
  return { expiring, low, all: [...expiring, ...low] };
}
function logRowsFor(ids) {
  if (!ids.length) return [];
  return qa(
    `select id, userId, template, channel, status, target, subject, message, sentBy
       from NotifyLog where userId in (${ids.map(() => '?').join(',')}) order by id`,
    ...ids,
  );
}

/* ====================================================================== */
async function main() {
  // 上游零触达闸门必须**先于一切**装上：本脚本末段会用浏览器打开 /admin/settings，
  // 那个页面挂载时就会打 /api/admin/uhd-status，而它是服务端**直调上游**
  // （GET https://www.uhdnow.com/api/v1/owner/member）—— 2026-09-19 实测日志里
  // 出现了两条真实上游请求，违反零触达铁律。种子与浏览器都在闸门之后进行。
  const releaseUpstreamBlock = acquireUpstreamBlock('email-alerts-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();
  await warmRoutes();

  const ping = await call('/api/ping');
  check('dev server 存活', ping.status === 200 && ping.data?.ok === true, `status=${ping.status}`);
  if (ping.status !== 200) throw new Error('dev server 不可用，后续断言无意义');

  const sink = inspectMailTestSink((key) => q1('select value from SystemSetting where key = ?', key)?.value);
  check('本地邮件观测点安全', sink.safe, sink.detail);
  if (!sink.safe) throw new Error('拒绝向未验证的邮件服务器发送测试邮件');

  const adminLogin = await login(ADMIN_USER, ADMIN_PASS);
  check('管理员登录成功', adminLogin.status === 200 && Boolean(adminLogin.cookieToken), `status=${adminLogin.status}`);
  const adminCookie = adminLogin.cookieToken;

  const now = Date.now();
  const pre = dbCandidates(now);
  const foreignWithEmail = pre.all.filter((u) => String(u.email || '').trim() && !u.username.startsWith(PREFIX));
  console.log(`info 跑前库内命中窗口：到期 ${pre.expiring.length} 人 / 流量不足 ${pre.low.length} 人，`
    + `其中带邮箱 ${foreignWithEmail.length} 人（带邮箱的会被真实落盘，属正常行为）`);

  // 上一次跑测若被强杀，spool 里会留着 PREFIX 的残件，「扫描前没有历史落盘」就假红。
  if (fs.existsSync(SPOOL)) {
    for (const file of fs.readdirSync(SPOOL)) {
      if (file.includes(PREFIX)) fs.rmSync(path.join(SPOOL, file), { force: true });
    }
  }

  /* --- 种子：覆盖每一种命中 / 不命中 --- */
  const expUser = `${PREFIX}exp`;
  const expEmail = `${expUser}@t.local`;
  const expId = seedUser(expUser, { email: expEmail, expireDate: now + 2 * DAY, trafficLimit: 100, trafficUsed: 1024, trafficResetDay: 1 });

  const trafficUser = `${PREFIX}traffic`;
  const trafficEmail = `${trafficUser}@t.local`;
  // 100 GB 上限用掉 90 GB → 剩余 10% < 20% → 命中流量提醒（单位：limit=GB、used=MB）。
  const trafficId = seedUser(trafficUser, { email: trafficEmail, expireDate: now + 200 * DAY, trafficLimit: 100, trafficUsed: 90 * 1024, trafficResetDay: 15 });

  const bothUser = `${PREFIX}both`;
  const bothEmail = `${bothUser}@t.local`;
  const bothId = seedUser(bothUser, { email: bothEmail, expireDate: now + 3 * DAY, trafficLimit: 50, trafficUsed: 49 * 1024 });

  const noEmailUser = `${PREFIX}nomail`;
  const noEmailId = seedUser(noEmailUser, { email: null, expireDate: now + 2 * DAY, trafficLimit: 10, trafficUsed: 9 * 1024 });

  const adminSeed = `${PREFIX}admin`;
  const adminSeedEmail = `${adminSeed}@t.local`;
  const adminSeedId = seedUser(adminSeed, { email: adminSeedEmail, role: 'admin', expireDate: now + 2 * DAY, trafficLimit: 10, trafficUsed: 10 * 1024 });

  const farUser = `${PREFIX}far`;
  const farEmail = `${farUser}@t.local`;
  // 到期在窗口外（40 天）且流量充足（1%）：两类提醒都不该命中。
  const farId = seedUser(farUser, { email: farEmail, expireDate: now + 40 * DAY, trafficLimit: 100, trafficUsed: 1024 });

  const edgeUser = `${PREFIX}edge`;
  const edgeEmail = `${edgeUser}@t.local`;
  // 恰好 80% 已用 = 剩余 20%：`>= 1 - ratio` 是闭区间，应当命中（边界不能靠运气）。
  const edgeId = seedUser(edgeUser, { email: edgeEmail, expireDate: now + 300 * DAY, trafficLimit: 100, trafficUsed: 80 * 1024 });

  const plainUser = `${PREFIX}plain`;
  seedUser(plainUser, { passwordHash: await bcrypt.hash(PASS, 8), email: `${plainUser}@t.local` });
  const plainLogin = await login(plainUser, PASS);
  check('普通账号登录成功（用于权限断言）', plainLogin.status === 200 && Boolean(plainLogin.cookieToken), `status=${plainLogin.status}`);

  const seeded = [expId, trafficId, bothId, noEmailId, adminSeedId, farId, edgeId];
  const sweep = (cookie = adminCookie) => callRetry('/api/admin/email-alerts', { method: 'POST', cookie });

  /* --- 1. 权限 --- */
  const anon = await callRetry('/api/admin/email-alerts', { method: 'POST' });
  check('匿名打扫描端点被拒 401', anon.status === 401, `status=${anon.status}`);
  const asUser = await callRetry('/api/admin/email-alerts', { method: 'POST', cookie: plainLogin.cookieToken });
  check('普通用户打扫描端点被拒 403', asUser.status === 403, `status=${asUser.status}`);
  check('被拒时不写任何审计行', logRowsFor(seeded).length === 0, `rows=${logRowsFor(seeded).length}`);

  /* --- 2. 开关关闭（键不存在 = 关，界面渲染就是 === 'true'） --- */
  deleteSetting('enable_email_alerts');
  let res = await sweep();
  check('开关缺失时返回 200', res.status === 200 && res.data?.success === true, `${res.status} ${JSON.stringify(res.data).slice(0, 200)}`);
  check('开关缺失时 enabled=false', res.data?.enabled === false, `enabled=${res.data?.enabled}`);
  check('关时计数全 0（不是"扫了但没人合格"）',
    ['scanned', 'expirySent', 'trafficSent', 'skippedNoEmail', 'deduped', 'failures']
      .every((k) => res.data?.[k] === 0), JSON.stringify(res.data));
  check('关时回传窗口阈值供前端解释', res.data?.window?.expiryDays === EXPIRY_DAYS && res.data?.window?.trafficLowRatio === LOW_RATIO,
    JSON.stringify(res.data?.window));
  check('关时如实报告 SMTP 配置状态', res.data?.smtpConfigured === (sink.mode === 'capture'), `smtpConfigured=${res.data?.smtpConfigured} sink=${sink.mode}`);
  check('关时不落盘任何邮件', spoolFiles(expEmail).length === 0 && spoolFiles(trafficEmail).length === 0);
  check('关时不写审计行', logRowsFor(seeded).length === 0, `rows=${logRowsFor(seeded).length}`);

  upsertSetting('enable_email_alerts', 'false');
  res = await sweep();
  check("显式 'false' 同样不生效", res.data?.enabled === false && res.data?.scanned === 0, JSON.stringify(res.data));

  /* --- 3. 打开开关：自定义流量模板，证明自动提醒用的是运营者编辑的那一份 --- */
  upsertSetting('enable_email_alerts', 'true');
  upsertSetting('notify_dedup_hours', '24');
  upsertSetting('site_url', 'https://panel.test', 1);
  upsertSetting(
    'notify_traffic_low_body',
    `${MARKER} {username} 已用 {traffic_used} / {traffic_limit}，剩余 {traffic_remaining}（{reset_day}），前往：{renew_url}`,
  );

  const beforeSweep1 = spoolFiles(expEmail).length + spoolFiles(trafficEmail).length;
  check('扫描前种子邮箱没有历史落盘', beforeSweep1 === 0, `before=${beforeSweep1}`);

  res = await sweep();
  check('开关打开后扫描返回 200', res.status === 200 && res.data?.success === true, `${res.status} ${JSON.stringify(res.data).slice(0, 200)}`);
  check('开关打开后 enabled=true', res.data?.enabled === true, `enabled=${res.data?.enabled}`);
  const s1 = res.data || {};
  // 下限而非等值：人群选择是全库的，库里若恰有外部用户落进窗口会一起被发。
  // 到期组带邮箱的种子只有 exp / both（nomail 无邮箱、admin 豁免、far 与 edge 超窗）。
  check('到期提醒至少发出 2 封', s1.expirySent >= 2, `expirySent=${s1.expirySent}`);
  check('流量提醒至少发出 3 封（traffic / both / edge）', s1.trafficSent >= 3, `trafficSent=${s1.trafficSent}`);
  check('未绑邮箱被计数而非失败', s1.skippedNoEmail >= 1 && s1.failures === 0,
    `skippedNoEmail=${s1.skippedNoEmail} failures=${s1.failures}`);
  check('scanned 覆盖到期与流量两组的并集', s1.scanned >= 5, `scanned=${s1.scanned}`);
  check('首轮无去重（deduped=0）', s1.deduped === 0, `deduped=${s1.deduped}`);

  /* --- 4. 到期邮件：内容、审计行、脱敏、操作人 --- */
  const expMail = await waitForSpool(expEmail);
  check('到期用户收到邮件（落盘）', Boolean(expMail), expMail ? expMail.subject : 'no spool');
  check('到期邮件标题走默认模板并含站点名',
    String(expMail?.subject ?? '').includes('视屿影业') && String(expMail?.subject ?? '').includes('即将到期'),
    expMail?.subject);
  const expHtml = String(expMail?.html ?? '');
  check('到期邮件正文变量已渲染（无残留占位符）', !expHtml.includes('{username}') && !expHtml.includes('{days_left}'), expHtml.slice(0, 200));
  check('到期邮件含用户名', expHtml.includes(expUser), expHtml.slice(0, 200));
  check('到期邮件含剩余天数 2', /剩余 2 天/.test(expHtml), expHtml.replace(/\s+/g, ' ').slice(0, 220));
  check('到期邮件含续费地址（site_url 拼接）', expHtml.includes('https://panel.test/user/subscription'));
  // 外壳是 <div> 结构而非完整 <html> 文档（lib/email-template.ts），指纹按当前
  // 所选主题取，与 email-template-theme-e2e 的 CHROME 表逐字一致。
  const theme = String(q1("select value from SystemSetting where key = 'email_template_theme'")?.value ?? 'modern').trim();
  const CHROME = {
    modern: ['background-color: #f9f9f9', 'linear-gradient(135deg, #f4a259 0%, #ff8e4a 46%, #3e8cff 100%)'],
    classic: ['border-bottom: 2px solid #333'],
    dark: ['background-color: #1a1a1a', 'color: #f4a259'],
  };
  for (const marker of CHROME[theme] || CHROME.modern) {
    check(`到期邮件套了 ${theme} 主题外壳（指纹「${marker.slice(0, 30)}…」）`, expHtml.includes(marker), expHtml.slice(0, 140));
  }
  check('到期邮件外壳署名含站点名（不是无品牌匿名信）', expHtml.includes('<h1') && expHtml.includes('视屿影业'), expHtml.slice(0, 160));

  const expLogs = logRowsFor([expId]).filter((r) => r.template === 'expiring');
  check('到期提醒写入 1 行审计', expLogs.length === 1, `rows=${expLogs.length}`);
  check('审计行状态为 sent', expLogs[0]?.status === 'sent', expLogs[0]?.status);
  check('审计行 target 已脱敏', String(expLogs[0]?.target ?? '').includes('***') && !String(expLogs[0]?.target ?? '').includes(expEmail), expLogs[0]?.target);
  check('手动扫描把操作人记进 sentBy（定时器路径为 null）', expLogs[0]?.sentBy != null, `sentBy=${expLogs[0]?.sentBy}`);
  check('审计行记录了渲染后的标题', String(expLogs[0]?.subject ?? '').includes('即将到期'), expLogs[0]?.subject);

  /* --- 5. 流量邮件：自定义模板生效 + 单位换算 --- */
  const trafficMail = await waitForSpool(trafficEmail);
  check('流量不足用户收到邮件（落盘）', Boolean(trafficMail), trafficMail ? trafficMail.subject : 'no spool');
  const trafficHtml = String(trafficMail?.html ?? '');
  check('流量邮件用的是运营者编辑后的模板（无第二份硬编码）', trafficHtml.includes(MARKER), trafficHtml.slice(0, 200));
  check('流量邮件按 GB/MB 换算渲染已用量', trafficHtml.includes('已用 90.00 GB / 100 GB'), trafficHtml.replace(/\s+/g, ' ').slice(0, 220));
  check('流量邮件渲染剩余百分比', trafficHtml.includes('剩余 10.0%'), trafficHtml.replace(/\s+/g, ' ').slice(0, 220));
  check('流量邮件渲染重置日', trafficHtml.includes('每月 15 日重置'), trafficHtml.replace(/\s+/g, ' ').slice(0, 220));
  check('流量提醒写入审计行且模板名正确',
    logRowsFor([trafficId]).some((r) => r.template === 'traffic_low' && r.status === 'sent'),
    JSON.stringify(logRowsFor([trafficId]).map((r) => `${r.template}/${r.status}`)));

  /* --- 6. 命中 / 不命中的边界 --- */
  check('两类都命中的用户各收到一封（两个独立事实，不合并）',
    spoolFiles(bothEmail).length === 2 && logRowsFor([bothId]).length === 2,
    `spool=${spoolFiles(bothEmail).length} rows=${logRowsFor([bothId]).length}`);
  check('未绑邮箱用户没有审计行（只计数，不刷 skipped）', logRowsFor([noEmailId]).length === 0, `rows=${logRowsFor([noEmailId]).length}`);
  check('管理员账号豁免（不该收到会员提醒）',
    spoolFiles(adminSeedEmail).length === 0 && logRowsFor([adminSeedId]).length === 0,
    `spool=${spoolFiles(adminSeedEmail).length} rows=${logRowsFor([adminSeedId]).length}`);
  check('窗口外 + 流量充足的用户不被打扰',
    spoolFiles(farEmail).length === 0 && logRowsFor([farId]).length === 0,
    `spool=${spoolFiles(farEmail).length}`);
  check('恰好剩余 20% 命中流量提醒（闭区间边界）',
    spoolFiles(edgeEmail).length === 1 && logRowsFor([edgeId]).some((r) => r.template === 'traffic_low'),
    `spool=${spoolFiles(edgeEmail).length} rows=${logRowsFor([edgeId]).length}`);

  /* --- 7. 二次扫描：全被去重，且审计行不新增（本轮设计的核心） --- */
  const rowsAfter1 = logRowsFor(seeded).length;
  res = await sweep();
  const s2 = res.data || {};
  check('二次扫描返回 200', res.status === 200 && res.data?.success === true, `${res.status}`);
  check('二次扫描不再发送', s2.expirySent === 0 && s2.trafficSent === 0, `expiry=${s2.expirySent} traffic=${s2.trafficSent}`);
  check('二次扫描把静默期内的用户计入 deduped', s2.deduped >= 5, `deduped=${s2.deduped}`);
  check('二次扫描人群仍然一致（scanned 不掉）', s2.scanned >= 5, `scanned=${s2.scanned}`);
  const rowsAfter2 = logRowsFor(seeded).length;
  check('二次扫描不新增审计行（去重在投递前判，不写 skipped 垃圾行）',
    rowsAfter2 === rowsAfter1, `before=${rowsAfter1} after=${rowsAfter2}`);
  check('二次扫描不新增落盘邮件', spoolFiles(expEmail).length === 1 && spoolFiles(bothEmail).length === 2,
    `exp=${spoolFiles(expEmail).length} both=${spoolFiles(bothEmail).length}`);

  /* --- 8. 静默期与手动通知共享 --- */
  res = await callRetry('/api/admin/notify', {
    method: 'POST', cookie: adminCookie,
    body: { template: 'expiring', channels: ['email'], userIds: [expId] },
  });
  check('手动重发同一模板被静默期挡下', res.data?.sent === 0 && res.data?.skipped === 1, JSON.stringify({ s: res.data?.sent, k: res.data?.skipped }));
  check('手动跳过原因写明静默期', res.data?.skippedReasons?.['24 小时内已发送过，自动跳过'] === 1, JSON.stringify(res.data?.skippedReasons));
  check('手动跳过仍写审计行（这是手动批量的既定口径）',
    logRowsFor([expId]).filter((r) => r.template === 'expiring').length === 2,
    `rows=${logRowsFor([expId]).filter((r) => r.template === 'expiring').length}`);

  res = await callRetry('/api/admin/notify', {
    method: 'POST', cookie: adminCookie,
    body: { template: 'expiring', channels: ['email'], userIds: [expId], force: true },
  });
  check('force=true 可越过静默期', res.data?.sent === 1, JSON.stringify({ s: res.data?.sent, f: res.data?.failed }));
  check('force 重发真的落盘第二封', (await waitForSpool(expEmail, { count: 2 })) !== null, `spool=${spoolFiles(expEmail).length}`);
  // 手动 force 之后，sweep 也应当继续把它算作"已通知"（同一张表、同一口径）。
  res = await sweep();
  check('手动发过的用户在 sweep 里同样被去重', (res.data?.expirySent ?? 0) === 0 && (res.data?.deduped ?? 0) >= 5,
    `expiry=${res.data?.expirySent} deduped=${res.data?.deduped}`);

  /* --- 9. 静默期改成 0：立刻可以再发（证明去重确实读这个键） --- */
  upsertSetting('notify_dedup_hours', '0');
  res = await sweep();
  const s3 = res.data || {};
  check('dedupHours=0 时不再去重', s3.deduped === 0 && s3.expirySent >= 2, `deduped=${s3.deduped} expirySent=${s3.expirySent}`);
  check('dedupHours=0 时确实又发了一批', spoolFiles(bothEmail).length === 4, `both=${spoolFiles(bothEmail).length}`);
  upsertSetting('notify_dedup_hours', '24');

  /* --- 10. 模板恢复默认后 sweep 仍工作（不依赖被改过的文案） --- */
  deleteSetting('notify_traffic_low_body');
  run("delete from NotifyLog where userId in (" + seeded.map(() => '?').join(',') + ")", ...seeded);
  for (const email of [expEmail, trafficEmail, bothEmail, edgeEmail]) {
    for (const f of spoolFiles(email)) fs.rmSync(path.join(SPOOL, f), { force: true });
  }
  res = await sweep();
  check('模板恢复默认后扫描仍成功', res.data?.success === true && res.data?.expirySent >= 2, JSON.stringify(res.data));
  const defaultTraffic = await waitForSpool(trafficEmail);
  check('默认流量模板含标记之外的既定文案',
    String(defaultTraffic?.html ?? '').includes('流量用尽后播放将受限') && !String(defaultTraffic?.html ?? '').includes(MARKER),
    String(defaultTraffic?.html ?? '').replace(/\s+/g, ' ').slice(0, 200));

  /* --- 11. 发送记录接口：标签表 + 按模板筛选 --- */
  res = await callRetry('/api/admin/notify/logs?page=1&pageSize=100', { cookie: adminCookie });
  check('发送记录接口 200', res.status === 200 && Array.isArray(res.data?.list), `status=${res.status}`);
  const labels = res.data?.templateLabels || {};
  check('回传完整模板标签表（含 TG 事件与安全通知）',
    ['expiring', 'expired', 'traffic_low', 'user_expiry', 'admin_order', 'security_code', 'telegram_bind']
      .every((k) => typeof labels[k] === 'string' && labels[k].length > 0), JSON.stringify(labels).slice(0, 240));
  const trafficRow = res.data.list.find((r) => r.template === 'traffic_low');
  check('流量提醒行的标签由服务端解析', trafficRow?.templateLabel === '流量不足提醒', trafficRow?.templateLabel);
  const expiringRow = res.data.list.find((r) => r.template === 'expiring');
  check('到期提醒行的标签正确（不再被二元三元式误判成「已到期」)', expiringRow?.templateLabel === '即将到期提醒', expiringRow?.templateLabel);

  res = await callRetry('/api/admin/notify/logs?template=traffic_low&pageSize=100', { cookie: adminCookie });
  check('按 traffic_low 筛选可用', res.status === 200 && res.data.list.length >= 3
    && res.data.list.every((r) => r.template === 'traffic_low'), `n=${res.data?.list?.length}`);
  // TG 事件行在库里未必存在（tg_bot_token 为空时一条都写不出来），空集合会让
  // `every` 无条件为真。所以直接种一行 user_expiry，把"筛得出 / 不串到别的模板"
  // 两个方向都钉死——这正是此前白名单只有 3 个可编辑模板时永远筛不出的那类行。
  run(
    `insert into NotifyLog (userId, template, channel, target, subject, content, status, message, createdAt)
     values (?, 'user_expiry', 'telegram', '99***00', '到期提醒（Telegram）', 'zz-ea synthetic row', 'sent', 'ok',
             strftime('%s','now')*1000)`,
    expId,
  );
  res = await callRetry('/api/admin/notify/logs?template=user_expiry&pageSize=100', { cookie: adminCookie });
  check('TG 事件模板也能筛（此前白名单只有 3 个可编辑模板）',
    res.status === 200 && res.data.list.length >= 1 && res.data.list.every((r) => r.template === 'user_expiry'),
    `status=${res.status} n=${res.data?.list?.length}`);
  res = await callRetry('/api/admin/notify/logs?template=traffic_low&pageSize=100', { cookie: adminCookie });
  check('按模板筛选不串到 TG 事件行', res.data.list.every((r) => r.template === 'traffic_low'),
    JSON.stringify(res.data.list.map((r) => r.template)));

  res = await callRetry('/api/admin/notify/logs?template=__nope__&pageSize=100', { cookie: adminCookie });
  check('未知模板筛选被忽略而不是拼进 where（返回全量而非报错）',
    res.status === 200 && new Set(res.data.list.map((r) => r.template)).size >= 2,
    `status=${res.status} templates=${JSON.stringify([...new Set(res.data.list.map((r) => r.template))])}`);
  res = await callRetry(`/api/admin/notify/logs?query=${encodeURIComponent(PREFIX)}&pageSize=100`, { cookie: adminCookie });
  check('按用户名搜索能定位种子记录', res.data?.list?.length >= 3 && res.data.list.every((r) => String(r.username).startsWith(PREFIX)),
    `n=${res.data?.list?.length}`);

  /* --- 12. 后台 UI：开关状态、承诺文案、立即扫描按钮 --- */
  upsertSetting('enable_email_alerts', 'true');
  activeBrowser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    // --no-proxy-server 不是可选项：这台机器开着系统代理，Chromium 会继承而 Node 侧 fetch 不会，
    // 于是同一个脚本会"接口都通、页面偶发卡死"。
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const ctx = await activeBrowser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const loginRes = await ctx.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  if (loginRes.status() !== 200) throw new Error(`管理员登录失败：${loginRes.status()}`);
  const setCookie = (await loginRes.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  const tokenCookie = setCookie.find((h) => h.value.startsWith('token='));
  const token = tokenCookie?.value.split(';')[0].replace(/^token=/, '');
  if (!token) throw new Error('管理员登录没有下发 token cookie');
  await ctx.addCookies([{ name: 'token', value: token, domain: new URL(BASE).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }]);

  const page = await ctx.newPage();
  const consoleErrors = [];
  const BENIGN = /favicon|Download the React DevTools|404 \(Not Found\)|net::ERR_ABORTED/i;
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text().slice(0, 160);
    if (!BENIGN.test(text)) consoleErrors.push(text);
  });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));
  // 只盯 API：静态资源 404 / dev 的 HMR 探测不属于本用例的回归面。
  const serverErrors = [];
  page.on('response', (r) => {
    const url = r.url().replace(BASE, '');
    if (r.status() >= 400 && url.startsWith('/api/')) serverErrors.push(`${r.status()} ${url}`);
  });

  // dev 是按路由惰性编译的，冷编译能到 8s 以上，先只读预热一次。
  await ctx.request.get(`${BASE}/admin/settings?tab=email`, { timeout: 180000 }).catch(() => undefined);
  await gotoResilient(page, `${BASE}/admin/settings?tab=email`, { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);

  const card = page.locator('xpath=//div[normalize-space()="邮件提醒功能"]/ancestor::*[.//button[@role="switch"]][1]');
  await card.waitFor({ timeout: 60000 });
  const cardText = (await card.innerText()).replace(/\s+/g, ' ');
  check('邮箱设置页渲染出「邮件提醒功能」卡片', cardText.includes('邮件提醒功能'), cardText.slice(0, 120));
  check('卡片承诺的窗口与代码常量一致（7天 / 20%）',
    cardText.includes('7天') && cardText.includes('20%'), cardText.slice(0, 160));
  const sw = card.locator('button[role="switch"]');
  check('开关状态与库值一致（true → 打开）', (await sw.getAttribute('aria-checked')) === 'true',
    `aria-checked=${await sw.getAttribute('aria-checked')}`);

  const scanBtn = page.locator('button:has-text("立即扫描邮件提醒")').first();
  check('「立即扫描邮件提醒」按钮存在', await scanBtn.count() === 1, `count=${await scanBtn.count()}`);
  const hint = await page.locator('xpath=//button[contains(., "立即扫描邮件提醒")]/following-sibling::p[1]').innerText().catch(() => '');
  check('按钮说明讲清了它是手动杠杆（定时任务每小时一次）',
    hint.includes('每小时') && hint.includes('静默期'), hint.replace(/\s+/g, ' ').slice(0, 160));

  let scanStatus = 0;
  page.on('response', (r) => { if (r.url().endsWith('/api/admin/email-alerts')) scanStatus = r.status(); });
  await scanBtn.click();
  const toastOk = await page.locator('[role=status]:has-text("扫描完成")').first()
    .waitFor({ timeout: 60000 }).then(() => true).catch(() => false);
  check('点击扫描后端点返回 200', scanStatus === 200, `status=${scanStatus}`);
  check('扫描完成有 toast 反馈', toastOk);
  const toastText = toastOk
    ? (await page.locator('[role=status]:has-text("扫描完成")').first().innerText()).replace(/\s+/g, ' ')
    : '';
  check('toast 报出两个计数（到期 / 流量）', /到期 \d+ 条/.test(toastText) && /流量 \d+ 条/.test(toastText), toastText.slice(0, 200));
  // 此刻种子用户在第 10 节刚被扫过一遍，24h 静默期一定命中，所以答案必须是"静默期"
  // 而不是含糊的"0 条"——运营者看到 0 条时最需要的就是知道为什么。
  check('toast 说明 0 条的原因（此处应为静默期）', toastText.includes('静默期'), toastText.slice(0, 200));

  // 关掉开关再点：必须明确说"开关未开启"，而不是含糊地报"0 条"。
  await sw.click();
  for (let i = 0; i < 40; i += 1) {
    const v = q1("select value from SystemSetting where key = 'enable_email_alerts'")?.value;
    if (String(v) === 'false') break;
    await sleep(250);
  }
  check('UI 关开关后库值变 false（自动保存生效）',
    String(q1("select value from SystemSetting where key = 'enable_email_alerts'")?.value) === 'false',
    String(q1("select value from SystemSetting where key = 'enable_email_alerts'")?.value));
  const rowsBeforeOff = logRowsFor(seeded).length;
  await scanBtn.click();
  const toastOff = await page.locator('[role=status]:has-text("邮件提醒功能未开启")').first()
    .waitFor({ timeout: 60000 }).then(() => true).catch(() => false);
  check('开关关闭时点击扫描给出明确提示', toastOff);
  check('开关关闭时点击扫描不发信也不写审计', logRowsFor(seeded).length === rowsBeforeOff,
    `before=${rowsBeforeOff} after=${logRowsFor(seeded).length}`);
  check('后台页面无 console 报错', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  check('后台页面无 4xx/5xx 响应', serverErrors.length === 0, serverErrors.slice(0, 3).join(' | '));

  await activeBrowser.close().catch(() => {});
  activeBrowser = null;

  // 日志切片在浏览器关闭**之后**再读，避免漏掉仍在飞行中的服务端上游请求。
  // requireTrace=false：/admin/settings 的 uhd-status 会被闸门拦下并留痕，
  // 但若某轮压根没走到那些接口，闸门待命也算正常，不该判红。
  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  /* --- 13. 代码层：定时器已注册、去重在投递前 --- */
  const instrumentation = fs.readFileSync(`${ROOT}/instrumentation.ts`, 'utf8');
  check('email alert 定时器已在 instrumentation 注册', /initEmailAlertService/.test(instrumentation));

  // 上面那条只是**代码层**断言：读源码看有没有调 initEmailAlertService。
  // 「代码已接线」不等于「运行进程里活着」—— 事故记录与判定逻辑见
  // scripts/lib/timer-runtime.mjs 的头注。观测点不存在时只打 note，不算绿也不算红。
  const runtime = assertTimerRegistered({
    logLabel: 'EmailAlerts',
    registerLine: 'Registering email alert service...',
  });
  if (runtime.status === 'skip') {
    note('跳过运行时定时器断言（观测点不存在）', runtime.detail);
  } else {
    check('运行中的 dev server 真的注册了 email alert 定时器（不只是代码里写了）',
      runtime.status === 'ok', runtime.detail);
  }
  const alertsSrc = fs.readFileSync(`${ROOT}/lib/email-alerts.ts`, 'utf8');
  check('sweep 在投递前自行去重（不把 per-attempt 日志挂上定时器）', /notYetSent/.test(alertsSrc) && /status: 'sent'/.test(alertsSrc));
  check('sweep 复用 notify.ts 的人群选择器（单一来源）',
    /selectExpiringUsers/.test(alertsSrc) && /selectLowTrafficUsers/.test(alertsSrc));
  check('定时器 unref，不阻塞一次性进程退出', /unref\?\.\(\)/.test(alertsSrc));
  const notifySrc = fs.readFileSync(`${ROOT}/lib/notify.ts`, 'utf8');
  check('traffic_low 有独立人群分支（不再落进到期窗口）', /template === 'traffic_low'/.test(notifySrc));
}

main()
  .catch((error) => {
    failures += 1;
    console.error('脚本异常退出：', error);
  })
  .finally(() => {
    try { cleanup(); } catch (error) { console.error('cleanup failed:', error); }
    console.log(`\n${checks - failures}/${checks} 项检查通过${failures ? `，${failures} 项失败` : ''}`);
    process.exit(failures ? 1 : 0);
  });
