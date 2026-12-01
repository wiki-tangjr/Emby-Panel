/**
 * 后台「APP 设置」13+ 个键 → 前台「客户端下载」区域的接线 E2E。
 *
 * 背景：`app_download_*` / `app_version_*` / `app_icon_*` / `app_download_notice`
 * 这一批键此前是**死开关**——设置页能改、`/api/public/config` 也如实公开了它们
 * （`isPublic` 判定按 `key.startsWith('app_')` 放行），但前台没有任何一行代码读，
 * 于是设置页那句「显示在教程页面 APP 下载区域下方的温馨提示」是一份从未兑现的承诺。
 * 接线后由 `lib/app-downloads.ts` 统一派生、`components/user-center/AppDownloadsPanel.tsx`
 * 渲染在 `/user/help/tutorial` 的教程网格之前。本脚本守住接线之后的真实行为。
 *
 * 覆盖面：
 * - **公开配置**：19 个键如实出现在 `/api/public/config`；`app_icon_*` 走
 *   `localImageOrEmpty`，远程图标 URL 被归一成空串（不把第三方图床/追踪像素带进会员浏览器）。
 * - **平台顺序与内容**：6 块磁贴的顺序与后台设置页逐字一致
 *   （Android → iOS → Windows → macOS → Android TV → Apple TV）——运营者在后台看到的
 *   排列，就是会员在前台看到的排列。版本号缺失/全空白时回落「点击下载」，
 *   绝不渲染一个空行。
 * - **URL 安全（`lib/safe-link.ts`）**：`javascript:`、带控制字符的 `java\tscript:`、
 *   协议相对 `//host`、无法解析的 `www.x.com` 一律**整块磁贴消失**（而不是渲染一个
 *   点了才报错的死链）；站内相对路径 `/docs` 放行且**不加** `target=_blank`
 *   （新开标签会破坏返回手势）；真外链加 `target=_blank rel="noopener noreferrer"`。
 * - **空态**：一个平台都没配下载链接时**整个 section 不渲染**——留一个只有标题和
 *   提示的空面板，等于告诉会员「本站有客户端，但你拿不到」，比什么都没有更糟。
 *   同时断言页面其余部分（标题、教程网格）照常渲染，面板消失不许带走整页。
 * - **温馨提示**：键缺失 → 回落 `APP_DOWNLOAD_NOTICE_DEFAULT`（后台 textarea 与前台
 *   共用同一常量，所以两端不可能分叉）；自定义多行 → 一行一个 `<li>`，空白行与首尾
 *   空白都清掉；**重复行**照常渲染两条（曾以文本当 React key，会触发重复 key 警告）；
 *   提示里含 http(s) 链接 → 渲染「打开下载页」，含 `javascript:` → 不渲染链接。
 * - **后台双向一致**：`app_download_notice` 缺行时 textarea 显示的默认文案 == 前台
 *   真正渲染的文案；在 textarea 里改成自定义内容并等自动保存落库后，前台立刻显示
 *   同样的行 —— 界面显示什么，生效行为就是什么。
 * - **黑白模式**：面板内文字无「冻结色」（前景色两态相同而背景明显变化 = 硬编码
 *   `text-white` 没有 `.light` 覆盖），且两态对比度都过线。面板只用语义 token，
 *   所以这是对「不许再引入硬编码颜色」的回归闸门。
 * - **响应式**：390/834/1440 三档无横向溢出，网格列数按断点变化（1 / 2 / 3）。
 * - **控制台与网络**：全程零 console error、零失败响应。
 *
 * 注入自检：`APPDL_INJECT_BAD=1` 不改任何断言，而是把**产品状态翻过来**再用同一批
 * 断言函数跑一遍——面板明明存在时 `assertPanelAbsent` 必须报红，面板明明缺失时
 * `assertPanelPresent` 必须报红。报绿就说明那两条断言恒真（最可能是选择器写错、
 * 永远匹配不到任何东西），「空态整块不渲染」这条核心保证等于没测。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *     node --no-warnings scripts/app-downloads-e2e.mjs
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
const SHOTS = process.env.SHOTS_DIR || '/tmp/app-downloads-shots';
/**
 * 跑测期间的「原始设置快照」落盘位置，用于跨进程自愈（见 healPreviousRun）。
 * 放在 /tmp 而不是仓库里：它是一次性运行态，不该进版本库、也不该被 verify 的
 * 文件树断言看见。
 */
const HEAL_SNAPSHOT = '/tmp/app-downloads-e2e-snapshot.json';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

const PREFIX = 'zz-appdl-';
const PASS = 'AppDl2026!pass';
const HASH = bcrypt.hashSync(PASS, 8);
const DAY = 86_400_000;
/** 让 /user/* 真正渲染而不是被门槛页顶替：planId + 未到期 + 有流量。 */
const PLAN_ID = Number(process.env.APPDL_PLAN_ID || 2);
const PLAN_TRAFFIC_GB = 700;

const INJECT = process.env.APPDL_INJECT_BAD === '1';
/**
 * 注入那一轮打给断言函数的 label。收尾要用**同一个常量**去点名失败项：写死一份
 * 前缀字符串的话，改 label 忘改这边就会匹配到 0 条，报出来的是「没点名」，
 * 把真实原因（断言其实没红）盖住。
 */
const INJECT_LABEL = '注入(状态翻过来)';

/** 与 `lib/app-downloads.ts` 的 `APP_PLATFORMS` 逐字一致（改一个字这里就该红）。 */
const PLATFORMS = [
  ['android', 'Android'],
  ['ios', 'iOS'],
  ['windows', 'Windows'],
  ['mac', 'macOS'],
  ['tv', 'Android TV'],
  ['apple_tv', 'Apple TV'],
];
/** 与 `lib/app-downloads.ts` 的 `APP_DOWNLOAD_NOTICE_DEFAULT` 逐字一致。 */
const NOTICE_DEFAULT_LINES = [
  '部分客户端下载链接（如 Google Play、App Store）可能需要网络代理（梯子）才能正常访问，请自行准备网络环境。',
  '苹果设备（iOS、macOS、Apple TV）的客户端通常需要非中国区 Apple ID 并在 App Store 购买下载，本站不提供免费下载或共享账号，请自行购买。',
];

/** 本脚本会改动的全部键：6 平台 × (下载/版本/图标) + 提示。 */
const TOUCHED_KEYS = [
  ...PLATFORMS.flatMap(([key]) => [
    `app_download_${key}`, `app_version_${key}`, `app_icon_${key}`,
  ]),
  'app_download_notice',
];

/**
 * 一份「全平台都配齐」的有效配置，作为大多数断言的基准态。
 *
 * 刻意让每个平台各踩一条不同的分支，这样一次导航就能覆盖全部渲染路径：
 * - android：外链 + 版本号 + 本地图标（`/logo.png` 是 `isLocalImagePath` 白名单里
 *   真实存在的文件，图标会渲染成 `<img>` 而不是 lucide 占位）。
 * - ios：外链 + 版本号 + 无图标 → 占位图标。
 * - windows：外链 + 版本号键**缺行** → 回落「点击下载」。
 * - mac：**站内相对路径** `/docs` → 放行，且不加 `target=_blank`。
 * - tv：外链 + 版本号为空串 → 回落「点击下载」。
 * - apple_tv：外链 + 版本号**全是空白** → trim 后为空 → 回落「点击下载」。
 */
const VALID_CONFIG = {
  app_download_android: 'https://dl.example.com/app-android.apk',
  app_version_android: 'v3.2.1',
  app_icon_android: '/logo.png',
  app_download_ios: 'https://apps.example.com/ios',
  app_version_ios: 'v3.2.0',
  app_download_windows: 'https://dl.example.com/app-windows.exe',
  app_download_mac: '/docs',
  app_download_tv: 'https://dl.example.com/app-tv.apk',
  app_download_apple_tv: 'https://apps.example.com/apple-tv',
  app_version_apple_tv: '   ',
};

const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
// dev server 会并发写同一个库；没有 busy_timeout 时 SQLite 直接抛 database is locked。
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
let activeBrowser = null;
const failedNames = [];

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

/* --------------------------- 设置快照 / 还原 --------------------------- */
/**
 * 跨进程自愈：上一轮若被 SIGKILL / OOM 打断，兜底 guard 来不及跑，库里就会留下
 * `app_download_android=https://dl.example.com/...` 这类**夹具残值**。本轮启动时会
 * 把它们当成"跑之前的原值"备份进 savedSettings，结束时再原样写回 —— 残值就此永久
 * 固化，而且会员真的会在教程页看到 example.com 的下载按钮。
 *
 * 与 telegram 那组不同，这里的残值**没有可靠的内在判据**：运营者本来就可以合法地
 * 把下载链接配成任何 https 地址，"见到 example.com 就删"是在猜。所以改成落盘：
 * 跑测开始即写快照（含持有者 PID、原始 value **与 isPublic**），结束时删掉。
 * 下一轮启动发现快照还在、且持有者已不在，就按快照精确还原。
 *
 * **isPublic 必须一起快照**：`/api/public/config` 只返回 `isPublic=1` 的行，脚本
 * 为了让种子配置对前台可见会把它置 1；只还原 value 的话，运营者原本 isPublic=0
 * 的键会被永久公开出去（那是信息泄漏，不只是脏数据）。
 */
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
  run('delete from User where username like ?', `${PREFIX}%`);
  console.log(`heal 已清掉上一轮残留的 ${PREFIX}* 种子账号`);
}
healPreviousRun();

/**
 * 本轮是否持有快照的所有权。只有持有者才在还原时删除它 —— 否则并发跑测下后到的
 * 那一轮会把先到那一轮的还原依据删掉，让先到的那一轮留下残值。
 * 必须用 `let` 在模块顶层声明：ESM 是严格模式，对未声明标识符赋值直接抛
 * ReferenceError，而那会发生在**还原之后**（收尾），失败得很隐蔽。
 */
let ownsHealSnapshot = false;

/** 写下本轮快照：这是自愈的依据，必须在改任何设置**之前**落盘。 */
function writeHealSnapshot(saved) {
  const obj = Object.fromEntries(saved);
  // **活持有者的快照不许覆盖**（并发跑测时的固化路径）：A、B 两轮同时在跑，A 先落盘
  // 并把键改脏；B 启动时正确地不自愈，但它捕获到的是 **A 已经改脏的值** —— 一旦让 B
  // 覆盖快照，A 结束时删掉的又是 B 那份，于是 B 按自己的快照把脏值写回库里，残值
  // 永久固化。所以快照归先到的那一轮所有，后来者只读不写、结束时也不删。
  //
  // 说明口径：两轮同时跑**本来就**会因共用 `zz-appdl-` 种子前缀而互相干扰，本脚本
  // 不支持真正的并行执行。所有权标记守的是那个**静默且不可逆**的失败。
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
      pid: process.pid,
      savedAt: Date.now(),
      settings: obj,
    }, null, 2));
    ownsHealSnapshot = true;
  } catch (error) {
    console.log(`NOTE 快照落盘失败（自愈将不可用，但不影响本轮判定）：${error?.message}`);
  }
}

/** 读出一行的 value 与 isPublic；缺行返回 null（还原时等价于删除）。 */
function readSettingRow(key) {
  const row = q1('select value, isPublic from SystemSetting where key = ?', key);
  return row ? { value: row.value, isPublic: row.isPublic ? 1 : 0 } : null;
}

const savedSettings = new Map(TOUCHED_KEYS.map((key) => [key, readSettingRow(key)]));
writeHealSnapshot(savedSettings);

/**
 * 写一个键。**isPublic=1 是必须的**：`/api/public/config` 只 `where: { isPublic: true }`，
 * 直接插库的行默认不公开，前台就永远看不到种子配置，所有断言都会在"面板不存在"上
 * 假绿。走后台保存路径时 isPublic 由 `key.startsWith('app_')` 白名单自动置 1，
 * 脚本绕过了那条路径，所以必须自己补上。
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
/** 把 TOUCHED_KEYS 写回快照；无上闩，中途清场与结尾还原都用它。 */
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
/** 一键把库置成「全平台配齐」的基准态。 */
function seedValidConfig() {
  for (const key of TOUCHED_KEYS) deleteSetting(key);
  for (const [key, value] of Object.entries(VALID_CONFIG)) setSetting(key, value);
}
/** 一键把下载链接全部清空（面板应当整块消失）。 */
function clearDownloads() {
  for (const [key] of PLATFORMS) deleteSetting(`app_download_${key}`);
}
const settingValue = (key) => q1('select value from SystemSetting where key = ?', key)?.value ?? null;

/* ------------------------------ 种子 / 清理 ------------------------------ */
const CHILD_TABLES = [
  ['Session', 'userId'], ['SecurityFlow', 'userId'], ['SecurityChallenge', 'userId'],
  ['SecurityEvent', 'userId'], ['NotifyLog', 'userId'], ['Order', 'userId'],
  ['CommissionLog', 'inviteeId'], ['CouponUsage', 'userId'],
];

function seedUser(username) {
  const now = Date.now();
  run(
    `insert into User
       (username, email, password, plainPassword, role, balance, commissionBalance,
        planId, trafficUsed, trafficLimit, expireDate, autoRenew, allowDownload,
        createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, ?, 0, ?, ?, 0, 0, ?, ?)`,
    username, `${username}@t.local`, HASH, PASS,
    PLAN_ID, PLAN_TRAFFIC_GB, now + 30 * DAY, now, now,
  );
  return Number(q1('select id from User where username = ?', username).id);
}

function cleanup() {
  const ids = qa('select id from User where username like ?', `${PREFIX}%`).map((r) => Number(r.id));
  for (const id of ids) {
    for (const [table, column] of CHILD_TABLES) run(`delete from "${table}" where "${column}" = ?`, id);
    run('delete from InviteCode where ownerId = ?', id);
    run('delete from MediaFavorite where userId = ?', id);
    run('delete from MediaPlaybackState where userId = ?', id);
  }
  run('delete from User where username like ?', `${PREFIX}%`);
  run('delete from NotifyLog where userId not in (select id from User)');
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

/** 从登录响应里挑出 `token=` 那条 set-cookie。 */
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
 * `Unexpected token '<'` 把整个脚本炸穿（2026-09-20 注入轮实测：已跑的 112 条断言
 * 全部丢失，只剩 catch 兜底那 1 条"失败"，且没有任何 FAIL 行可看）。
 * 该端点自己的 `try/catch` 产出的是 **JSON** 业务错误，那种情况照样立刻抛 ——
 * 重试只针对编译竞态，不会把真故障洗成网络抖动。
 */
async function publicConfig() {
  return fetchJsonResilient(`${BASE}/api/public/config`, {
    base: BASE,
    log: (msg) => console.log('NOTE ' + msg),
  });
}

/**
 * 预编译本脚本要用的路由。dev 是按路由惰性编译的，冷编译能到 8s 以上。
 *
 * 为什么必须预热 **POST**：dev 下首次命中某路由会先编译再处理请求，而编译过程会把
 * **在飞的请求体流**冲掉 —— handler 里 `await request.json()` 拿到空串，抛
 * `SyntaxError: Unexpected end of JSON input`，路由返回 500。GET 没有请求体，
 * 只是单纯等编译，所以不受影响。末段会打开 /admin/settings 并在提示 textarea 里
 * 打字，触发它的 1s 防抖自动保存（POST site-config + uhd-config），冷编译就正好撞在
 * 那两个 POST 上：前端把 500 记成 console.error，于是「无 console 报错」报红。
 * 这是测试基建的缺口，不是产品缺陷（前端有界重试立刻成功）。
 *
 * 预热一律用**无 cookie 的 POST**：handler 都先 `requireAdmin()` / 校验字段再读 body，
 * 会在鉴权或 400 处短路，零副作用（实测 SystemSetting 行数不变）。
 */
async function warmRoutes() {
  if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
  for (const p of ['/api/auth/login', '/api/admin/site-config', '/api/admin/uhd-config']) {
    await call(p, { body: {} }).catch(() => undefined);
  }
  await warmPaths(BASE, [
    '/api/public/config', '/api/public/tutorials', '/api/auth/me',
    '/user/help/tutorial', '/admin/settings?tab=app', '/docs',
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
 * @param {string} token 登录下发的 token cookie
 * @param {string} [theme] 用 addInitScript 预置 `localStorage.theme`：next-themes 的
 *   `attribute="class"` 会在首次绘制前把它落到 `<html class>` 上，于是不存在
 *   "先按暗色渲染再翻成亮色"的闪烁窗口，采集到的颜色就是该主题的真实颜色。
 */
async function newContext(browser, token, { width = 1440, height = 950, theme } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  if (theme) {
    await ctx.addInitScript((t) => {
      try { localStorage.setItem('theme', t); } catch { /* opaque origin */ }
    }, theme);
  }
  await ctx.addCookies([{
    name: 'token', value: token, domain: new URL(BASE).hostname,
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  await ctx.addInitScript(COLOR_PROBE_INIT);
  return ctx;
}

/* ------------------------------- 页面对象 ------------------------------- */
const PANEL = 'section[aria-labelledby="app-downloads-title"]';
const TUTORIAL_URL = `${BASE}/user/help/tutorial`;

/** 打开教程页并等它真正画完（客户端组件：先 spinner，再 fetch config + tutorials）。 */
async function gotoTutorial(page) {
  await gotoResilient(page, TUTORIAL_URL,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  // 面板存在与否取决于 config，而 config 是挂载后 axios 拉的；等标题出现说明
  // loading 态已经结束（spinner 里没有 h1「使用教程」）。
  await page.locator('h1:text-is("使用教程")').first().waitFor({ timeout: 60000 });
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
}

/** 读出面板的全部渲染事实，一次 evaluate 拿完（少几次 round-trip，机器凉快些）。 */
async function readPanel(page) {
  return page.evaluate((sel) => {
    const panel = document.querySelector(sel);
    if (!panel) return { present: false };
    const tiles = [...panel.querySelectorAll('a[data-app-download]')].map((a) => ({
      key: a.getAttribute('data-app-download'),
      href: a.getAttribute('href'),
      target: a.getAttribute('target'),
      rel: a.getAttribute('rel'),
      // 磁贴里两行文字：第一行是平台名，第二行是版本号或「点击下载」。
      label: a.querySelector('span span')?.textContent?.trim() ?? '',
      sub: [...a.querySelectorAll('span > span.block')].map((n) => n.textContent.trim())[1] ?? '',
      img: a.querySelector('img')?.getAttribute('src') ?? null,
      svg: a.querySelector('svg') ? true : false,
      visible: a.getBoundingClientRect().width > 0,
    }));
    const grid = panel.querySelector('.grid');
    const noticeBox = panel.querySelector('ul');
    const noticeItems = noticeBox ? [...noticeBox.querySelectorAll(':scope > li')].map((li) => li.textContent.trim()) : [];
    const noticeLink = panel.querySelector('a:not([data-app-download])');
    const rect = panel.getBoundingClientRect();
    return {
      present: true,
      tiles,
      noticeItems,
      noticeLink: noticeLink ? { text: noticeLink.textContent.trim(), href: noticeLink.getAttribute('href'), target: noticeLink.getAttribute('target') } : null,
      heading: panel.querySelector('h2')?.textContent?.trim() ?? '',
      gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length : null,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }, PANEL);
}

/**
 * 「面板存在且内容正确」这组断言。
 *
 * 抽成函数不只是为了复用：注入自检要拿**同一个函数**去跑一次"面板其实不存在"的
 * 场景，报绿就说明这些断言恒真（最可能是选择器写错，永远匹配不到任何东西）。
 */
async function assertPanelPresent(label, page, expectations = {}) {
  const panel = await readPanel(page);
  check(`${label}：客户端下载面板已渲染`, panel.present === true,
    panel.present ? '' : `页面上找不到 ${PANEL}`);
  if (!panel.present) return panel;

  check(`${label}：面板标题是「客户端下载」`, panel.heading === '客户端下载', panel.heading);

  const wantKeys = expectations.keys ?? PLATFORMS.map(([k]) => k);
  check(`${label}：磁贴数量正确`, panel.tiles.length === wantKeys.length,
    `实际 ${panel.tiles.length} 块 [${panel.tiles.map((t) => t.key).join(',')}]，期望 ${wantKeys.length} 块 [${wantKeys.join(',')}]`);
  check(`${label}：平台顺序与后台设置页一致（Android→iOS→Windows→macOS→Android TV→Apple TV）`,
    panel.tiles.map((t) => t.key).join(',') === wantKeys.join(','),
    panel.tiles.map((t) => t.key).join(','));

  const labelByPlatform = Object.fromEntries(PLATFORMS);
  const badLabels = panel.tiles.filter((t) => t.label !== labelByPlatform[t.key]);
  check(`${label}：每块磁贴的平台名正确`, badLabels.length === 0,
    badLabels.map((t) => `${t.key}=${t.label}`).join(' | '));

  if (expectations.hrefs) {
    const badHrefs = Object.entries(expectations.hrefs)
      .filter(([key, href]) => panel.tiles.find((t) => t.key === key)?.href !== href);
    check(`${label}：磁贴 href 与库里配的下载链接一致`, badHrefs.length === 0,
      badHrefs.map(([k, v]) => `${k} 期望 ${v} 实际 ${panel.tiles.find((t) => t.key === k)?.href}`).join(' | '));
  }

  if (expectations.subs) {
    const badSubs = Object.entries(expectations.subs)
      .filter(([key, sub]) => panel.tiles.find((t) => t.key === key)?.sub !== sub);
    check(`${label}：版本号/回落文案正确`, badSubs.length === 0,
      badSubs.map(([k, v]) => `${k} 期望「${v}」实际「${panel.tiles.find((t) => t.key === k)?.sub}」`).join(' | '));
  }

  // 站外链接必须新开标签且带 noopener（否则新页面能通过 window.opener 反过来改写
  // 本页地址）；站内相对路径刻意**不**加 target（新开标签破坏返回手势）。
  const external = panel.tiles.filter((t) => /^https?:\/\//i.test(t.href || ''));
  const internal = panel.tiles.filter((t) => (t.href || '').startsWith('/'));
  const badExternal = external.filter((t) => t.target !== '_blank' || t.rel !== 'noopener noreferrer');
  check(`${label}：站外链接一律 target=_blank + rel=noopener noreferrer`, badExternal.length === 0,
    badExternal.map((t) => `${t.key} target=${t.target} rel=${t.rel}`).join(' | '));
  const badInternal = internal.filter((t) => t.target || t.rel);
  check(`${label}：站内相对路径不加 target（保留返回手势）`, badInternal.length === 0,
    badInternal.map((t) => `${t.key} target=${t.target} rel=${t.rel}`).join(' | '));

  if (expectations.iconKeys) {
    for (const key of expectations.iconKeys) {
      const tile = panel.tiles.find((t) => t.key === key);
      check(`${label}：${key} 渲染运营者上传的图标 <img>`,
        Boolean(tile?.img), `img=${tile?.img} svg=${tile?.svg}`);
    }
  }
  if (expectations.fallbackIconKeys) {
    for (const key of expectations.fallbackIconKeys) {
      const tile = panel.tiles.find((t) => t.key === key);
      check(`${label}：${key} 没配图标时回落到 lucide 占位图标`,
        Boolean(tile?.svg) && tile?.img === null, `img=${tile?.img} svg=${tile?.svg}`);
    }
  }

  if (expectations.notice !== undefined) {
    check(`${label}：温馨提示逐行渲染（一行一个 <li>）`,
      panel.noticeItems.length === expectations.notice.length
      && panel.noticeItems.every((line, i) => line.includes(expectations.notice[i])),
      `实际 ${panel.noticeItems.length} 行，期望 ${expectations.notice.length} 行 :: ${panel.noticeItems.map((s) => s.slice(0, 30)).join(' | ')}`);
  }
  if (expectations.noticeLinkHref !== undefined) {
    check(`${label}：提示区链接「打开下载页」指向配置里的地址`,
      panel.noticeLink?.href === expectations.noticeLinkHref,
      `实际 ${JSON.stringify(panel.noticeLink)}`);
  }
  if (expectations.noNoticeLink) {
    check(`${label}：提示里没有可用链接时不渲染「打开下载页」`,
      panel.noticeLink === null, JSON.stringify(panel.noticeLink));
  }
  check(`${label}：所有磁贴都真的可见（不是 0×0 的隐藏节点）`,
    panel.tiles.every((t) => t.visible), panel.tiles.filter((t) => !t.visible).map((t) => t.key).join(','));
  return panel;
}

/**
 * 「面板整块不渲染」这条断言。注入自检会拿它去跑一次面板**存在**的场景。
 *
 * @param {string[]} [stillThere] 面板消失后页面上**仍然**该在的东西——空态不许把
 *   整页带走，只断言 count=0 是查不出"顺手把教程页删了"这种回归的。
 */
async function assertPanelAbsent(label, page, stillThere = []) {
  const count = await page.locator(PANEL).count();
  check(`${label}：一个可用下载链接都没有时整个面板不渲染`, count === 0, `找到 ${count} 个 ${PANEL}`);
  const tiles = await page.locator('a[data-app-download]').count();
  check(`${label}：页面上不留任何下载磁贴`, tiles === 0, `找到 ${tiles} 块磁贴`);
  for (const text of stillThere) {
    check(`${label}：页面其余部分照常渲染（「${text}」仍在）`,
      (await page.locator(`text=${text}`).count()) > 0);
  }
}

/**
 * 离开设置页之前，等它的自动保存**真的落定**。
 *
 * 为什么必须有这一步：设置页是 1s 防抖自动保存，打完字后那条 POST 还在飞行中。
 * 此时一旦导航或关页，浏览器会**中止**该请求，dev 服务端读到的请求体就是被截断的
 * 空串 —— handler 抛 `SyntaxError`，被兜底 catch 记成 500，前端再打出
 * `Auto-save failed`，于是「无 console 报错」报红。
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

/** 轮询直到条件成立：设置行由后台 1s 防抖自动保存写入，不是同步的。 */
async function until(label, test, { timeoutMs = 30000, intervalMs = 250 } = {}) {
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

/* ====================================================================== */
async function main() {
  // 上游零触达闸门必须**先于一切**装上：末段会用浏览器打开 /admin/settings，
  // 那个页面挂载时会打 /api/admin/uhd-config 等接口，其中上游相关的是服务端直调。
  const releaseUpstreamBlock = acquireUpstreamBlock('app-downloads-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const uhdBefore = fs.existsSync(UHD_CONFIG) ? fs.readFileSync(UHD_CONFIG, 'utf8') : null;
  const logStart = logMark();

  fs.mkdirSync(SHOTS, { recursive: true });
  applySnapshot(); // 先回到"跑之前的样子"，避免上一轮被 SIGKILL 留下的残值影响判定
  cleanup();
  await warmRoutes();

  const rowsBefore = Number(q1('select count(*) as n from SystemSetting').n);
  console.log(`起跑设置行数 ${rowsBefore}，本次会触碰 ${TOUCHED_KEYS.length} 个键`);

  /* ============ 1. 种子账号 ============ */
  const username = `${PREFIX}${Date.now().toString(36)}`;
  const userId = seedUser(username);
  console.log('seeded user', userId, username);
  const token = await login(username, PASS);

  // `let` 而不是 `const`：第 11 节关闭浏览器后要把它置回 null。
  // 注入自检用 `browser === null ? await launch() : browser` 决定要不要重开，
  // 若这里留着一个**已关闭**的句柄，那个判定永远走 else，把死句柄传进
  // newContext，注入轮直接以 "Target page, context or browser has been closed"
  // 崩在 catch 兜底里（表现成 1 项失败、且一条 FAIL 都没有，很难看出真因）。
  let browser = await launch();
  const ctx = await newContext(browser, token, { theme: 'dark' });
  const page = await ctx.newPage();

  const consoleErrors = [];
  const failedResponses = [];
  const upstreamHits = [];
  for (const p of [page]) {
    p.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
    });
    p.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));
    p.on('response', (res) => {
      if (res.status() >= 400) failedResponses.push(`${res.status()} ${res.url().replace(BASE, '')}`);
    });
    p.on('request', (r) => {
      if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
    });
  }

  /* ============ 2. 公开配置如实反映库里的值 ============ */
  seedValidConfig();
  // 图标走 localImageOrEmpty：远程 URL 必须被归一成空串，不把第三方图床带进会员浏览器。
  setSetting('app_icon_ios', 'https://cdn.example.com/tracking-pixel.png');
  setSetting('app_icon_windows', 'javascript:alert(1)');

  let config = await publicConfig();
  check('/api/public/config 公开了全部 6 个下载链接',
    PLATFORMS.every(([k]) => config[`app_download_${k}`] === VALID_CONFIG[`app_download_${k}`]),
    PLATFORMS.map(([k]) => `${k}=${config[`app_download_${k}`]}`).join(' '));
  check('/api/public/config 公开了版本号',
    config.app_version_android === 'v3.2.1' && config.app_version_ios === 'v3.2.0');
  check('本地图标路径原样公开', config.app_icon_android === '/logo.png', String(config.app_icon_android));
  check('远程图标 URL 被归一成空串（不引入第三方图床/追踪像素）',
    config.app_icon_ios === '', JSON.stringify(config.app_icon_ios));
  check('非图片路径的图标值同样被归一成空串',
    config.app_icon_windows === '', JSON.stringify(config.app_icon_windows));
  check('提示键缺行时 /api/public/config 里就是缺行（默认值只在渲染层回落）',
    config.app_download_notice === undefined, JSON.stringify(config.app_download_notice));

  /* ============ 3. 基准态：面板与 6 块磁贴 ============ */
  await gotoTutorial(page);
  const basePanel = await assertPanelPresent('基准态', page, {
    hrefs: Object.fromEntries(PLATFORMS.map(([k]) => [k, VALID_CONFIG[`app_download_${k}`]])),
    subs: {
      android: 'v3.2.1',        // 配了版本号 → 显示版本号
      ios: 'v3.2.0',
      windows: '点击下载',       // 版本号键缺行 → 回落
      mac: '点击下载',           // 版本号键缺行 → 回落
      tv: '点击下载',
      apple_tv: '点击下载',      // 版本号全是空白 → trim 后为空 → 回落
    },
    iconKeys: ['android'],       // 配了本地图标 → <img>
    fallbackIconKeys: ['ios', 'windows', 'mac', 'tv', 'apple_tv'],
    notice: NOTICE_DEFAULT_LINES,
    noNoticeLink: true,
  });
  await page.screenshot({ path: `${SHOTS}/01-baseline-dark.png`, fullPage: true });

  /* ============ 4. URL 安全：坏链接整块磁贴消失，而不是渲染死链 ============ */
  const badUrls = [
    ['javascript:alert(1)', 'javascript: 伪协议'],
    ['  java\tscript:alert(1)', '带空白与制表符的 javascript:（浏览器会先剥掉控制字符）'],
    ['//evil.example/x', '协议相对 URL（能跳到任意站点）'],
    ['/\\evil.example/x', '反斜杠变体的协议相对 URL'],
    ['www.example.com/app.apk', '无 scheme 的裸域名（浏览器会当相对路径解析）'],
    ['data:text/html,<script>alert(1)</script>', 'data: URL'],
    ['ftp://example.com/app.apk', 'ftp: 协议'],
    ['', '空串'],
    ['   ', '全空白'],
  ];
  for (const [value, why] of badUrls) {
    setSetting('app_download_android', value);
    await gotoTutorial(page);
    const panel = await readPanel(page);
    const leaked = panel.present && panel.tiles.some((t) => t.key === 'android');
    check(`非法下载链接被拒（${why}）`, !leaked,
      leaked ? `android 磁贴仍然渲染，href=${panel.tiles.find((t) => t.key === 'android')?.href}` : '');
    check(`非法下载链接只影响它自己那一块（其余 5 块仍在）`,
      panel.present === true && panel.tiles.length === 5, `实际 ${panel.tiles.length} 块`);
  }
  // mailto 在 safeHref 的白名单里（客服邮箱要用），此处把既有契约钉住。
  setSetting('app_download_android', 'mailto:app@example.com');
  await gotoTutorial(page);
  check('mailto: 按既有契约放行（safeHref 白名单含 mailto）',
    (await readPanel(page)).tiles.some((t) => t.key === 'android' && t.href === 'mailto:app@example.com'));

  /* ============ 5. 空态：一个可用链接都没有 → 整块不渲染 ============ */
  seedValidConfig();
  clearDownloads();
  await gotoTutorial(page);
  await assertPanelAbsent('空态', page, ['使用教程', '刷新']);
  config = await publicConfig();
  check('空态时 /api/public/config 里也确实没有下载键',
    PLATFORMS.every(([k]) => config[`app_download_${k}`] === undefined));
  await page.screenshot({ path: `${SHOTS}/02-empty.png`, fullPage: true });

  /* ============ 6. 只配一个平台：面板照常出现，只有那一块磁贴 ============ */
  setSetting('app_download_windows', 'https://dl.example.com/only-windows.exe');
  await gotoTutorial(page);
  await assertPanelPresent('单平台', page, {
    keys: ['windows'],
    hrefs: { windows: 'https://dl.example.com/only-windows.exe' },
    subs: { windows: '点击下载' },
  });

  /* ============ 7. 温馨提示：默认回落 / 自定义多行 / 空行 / 重复行 / 链接 ============ */
  seedValidConfig();
  const customNotice = [
    '  第一行提示（前后有空白，应当被 trim）  ',
    '',
    '   ',
    '第二行提示',
    '第二行提示', // 刻意重复：曾以文本当 React key，会触发重复 key 警告
    'https://dl.example.com/all-clients',
  ].join('\n');
  setSetting('app_download_notice', customNotice);
  await gotoTutorial(page);
  const noticePanel = await assertPanelPresent('自定义提示', page, {
    notice: ['第一行提示（前后有空白，应当被 trim）', '第二行提示', '第二行提示', 'https://dl.example.com/all-clients'],
    noticeLinkHref: 'https://dl.example.com/all-clients',
  });
  check('空白行不会被渲染成只有项目符号的空 <li>',
    noticePanel.noticeItems.every((line) => line.replace(/[\s•·]/g, '').length > 0),
    JSON.stringify(noticePanel.noticeItems));
  check('重复的两行提示都渲染（不触发 React 重复 key）',
    noticePanel.noticeItems.filter((l) => l.includes('第二行提示')).length === 2,
    JSON.stringify(noticePanel.noticeItems));
  await page.screenshot({ path: `${SHOTS}/03-notice-custom.png`, fullPage: true });

  // 提示里的链接同样要过 safeHref：javascript: 不许变成可点击的 href。
  setSetting('app_download_notice', '下载前请先阅读\njavascript:alert(1)');
  await gotoTutorial(page);
  await assertPanelPresent('提示里的非法链接', page, {
    notice: ['下载前请先阅读', 'javascript:alert(1)'],
    noNoticeLink: true,
  });
  const evilLink = await page.evaluate(() => {
    const panel = document.querySelector('section[aria-labelledby="app-downloads-title"]');
    return panel ? [...panel.querySelectorAll('a')].map((a) => a.getAttribute('href')) : [];
  });
  check('面板内不存在任何 javascript: 的 href',
    !evilLink.some((href) => /^javascript:/i.test((href || '').replace(/[\u0000-\u0020\u007F]/g, ''))),
    JSON.stringify(evilLink));

  // 全是空白 → 视同未配置，回落默认文案（合规提示不许静默消失）。
  setSetting('app_download_notice', '   \n  \n ');
  await gotoTutorial(page);
  await assertPanelPresent('提示全空白', page, { notice: NOTICE_DEFAULT_LINES });

  /* ============ 8. 黑白模式：无冻结色 + 两态对比度都过线 ============ */
  seedValidConfig();
  deleteSetting('app_download_notice');
  const themeRuns = {};
  for (const theme of ['dark', 'light']) {
    const themeCtx = await newContext(browser, token, { theme });
    const themePage = await themeCtx.newPage();
    themePage.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(`[${theme}] ${m.text().slice(0, 200)}`);
    });
    themePage.on('pageerror', (e) => consoleErrors.push(`[${theme}] PAGEERROR ${String(e).slice(0, 200)}`));
    await gotoTutorial(themePage);
    const applied = (await themePage.evaluate(() => document.documentElement.className)).includes(theme);
    check(`${theme} 主题已应用到 <html class>`, applied,
      await themePage.evaluate(() => document.documentElement.className));
    // 作用域到面板本身：页面级采集会把页面其他文案当成面板文案报出来。
    themeRuns[theme] = await themePage.locator(PANEL).evaluate(collectRuns);
    check(`${theme} 模式下面板内采集到了文字（不是在测一个空壳）`,
      themeRuns[theme].length >= 8, `runs=${themeRuns[theme].length}`);
    await themePage.screenshot({ path: `${SHOTS}/04-${theme}.png`, fullPage: true });
    await themeCtx.close();
  }

  const darkByText = new Map();
  for (const r of themeRuns.dark) {
    const k = `${r.text}@${r.x},${r.y}`;
    if (!darkByText.has(k)) darkByText.set(k, r);
  }
  /**
   * 「冻结色」= 前景色两态完全相同、而它背后的背景明显变了。
   *
   * 这正是用户报的那类 bug：硬编码 `text-white` 没有 `.light` 覆盖，暗色下正常、
   * 亮色下白字压白底。压在饱和主色上的白字是**合法**的（两态都该是白的），
   * 所以判据必须带"背景确实变了"这一半，否则主色按钮会被误报。
   */
  const stuck = [];
  for (const light of themeRuns.light) {
    const dark = darkByText.get(`${light.text}@${light.x},${light.y}`);
    if (!dark) continue;
    const fgSame = dark.crgba.slice(0, 3).join(',') === light.crgba.slice(0, 3).join(',');
    const bgMoved = luminance(dark.bgrgba) - luminance(light.bgrgba);
    if (fgSame && Math.abs(bgMoved) > 0.15) stuck.push(`${light.text}(fg=${light.color} bgL暗=${luminance(dark.bgrgba).toFixed(2)} bgL亮=${luminance(light.bgrgba).toFixed(2)})`);
  }
  check('面板内无「文字颜色未跟随主题切换」问题', stuck.length === 0, stuck.slice(0, 8).join(' | '));

  for (const theme of ['dark', 'light']) {
    const bad = [];
    for (const r of themeRuns[theme]) {
      const ratio = contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba);
      // 与 theme-sweep 同口径的"肯定坏了"线：装饰性小字与禁用态在上游也低于 3.0，
      // 2.0 以下才是真的读不出来。
      if (ratio < 2.0) bad.push(`${r.text}=${ratio.toFixed(2)}`);
    }
    check(`${theme} 模式下面板内文字对比度不低于 2.0`, bad.length === 0, bad.slice(0, 8).join(' | '));
    // 亮色模式下不许有近白色正文：那是"暗色专属配色漏到亮色"的典型症状。
    if (theme === 'light') {
      const nearWhite = themeRuns.light.filter((r) => {
        const fg = composite(r.crgba, r.bgrgba);
        return luminance(fg) > 0.85 && luminance(r.bgrgba) > 0.6;
      });
      check('亮色模式下面板内没有近白色正文压在浅背景上', nearWhite.length === 0,
        nearWhite.slice(0, 8).map((r) => r.text).join(' | '));
    }
  }

  /* ============ 9. 响应式：390 / 834 / 1440 ============ */
  // 断点来自面板的 `grid gap-3 sm:grid-cols-2 xl:grid-cols-3`。列数按**实际算出来的**
  // grid-template-columns 数，而不是去猜 Tailwind 类名有没有生效：类名在、但被
  // 某个 `.user-shell` 覆盖吃掉的情况，只有算出来的值能发现。
  for (const [width, height, label, wantCols] of [
    [390, 844, 'mobile(390)', 1],
    [834, 1112, 'tablet(834)', 2],
    [1440, 950, 'desktop(1440)', 3],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(700);
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      shell: (document.querySelector('.user-shell')?.scrollWidth || 0) - window.innerWidth,
    }));
    check(`${label} 无横向溢出`, overflow.doc <= 1 && overflow.shell <= 1, JSON.stringify(overflow));
    const panel = await readPanel(page);
    check(`${label} 面板仍然存在`, panel.present === true);
    check(`${label} 网格列数是 ${wantCols}`, panel.gridColumns === wantCols,
      `实际 ${panel.gridColumns} 列，面板宽 ${panel.width}px`);
    const clipped = await page.evaluate((sel) => {
      const panel = document.querySelector(sel);
      if (!panel) return [];
      return [...panel.querySelectorAll('a[data-app-download]')]
        .filter((a) => {
          const r = a.getBoundingClientRect();
          return r.right > window.innerWidth + 1 || r.left < -1;
        })
        .map((a) => a.getAttribute('data-app-download'));
    }, PANEL);
    check(`${label} 没有磁贴被裁到视口外`, clipped.length === 0, clipped.join(','));
    await page.screenshot({ path: `${SHOTS}/05-${label}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 950 });

  /* ============ 10. 后台双向一致：界面显示什么，生效行为就是什么 ============ */
  // 提示键缺行时，后台 textarea 显示的默认文案必须 == 前台真正渲染的文案。
  // 接线前这个默认值只存在于输入框的显示层，库里没有这一行，会员一行都看不到。
  deleteSetting('app_download_notice');
  const adminToken = await login(ADMIN_USER, ADMIN_PASS);
  const adminCtx = await newContext(browser, adminToken);
  const adminPage = await adminCtx.newPage();
  const adminConsoleErrors = [];
  adminPage.on('console', (m) => {
    if (m.type() === 'error') adminConsoleErrors.push(m.text().slice(0, 200));
  });
  adminPage.on('pageerror', (e) => adminConsoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));
  adminPage.on('response', (res) => {
    if (res.status() >= 400) failedResponses.push(`[admin] ${res.status()} ${res.url().replace(BASE, '')}`);
  });

  await gotoResilient(adminPage, `${BASE}/admin/settings?tab=app`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  const noticeArea = adminPage.locator('textarea').last();
  await noticeArea.waitFor({ timeout: 90000 });
  await adminPage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);

  const textareaValue = await noticeArea.inputValue();
  check('提示键缺行时后台 textarea 显示默认文案（与前台回落值同源）',
    textareaValue.trim() === NOTICE_DEFAULT_LINES.join('\n').trim(),
    `textarea=${textareaValue.slice(0, 60)}…`);
  check('后台默认文案与前台渲染的两行逐字一致',
    textareaValue.split('\n').map((s) => s.trim()).filter(Boolean).join('|')
      === NOTICE_DEFAULT_LINES.join('|'));

  // 在后台改提示 → 自动保存落库 → 前台立刻显示同样的行。这条走的是真实运营路径，
  // 不是脚本直接写库，所以它同时验证了 isPublic 白名单（后台存完前台才看得到）。
  const editedNotice = '后台改过的第一行\n后台改过的第二行';
  await noticeArea.fill(editedNotice);
  const saved = await until('后台自动保存把提示写进库',
    () => settingValue('app_download_notice') === editedNotice, { timeoutMs: 30000 });
  check('后台编辑提示后自动保存落库', saved, `库里现在是 ${JSON.stringify(settingValue('app_download_notice'))}`);
  const savedConfig = await publicConfig();
  check('后台存下的提示键带 isPublic=1（否则前台永远读不到）',
    savedConfig.app_download_notice === editedNotice, JSON.stringify(savedConfig.app_download_notice));
  await gotoTutorial(page);
  await assertPanelPresent('后台改完提示后的前台', page, {
    notice: ['后台改过的第一行', '后台改过的第二行'],
    noNoticeLink: true,
  });
  await waitForAutoSaveSettled(adminPage);
  await adminPage.screenshot({ path: `${SHOTS}/06-admin-app-tab.png`, fullPage: true });
  check('后台 APP 设置页无 console 报错', adminConsoleErrors.length === 0,
    adminConsoleErrors.slice(0, 4).join(' | '));
  await adminCtx.close();

  /* ============ 11. 收尾：控制台 / 网络 / 上游 / 还原 ============ */
  check('用户端全程无 console 报错', consoleErrors.length === 0, consoleErrors.slice(0, 6).join(' | '));
  check('全程无 4xx/5xx 响应', failedResponses.length === 0, failedResponses.slice(0, 6).join(' | '));
  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));

  // 日志切片在浏览器关闭**之后**再读，避免漏掉仍在飞行中的服务端上游请求。
  await ctx.close();
  await browser.close();
  browser = null;
  activeBrowser = null;
  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  /* ============ 12. 注入自检：那两条核心断言必须真的有鉴别力 ============ */
  if (INJECT) {
    // 把产品状态**翻过来**，再用同一批断言函数跑一遍。它们必须报红 ——
    // 报绿就说明断言恒真（最可能是选择器写错、永远匹配不到任何东西），
    // 本轮"空态整块不渲染"与"配齐就渲染"两条核心保证等于没测。
    // 注意这里刻意不改断言本身：要验的是断言的鉴别力，不是 check() 会不会输出 FAIL。
    const injectCtx = await newContext(browser === null ? await launch() : browser, token, { theme: 'dark' });
    const injectPage = await injectCtx.newPage();

    seedValidConfig();
    await gotoTutorial(injectPage);
    const beforeAbsent = failures;
    await assertPanelAbsent(INJECT_LABEL, injectPage);
    const absentFails = failures - beforeAbsent;
    check('注入自检：面板存在时「面板不渲染」断言确实报红（证明它不是恒真）',
      absentFails >= 1, `新增失败 ${absentFails} 条（期望 ≥1）`);

    clearDownloads();
    await gotoTutorial(injectPage);
    const beforePresent = failures;
    await assertPanelPresent(INJECT_LABEL, injectPage, { keys: PLATFORMS.map(([k]) => k) });
    const presentFails = failures - beforePresent;
    check('注入自检：面板缺失时「面板已渲染」断言确实报红（证明它不是恒真）',
      presentFails >= 1, `新增失败 ${presentFails} 条（期望 ≥1）`);

    await injectCtx.close();
  }

  /* ============ 13. 还原与清场 ============ */
  restoreSettingsOnce();
  cleanup();
  check('种子账号已清零',
    Number(q1(`select count(*) as n from User where username like '${PREFIX}%'`).n) === 0);
  const leftover = TOUCHED_KEYS.filter((key) => {
    const expected = savedSettings.get(key);
    const actual = readSettingRow(key);
    if (!expected) return actual !== null;
    return !actual || actual.value !== expected.value || actual.isPublic !== expected.isPublic;
  });
  check('设置键集还原成跑之前的样子（value 与 isPublic 都还原）',
    leftover.length === 0, JSON.stringify(leftover));
  check('设置总行数回到跑之前',
    Number(q1('select count(*) as n from SystemSetting').n) === rowsBefore,
    `现在 ${q1('select count(*) as n from SystemSetting').n}，跑之前 ${rowsBefore}`);
  const uhdAfter = fs.existsSync(UHD_CONFIG) ? fs.readFileSync(UHD_CONFIG, 'utf8') : null;
  check('后台自动保存没有改动上游配置文件', uhdAfter === uhdBefore);
  check('自愈快照已删除', !fs.existsSync(HEAL_SNAPSHOT));

  if (INJECT) {
    // 注入模式下**必须**有失败，且失败要点名到那两个断言函数。前缀从 INJECT_LABEL
    // 推导：写死一份字符串会在函数改名时悄悄失配（失配报的是"没点名"，反而盖住
    // 真实的鉴别力结论）。
    const named = failedNames.filter((n) => n.startsWith(`${INJECT_LABEL}：`));
    check('注入自检：脚本确实报红了（不是恒绿）', failures > 0, `failures=${failures}`);
    check('注入自检：报红项点名到注入的那两组断言', named.length >= 2,
      `点名 ${named.length} 条 :: ${JSON.stringify(named.slice(0, 6))}`);
    console.log(`\n注入自检失败项：${failedNames.join(' | ')}`);
  }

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
  // 还原真的落地了，快照的使命就结束了。删掉它，下一轮才不会把"已经干净的库"
  // 当成被打断的残值再动一次。仅当本轮持有所有权时才删：并发场景下后到的那一轮
  // 没写过快照，若它也来删，就等于把先到那一轮的还原依据抢走。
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
    // 所有还开着的页面打出来 —— 这是区分"面板没渲染"与"页面没水合"的唯一线索。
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
