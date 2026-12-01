/**
 * 后台「订阅规则」两个开关 E2E —— `allow_subscription_change` + `enable_proration`。
 *
 * 背景：这两个键此前是**死开关**。设置页能改、界面还写着承诺（「开启后用户将会可以
 * 对订阅计划进行变更」/「开启后用户更换订阅将会由系统对原有订阅进行剩余流量、剩余
 * 时长结合折抵」），但全仓没有一行代码读它们 —— `POST /api/shop/switch` 永远允许变更、
 * 永远按比例折抵，运营者把开关关掉等于没关。接线后由 `lib/payment/subscription-policy.ts`
 * 统一裁决，本脚本守住接线之后的真实行为：
 *
 * **口径：缺行 = 开**（`value !== 'false'`），刻意与 `enable_email_alerts` 那组的
 * `=== 'true'` 相反。接线之前线上的真实行为就是「允许变更 + 折抵」，把缺行判成关会
 * 让所有还没保存过这两个键的库一夜之间失去换套餐能力（回退现有功能）。设置页的渲染
 * 口径同步改成 `!== 'false'`，所以本脚本**同时**断言界面表达式与服务端解析函数一致：
 * 界面显示什么，服务端就是什么，两个方向都不许撒谎。
 *
 * 覆盖面（开关两态 × 3 个端点 × preview/commit）：
 * - `allow_subscription_change=false`：换套餐的**试算与提交一起**拒（403 + 固定文案），
 *   拿不到一份永远不会兑现的报价；`/api/shop/purchase` 这条后门同样堵死（带生效订阅
 *   买**另一个**套餐会改写 planId），但**续费与新购不受影响**；团队结算的换套餐路径
 *   一起关，两条豁免必须在算完 preview 之后判（`from_plan === null` 是新购、
 *   `switch_type === 'lateral'` 是续费 —— 停掉后者等于替运营者把老客户的续费也关了）。
 * - `enable_proration=false`：不折抵（credit 0、按新套餐原价全额结算），于是降级不再
 *   产生手续费（手续费是从抵扣额里扣的，抵扣为 0 时无从扣起）；且**方向徽标不能塌成
 *   「升级」** —— 没有抵扣可净额化时按钱判方向会把每一次换套餐都标成升级，所以改用
 *   两个套餐自身的月价关系判（`planPriceDirection`），个人套餐与团队方案同一口径。
 * - 两个都关：闸门优先（先拒，不谈折抵）。
 * - 订单快照留下 `prorationEnabled` 标记：事后才分得清「没折抵」与「折抵算成 0」。
 * - 后台 UI：两张卡片与库值双向一致（含刷新后仍一致）。
 * - **自动保存守卫**：GET `/api/admin/uhd-config` 失败时，设置页**不许**发出那个
 *   全量覆盖的 POST（否则一次瞬时 500 就能把真实上游凭据清空）；GET 成功时则必须
 *   照常发出、且内容是读回来的原值。双向断言，防止「把自动保存删掉」也能变绿。
 * - 用户端 UI：前端**不**隐藏入口（全仓没有代码读这个键），用户点进弹窗会看到
 *   `PlanCard` 把 403 的 msg 原样渲染出来 —— 是明确的拒绝，不是静默失败的按钮。
 *
 * 注入自检：`SSP_INJECT_BAD=1` 不改任何断言，而是把闸门**打开**，再用第 4 节同一个
 * `assertSwitchGateClosed` 跑一遍 —— 它必须报红并点名那三条断言。报绿就说明第 4 节
 * 「关了就拒」是恒真的装饰（端点压根没被打到、或 `status` 比对走了永真分支）。
 *
 * 需要 127.0.0.1:5001 上的 dev server。运行：
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' \
 *     node --no-warnings scripts/subscription-switch-policy-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { installTelegramSettingsGuards } from './lib/telegram-settings.mjs';
import { gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const UHD_CONFIG = path.join(process.env.PANEL_CONFIG_DIR || path.join(ROOT, 'config'), 'uhd.json');
/**
 * 跑测期间的「原始设置快照」落盘位置，用于跨进程自愈（见 healPreviousRun）。
 * 放在 /tmp 而不是仓库里：它是一次性运行态，不该进版本库、也不该被 verify 的
 * 文件树断言看见。
 */
const HEAL_SNAPSHOT = '/tmp/subscription-switch-policy-e2e-snapshot.json';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

const PREFIX = 'zz-ssp-';
const PASS = 'Ssp2026!pass';
const HASH = bcrypt.hashSync(PASS, 8);
const DAY = 86_400_000;

/** 与 lib/payment/subscription-policy.ts 逐字一致（改一个字这里就该红）。 */
const MSG_DISABLED = '订阅变更功能当前已关闭，请联系客服处理';

const ALLOW_KEY = 'allow_subscription_change';
const PRORATION_KEY = 'enable_proration';
/** 本脚本独占的两个被测键。 */
const TOUCHED_KEYS = [ALLOW_KEY, PRORATION_KEY];

/**
 * 套餐夹具必须跟当前产品目录走，不能把上游旧的美元快照写死在回归脚本里。
 * 这里取当前公开的两档套餐：低价档用于升级/降级的来源，高价档用于目标。
 * `PLAN_CHEAP` / `PLAN_PRICEY` 只保存 id，价格、时长和流量都从同一行读出，
 * 这样人民币套餐调整后，试算公式与产品数据仍然保持一致。
 */
let PLAN_CHEAP;
let PLAN_PRICEY;
let CHEAP_PLAN;
let PRICEY_PLAN;
let CHEAP_PRICE;
let PRICEY_PRICE;
let CHEAP_DURATION;
let PRICEY_DURATION;
let PRICEY_TRAFFIC;

/** 团队方案测试使用独立的人民币合成方案；它只验证团队结算路径，不改公开目录。 */
const TEAM_GB = 10_000;
const TEAM_MONTHLY = 60;

const INJECT = process.env.SSP_INJECT_BAD === '1';
/**
 * 注入那一轮打给 `assertSwitchGateClosed` 的 label。收尾时要用**同一个常量**去点名
 * 失败项：写死一份前缀字符串的话，改 label 忘改这边就会匹配到 0 条，报出来的是
 * 「没点名」，把真实原因（断言其实没红）盖住。
 */
const INJECT_LABEL = '注入(闸门开着)';

/**
 * 用户端预期内的失败请求：闸门关闭时换套餐试算**本来就该** 403，Chromium 会把它
 * 记成一条 console error。豁免只认这一个端点，且必须真的出现过（见第 9 节）。
 */
const EXPECTED_403_PATH = '/api/shop/switch';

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

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

const publicPlans = qa(
  `select id, name, price, cycle, duration, traffic
     from Plan
    where isActive = 1 and cycle in ('month', 'quarter', 'year')
    order by price asc, id asc`,
);
if (publicPlans.length < 2) {
  throw new Error(`当前公开套餐少于两档，无法执行换套餐回归：${publicPlans.length}`);
}
[CHEAP_PLAN, PRICEY_PLAN] = publicPlans;
PLAN_CHEAP = Number(CHEAP_PLAN.id);
PLAN_PRICEY = Number(PRICEY_PLAN.id);
CHEAP_PRICE = Number(CHEAP_PLAN.price);
PRICEY_PRICE = Number(PRICEY_PLAN.price);
CHEAP_DURATION = Number(CHEAP_PLAN.duration);
PRICEY_DURATION = Number(PRICEY_PLAN.duration);
PRICEY_TRAFFIC = Number(PRICEY_PLAN.traffic);
const CHEAP_NAME = String(CHEAP_PLAN.name);
const PRICEY_NAME = String(PRICEY_PLAN.name);
const CHEAP_CREDIT_15 = round2(CHEAP_PRICE * 15 / CHEAP_DURATION);
const DOWN_DAYS_LEFT = PRICEY_DURATION;
const PRICEY_CREDIT_DOWN = round2(PRICEY_PRICE * DOWN_DAYS_LEFT / PRICEY_DURATION);
const DEFAULT_UP_PAYABLE = round2(Math.max(0, PRICEY_PRICE - CHEAP_CREDIT_15));
const DEFAULT_DOWN_PAYABLE = round2(Math.max(0, CHEAP_PRICE - PRICEY_CREDIT_DOWN));
const DEFAULT_DOWN_REFUND = round2(Math.max(0, PRICEY_CREDIT_DOWN - CHEAP_PRICE));
console.log(`动态套餐夹具：${CHEAP_NAME}(${CHEAP_PRICE}/${CHEAP_DURATION}日/${CHEAP_PLAN.traffic}) -> ${PRICEY_NAME}(${PRICEY_PRICE}/${PRICEY_DURATION}日/${PRICEY_TRAFFIC})`);

/* --------------------------- 设置快照 / 还原 --------------------------- */
/**
 * 跨进程自愈：上一轮若被 SIGKILL / OOM 打断，兜底 guard 来不及跑，库里就会留下
 * `allow_subscription_change=false` 之类的**夹具残值**。本轮启动时会把这些残值
 * 当成"跑之前的原值"备份进 savedSettings，结束时再原样写回 —— 残值就此永久固化。
 * 这不是理论风险：`scripts/lib/telegram-settings.mjs` 的头注记录了完全同构的事故
 * （tg_bot_token 残留导致 channelReady.telegram 恒 true、连锁误报）。
 *
 * 修法与 telegram 那组不同：tg 的残留有**内在判据**（api_base 指向 localhost、
 * bot 名是夹具名），本脚本这两个键没有任何特征可认 —— 运营者本来就**可以**合法地
 * 把它们设成 `false`，"见到 false 就删"会替运营者把功能打开。所以改成落盘：
 * 跑测开始即写快照（含持有者 PID），结束时删掉。下一轮启动发现快照还在、且持有者
 * 已不在，就认定是残值，按快照**精确**还原成那一轮看到的原值。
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
    for (const [key, value] of Object.entries(saved)) {
      if (value === null) run('delete from SystemSetting where key = ?', key);
      else run(
        `insert into SystemSetting (key, value, isPublic) values (?, ?, 0)
         on conflict(key) do update set value = excluded.value`, key, String(value),
      );
    }
    console.log(`heal 上一轮跑测被打断（pid ${ownerPid} 已不在），按其快照还原设置：${JSON.stringify(saved)}`);
  }
  run('delete from User where username like ?', `${PREFIX}%`);
  run('delete from NotifyLog where userId not in (select id from User)');
  run('delete from Plan where name like ?', `${PREFIX}%`);
  // 团队结算 commit 会**生成/复用**一行 `cycle='team'` 的套餐，名字是「团队方案 …」
  // 而不是种子前缀 —— 按名字删不掉它。更糟的是 teamPlanSnapshot 在本轮启动时计算，
  // 那行残留会被当成"跑测前就存在的既存行"而永久豁免（cleanup 刻意不碰既存行）。
  // 所以快照里也记下上一轮启动时的既存团队行 ID，只有不在那份名单里的才删。
  const prevTeamIds = new Set(
    Array.isArray(snap?.teamPlanIds) ? snap.teamPlanIds.map(Number) : [],
  );
  if (Array.isArray(snap?.teamPlanIds)) {
    const orphans = qa("select id, name from Plan where cycle = 'team'")
      .map((r) => ({ id: Number(r.id), name: r.name }))
      .filter((r) => !prevTeamIds.has(r.id));
    for (const r of orphans) run('delete from Plan where id = ?', r.id);
    if (orphans.length) console.log(`heal 清掉上一轮生成的团队方案行：${JSON.stringify(orphans)}`);
  }
  console.log(`heal 已清掉上一轮残留的 ${PREFIX}* 种子账号与套餐`);
}
healPreviousRun();

/**
 * 本轮是否持有快照的所有权。只有持有者才在还原时删除它 —— 否则并发跑测下
 * 后到的那一轮会把先到的那一轮的还原依据删掉，让先到的那一轮留下残值。
 * 必须用 `let` 在模块顶层声明：ESM 是严格模式，对未声明标识符赋值直接抛
 * ReferenceError，而那会发生在**还原之后**（第 11 节收尾），失败得很隐蔽。
 */
let ownsHealSnapshot = false;

/** 写下本轮快照：这是自愈的依据，必须在改任何设置**之前**落盘。 */
function writeHealSnapshot(saved) {
  const obj = Object.fromEntries(saved);
  // **活持有者的快照不许覆盖**（并发跑测时的固化路径）：假设 A、B 两轮同时在跑。
  // A 先落盘（两键缺行 → null），随后把键改成 false；B 启动时 healPreviousRun 认出
  // A 还活着、正确地不自愈，但它接着捕获 savedSettings 拿到的是 **A 已经改脏的
  // false** —— 一旦让 B 覆盖快照，A 结束时的 `fs.rmSync` 删掉的又是 B 那份，于是
  // B 结束按自己的快照把 `false` 写回库里，残值就此永久固化（正是要防的那个事故，
  // 换了条路径重演）。所以这里改成：快照归先到的那一轮所有，后来者只读不写，
  // 结束时也不删（见 restoreSettingsOnce 的 ownsHealSnapshot）。
  //
  // 说明口径：两轮同时跑**本来就**会因共用 `zz-ssp-` 种子前缀而互相干扰（用户名
  // 撞车），本脚本不支持真正的并行执行。所有权标记守的是那个**静默且不可逆**的
  // 失败（残值被固化成"原值"），而不是让并行变得正确。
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
      // 既存团队行名单：本轮生成的那些不在其中，故可被下一轮的自愈精确删除。
      teamPlanIds: qa("select id from Plan where cycle = 'team'").map((r) => Number(r.id)),
    }, null, 2));
    ownsHealSnapshot = true;
  } catch (error) {
    console.log(`NOTE 快照落盘失败（自愈将不可用，但不影响本轮判定）：${error?.message}`);
  }
}

const savedSettings = new Map(
  TOUCHED_KEYS.map((key) => [key, q1('select value from SystemSetting where key = ?', key)?.value ?? null]),
);
writeHealSnapshot(savedSettings);
function setSetting(key, value) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, 0)
     on conflict(key) do update set value = excluded.value`,
    key, String(value),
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
const settingValue = (key) => q1('select value from SystemSetting where key = ?', key)?.value ?? null;

/** 缺行 = 开：与 parsePolicyFlag 同口径，脚本自己也算一遍，避免"以为改了其实没改"。 */
function policyNow() {
  return {
    allowChange: settingValue(ALLOW_KEY) !== 'false',
    proration: settingValue(PRORATION_KEY) !== 'false',
  };
}
const allowOn = () => deleteSetting(ALLOW_KEY);
const allowOff = () => setSetting(ALLOW_KEY, 'false');
const prorationOn = () => deleteSetting(PRORATION_KEY);
const prorationOff = () => setSetting(PRORATION_KEY, 'false');

/* ------------------------------ 种子 / 清理 ------------------------------ */
/** `Order` 是 SQLite 保留字，裸写会语法错，所以下面所有表名都加引号。 */
const CHILD_TABLES = [
  ['Session', 'userId'], ['SecurityFlow', 'userId'], ['SecurityChallenge', 'userId'],
  ['SecurityEvent', 'userId'], ['NotifyLog', 'userId'], ['Order', 'userId'],
  ['CommissionLog', 'inviteeId'], ['CouponUsage', 'userId'],
];
const seededUserIds = [];
const seededPlanIds = [];

function seedUser(username, { planId = null, balance = 1000, daysLeft = 15 } = {}) {
  const expire = daysLeft === null ? null : Date.now() + daysLeft * DAY;
  run(
    `insert into User
       (username, email, password, role, balance, commissionBalance, autoRenew, allowDownload,
        planId, expireDate, trafficLimit, trafficUsed, createdAt, updatedAt)
     values (?, ?, ?, 'user', ?, 0, 0, 0, ?, ?, 500, 0,
             strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    username, `${username}@t.local`, HASH, balance, planId, expire,
  );
  const id = Number(q1('select id from User where username = ?', username).id);
  seededUserIds.push(id);
  return id;
}

/**
 * 造一个 `isActive: false` 的套餐行：团队结算读 `user.plan` 时不过滤 isActive，
 * 所以它能充当"月价刚好等于团队方案月价"的现订阅，用来验证方向徽标在
 * `directionByPrice` 判成 `lateral` 的那条分支；而 isActive=false 保证它**永不**
 * 出现在任何目录查询里（/api/public/plans、注册、购买、切换都按它过滤）。
 */
function seedHiddenPlan(name, price) {
  run(
    `insert into Plan
       (name, price, cycle, duration, traffic, features, isPopular, sortOrder, isActive,
        cnOptimized, isFamily, memberQuota, activeVideoDeliveryLimit, loginDeviceLimit,
        createdAt, updatedAt)
     values (?, ?, 'month', 30, 500, '[]', 0, 0, 0, 0, 0, 0, 0, 10,
             strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    name, price,
  );
  const id = Number(q1('select id from Plan where name = ?', name).id);
  seededPlanIds.push(id);
  return id;
}

/** 团队现订阅（cycle='team'）：让 `isTeamRenewal` 命中，从而 switch_type='lateral'。 */
function seedTeamPlan(name, trafficGB, monthly) {
  run(
    `insert into Plan
       (name, price, cycle, duration, traffic, features, isPopular, sortOrder, isActive,
        cnOptimized, isFamily, memberQuota, activeVideoDeliveryLimit, loginDeviceLimit,
        createdAt, updatedAt)
     values (?, ?, 'team', 30, ?, '[]', 0, 0, 0, 0, 0, 5, 0, 10,
             strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    name, monthly, trafficGB,
  );
  const id = Number(q1('select id from Plan where name = ?', name).id);
  seededPlanIds.push(id);
  return id;
}

function cleanup() {
  const ids = qa('select id from User where username like ?', `${PREFIX}%`).map((r) => Number(r.id));
  for (const id of [...new Set([...ids, ...seededUserIds])]) {
    for (const [table, column] of CHILD_TABLES) run(`delete from "${table}" where "${column}" = ?`, id);
    run('delete from InviteCode where ownerId = ?', id);
  }
  run('delete from User where username like ?', `${PREFIX}%`);
  run('delete from NotifyLog where userId not in (select id from User)');
  run('delete from Plan where name like ?', `${PREFIX}%`);
  // 团队结算 commit 会**生成/复用**一行 cycle='team' 的套餐；只删本轮新增的那些
  // （快照里没有的 id），不碰别人已有的生成行。
  for (const row of qa("select id from Plan where cycle = 'team'")) {
    if (!teamPlanSnapshot.has(Number(row.id))) run('delete from Plan where id = ?', Number(row.id));
  }
}
/** 跑测前已存在的团队生成行，cleanup 不许动它们。 */
const teamPlanSnapshot = new Set(qa("select id from Plan where cycle = 'team'").map((r) => Number(r.id)));

/* --------------------------------- HTTP --------------------------------- */
async function call(p, { method = 'POST', body, cookie } = {}) {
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
const userTokens = new Map();

/** Authenticate fixture users through the same session path as production.
 * Self-signed JWTs used to make this suite accidentally depend on a stale test
 * secret; the running panel intentionally uses a runtime secret and revocable
 * sessions. Keep the E2E contract on the real login endpoint instead.
 */
async function loginFixtureUser(username) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASS, rememberMe: true }),
  });
  const cookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  const cookie = cookies.find((value) => value.startsWith('token='));
  if (res.status !== 200 || !cookie) {
    const text = await res.text();
    throw new Error(`夹具账号登录失败 ${username}: status=${res.status} ${text.slice(0, 180)}`);
  }
  return cookie.split(';', 1)[0].slice('token='.length);
}

const switchPreview = (cookie, planId) => call('/api/shop/switch', { cookie, body: { plan_id: planId, months: 1, commit: false } });
const switchCommit = (cookie, planId) => call('/api/shop/switch', { cookie, body: { plan_id: planId, months: 1, commit: true } });
const purchase = (cookie, planId, commit) => call('/api/shop/purchase', { cookie, body: { plan_id: planId, months: 1, commit } });
const teamPreview = (cookie, extra = {}) => call('/api/team/settlement', {
  cookie,
  body: { order_type: 'global', team_traffic_gb: TEAM_GB, months: 1, commit: false, ...extra },
});

/**
 * 「闸门关闭时换套餐端点必须拒绝」这组断言。
 *
 * 抽成函数不是为了省字，是为了**注入自检能拿同一段断言去跑一次"闸门其实开着"的
 * 场景**：如果那时候它们仍然报绿，说明这几条压根没在判闸门状态（端点没被打到、
 * 或 `status` 比对走了永真分支），第 4 节的"关了就拒"就是恒真的装饰。
 */
async function assertSwitchGateClosed(label, cookie, planId) {
  const p = await switchPreview(cookie, planId);
  check(`${label}：换套餐试算被拒 403`, p.status === 403 && p.data?.ok === false, `status=${p.status}`);
  check(`${label}：试算返回固定文案`, p.data?.msg === MSG_DISABLED, String(p.data?.msg));
  check(`${label}：试算不返回任何结算数据`, p.data?.data === undefined, JSON.stringify(p.data?.data));
  return p;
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

/**
 * 预编译本脚本要用的路由。dev 是按路由惰性编译的，冷编译能到 8s 以上。
 *
 * 为什么必须预热 **POST**（而不是让浏览器第一次去打）：dev 下首次命中某路由会
 * 先编译再处理请求，而编译过程会把**在飞的请求体流**冲掉 —— handler 里
 * `await request.json()` 拿到空串，抛 `SyntaxError: Unexpected end of JSON input`，
 * 路由返回 500。GET 没有请求体，只是单纯等编译，所以不受影响。
 * 末段浏览器会打开 /admin/settings 并触发它的自动保存（POST site-config +
 * uhd-config），冷编译就正好撞在那两个 POST 上：前端把 500 记成
 * `console.error('Auto-save failed')`，于是「后台页面无 console 报错」报红。
 * 这是测试基建的缺口，不是产品缺陷（前端重试立刻成功）。
 *
 * 预热一律用**无 cookie 的 POST**：两个 handler 都先 `requireAdmin()` 再读 body，
 * 所以会在鉴权处直接 403，零副作用 —— 实测 SystemSetting 行数不变、探针键不落库、
 * config/uhd.json 哈希不变，但足以让 Next 把 handler 编译出来。
 */
async function warmRoutes() {
  if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
  for (const p of [
    '/api/shop/switch', '/api/shop/purchase', '/api/team/settlement',
    // 设置页自动保存会打这两个（见 app/admin/settings/page.tsx flushSettings）。
    '/api/admin/site-config', '/api/admin/uhd-config',
  ]) {
    await call(p, { body: {} }).catch(() => undefined);
  }
  for (const p of ['/api/public/config', '/admin/settings?tab=subscription', '/user/subscription/plans']) {
    await fetch(BASE + p, { cache: 'no-store' }).catch(() => undefined);
  }
}

/* -------------------------------- 浏览器 -------------------------------- */
async function launch() {
  activeBrowser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    // 系统代理会把 127.0.0.1 的请求也劫走（跑测里踩过：页面一直转圈，
    // 表现成定位器超时而不是"连不上"），所以强制不走代理。
    args: ['--no-proxy-server', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb'],
  });
  return activeBrowser;
}

async function adminContext(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const res = await ctx.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  if (res.status() !== 200) throw new Error(`管理员登录失败：${res.status()}`);
  const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  // 不能盲取 setCookie[0]：登录响应里若还有别的 cookie（顺序不保证），拿错一个
  // 就等于带着无效会话进后台 —— proxy.ts 把无 token 的 /admin/* 一律 307 到
  // /admin/login，于是后面的开关卡片"永远等不到"，表现成 60s 超时而不是一条
  // 明确的登录失败。这里按名字挑 `token=`。
  const tokenCookie = setCookie.find((h) => h.value.startsWith('token='));
  const token = tokenCookie?.value.split(';')[0].replace(/^token=/, '');
  if (!token) throw new Error(`管理员登录没有下发 token cookie（set-cookie 共 ${setCookie.length} 个）`);
  await ctx.addCookies([{
    name: 'token', value: token, domain: new URL(BASE).hostname,
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  return ctx;
}

/** 用户端上下文：使用真实登录下发的、可撤销的 session cookie。 */
async function userContext(browser, cookie) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await ctx.addCookies([{
    name: 'token', value: cookie, domain: new URL(BASE).hostname,
    path: '/', httpOnly: true, sameSite: 'Lax',
  }]);
  return ctx;
}

/** 「订阅设置」页里那张卡片的开关：从标题文字往上找最近的含 switch 的祖先。 */
function settingsCard(page, title) {
  return page.locator(
    `xpath=//div[normalize-space()="${title}"]/ancestor::*[.//button[@role="switch"]][1]`,
  );
}

async function gotoSubscriptionSettings(page, ctx, title) {
  // 先等上一次点开关触发的自动保存落定，再导航离开：否则那条 POST 会被导航中止，
  // 服务端读到截断的请求体 → SyntaxError → 500 → 前端 Auto-save failed（见
  // waitForAutoSaveSettled 的注释）。首次调用时页面还没被点过，指示器本就是
  // 「已保存」，这一步立即返回，不影响冷启动。
  await waitForAutoSaveSettled(page);
  await ctx.request.get(`${BASE}/admin/settings?tab=subscription`, { timeout: 180000 }).catch(() => undefined);
  await gotoResilient(page, `${BASE}/admin/settings?tab=subscription`,
    { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
  await settingsCard(page, title).waitFor({ timeout: 90000 });
}

/**
 * 离开设置页之前，等它的自动保存**真的落定**。
 *
 * 为什么必须有这一步（2026-09-20 定位，不是猜）：设置页是 1s 防抖自动保存，点完
 * 开关后那条 POST 还在飞行中。此时一旦导航或关页，浏览器会**中止**该请求，dev
 * 服务端读到的请求体就是被截断的空串 —— handler 抛
 * `SyntaxError: Unexpected end of JSON input`，被兜底 catch 记成 500，前端再打出
 * `Auto-save failed`，于是「后台页面无 console 报错」报红。
 *
 * 证据：dev 日志里每一次这个 SyntaxError，「错误」与「那条 500 完成」之间都夹着一次
 * /admin/settings 导航（4/4 命中）；且整份脚本单独重跑时 97 项全绿。所以它是**竞态**，
 * 不是产品缺陷 —— 之前误判成"dev server 内存看门狗重启"，但日志里唯一一次重启
 * 在第 6188 行，而这些 500 全在 7400 行之后，时间对不上。
 *
 * 判据是等到指示器明确落在「已保存」，而不是只看"当前没在飞"：保存失败后前端会在
 * 3s 后再发一次重试 POST（见 flushSettings 的 saveStatus === 'error' 分支），
 * 只等"静默"会在重试起飞前放行，导航照样截断它。
 *
 * 超时不硬失败：万一真停在「保存失败」（例如会话过期），放行让后面那条 console
 * 断言去判真伪 —— 那才是要报的红，不该在这里被一个等待超时盖掉。
 */
async function waitForAutoSaveSettled(page, { timeoutMs = 30000 } = {}) {
  // 不在设置页上就直接返回：首次调用时 page 还是 about:blank，那里永远没有
  // 「已保存」指示器，硬等会白烧满 timeoutMs（本函数在导航前调用，属于纯开销）。
  if (page.isClosed()) return;
  if (!new URL(page.url(), BASE).pathname.startsWith('/admin/settings')) return;

  await page.locator('span:text-is("已保存")').first()
    .waitFor({ timeout: timeoutMs }).catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => undefined);
}

/* ====================================================================== */
async function main() {
  // 上游零触达闸门必须**先于一切**装上：末段会用浏览器打开 /admin/settings，
  // 那个页面挂载时就会打 /api/admin/uhd-status，而它是服务端直调上游。
  const releaseUpstreamBlock = acquireUpstreamBlock('subscription-switch-policy-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const uhdBefore = fs.existsSync(UHD_CONFIG) ? fs.readFileSync(UHD_CONFIG, 'utf8') : null;

  applySnapshot(); // 先回到"跑之前的样子"，避免上一轮被 SIGKILL 留下的残值影响判定
  await warmRoutes();

  check('起跑时两个键都处于默认态（缺行 = 开）',
    policyNow().allowChange === true && policyNow().proration === true,
    JSON.stringify(policyNow()));

  /* ============ 1. 种子 ============ */
  // 换套餐：低价 → 高价（升级，有净应付）；高价 → 低价（降级，关折抵时方向徽标
  // 必须仍判成 downgrade 而不是塌成 upgrade，这是 switchTypeOverride 存在的理由）。
  const upUser = `${PREFIX}up`;
  const downUser = `${PREFIX}down`;
  const buyOther = `${PREFIX}buyother`;
  const renewSame = `${PREFIX}renew`;
  const freshBuy = `${PREFIX}fresh`;
  const teamSwitch = `${PREFIX}teamsw`;
  const teamFresh = `${PREFIX}teamfresh`;
  const teamRenew = `${PREFIX}teamrenew`;
  const teamLateral = `${PREFIX}teamlat`;
  const uiUser = `${PREFIX}ui`;

  seedUser(upUser, { planId: PLAN_CHEAP });
  // 给降级用户完整目标周期的剩余时长，确保当前人民币套餐确实覆盖退款分支。
  seedUser(downUser, { planId: PLAN_PRICEY, daysLeft: DOWN_DAYS_LEFT });
  seedUser(buyOther, { planId: PLAN_CHEAP });
  seedUser(renewSame, { planId: PLAN_CHEAP });
  seedUser(freshBuy, { planId: null, daysLeft: null });
  seedUser(teamSwitch, { planId: PLAN_CHEAP });
  seedUser(teamFresh, { planId: null, daysLeft: null });
  seedUser(uiUser, { planId: PLAN_CHEAP });

  const teamPlan = seedTeamPlan(`${PREFIX}teamplan`, TEAM_GB, TEAM_MONTHLY);
  seedUser(teamRenew, { planId: teamPlan });
  // 月价刚好等于团队方案月价（60）→ directionByPrice 判 lateral。
  const matchedPlan = seedHiddenPlan(`${PREFIX}matched`, TEAM_MONTHLY);
  seedUser(teamLateral, { planId: matchedPlan });

  const fixtureUsernames = [
    upUser, downUser, buyOther, renewSame, freshBuy, teamSwitch, teamFresh,
    teamRenew, teamLateral, uiUser,
  ];
  for (const username of fixtureUsernames) {
    userTokens.set(username, await loginFixtureUser(username));
  }
  const tok = (name) => {
    const token = userTokens.get(name);
    if (!token) throw new Error(`夹具账号未登录：${name}`);
    return token;
  };

  /* ============ 2. 默认态（两键缺行 = 开）：接线前的既有行为必须原样保留 ============ */
  {
    const r = await switchPreview(tok(upUser), PLAN_PRICEY);
    check('默认态：换套餐试算 200 且允许', r.status === 200 && r.data?.ok === true, `status=${r.status}`);
    // 当前高价套餐 - 低价套餐按剩余 15/30 日折抵 → 动态计算应付。
    check(`默认态：折抵按剩余时长比例算出（${CHEAP_NAME}，15 日）`,
      r.data?.data?.refund_amount === CHEAP_CREDIT_15,
      `${r.data?.data?.refund_amount} / ${CHEAP_CREDIT_15}`);
    check(`默认态：应付 = ${PRICEY_NAME} 原价 - 折抵`,
      r.data?.data?.payable_amount === DEFAULT_UP_PAYABLE,
      `${r.data?.data?.payable_amount} / ${DEFAULT_UP_PAYABLE}`);
    check('默认态：方向徽标为「升级」', r.data?.data?.switch_type === 'upgrade',
      String(r.data?.data?.switch_type));
    check('默认态：试算带 from_plan/to_plan 供弹窗渲染',
      r.data?.data?.from_plan?.id === PLAN_CHEAP && r.data?.data?.to_plan?.id === PLAN_PRICEY);
  }
  {
    const r = await switchPreview(tok(downUser), PLAN_CHEAP);
    // 低价套餐 - 高价套餐按完整剩余周期折抵 → 净额为负时退回余额。
    check(`默认态：降级试算折抵（${PRICEY_NAME}，${DOWN_DAYS_LEFT} 日）`,
      r.data?.data?.refund_amount === PRICEY_CREDIT_DOWN,
      `${r.data?.data?.refund_amount} / ${PRICEY_CREDIT_DOWN}`);
    check('默认态：降级应付按折抵后的净额计算',
      r.data?.data?.payable_amount === DEFAULT_DOWN_PAYABLE,
      `${r.data?.data?.payable_amount} / ${DEFAULT_DOWN_PAYABLE}`);
    check('默认态：降级差额退回余额',
      r.data?.data?.refundable_amount === DEFAULT_DOWN_REFUND,
      `${r.data?.data?.refundable_amount} / ${DEFAULT_DOWN_REFUND}`);
    check('默认态：降级方向徽标为「降级」', r.data?.data?.switch_type === 'downgrade',
      String(r.data?.data?.switch_type));
  }

  /* ============ 3. 默认态 commit：真的落库、订单快照记下折抵开着 ============ */
  {
    const before = Number(q1('select balance from User where username = ?', upUser).balance);
    const r = await switchCommit(tok(upUser), PLAN_PRICEY);
    check('默认态：换套餐提交成功', r.status === 200 && r.data?.ok === true, `status=${r.status}`);
    const after = q1('select balance, planId, trafficLimit from User where username = ?', upUser);
    check('默认态：提交后余额扣掉动态计算的应付',
      Number(after.balance).toFixed(2) === (before - DEFAULT_UP_PAYABLE).toFixed(2),
      `${before} → ${after.balance}（应付 ${DEFAULT_UP_PAYABLE}）`);
    check('默认态：提交后 planId 换成目标套餐', Number(after.planId) === PLAN_PRICEY, String(after.planId));
    check('默认态：提交后流量上限随目标套餐更新',
      Number(after.trafficLimit) === PRICEY_TRAFFIC,
      `${after.trafficLimit} / ${PRICEY_TRAFFIC}`);
    const order = q1(`select id, amount, type, details from "Order" where userId = ? order by id desc limit 1`,
      Number(q1('select id from User where username = ?', upUser).id));
    check('默认态：写入 plan_switch 订单', order?.type === 'plan_switch', String(order?.type));
    const delivery = order
      ? q1('select kind, status, payload from UpstreamDeliveryTask where orderId = ?', Number(order.id))
      : null;
    check('默认态：换套餐订单创建 subscription.switch 上游待交付任务',
      delivery?.kind === 'subscription.switch' && delivery?.status === 'pending',
      JSON.stringify(delivery));
    const deliveryPayload = delivery ? JSON.parse(delivery.payload) : {};
    check('默认态：换套餐任务快照带目标套餐与到期时间',
      deliveryPayload.action === 'switch'
      && Number(deliveryPayload.planId) === PLAN_PRICEY
      && typeof deliveryPayload.expireDate === 'string',
      JSON.stringify(deliveryPayload));
    const details = order ? JSON.parse(order.details) : {};
    check('默认态：订单快照记下 prorationEnabled=true（事后分得清"没折抵"与"折抵算成 0"）',
      details.prorationEnabled === true, JSON.stringify(details.prorationEnabled));
    check('默认态：订单快照的 credit 与试算一致',
      details.credit === CHEAP_CREDIT_15, `${details.credit} / ${CHEAP_CREDIT_15}`);
  }

  /* ============ 4. allowChange=false：三个端点的变更路径一起关 ============ */
  allowOff();
  check('写入 allow_subscription_change=false 后解析为「不允许变更」', policyNow().allowChange === false);
  {
    // 试算与提交一起拒：关了就别给一份永远不会兑现的报价。
    await assertSwitchGateClosed('闸门关', tok(downUser), PLAN_CHEAP);
    const c = await switchCommit(tok(downUser), PLAN_CHEAP);
    check('闸门关：换套餐**提交**同样被拒（403）', c.status === 403 && c.data?.ok === false, `status=${c.status}`);
    check('闸门关：提交返回同一条固定文案', c.data?.msg === MSG_DISABLED, String(c.data?.msg));
    const u = q1('select planId, balance from User where username = ?', downUser);
    check('闸门关：被拒的提交没有改动套餐', Number(u.planId) === PLAN_PRICEY, String(u.planId));
    check('闸门关：被拒的提交没有扣钱', Number(u.balance) === 1000, String(u.balance));
    check('闸门关：被拒的提交没有写订单',
      Number(q1(`select count(*) as n from "Order" where userId = ?`,
        Number(q1('select id from User where username = ?', downUser).id)).n) === 0);
  }
  {
    // 后门：purchase 带生效订阅买**另一个**套餐也会改写 planId（而且不折抵、照收全款）。
    const r = await purchase(tok(buyOther), PLAN_PRICEY, false);
    check('闸门关：purchase 买**别的**套餐（试算）被拒 403', r.status === 403 && r.data?.ok === false,
      `status=${r.status}`);
    check('闸门关：purchase 后门返回同一条文案', r.data?.msg === MSG_DISABLED, String(r.data?.msg));
    const rc = await purchase(tok(buyOther), PLAN_PRICEY, true);
    check('闸门关：purchase 买别的套餐（提交）被拒 403', rc.status === 403, `status=${rc.status}`);
    check('闸门关：purchase 被拒后 planId 未变',
      Number(q1('select planId from User where username = ?', buyOther).planId) === PLAN_CHEAP);
  }
  {
    // 豁免 1：续费（同一个套餐）不属于"变更订阅"，关掉开关不该把续费一起停掉。
    const r = await purchase(tok(renewSame), PLAN_CHEAP, true);
    check('闸门关：**续费**同一套餐仍放行（开关只管变更）',
      r.status === 200 && r.data?.ok === true, `status=${r.status} msg=${r.data?.msg}`);
    check('闸门关：续费的方向徽标是 new/renew 而非 upgrade',
      r.data?.data?.switch_type === 'new', String(r.data?.data?.switch_type));
    // 豁免 2：本来就没有生效订阅 = 新购。
    const r2 = await purchase(tok(freshBuy), PLAN_CHEAP, true);
    check('闸门关：无订阅用户**新购**仍放行', r2.status === 200 && r2.data?.ok === true,
      `status=${r2.status} msg=${r2.data?.msg}`);
  }
  {
    // 团队结算：换套餐路径关，新购与续费豁免。
    const sw = await teamPreview(tok(teamSwitch));
    check('闸门关：团队结算的换套餐路径被拒 403', sw.status === 403 && sw.data?.ok === false,
      `status=${sw.status}`);
    check('闸门关：团队结算返回同一条文案', sw.data?.msg === MSG_DISABLED, String(sw.data?.msg));
    const fresh = await teamPreview(tok(teamFresh));
    check('闸门关：无订阅用户的团队**新购**仍放行（from_plan === null 豁免）',
      fresh.status === 200 && fresh.data?.ok === true, `status=${fresh.status} msg=${fresh.data?.msg}`);
    check('闸门关：团队新购的 from_plan 确实是 null', fresh.data?.data?.from_plan === null,
      JSON.stringify(fresh.data?.data?.from_plan));
    const renew = await teamPreview(tok(teamRenew));
    check('闸门关：团队**续费**仍放行（switch_type === lateral 豁免）',
      renew.status === 200 && renew.data?.ok === true, `status=${renew.status} msg=${renew.data?.msg}`);
    check('闸门关：团队续费判为 lateral（同流量同线路）',
      renew.data?.data?.switch_type === 'lateral', String(renew.data?.data?.switch_type));
    check('闸门关：团队续费 is_renew=true', renew.data?.data?.is_renew === true);
    check('闸门关：团队续费不给折抵（订阅者保留已付的部分）',
      renew.data?.data?.refund_amount === 0, JSON.stringify(renew.data?.data?.refund_amount));
  }

  /* ============ 5. proration=false（闸门仍开）：不折抵 + 方向徽标不许塌成升级 ============ */
  allowOn();
  prorationOff();
  check('写入 enable_proration=false 后解析为「不折抵」',
    policyNow().allowChange === true && policyNow().proration === false, JSON.stringify(policyNow()));
  {
    const r = await switchPreview(tok(downUser), PLAN_CHEAP);
    check('关折抵：换套餐仍然放行（200）', r.status === 200 && r.data?.ok === true, `status=${r.status}`);
    check('关折抵：credit 归零', r.data?.data?.refund_amount === 0,
      JSON.stringify(r.data?.data?.refund_amount));
    check('关折抵：按低价套餐原价全额结算',
      r.data?.data?.payable_amount === CHEAP_PRICE,
      `${r.data?.data?.payable_amount} / ${CHEAP_PRICE}`);
    check('关折抵：没有差额可退（refundable 0）',
      r.data?.data?.refundable_amount === 0, JSON.stringify(r.data?.data?.refundable_amount));
    // 这条是 switchTypeOverride 的全部理由：net>0 时按钱判方向会把"换到更便宜的
    // 套餐"也标成「升级」。徽标必须描述套餐变化，不是发票。
    check('关折抵：降级仍判为 downgrade（不塌成 upgrade）',
      r.data?.data?.switch_type === 'downgrade', String(r.data?.data?.switch_type));
  }
  {
    const r = await switchPreview(tok(uiUser), PLAN_PRICEY);
    check('关折抵：升级方向仍判为 upgrade', r.data?.data?.switch_type === 'upgrade',
      String(r.data?.data?.switch_type));
    check('关折抵：升级应付 = 高价套餐原价全额',
      r.data?.data?.payable_amount === PRICEY_PRICE,
      `${r.data?.data?.payable_amount} / ${PRICEY_PRICE}`);
  }
  {
    // 团队方案同一口径：关折抵 → 不给抵扣、降级不收手续费（手续费是从抵扣里扣的）。
    const r = await teamPreview(tok(teamSwitch));
    check('关折抵：团队结算放行且不给抵扣', r.status === 200 && r.data?.data?.refund_amount === 0,
      `status=${r.status} refund=${JSON.stringify(r.data?.data?.refund_amount)}`);
    check('关折抵：团队结算手续费率为 0（无抵扣则无从扣起）',
      r.data?.data?.fee_rate === 0, JSON.stringify(r.data?.data?.fee_rate));
    check('关折抵：团队结算应付 = 合成团队方案原价（人民币）',
      r.data?.data?.payable_amount === TEAM_MONTHLY, JSON.stringify(r.data?.data?.payable_amount));
    // 现订阅月价 60 vs 团队方案月价 60 → directionByPrice 判 lateral。
    const lat = await teamPreview(tok(teamLateral));
    check('关折抵：团队方向按两方案月价关系判（同价 → lateral）',
      lat.data?.data?.switch_type === 'lateral', String(lat.data?.data?.switch_type));
  }
  {
    // commit：订单快照必须记下"折抵是关着的"，否则事后分不清"没折抵"与"折抵算成 0"。
    const r = await switchCommit(tok(downUser), PLAN_CHEAP);
    check('关折抵：提交成功', r.status === 200 && r.data?.ok === true, `status=${r.status}`);
    const uid = Number(q1('select id from User where username = ?', downUser).id);
    const order = q1(`select amount, type, details from "Order" where userId = ? order by id desc limit 1`, uid);
    const details = order ? JSON.parse(order.details) : {};
    check('关折抵：订单类型仍是 plan_switch', order?.type === 'plan_switch', String(order?.type));
    check('关折抵：订单快照记下 prorationEnabled=false',
      details.prorationEnabled === false, JSON.stringify(details.prorationEnabled));
    check('关折抵：订单快照 credit=0', details.credit === 0, JSON.stringify(details.credit));
    check('关折抵：订单金额 = 低价套餐原价全额',
      Number(order?.amount).toFixed(2) === CHEAP_PRICE.toFixed(2),
      `${order?.amount} / ${CHEAP_PRICE}`);
    check('关折抵：提交后 planId 已换', Number(q1('select planId from User where id = ?', uid).planId) === PLAN_CHEAP);
  }

  /* ============ 6. 两个都关：闸门优先，不谈折抵 ============ */
  allowOff();
  prorationOff();
  {
    const r = await switchPreview(tok(uiUser), PLAN_PRICEY);
    check('两键都关：闸门优先于折抵（403 而不是"原价全额"的报价）',
      r.status === 403 && r.data?.msg === MSG_DISABLED, `status=${r.status} msg=${r.data?.msg}`);
    const t = await teamPreview(tok(teamSwitch));
    check('两键都关：团队结算同样先被闸门拒', t.status === 403, `status=${t.status}`);
    const p = await purchase(tok(buyOther), PLAN_PRICEY, false);
    check('两键都关：purchase 后门仍被拒', p.status === 403, `status=${p.status}`);
  }

  /* ============ 7. 代码层：界面表达式必须与服务端解析函数同口径 ============ */
  {
    const policySrc = fs.readFileSync(path.join(ROOT, 'lib/payment/subscription-policy.ts'), 'utf8');
    const settingsSrc = fs.readFileSync(path.join(ROOT, 'app/admin/settings/page.tsx'), 'utf8');
    check('服务端解析口径是「缺行 = 开」（value !== \'false\'）',
      /return value !== 'false';/.test(policySrc));
    for (const key of TOUCHED_KEYS) {
      // 界面渲染成 `=== 'true'` 会让没保存过这个键的库显示"关"、服务端却照常放行
      // —— 反向的谎言开关，正是本轮要根除的那类缺陷。
      check(`设置页「${key}」的渲染口径与服务端一致（!== 'false'）`,
        settingsSrc.includes(`settings['${key}'] !== 'false'`));
    }
    for (const route of ['app/api/shop/switch/route.ts', 'app/api/shop/purchase/route.ts', 'app/api/team/settlement/route.ts']) {
      const src = fs.readFileSync(path.join(ROOT, route), 'utf8');
      check(`${route} 从统一模块读策略（不自写第二份判定）`,
        src.includes('getSubscriptionPolicy') && src.includes('MSG_SUBSCRIPTION_CHANGE_DISABLED'));
    }
    const switchSrc = fs.readFileSync(path.join(ROOT, 'app/api/shop/switch/route.ts'), 'utf8');
    check('换套餐路由在关折抵时改用价格方向判徽标（switchTypeOverride）',
      /switchTypeOverride: policy\.proration \? undefined : planPriceDirection/.test(switchSrc));
    const subSrc = fs.readFileSync(path.join(ROOT, 'lib/payment/subscription.ts'), 'utf8');
    check('planPriceDirection 三分支齐全（upgrade/downgrade/lateral）',
      /return 'upgrade'/.test(subSrc) && /return 'downgrade'/.test(subSrc) && /return 'lateral'/.test(subSrc));
  }

  /* ============ 8. 后台 UI：两张卡片与库值双向一致 ============ */
  await launch();
  const adminCtx = await adminContext(activeBrowser);
  const adminPage = await adminCtx.newPage();
  const adminErrors = [];
  adminPage.on('console', (m) => { if (m.type() === 'error') adminErrors.push(m.text()); });
  await gotoSubscriptionSettings(adminPage, adminCtx, '允许用户更改订阅');

  const allowSwitch = settingsCard(adminPage, '允许用户更改订阅').locator('button[role="switch"]');
  const prorationSwitch = settingsCard(adminPage, '开启折抵方案').locator('button[role="switch"]');
  // 此刻两键都是显式 false（第 6 节留下的），界面必须显示"关"。
  check('后台：库值为 false 时「允许用户更改订阅」渲染为关',
    (await allowSwitch.getAttribute('aria-checked')) === 'false',
    `aria-checked=${await allowSwitch.getAttribute('aria-checked')}`);
  check('后台：库值为 false 时「开启折抵方案」渲染为关',
    (await prorationSwitch.getAttribute('aria-checked')) === 'false',
    `aria-checked=${await prorationSwitch.getAttribute('aria-checked')}`);
  const allowText = (await settingsCard(adminPage, '允许用户更改订阅').innerText()).replace(/\s+/g, ' ');
  check('后台：卡片文案讲清了它管的是什么（变更订阅计划）',
    allowText.includes('允许用户更改订阅') && allowText.includes('变更'), allowText.slice(0, 140));

  // 双向落库：关 → 开 → 关，每一步都等库值真的变了（后台是 1s 防抖自动保存）。
  await allowSwitch.click();
  check('后台：点开「允许用户更改订阅」后库值变 true',
    await until('allow 开启落库', async () => settingValue(ALLOW_KEY) === 'true'));
  await prorationSwitch.click();
  check('后台：点开「开启折抵方案」后库值变 true',
    await until('proration 开启落库', async () => settingValue(PRORATION_KEY) === 'true'));
  await allowSwitch.click();
  check('后台：再点一下关掉后库值变 false',
    await until('allow 关闭落库', async () => settingValue(ALLOW_KEY) === 'false'));
  await allowSwitch.click();
  check('后台：反复切换后仍与库一致（不是只在内存里）',
    await until('allow 再开启落库', async () => settingValue(ALLOW_KEY) === 'true'));

  // 刷新后仍一致。
  await gotoSubscriptionSettings(adminPage, adminCtx, '开启折抵方案');
  check('后台：刷新后「允许用户更改订阅」仍为开',
    (await settingsCard(adminPage, '允许用户更改订阅').locator('button[role="switch"]').getAttribute('aria-checked')) === 'true');
  check('后台：刷新后「开启折抵方案」仍为开',
    (await settingsCard(adminPage, '开启折抵方案').locator('button[role="switch"]').getAttribute('aria-checked')) === 'true');

  // 把两个开关都关掉，供第 9 节的用户端断言使用（也验证 UI 能真的关掉）。
  for (const [title, key] of [['允许用户更改订阅', ALLOW_KEY], ['开启折抵方案', PRORATION_KEY]]) {
    const sw = settingsCard(adminPage, title).locator('button[role="switch"]');
    if ((await sw.getAttribute('aria-checked')) === 'true') await sw.click();
    await until(`${key} 关闭落库`, async () => settingValue(key) === 'false');
  }
  check('后台：通过 UI 能把两个开关都关掉',
    settingValue(ALLOW_KEY) === 'false' && settingValue(PRORATION_KEY) === 'false');

  /* ============ 9. 用户端 UI：入口不隐藏，但弹窗给出明确拒绝 ============ */
  // 前端没有任何代码读这个键（刻意如此：隐藏入口等于让运营者失去解释机会），
  // 所以用户点进弹窗会看到 PlanCard 的 previewError 分支把 403 的 msg 原样渲染。
  {
    const uiId = Number(q1('select id from User where username = ?', uiUser).id);
    const userCtx = await userContext(activeBrowser, tok(uiUser));
    const userPage = await userCtx.newPage();
    // 预期内的 403 与意外错误必须分开记：闸门关闭时试算**本来就该**被拒，
    // Chromium 把这条记成 console error 是浏览器的固定行为，不是页面 bug。
    // 靠 `location().url` 分流（探针实测：资源类错误的 location.url 就是请求 URL，
    // 而不是发起方的文档 URL），只认 `/api/shop/switch` 这一个端点。
    const expected403 = [];
    const userErrors = [];
    userPage.on('console', (m) => {
      if (m.type() !== 'error') return;
      const url = m.location()?.url ?? '';
      const text = m.text();
      const isExpectedRejection =
        text.includes('Failed to load resource') &&
        text.includes('403') &&
        url.includes(EXPECTED_403_PATH);
      (isExpectedRejection ? expected403 : userErrors).push(`${text} @ ${url}`);
    });
    await userCtx.request.get(`${BASE}/user/subscription/plans`, { timeout: 180000 }).catch(() => undefined);
    await gotoResilient(userPage, `${BASE}/user/subscription/plans`,
      { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
    await userPage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);

    const entry = userPage.locator(`#btn-subscribe-${PLAN_PRICEY}`);
    await entry.waitFor({ timeout: 90000 });
    check('用户端：闸门关闭时换套餐**入口仍然存在**（不是静默隐藏）',
      await entry.count() === 1, `count=${await entry.count()}`);
    await entry.click();
    const previewBtn = userPage.locator('button:has-text("预览结算")').first();
    await previewBtn.waitFor({ timeout: 60000 });
    await previewBtn.click();
    const errBox = userPage.locator(`p:text("${MSG_DISABLED}")`).first();
    const shown = await errBox.waitFor({ timeout: 60000 }).then(() => true).catch(() => false);
    check('用户端：弹窗把 403 文案原样渲染出来（明确的拒绝，不是静默失败）', shown);
    check('用户端：确认按钮被禁用（拿不到报价就不许提交）',
      await userPage.locator('button:has-text("确认支付"), button:has-text("确认切换")').first()
        .isDisabled().catch(() => true));
    // 双向断言：意外错误一条不许有；预期那条 403 则**必须**出现过。
    // 只写前半句的话，「把豁免名单放宽到全放行」也能变绿 —— 那样这条断言
    // 就守不住任何东西了。
    check('用户端页面无预期外的 console 报错（预期内 403 已按端点豁免）',
      userErrors.length === 0, userErrors.slice(0, 3).join(' | '));
    check('用户端：那条豁免的 403 确实来自换套餐试算端点（豁免没被用歪）',
      expected403.length === 1, JSON.stringify(expected403.slice(0, 3)));
    await userCtx.close();
  }

  /* ============ 9.5 自动保存守卫：读不到上游配置时不许写空覆盖 ============ */
  /**
   * 这一节守的是一个**真实缺陷**（2026-09-20 受控复现，非推测）：
   * `/api/admin/uhd-config` 的 POST 是**全量覆盖**（`fs.writeFileSync` 重写整个
   * config/uhd.json），而前端 `fetchApiSettings` 原先不判 `res.ok` —— `fetch` 对
   * 4xx/5xx **不会 reject**，于是任何一次瞬时 500（dev 编译噪声、网关 HTML 错误页、
   * 会话过期）都会让 `data.uhd_api_url || ''` 把五个字段解析成空串，state 停在初值，
   * 界面看着像「上游还没配」。此时运营者只要随手改一个跟上游**毫无关系**的站点设置，
   * 自动保存就把真实的上游地址与凭据永久清空 —— 实测空字段 1 → 5，且连 toast 都不弹。
   * 备份机制也救不回来：`backups/` 只存 `.db`，`config/uhd.json` 根本不在备份范围内。
   *
   * 修法在前端：`apiSettingsLoaded` 标志 + 「没读到过 **且** 全空」时跳过那一个 POST
   * （填了值就说明是明确意图，照存；成功读到后主动清空也是合法动作，照存）。
   * 这里两个 POST 都用 `route.fulfill` 拦在服务端之前，所以本节**零落库、零写盘**，
   * 只观测「前端到底发没发那条 POST」—— 那正是缺陷唯一可观测的一面。
   *
   * 必须双向断言：只写「失败时不发 POST」的话，把自动保存整个删掉也能变绿。
   */
  {
    // A disposable staging install may have no upstream credentials. Use non-empty,
    // inert readback values so the UI test still detects accidental blank overwrites.
    const readbackUhd = {
      uhd_api_url: 'https://fixture.invalid/api/v1',
      uhd_traffic_api_url: 'https://fixture.invalid/traffic',
      uhd_username: 'fixture-user',
      uhd_password: 'fixture-only-password',
      uhd_admin_id: 'fixture-admin',
    };
    // 两个场景**共用一个上下文**：多开一个 context 就多一次真实登录与一轮页面编译，
    // 而这台机器跑测时会发热，能省则省。切换故障注入靠 unroute 重挂。
    const guardCtx = await adminContext(activeBrowser);
    // 站点设置的 POST 全程拦掉：本节要验的只有 uhd-config 那条，没必要真写库
    // （否则会替运营者把整张 site-config 按前端快照重写一遍）。
    await guardCtx.route('**/api/admin/site-config', (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' });
      }
      return route.continue();
    });
    for (const sc of [
      { label: 'GET 上游配置失败', failGet: true },
      { label: 'GET 上游配置成功', failGet: false },
    ]) {
      const posts = [];
      await guardCtx.unroute('**/api/admin/uhd-config');
      await guardCtx.route('**/api/admin/uhd-config', (route) => {
        const m = route.request().method();
        if (m === 'GET') {
          return sc.failGet
            ? route.fulfill({ status: 500, contentType: 'text/html', body: '<html>boom</html>' })
            : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(readbackUhd) });
        }
        if (m === 'POST') {
          posts.push(route.request().postData() ?? '');
          return route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' });
        }
        return route.continue();
      });

      const guardPage = await guardCtx.newPage();
      await gotoResilient(guardPage, `${BASE}/admin/settings?tab=subscription`,
        { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
      await guardPage.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
      // 翻一个跟上游配置毫无关系的开关来触发自动保存 —— 这正是缺陷里的「随手一改」。
      const guardSw = settingsCard(guardPage, '开启折抵方案').locator('button[role="switch"]');
      await guardSw.waitFor({ timeout: 60000 });
      await guardSw.click();
      await guardPage.waitForTimeout(4000); // 1s 防抖 + 两个 POST 落地

      const shouldSkip = sc.failGet;
      check(`自动保存守卫（${sc.label}）：uhd-config 的 POST ${shouldSkip ? '被跳过（不写空覆盖）' : '照常发出（功能没被废）'}`,
        shouldSkip ? posts.length === 0 : posts.length >= 1, `实际发出 ${posts.length} 次`);
      if (!shouldSkip && posts.length) {
        let body = null;
        try { body = JSON.parse(posts[0]); } catch { body = null; }
        // 只比「是否与原值一致」，绝不把凭据打进日志。
        const kept = Boolean(body)
          && Object.entries(readbackUhd).every(([key, value]) => body[key] === value);
        check(`自动保存守卫（${sc.label}）：发出的内容是读回来的原值（不是空串覆盖）`, kept,
          body ? `uhd_api_url=${body.uhd_api_url ? '<与原值一致>' : '<空>'} uhd_password=${body.uhd_password ? '<与原值一致>' : '<空>'}` : '(body 不是合法 JSON)');
      }
      // 关页同样会中止在飞的 POST，所以先等自动保存落定（本节的 POST 都被
      // route.fulfill 拦在服务端之前，但等待本身零成本，且不依赖这个前提成立）。
      await waitForAutoSaveSettled(guardPage, { timeoutMs: 15000 });
      await guardPage.close();
    }
    await guardCtx.close();
  }

  // 断言前再等一次：第 8 节最后一次点开关可能还有一轮重试 POST 在 3s 退避里排队，
  // 不等就会把它算进 adminErrors（或在 adminCtx.close() 时被中止成新的 500）。
  await waitForAutoSaveSettled(adminPage, { timeoutMs: 15000 });
  check('后台页面无 console 报错', adminErrors.length === 0, adminErrors.slice(0, 3).join(' | '));
  await adminCtx.close();
  await activeBrowser.close().catch(() => {});
  activeBrowser = null;

  // 日志切片在浏览器关闭**之后**再读，避免漏掉仍在飞行中的服务端上游请求。
  checkUpstreamIsolation({ logStart, check, requireTrace: false });

  /* ============ 10. 注入自检：那组闸门断言必须真的在判闸门 ============ */
  if (INJECT) {
    // 把闸门**打开**，再用第 4 节那同一个函数跑一遍。它必须报红并点名 ——
    // 报绿就说明那几条断言恒真（例如端点压根没被打到），本轮接线等于没测。
    // 注意这里刻意不改断言本身：要验的是断言的鉴别力，不是 check() 会不会输出 FAIL。
    allowOn();
    prorationOn();
    check('注入前置：闸门确实已打开', policyNow().allowChange === true, JSON.stringify(policyNow()));
    const failsBefore = failures;
    const r = await assertSwitchGateClosed(INJECT_LABEL, tok(uiUser), PLAN_PRICEY);
    const injected = failures - failsBefore;
    check('注入自检：闸门开着时那组断言确实报红（证明它们真的在判闸门状态）',
      injected === 3, `新增失败 ${injected} 条（期望 3）`);
    check('注入自检：闸门开着时端点确实放行了（不是"请求根本没成功"的假红）',
      r.status === 200 && r.data?.ok === true, `status=${r.status}`);
  }

  /* ============ 11. 收尾断言 ============ */
  restoreSettingsOnce();
  cleanup();
  check('种子账号已清零',
    Number(q1(`select count(*) as n from User where username like '${PREFIX}%'`).n) === 0);
  check('种子套餐行已清零（含隐藏的 60 元套餐与团队套餐）',
    Number(q1(`select count(*) as n from Plan where name like '${PREFIX}%'`).n) === 0);
  check('种子订单已清零',
    Number(q1(`select count(*) as n from "Order" where userId not in (select id from User)`).n) === 0);
  check('orphan NotifyLog 已清零',
    Number(q1('select count(*) as n from NotifyLog where userId not in (select id from User)').n) === 0);
  const leftover = TOUCHED_KEYS.filter((key) => {
    const expected = savedSettings.get(key);
    const actual = settingValue(key);
    return expected === null ? actual !== null : actual !== expected;
  });
  check('设置键集还原成跑之前的样子', leftover.length === 0, JSON.stringify(leftover));
  const uhdAfter = fs.existsSync(UHD_CONFIG) ? fs.readFileSync(UHD_CONFIG, 'utf8') : null;
  check('后台自动保存没有改动上游配置文件', uhdAfter === uhdBefore);

  if (INJECT) {
    // 注入模式下**必须**有失败，且失败要点名到 `assertSwitchGateClosed` 那三条断言。
    // 前缀从 INJECT_LABEL 推导：函数里有几条 check 就期望几条，写死 2 会在
    // 函数增删断言时悄悄失配（失配报的是"没点名"，反而盖住真实的鉴别力结论）。
    const gateChecks = assertSwitchGateClosed.toString().match(/check\(/g)?.length ?? 0;
    const named = failedNames.filter((n) => n.startsWith(`${INJECT_LABEL}：`));
    check('注入自检：脚本确实报红了（不是恒绿）', failures > 0, `failures=${failures}`);
    check('注入自检：报红项点名到注入的那三条断言',
      named.length === gateChecks && gateChecks === 3,
      `点名 ${named.length} 条 / 函数内 ${gateChecks} 条 :: ${JSON.stringify(named)}`);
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
  // 当成被打断的残值再动一次。删除失败不影响本轮结论（最坏是下一轮多做一次
  // 无害的等价还原），所以只记一行 NOTE。
  // 仅当本轮持有所有权时才删：并发场景下后到的那一轮没写过快照，若它也来删，
  // 就等于把先到那一轮的还原依据抢走（先到先得，后到只读）。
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
 * 「信号/退出兜底还原」工具，本脚本借它守自己那两个键。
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
    // 所有还开着的页面打出来 —— 这是区分"设置页没渲染出卡片"与"用户页没水合"
    // 的唯一线索。
    try {
      if (activeBrowser) {
        for (const context of activeBrowser.contexts()) {
          for (const page of context.pages()) console.error(`  [page] ${page.url()} closed=${page.isClosed()}`);
        }
      }
    } catch { /* 诊断本身不许再抛 */ }
    console.log(`\n${checks - failures}/${checks} 项检查通过，${failures} 项失败`);
    console.log(`${checks - failures}/${checks} passed`);
    await finish(1);
  });
