/**
 * Telegram 通知推送 + 指令交互 E2E（纯 HTTP，不开浏览器）。
 *
 * `telegram-e2e.mjs` 覆盖"恢复渠道"那一侧（绑定深链、验证码投递、解绑向导）。
 * 本脚本覆盖后台另外两组开关的**真实行为**，它们此前只能靠小时级定时器触发，
 * 所以在自动化里完全测不到：
 *
 * - 「通知推送设置」6 个开关：管理员侧 注册/订单/提现，用户侧 到期/流量/异地登录；
 * - 「指令交互与菜单配置」3 个开关 + 广告模板：`/info` `/invite` `/website` `/menu`；
 * - 「启用 Telegram 绑定引导」：经后台白名单落到 `/api/public/config`；
 * - `/api/admin/test-telegram`：连通性测试与「立即扫描」，让小时级 sweep 可当场验证。
 *
 * 关键约束（改断言前先读 lib/telegram-notify.ts 的模块头注）：
 * `tg_notify_*` / `tg_cmd_*` 后台渲染为 `!== 'false'`，即**键不存在 = 开**；
 * `enable_tg_bind_guide` 渲染为 `=== 'true'`，即**键不存在 = 关**。两套口径刻意
 * 跟各自的 UI 对齐，脚本必须按 UI 的口径断言，否则开关就成了谎言。
 *
 * 出站 `sendMessage` 全部落到 127.0.0.1 的 Bot API stub（经 `tg_api_base` 注册），
 * 入站 update 打真实的 `/api/telegram/webhook`。通知入口是 fire-and-forget
 * (`void notifyAdminEvent(...)`)，所以"应该发"的断言必须**轮询** stub，
 * "不该发"的断言只能等一个短窗口后确认计数没涨。所有种子行与设置键跑完全部还原。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *     node --no-warnings scripts/telegram-notify-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  captureTelegramSettings,
  installTelegramSettingsGuards,
} from './lib/telegram-settings.mjs';
import { assertTimerRegistered } from './lib/timer-runtime.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
// dev server 会并发写库；没有 busy_timeout 时 SQLite 直接抛 `database is locked`。
db.exec('PRAGMA busy_timeout = 15000');

/* ------------------------------- 夹具常量 ------------------------------- */
const PREFIX = 'zz-tgn-';
const PASS = 'TgNotify123!';
const BOT_USERNAME = 'zz_notify_bot';
const BOT_TOKEN = `1:${crypto.randomBytes(12).toString('hex')}`;
const WEBHOOK_SECRET = crypto.randomBytes(16).toString('base64url');
const ADMIN_CHAT = '770001';
const SITE_URL = 'https://panel.example.test';
const SITE_NAME = '视屿影业';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126 Safari/537.36';

/** 每个 chat 对应一个种子账号；异地登录的"历史 IP"用 9.9.x 段（不会撞真实数据）。 */
const CHAT = {
  cmd: '880101',
  login: '880102',
  fresh: '880103',
  expiry: '880104',
  traffic: '880105',
  quiet: '880106',
  blank: '   ',
  noCode: '880107',
  infoUnbound: '880108',
  startUnbound: '880109',
};

/**
 * 本脚本自己写的设置键（`captureTelegramSettings` 只管 4 个传输键）。
 * 全部"跑前读原值+原 isPublic、跑后原样还原；原值为 null 就删除"，包括会顺带改到的
 * `site_url` / `withdraw_threshold` —— 它们是真实运营配置，绝不能被夹具值留下。
 */
const TOUCHED_KEYS = [
  'tg_admin_chat_id',
  'tg_notify_admin_register', 'tg_notify_admin_order', 'tg_notify_admin_withdraw',
  'tg_notify_user_expiry', 'tg_notify_user_traffic', 'tg_notify_user_login',
  'tg_cmd_info_enabled', 'tg_cmd_invite_enabled', 'tg_cmd_website_enabled',
  'tg_invite_template', 'enable_tg_bind_guide',
  'tg_group_url', 'tg_channel_url', 'tg_support_url',
  'site_url', 'site_name', 'withdraw_threshold', 'email_verification_required',
];

let checks = 0;
let failures = 0;
/** 提升到模块级，好让 main 提前抛错时兜底还原仍然拿得到值。 */
let savedTransport = {};
let savedTouched = {};

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/** 不计入断言的说明行：观测点不存在时用，既不算绿也不算红。 */
function note(name, detail = '') {
  console.log(`note ${name}${detail ? ' :: ' + detail : ''}`);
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

function settingOf(key) {
  const row = q1('select value from SystemSetting where key = ?', key);
  return row ? row.value : null;
}
/** 后台保存走 upsert + 按 key 前缀算 isPublic，这里保持同形（夹具默认不公开）。 */
function upsertSetting(key, value, isPublic = 0) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, ?)
     on conflict(key) do update set value = excluded.value, isPublic = excluded.isPublic`,
    key, value, isPublic,
  );
}
function deleteSetting(key) {
  run('delete from SystemSetting where key = ?', key);
}

/* ------------------------------- Bot API stub ------------------------------- */
/** 面板发出的每一次出站调用，按顺序：`{ method, body, url }`。 */
const sent = [];

const stub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
    const method = String(req.url || '').split('/').filter(Boolean).pop() || '';
    sent.push({ method, body, url: req.url });
    res.setHeader('content-type', 'application/json');
    if (method === 'sendMessage') {
      return res.end(JSON.stringify({ ok: true, result: { message_id: sent.length, chat: { id: body.chat_id } } }));
    }
    res.end(JSON.stringify({ ok: true, result: true }));
  });
});

async function startStub() {
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${stub.address().port}`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lastText = () => String(sent[sent.length - 1]?.body?.text ?? '');
const lastBody = () => sent[sent.length - 1]?.body ?? {};
const texts = (from = 0) => sent.slice(from).map((entry) => String(entry.body?.text ?? ''));

/**
 * 通知入口是 `void notifyAdminEvent(...)`：HTTP 响应回来时消息可能还没发出去，
 * 所以"应该发"的断言必须轮询，直接读 `sent` 会随机红。
 */
async function waitForSend(predicate, { timeout = 20000, from = 0 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const hit = sent.slice(from).find((entry) => predicate(entry));
    if (hit) return hit;
    if (Date.now() >= deadline) return null;
    await sleep(120);
  }
}
const waitForText = (needle, options = {}) =>
  waitForSend((entry) => String(entry.body?.text ?? '').includes(needle), options);

/** "不该发"没有事件可等，只能等一个短窗口后确认计数没涨。 */
async function expectNoNewSend(before, label, waitMs = 3000) {
  await sleep(waitMs);
  const added = sent.slice(before);
  check(`${label}未发出通知`, added.length === 0,
    added.map((entry) => String(entry.body?.text ?? '')).join(' | ').slice(0, 200));
}

/**
 * 审计行（NotifyLog）是 fire-and-forget 落库的：`deliver` 先 sendTelegramMessage
 * （stub 立即记录，所以 waitForText 秒回），再 logEvent 写库。冷启动时第一条通知
 * 的 DB 写会慢于 stub 记录，直接读 NotifyLog 会拿到 null。轮询直到行出现。
 */
async function waitForRow(sql, args = [], { timeout = 10000 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const row = q1(sql, ...args);
    if (row) return row;
    if (Date.now() >= deadline) return undefined;
    await sleep(100);
  }
}

/** 命令回复是同步 await 后由 webhook 路由发出的，等一小会儿即可。 */
async function botReply(text, chatId, options = {}) {
  const before = sent.length;
  const res = await botUpdate(text, chatId, options);
  const hit = await waitForSend(() => true, { from: before, timeout: 8000 });
  return { res, hit, body: hit?.body ?? {}, text: String(hit?.body?.text ?? '') };
}

/* ------------------------------- HTTP 助手 ------------------------------- */
async function call(path, { method = 'GET', body, headers, cookie } = {}) {
  const h = { ...(headers || {}) };
  if (cookie) h.cookie = `token=${cookie}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
/** dev server 编译中途会回 HTML 错误页而不是 JSON，撞上了就重试。 */
async function callRetry(path, options, attempts = 4) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await call(path, options);
    const isHtml = typeof res.data === 'string' && res.data.startsWith('<!DOCTYPE html');
    if (!isHtml || attempt >= attempts) return res;
    console.log(`retry(${attempt}) ${path}: dev server recompiling`);
    await sleep(1200 * attempt);
  }
}
async function login(username, password, headers) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(headers || {}) },
    body: JSON.stringify({ username, password }),
  });
  let cookieToken = '';
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) cookieToken = pair.split('=').slice(1).join('=');
  }
  return { status: res.status, cookieToken };
}
const errOf = (res) => res.data?.error || res.data?.msg || '';

/** 打一条入站 update 到真实的 webhook 路由（带共享密钥头）。 */
async function botUpdate(text, chatId, { secret = WEBHOOK_SECRET } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (secret) headers['x-telegram-bot-api-secret-token'] = secret;
  const numeric = /^-?\d+$/.test(String(chatId)) ? Number(chatId) : chatId;
  const res = await fetch(`${BASE}/api/telegram/webhook`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      update_id: Math.floor(Math.random() * 1e9),
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: numeric, type: 'private' },
        from: { id: 1, is_bot: false, first_name: 'E2E' },
        text,
      },
    }),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ------------------------------- 种子 / 清理 ------------------------------- */
/** 子表列名不统一（userId / inviteeId / usedBy），所以按表给列名。 */
const CHILD_TABLES = [
  ['NotifyLog', 'userId'], ['Session', 'userId'], ['InviteCode', 'ownerId'],
  ['Order', 'userId'], ['WithdrawRequest', 'userId'], ['CommissionLog', 'inviterId'],
  ['TelegramBindToken', 'userId'], ['SecurityEvent', 'userId'],
  ['SecurityChallenge', 'userId'], ['SecurityFlow', 'userId'], ['Passkey', 'userId'],
];

function seedUser(username, fields = {}) {
  run(
    `insert into User
       (username, email, password, role, balance, commissionBalance, autoRenew,
        telegramId, expireDate, trafficLimit, trafficUsed, trafficResetDay, planId,
        createdAt, updatedAt)
     values (?, ?, ?, 'user', ?, ?, 0, ?, ?, ?, ?, ?, ?,
             strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    username,
    fields.email === undefined ? `${username}@t.local` : fields.email,
    fields.passwordHash ?? '',
    fields.balance ?? 0,
    fields.commissionBalance ?? 0,
    fields.telegramId ?? null,
    fields.expireDate ?? null,
    fields.trafficLimit ?? null,
    fields.trafficUsed ?? null,
    fields.trafficResetDay ?? null,
    fields.planId ?? null,
  );
  return Number(q1('select id from User where username = ?', username).id);
}

function userIdOf(username) {
  const row = q1('select id from User where username = ?', username);
  return row ? Number(row.id) : null;
}

function cleanup() {
  const ids = qa(`select id from User where username like ?`, `${PREFIX}%`).map((row) => Number(row.id));
  for (const [table, column] of CHILD_TABLES) {
    for (const id of ids) run(`delete from "${table}" where "${column}" = ?`, id);
  }
  // CommissionLog 的另一侧（inviteeId）与 CouponUsage 也要清，否则外键残留脏行。
  for (const id of ids) {
    run('delete from "CommissionLog" where "inviteeId" = ?', id);
    run('delete from "CouponUsage" where "userId" = ?', id);
  }
  run(`delete from User where username like ?`, `${PREFIX}%`);
  // 伪造 IP 会在限流表里留下计数行（开关关着也顺手清干净）。
  run("delete from AuthThrottle where id like 'register-ip:9.9.%' or id like 'login-ip:9.9.%'");
  run('delete from VerificationCode where email like ?', `${PREFIX}%`);
  run('delete from NotifyLog where userId not in (select id from User)');
  // 空白 telegramId 的种子行会让 user-lifecycle-e2e 的"全库 NULL 集合"对照失真。
  run("delete from User where telegramId is not null and trim(telegramId) = ''");
}

/** 跑前把原值 + 原 isPublic 一起记下来；还原时不改动 isPublic 的既有状态。 */
function captureTouched() {
  const saved = {};
  for (const key of TOUCHED_KEYS) {
    const row = q1('select value, isPublic from SystemSetting where key = ?', key);
    saved[key] = row ? { value: row.value, isPublic: row.isPublic } : null;
  }
  return saved;
}
function restoreTouched(saved) {
  for (const [key, original] of Object.entries(saved)) {
    if (original === null) deleteSetting(key);
    else upsertSetting(key, original.value, original.isPublic);
  }
}
function restoreTransport(saved) {
  for (const [key, value] of Object.entries(saved)) {
    if (value === null) deleteSetting(key);
    else upsertSetting(key, value);
  }
}
function restoreAll() {
  restoreTouched(savedTouched);
  restoreTransport(savedTransport);
}

/* ================================= 主流程 ================================= */
async function main() {
  const apiBase = await startStub();
  // 先捕获并自愈：若库里躺着上一次跑测崩溃留下的 stub 配置，这里当场删掉，
  // 否则残留会被当成"原值"备份再还原回去，永远洗不掉。
  savedTransport = captureTelegramSettings({ readValue: settingOf, deleteKey: deleteSetting });
  savedTouched = captureTouched();
  cleanup();

  upsertSetting('tg_bot_token', BOT_TOKEN);
  upsertSetting('tg_bot_username', BOT_USERNAME);
  upsertSetting('tg_api_base', apiBase);
  upsertSetting('tg_webhook_secret', WEBHOOK_SECRET);
  upsertSetting('tg_admin_chat_id', ADMIN_CHAT);
  upsertSetting('site_url', SITE_URL, 1);
  upsertSetting('site_name', SITE_NAME, 1);
  // This suite intentionally exercises registration without an email-code
  // dependency; the touched-key snapshot restores the operator policy later.
  upsertSetting('email_verification_required', 'false');

  // Keep the suite independent from whichever plan labels/prices a fresh
  // deployment seeds. The production defaults are RMB 29/79/299, while older
  // fixtures used a 1.20 USD plan; assertions must follow the active catalog.
  const activePlan = q1('select id, name, price, traffic from Plan where isActive = 1 order by id limit 1');
  if (!activePlan) throw new Error('缺少可售套餐夹具');
  const purchasePrice = Number(activePlan.price);
  const purchaseInitialBalance = purchasePrice * 2 + 5;

  /* --- 预热：dev server 首次编译动态路由要几秒，先匿名打一遍（全部无副作用） --- */
  await Promise.all([
    call('/api/public/config'),
    call('/api/auth/register', { method: 'POST', body: {} }),
    call('/api/shop/purchase', { method: 'POST', body: {} }),
    call('/api/user/withdraw', { method: 'POST', body: {} }),
    call('/api/admin/test-telegram', { method: 'POST', body: {} }),
    call('/api/admin/site-config'),
  ]);
  sent.length = 0;

  /* --- 0. 端点鉴权 --- */
  const anonTest = await callRetry('/api/admin/test-telegram', { method: 'POST', body: { action: 'test' } });
  check('匿名打 test-telegram 被拒 401', anonTest.status === 401, `status=${anonTest.status}`);
  const anonConfig = await callRetry('/api/admin/site-config', {
    method: 'POST', body: { site_url: 'https://evil.test' },
  });
  check('匿名写 site-config 被拒 401', anonConfig.status === 401, `status=${anonConfig.status}`);
  check('匿名写 site-config 没有落库', settingOf('site_url') === SITE_URL, String(settingOf('site_url')));

  /* --- 1. 管理员：新用户注册通知 --- */
  const regUser = `${PREFIX}reg`;
  let mark = sent.length;
  const reg = await callRetry('/api/auth/register', {
    method: 'POST',
    headers: { 'x-forwarded-for': '9.9.9.9' },
    body: { username: regUser, password: PASS, email: `${regUser}@t.local` },
  });
  const regId = userIdOf(regUser);
  check('注册成功（库内免邮箱验证码）', reg.status === 200 && Boolean(regId), `${reg.status} ${errOf(reg)}`);
  const regMsg = await waitForText('🆕 新用户注册', { from: mark });
  check('注册通知已送达 Bot', Boolean(regMsg), texts(mark).join(' | ').slice(0, 200));
  check('注册通知发到管理员 chat', String(regMsg?.body?.chat_id ?? '') === ADMIN_CHAT, String(regMsg?.body?.chat_id ?? ''));
  const regText = String(regMsg?.body?.text ?? '');
  check('注册通知含用户名', regText.includes(`用户名：${regUser}`), regText);
  check('注册通知邮箱已打码', regText.includes('邮箱：zz***@t.local') && !regText.includes(`${regUser}@t.local`), regText);
  check('注册通知含来源 IP', regText.includes('IP：9.9.9.9'), regText);
  check('注册通知含站点名', regText.includes(`· ${SITE_NAME}`), regText);
  const regLog = await waitForRow(
    "select template, channel, target, status from NotifyLog where userId = ? and template = 'admin_register'", [regId]);
  check('注册通知写入审计日志', Boolean(regLog) && regLog.status === 'sent' && regLog.channel === 'telegram', JSON.stringify(regLog ?? null));
  check('审计日志收件人已打码', regLog?.target === '77***01', String(regLog?.target ?? ''));

  // 开关关掉就不发（`tg_notify_*` 是 !== 'false' 口径，所以必须显式写 'false'）。
  upsertSetting('tg_notify_admin_register', 'false');
  const regOffUser = `${PREFIX}regoff`;
  mark = sent.length;
  const regOff = await callRetry('/api/auth/register', {
    method: 'POST',
    body: { username: regOffUser, password: PASS, email: `${regOffUser}@t.local` },
  });
  check('开关关闭后注册仍然成功（通知不许拖垮主流程）',
    regOff.status === 200 && Boolean(userIdOf(regOffUser)), `${regOff.status} ${errOf(regOff)}`);
  await expectNoNewSend(mark, '注册通知开关关闭时');
  check('开关关闭时不写审计日志',
    q1("select id from NotifyLog where userId = ? and template = 'admin_register'", userIdOf(regOffUser)) === undefined);
  deleteSetting('tg_notify_admin_register');

  /* --- 2. 管理员：新订单通知 --- */
  const buyUser = `${PREFIX}buy`;
  const hash = await bcrypt.hash(PASS, 8);
  seedUser(buyUser, { passwordHash: hash, balance: purchaseInitialBalance });
  const buyId = userIdOf(buyUser);
  const buyCookie = (await login(buyUser, PASS)).cookieToken;
  check('购买账号登录成功', Boolean(buyCookie));
  mark = sent.length;
  const purchase = await callRetry('/api/shop/purchase', {
    method: 'POST', cookie: buyCookie, body: { planId: activePlan.id, months: 1 },
  });
  const orderId = purchase.data?.data?.order_id ?? purchase.data?.orderId;
  check('余额购买套餐成功', purchase.status === 200 && purchase.data?.ok === true && Number(orderId) > 0,
    `${purchase.status} ${JSON.stringify(purchase.data).slice(0, 200)}`);
  const orderMsg = await waitForText('💰 新订单', { from: mark });
  check('订单通知已送达 Bot', Boolean(orderMsg), texts(mark).join(' | ').slice(0, 200));
  const orderText = String(orderMsg?.body?.text ?? '');
  check('订单通知含订单号', orderText.includes(`订单号：#${orderId}`), orderText);
  const walletSymbol = String(settingOf('currency_symbol') || '¥').trim() || '¥';
  check('订单通知含类型与金额', orderText.includes('类型：套餐购买') && orderText.includes(`金额：${walletSymbol}${purchasePrice.toFixed(2)}`), orderText);
  check('订单通知含买家用户名', orderText.includes(`用户：${buyUser}`), orderText);
  check('订单通知写入审计日志',
    Boolean(q1("select id from NotifyLog where userId = ? and template = 'admin_order' and status = 'sent'", buyId)));
  const balanceAfter = Number(q1('select balance from User where id = ?', buyId).balance);
  check('余额已按订单扣减', Math.abs(balanceAfter - (purchaseInitialBalance - purchasePrice)) < 0.001, String(balanceAfter));

  upsertSetting('tg_notify_admin_order', 'false');
  mark = sent.length;
  const purchaseOff = await callRetry('/api/shop/purchase', {
    method: 'POST', cookie: buyCookie, body: { planId: activePlan.id, months: 1 },
  });
  check('开关关闭后购买仍然成功', purchaseOff.status === 200 && purchaseOff.data?.ok === true, errOf(purchaseOff));
  await expectNoNewSend(mark, '订单通知开关关闭时');
  deleteSetting('tg_notify_admin_order');

  /* --- 3. 管理员：提现申请通知（含收款账号打码） --- */
  upsertSetting('withdraw_threshold', '1');
  const wdUser = `${PREFIX}wd`;
  seedUser(wdUser, { passwordHash: hash, commissionBalance: 50 });
  const wdId = userIdOf(wdUser);
  const wdCookie = (await login(wdUser, PASS)).cookieToken;
  const longAccount = 'TR7xK9mP2qL8vN4sW6yB1cD5eF0gH3jK7';
  mark = sent.length;
  const wd = await callRetry('/api/user/withdraw', {
    method: 'POST', cookie: wdCookie, body: { amount: 5, method: 'USDT', account: longAccount },
  });
  check('提现申请提交成功', wd.status === 200 && wd.data?.ok === true, `${wd.status} ${errOf(wd)}`);
  const wdMsg = await waitForText('🏦 提现申请', { from: mark });
  check('提现通知已送达 Bot', Boolean(wdMsg), texts(mark).join(' | ').slice(0, 200));
  const wdText = String(wdMsg?.body?.text ?? '');
  check('提现通知含单号', wdText.includes(`单号：#${wd.data.request.id}`), wdText);
  check('提现通知收款账号已打码（前3+后3）', wdText.includes('收款账号：TR7***jK7'), wdText);
  check('提现通知不泄露完整收款账号', !wdText.includes(longAccount), wdText);
  check('提现通知含金额与方式', wdText.includes(`金额：${walletSymbol}5.00`) && wdText.includes('方式：USDT'), wdText);
  check('提现通知写入审计日志',
    Boolean(q1("select id from NotifyLog where userId = ? and template = 'admin_withdraw' and status = 'sent'", wdId)));

  // 短账号（≤6 位）整体打码，不留任何片段。
  mark = sent.length;
  const wdShort = await callRetry('/api/user/withdraw', {
    method: 'POST', cookie: wdCookie, body: { amount: 1, method: 'USDT', account: 'ab12cd' },
  });
  check('短账号提现提交成功', wdShort.status === 200 && wdShort.data?.ok === true, errOf(wdShort));
  await waitForText('🏦 提现申请', { from: mark });
  check('≤6 位收款账号整体打码为 ***', lastText().includes('收款账号：***'), lastText());

  const wdBelow = await call('/api/user/withdraw', {
    method: 'POST', cookie: wdCookie, body: { amount: 0.5, method: 'USDT', account: longAccount },
  });
  check('低于门槛被拒且文案可读', wdBelow.status === 400 && errOf(wdBelow).includes('不能低于'), errOf(wdBelow));

  upsertSetting('tg_notify_admin_withdraw', 'false');
  mark = sent.length;
  const wdOff = await call('/api/user/withdraw', {
    method: 'POST', cookie: wdCookie, body: { amount: 2, method: 'USDT', account: longAccount },
  });
  check('开关关闭后提现仍然成功', wdOff.status === 200 && wdOff.data?.ok === true, errOf(wdOff));
  await expectNoNewSend(mark, '提现通知开关关闭时');
  deleteSetting('tg_notify_admin_withdraw');

  /* --- 4. 用户：异地登录提醒 --- */
  const loginUser = `${PREFIX}login`;
  seedUser(loginUser, { passwordHash: hash, telegramId: CHAT.login });
  const loginId = userIdOf(loginUser);
  // 历史会话：让"当前 IP 是否见过"有得比。excludeSessionId 排除的是本次新建那条，
  // 所以这一行必须**已存在**，否则永远走 first_session 分支。
  const seedHistory = (id, userId, ip) => run(
    `insert into Session (id, userId, credentialType, deviceName, ip, locked, lastActiveAt, expiresAt, createdAt)
     values (?, ?, 'platform', 'Chrome · macOS', ?, 0, strftime('%s','now')*1000,
             strftime('%s','now')*1000 + 86400000, strftime('%s','now')*1000)`,
    id, userId, ip,
  );
  seedHistory(`${PREFIX}hist-1`, loginId, '9.9.1.1');
  mark = sent.length;
  const loginNewIp = await login(loginUser, PASS, { 'x-forwarded-for': '9.9.2.2', 'user-agent': UA });
  check('老账号换 IP 登录成功', loginNewIp.status === 200 && Boolean(loginNewIp.cookieToken), `status=${loginNewIp.status}`);
  const alertMsg = await waitForText('🔐 异地登录提醒', { from: mark });
  check('异地登录提醒已送达 Bot', Boolean(alertMsg), texts(mark).join(' | ').slice(0, 200));
  check('提醒发到用户绑定的 chat（不是管理员）', String(alertMsg?.body?.chat_id ?? '') === CHAT.login, String(alertMsg?.body?.chat_id ?? ''));
  const alertText = String(alertMsg?.body?.text ?? '');
  check('提醒含新 IP', alertText.includes('IP：9.9.2.2'), alertText);
  check('提醒含设备名', alertText.includes('设备：Chrome · macOS'), alertText);
  check('提醒含账号名', alertText.includes(`账号：${loginUser}`), alertText);
  check('提醒含自救指引', alertText.includes('账户安全 → 登录设备'), alertText);
  const loginLog = q1("select message, status from NotifyLog where userId = ? and template = 'user_login' order by id desc limit 1", loginId);
  check('提醒按 ip= 落库用于终身去重', loginLog?.message === 'ip=9.9.2.2' && loginLog?.status === 'sent', JSON.stringify(loginLog ?? null));

  // 同一 IP 再登：known_ip 与 already_alerted 两条路都不该重发。
  mark = sent.length;
  const loginSameIp = await login(loginUser, PASS, { 'x-forwarded-for': '9.9.2.2', 'user-agent': UA });
  check('同 IP 再次登录成功', loginSameIp.status === 200, `status=${loginSameIp.status}`);
  await expectNoNewSend(mark, '已知 IP 登录');

  // 第三个 IP：known_ip 不成立，而"每 IP 一次"的去重只针对同一 IP，所以应当再发一条。
  mark = sent.length;
  await login(loginUser, PASS, { 'x-forwarded-for': '9.9.3.3', 'user-agent': UA });
  const third = await waitForText('IP：9.9.3.3', { from: mark });
  check('第三个陌生 IP 会再发一条提醒', Boolean(third), texts(mark).join(' | ').slice(0, 200));

  // 全新用户首次登录：没有历史会话可比，提醒纯属噪声，必须静默。
  const freshUser = `${PREFIX}fresh`;
  seedUser(freshUser, { passwordHash: hash, telegramId: CHAT.fresh });
  mark = sent.length;
  const freshLogin = await login(freshUser, PASS, { 'x-forwarded-for': '9.9.4.4', 'user-agent': UA });
  check('全新账号首次登录成功', freshLogin.status === 200, `status=${freshLogin.status}`);
  await expectNoNewSend(mark, '首次登录（无历史会话）');

  // 未绑定 Telegram 的账号：无处可投，不能报错也不能发。
  const noTgUser = `${PREFIX}notg`;
  seedUser(noTgUser, { passwordHash: hash });
  seedHistory(`${PREFIX}hist-2`, userIdOf(noTgUser), '9.9.1.1');
  mark = sent.length;
  await login(noTgUser, PASS, { 'x-forwarded-for': '9.9.5.5', 'user-agent': UA });
  await expectNoNewSend(mark, '未绑定 Telegram 的账号');

  upsertSetting('tg_notify_user_login', 'false');
  mark = sent.length;
  await login(loginUser, PASS, { 'x-forwarded-for': '9.9.6.6', 'user-agent': UA });
  await expectNoNewSend(mark, '异地登录提醒开关关闭时');
  deleteSetting('tg_notify_user_login');

  /* --- 5. 小时级 sweep：到期 / 流量提醒（经 test-telegram 立即触发） --- */
  const adminLogin = await login(ADMIN_USER, ADMIN_PASS);
  check('管理员登录成功', adminLogin.status === 200 && Boolean(adminLogin.cookieToken), `status=${adminLogin.status}`);
  const adminCookie = adminLogin.cookieToken;
  const adminCfg = await callRetry('/api/admin/site-config', { cookie: adminCookie });
  check('管理员可读 site-config', adminCfg.status === 200 && typeof adminCfg.data === 'object' && !Array.isArray(adminCfg.data), `status=${adminCfg.status}`);

  const now = Date.now();
  const expiryUser = `${PREFIX}expiry`;
  seedUser(expiryUser, { telegramId: CHAT.expiry, expireDate: now + 2 * 86_400_000 - 5_000 });
  const trafficUser = `${PREFIX}traffic`;
  seedUser(trafficUser, { telegramId: CHAT.traffic, trafficLimit: 100, trafficUsed: 90 * 1024 });
  const quietUser = `${PREFIX}quiet`;
  seedUser(quietUser, { telegramId: CHAT.quiet, expireDate: now + 40 * 86_400_000, trafficLimit: 100, trafficUsed: 1024 });
  const blankUser = `${PREFIX}blank`;
  seedUser(blankUser, { telegramId: CHAT.blank, trafficLimit: 100, trafficUsed: 95 * 1024 });

  const notAdmin = await call('/api/admin/test-telegram', {
    method: 'POST', cookie: buyCookie, body: { action: 'sweep' },
  });
  check('普通用户打 test-telegram 被拒 403', notAdmin.status === 403, `status=${notAdmin.status}`);

  mark = sent.length;
  const sweep = (cookie = adminCookie, action = 'sweep') =>
    callRetry('/api/admin/test-telegram', { method: 'POST', cookie, body: { action } });
  const sweep1 = await sweep();
  check('立即扫描返回 200', sweep1.status === 200 && sweep1.data?.success === true, `${sweep1.status} ${JSON.stringify(sweep1.data).slice(0, 200)}`);
  check('扫描到 4 个绑定成员', sweep1.data?.scanned === 4, `scanned=${sweep1.data?.scanned}`);
  check('空白 telegramId 计入 skipped', sweep1.data?.skipped === 1, `skipped=${sweep1.data?.skipped}`);
  check('到期提醒发出 1 条', sweep1.data?.expirySent === 1, `expirySent=${sweep1.data?.expirySent}`);
  check('流量提醒发出 1 条', sweep1.data?.trafficSent === 1, `trafficSent=${sweep1.data?.trafficSent}`);
  check('扫描无失败', sweep1.data?.failures === 0, `failures=${sweep1.data?.failures}`);

  const expiryMsg = await waitForText('⏰ 订阅即将到期', { from: mark });
  check('到期提醒已送达 Bot', Boolean(expiryMsg), texts(mark).join(' | ').slice(0, 200));
  check('到期提醒发到本人 chat', String(expiryMsg?.body?.chat_id ?? '') === CHAT.expiry, String(expiryMsg?.body?.chat_id ?? ''));
  const expiryText = String(expiryMsg?.body?.text ?? '');
  check('到期提醒含剩余天数', expiryText.includes('（剩余 2 天）'), expiryText);
  check('到期提醒如实说明未订阅套餐', expiryText.includes('套餐：未订阅套餐'), expiryText);
  check('到期提醒带续费地址', expiryText.includes(`续费地址：${SITE_URL}/user/subscription`), expiryText);
  check('到期提醒写入审计日志',
    Boolean(q1("select id from NotifyLog where userId = ? and template = 'user_expiry' and status = 'sent'", userIdOf(expiryUser))));

  const trafficMsg = await waitForText('📉 流量不足提醒', { from: mark });
  check('流量提醒已送达 Bot', Boolean(trafficMsg), texts(mark).join(' | ').slice(0, 200));
  const trafficText = String(trafficMsg?.body?.text ?? '');
  check('流量提醒含已用/上限（GB 与 MB 单位换算）', trafficText.includes('已用：90.00 GB / 100 GB'), trafficText);
  check('流量提醒含剩余百分比', trafficText.includes('剩余：10.0%'), trafficText);
  check('流量提醒无重置日时写「按月重置」', trafficText.includes('按月重置'), trafficText);
  check('未达阈值的成员不被打扰', q1('select id from NotifyLog where userId = ?', userIdOf(quietUser)) === undefined);
  check('空白 chat 的成员不被打扰也不报错', q1('select id from NotifyLog where userId = ?', userIdOf(blankUser)) === undefined);

  // 立即重跑：NotifyLog 是去重源，24h 静默窗口内不该再发。
  mark = sent.length;
  const sweep2 = await sweep();
  check('重跑扫描不再重复发送', sweep2.data?.expirySent === 0 && sweep2.data?.trafficSent === 0,
    `expiry=${sweep2.data?.expirySent} traffic=${sweep2.data?.trafficSent}`);
  await expectNoNewSend(mark, '去重窗口内重跑', 1500);

  // 清掉去重日志后单独关一个开关：另一个仍应发出，证明两个开关各自独立生效。
  run('delete from NotifyLog where userId = ?', userIdOf(expiryUser));
  run('delete from NotifyLog where userId = ?', userIdOf(trafficUser));
  upsertSetting('tg_notify_user_expiry', 'false');
  mark = sent.length;
  const sweep3 = await sweep();
  check('到期开关关闭后不再发到期提醒', sweep3.data?.expirySent === 0, `expirySent=${sweep3.data?.expirySent}`);
  check('到期开关关闭不影响流量提醒', sweep3.data?.trafficSent === 1, `trafficSent=${sweep3.data?.trafficSent}`);
  // 流量提醒此处合法发出，不能再用 expectNoNewSend 断言；到期不发已由 expirySent===0 覆盖。
  deleteSetting('tg_notify_user_expiry');

  // site_url 清空时不该输出空链接行。
  run('delete from NotifyLog where userId = ?', userIdOf(trafficUser));
  upsertSetting('site_url', '', 1);
  mark = sent.length;
  await sweep();
  await waitForText('📉 流量不足提醒', { from: mark });
  check('site_url 为空时不输出空链接行', !lastText().includes('前往处理：'), lastText());
  upsertSetting('site_url', SITE_URL, 1);
  upsertSetting('site_name', SITE_NAME, 1);

  /* --- 6. 连通性测试按钮 --- */
  mark = sent.length;
  const testSend = await sweep(adminCookie, 'test');
  check('发送测试消息返回成功', testSend.status === 200 && testSend.data?.success === true,
    `${testSend.status} ${JSON.stringify(testSend.data).slice(0, 200)}`);
  await waitForText('测试消息', { from: mark });
  check('测试消息发到管理员 chat', String(lastBody().chat_id ?? '') === ADMIN_CHAT, String(lastBody().chat_id ?? ''));
  check('测试消息含站点名与生效说明', lastText().includes(SITE_NAME) && lastText().includes('机器人配置已生效'), lastText());

  // 没有 Bot Token 时必须给出可操作的错误，而不是 500。
  deleteSetting('tg_bot_token');
  const noToken = await sweep(adminCookie, 'test');
  check('缺 Bot Token 时返回 400 与可读提示',
    noToken.status === 400 && errOf(noToken) === '请先配置 Telegram Bot Token', `${noToken.status} ${errOf(noToken)}`);
  const noTokenSweep = await sweep();
  check('缺 Bot Token 时扫描同样被拦下（不打上游）',
    noTokenSweep.status === 400 && errOf(noTokenSweep) === '请先配置 Telegram Bot Token', `${noTokenSweep.status} ${errOf(noTokenSweep)}`);
  upsertSetting('tg_bot_token', BOT_TOKEN);

  deleteSetting('tg_admin_chat_id');
  const noChat = await sweep(adminCookie, 'test');
  check('缺管理员 ID 时返回 400 与可读提示',
    noChat.status === 400 && errOf(noChat) === '请先填写管理员 ID (Admin ID)', `${noChat.status} ${errOf(noChat)}`);
  upsertSetting('tg_admin_chat_id', ADMIN_CHAT);

  /* --- 7. 指令交互与菜单 --- */
  const cmdUser = `${PREFIX}cmd`;
  const cmdId = seedUser(cmdUser, {
    passwordHash: hash,
    telegramId: CHAT.cmd,
    planId: activePlan.id,
    expireDate: now + 20 * 86_400_000,
    trafficLimit: Number(activePlan.traffic),
    trafficUsed: 1024,
  });
  const inviteCode = 'ZZTGN1';
  run('insert into InviteCode (code, ownerId, uses, createdAt) values (?, ?, 0, strftime(\'%s\',\'now\')*1000)', inviteCode, cmdId);

  const info = await botReply('/info', CHAT.cmd);
  check('/info 返回 200', info.res.status === 200 && info.res.data?.ok === true, `${info.res.status} ${JSON.stringify(info.res.data)}`);
  check('/info 渲染账户信息', info.text.includes(`👤 账户信息 · ${SITE_NAME}`), info.text);
  check('/info 含套餐名', info.text.includes(`套餐：${activePlan.name}`), info.text);
  check('/info 含到期日', /到期：\d{4}-\d{2}-\d{2}/.test(info.text), info.text);
  check('/info 含流量（MB→GB）', info.text.includes(`流量：1.00 GB / ${Number(activePlan.traffic)} GB`), info.text);
  check('/info 附底部菜单键盘', Array.isArray(info.body.reply_markup?.keyboard), JSON.stringify(info.body.reply_markup ?? {}));
  check('/info 菜单为两行（信息+邀请 / 官网）',
    JSON.stringify(info.body.reply_markup?.keyboard) === JSON.stringify([[{ text: '账户信息' }, { text: '获取邀请' }], [{ text: '访问官网' }]]),
    JSON.stringify(info.body.reply_markup ?? {}));
  check('/info 键盘 resize 生效', info.body.reply_markup?.resize_keyboard === true);

  const labelInfo = await botReply('账户信息', CHAT.cmd);
  check('中文菜单按钮回发文本同样命中 /info', labelInfo.text.includes('👤 账户信息'), labelInfo.text);

  const invite = await botReply('/invite', CHAT.cmd);
  check('/invite 渲染成员自己的邀请链接', invite.text.includes(`${SITE_URL}/signup?invite=${inviteCode}`), invite.text);
  check('/invite 使用默认广告文案', invite.text.includes('优质观影服务') && invite.text.includes('注册即送免费时长'), invite.text);
  check('/invite 链接预览被禁用', invite.body.disable_web_page_preview === true, JSON.stringify(invite.body.disable_web_page_preview));

  upsertSetting('tg_invite_template', '点击 {link} 加入 {site_name}\\n第二行');
  const tpl = await botReply('/invite', CHAT.cmd);
  check('自定义模板变量被替换',
    tpl.text.includes(`${SITE_URL}/signup?invite=${inviteCode}`) && tpl.text.includes(`加入 ${SITE_NAME}`), tpl.text);
  check('模板里的字面 \\n 被还原成换行',
    tpl.text.split('\n').length === 2 && !tpl.text.includes('\\n'), JSON.stringify(tpl.text));
  deleteSetting('tg_invite_template');

  // noCode 必须是「已绑定 Telegram、但名下没有 InviteCode」的成员，否则会先命中
  // 未绑定分支（NOT_BOUND_TEXT），测不到 inviteLink 为空的那条文案。
  const noCodeUser = `${PREFIX}nocode`;
  seedUser(noCodeUser, { passwordHash: hash, telegramId: CHAT.noCode });
  const noCode = await botReply('/invite', CHAT.noCode);
  check('无邀请码时给出可操作提示而不是死链接', noCode.text.includes('还没有可用的邀请链接'), noCode.text);

  const website = await botReply('/website', CHAT.cmd);
  check('/website 含官网地址', website.text === `🌐 ${SITE_NAME} 官网：${SITE_URL}`, website.text);
  check('/website 用 inline_keyboard 承载可点按钮',
    website.body.reply_markup?.inline_keyboard?.[0]?.[0]?.url === SITE_URL, JSON.stringify(website.body.reply_markup ?? {}));
  check('/website 不带底部键盘（回复键盘点不出 URL）', website.body.reply_markup?.keyboard === undefined);

  upsertSetting('site_url', '', 1);
  const noSite = await botReply('/website', CHAT.cmd);
  check('site_url 为空时 /website 明确说明', noSite.text.includes('管理员还没有配置站点地址'), noSite.text);
  upsertSetting('site_url', SITE_URL, 1);
  upsertSetting('site_name', SITE_NAME, 1);

  mark = sent.length;
  const menu = await botReply('/menu', CHAT.cmd);
  check('/menu 只发一条消息（文本与键盘同一条 sendMessage）', sent.length - mark === 1, `sent=${sent.length - mark}`);
  check('/menu 文案正确', menu.text === `👋 欢迎使用 ${SITE_NAME} 助手！点击下方菜单管理你的账户。`, menu.text);
  check('/menu 附完整键盘', Array.isArray(menu.body.reply_markup?.keyboard) && menu.body.reply_markup.keyboard.length === 2);
  // CMD_MENU 刻意要求带斜杠：底部键盘没有「帮助」按钮，裸中文不会被回发，
  // 所以斜杠别名（/menu /help /菜单 /帮助）才是契约，裸「帮助」不在内。
  const help = await botReply('/帮助', CHAT.cmd);
  check('/帮助 斜杠别名同样打开菜单', help.text.includes('欢迎使用'), help.text);

  const unboundInfo = await botReply('/info', CHAT.infoUnbound);
  check('未绑定 chat 打 /info 收到绑定引导',
    unboundInfo.text === '请先在网站的「账户安全 → Telegram → 添加」中生成绑定链接并完成绑定，之后就能在这里查询账户信息。',
    unboundInfo.text);

  const startBound = await botReply('/start', CHAT.cmd);
  check('已绑定 chat 的 /start 兜底文案含 /menu 提示',
    startBound.text === `已绑定账号 ${cmdUser}。如需更换，请先在网站上解绑后重新添加。\n发送 /menu 可以打开功能菜单。`,
    startBound.text);
  check('已绑定兜底引导同样附带菜单', Array.isArray(startBound.body.reply_markup?.keyboard));

  const startUnbound = await botReply('/start', CHAT.startUnbound);
  check('未绑定 chat 的 /start 兜底文案不变',
    startUnbound.text === `你好，这里是 ${SITE_NAME}。\n请先在网站的「账户安全 → Telegram → 添加」中生成绑定链接，再回到这里点击链接完成绑定。`,
    startUnbound.text);

  const unbind = await botReply('/unbind', CHAT.cmd);
  check('/unbind 引导回网站',
    unbind.text === '解绑需要在网站上完成：账户安全 → Telegram → 解绑，依次验证当前身份和恢复邮箱。', unbind.text);
  check('/unbind 不附菜单（账号操作优先于命令）', unbind.body.reply_markup === undefined);

  const badSecret = await botUpdate('/info', CHAT.cmd, { secret: 'wrong-secret' });
  check('错误 webhook 密钥被拒', badSecret.status === 200 && badSecret.data?.error === 'forbidden', JSON.stringify(badSecret.data));
  const noSecret = await botUpdate('/info', CHAT.cmd, { secret: '' });
  check('缺 webhook 密钥头同样被拒', noSecret.status === 200 && noSecret.data?.error === 'forbidden', JSON.stringify(noSecret.data));

  // 开关关闭：命令回明确文案，菜单同步撤下按钮（不宣传不可用的功能）。
  upsertSetting('tg_cmd_info_enabled', 'false');
  const infoOff = await botReply('/info', CHAT.cmd);
  check('/info 关闭时回明确文案', infoOff.text === '账户信息查询功能已由管理员关闭。', infoOff.text);
  check('/info 关闭后菜单撤下「账户信息」按钮',
    JSON.stringify(infoOff.body.reply_markup?.keyboard) === JSON.stringify([[{ text: '获取邀请' }], [{ text: '访问官网' }]]),
    JSON.stringify(infoOff.body.reply_markup ?? {}));

  upsertSetting('tg_cmd_invite_enabled', 'false');
  upsertSetting('tg_cmd_website_enabled', 'false');
  const inviteOff = await botReply('/invite', CHAT.cmd);
  check('/invite 关闭时回明确文案', inviteOff.text === '邀请链接功能已由管理员关闭。', inviteOff.text);
  const websiteOff = await botReply('/website', CHAT.cmd);
  check('/website 关闭时回明确文案', websiteOff.text === '官网入口已由管理员关闭。', websiteOff.text);
  const menuAllOff = await botReply('/menu', CHAT.cmd);
  check('三个命令全关时 /menu 不附空键盘', menuAllOff.body.reply_markup === undefined,
    JSON.stringify(menuAllOff.body.reply_markup ?? {}));
  const startAllOff = await botReply('/start', CHAT.cmd);
  check('全关时兜底引导也不附键盘（避免留停用的按钮）', startAllOff.body.reply_markup === undefined);
  deleteSetting('tg_cmd_info_enabled');
  deleteSetting('tg_cmd_invite_enabled');
  deleteSetting('tg_cmd_website_enabled');

  /* --- 8. 后台保存 → 公开配置白名单（Bot 凭据绝不能出无鉴权端点） --- */
  const saveRes = await callRetry('/api/admin/site-config', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      enable_tg_bind_guide: 'true',
      tg_group_url: 'https://t.me/zz-group',
      tg_channel_url: 'https://t.me/zz-channel',
      tg_support_url: 'https://t.me/zz-support',
      // 故意把凭据一起提交：后台保存必须把它们判为不公开。
      tg_bot_token: BOT_TOKEN,
      tg_webhook_secret: WEBHOOK_SECRET,
      tg_admin_chat_id: ADMIN_CHAT,
      tg_api_base: apiBase,
      tg_invite_template: 'x',
    },
  });
  check('管理员保存 Telegram 设置成功', saveRes.status === 200 && saveRes.data?.success === true, `${saveRes.status} ${errOf(saveRes)}`);

  const publicCfg = await call('/api/public/config');
  const cfg = publicCfg.data ?? {};
  check('绑定引导开关出现在公开配置', cfg.enable_tg_bind_guide === 'true', JSON.stringify(cfg.enable_tg_bind_guide));
  check('群组/频道/客服链接出现在公开配置',
    cfg.tg_group_url === 'https://t.me/zz-group' && cfg.tg_channel_url === 'https://t.me/zz-channel'
    && cfg.tg_support_url === 'https://t.me/zz-support',
    JSON.stringify({ g: cfg.tg_group_url, c: cfg.tg_channel_url, s: cfg.tg_support_url }));
  for (const secretKey of ['tg_bot_token', 'tg_webhook_secret', 'tg_admin_chat_id', 'tg_api_base', 'tg_invite_template', 'tg_webhook_url', 'tg_notify_dedup_hours']) {
    check(`公开配置不泄露 ${secretKey}`, !(secretKey in cfg), JSON.stringify(cfg[secretKey]));
  }
  check('公开配置正文里搜不到 Bot Token 明文', !JSON.stringify(cfg).includes(BOT_TOKEN));
  check('公开配置正文里搜不到 webhook 密钥明文', !JSON.stringify(cfg).includes(WEBHOOK_SECRET));
  check('后台保存把 tg_bot_token 判为不公开',
    Number(q1("select isPublic from SystemSetting where key = 'tg_bot_token'")?.isPublic) === 0);
  check('后台保存把 webhook 密钥判为不公开',
    Number(q1("select isPublic from SystemSetting where key = 'tg_webhook_secret'")?.isPublic) === 0);
  check('后台保存把绑定引导开关判为公开',
    Number(q1("select isPublic from SystemSetting where key = 'enable_tg_bind_guide'")?.isPublic) === 1);
  check('保存后 Bot Token 未被覆写', settingOf('tg_bot_token') === BOT_TOKEN, String(settingOf('tg_bot_token')).slice(0, 12));

  // 关掉引导开关：公开配置随之变成 'false'（前台据此不渲染横幅）。
  await callRetry('/api/admin/site-config', {
    method: 'POST', cookie: adminCookie, body: { enable_tg_bind_guide: 'false' },
  });
  const publicOff = await call('/api/public/config');
  check('引导开关关闭后公开配置为 false', publicOff.data?.enable_tg_bind_guide === 'false', JSON.stringify(publicOff.data?.enable_tg_bind_guide));

  // 第二道闸门：历史脏行（isPublic=1 的凭据）也不能出这个端点。
  upsertSetting('tg_bot_token', BOT_TOKEN, 1);
  const dirty = await call('/api/public/config');
  check('历史脏行 isPublic=1 的 Bot Token 仍被拦下', !('tg_bot_token' in (dirty.data ?? {})), JSON.stringify(dirty.data?.tg_bot_token));
  check('脏行被拦时其他公开键照常返回', dirty.data?.site_name === SITE_NAME, JSON.stringify(dirty.data?.site_name));
  upsertSetting('tg_bot_token', BOT_TOKEN, 0);

  /* --- 运行时闸门：小时级 sweep 定时器是否真的在跑着的进程里注册 ---
   * 本脚本用本地 stub 直接打 /api/telegram/webhook，因此**指令交互与推送本身
   * 不依赖定时器**；但 `tg_notify_user_expiry` 等自动提醒依赖它。
   * 「代码已接线」不等于「运行进程里活着」，事故记录见 scripts/lib/timer-runtime.mjs。 */
  const runtime = assertTimerRegistered({
    logLabel: 'TelegramNotify',
    registerLine: 'Registering telegram notify service...',
  });
  if (runtime.status === 'skip') {
    note('跳过运行时定时器断言（观测点不存在）', runtime.detail);
  } else {
    check('运行中的 dev server 真的注册了 telegram notify 定时器（不只是代码里写了）',
      runtime.status === 'ok', runtime.detail);
  }

  console.log(`\n${checks - failures}/${checks} passed${failures ? ` (${failures} FAILED)` : ''}`);
}

// 信号 / 退出兜底：被打断时也要还原设置，避免把 stub 配置留在 dev 库里
// （这条链路的真实事故记录见 scripts/lib/telegram-settings.mjs 的头注）。
const restoreOnce = installTelegramSettingsGuards(restoreAll, { asyncTeardown: () => stub.close() });

main()
  .catch((error) => { console.error(error); failures += 1; })
  .finally(() => {
    cleanup();
    restoreOnce();
    // 还原顺序有讲究：先清种子行再还原设置，避免"设置已还原、种子还在"的窗口里
    // 小时级 sweep 拿着真实 Bot Token 给夹具 chat 发消息。
    cleanup();
    stub.close();
    console.log('cleanup done');
    console.log(`${checks - failures}/${checks} 项检查通过${failures ? `（${failures} 项失败）` : ''}`);
    process.exit(failures ? 1 : 0);
  });
