/**
 * Browser check for /user/team (the port of upstream's team console `Ei`).
 *
 * One headless browser, everything serial. It seeds two throwaway accounts:
 * a team owner with a seat-bearing plan plus three local members, and a
 * no-plan account for the 未开通 empty state. Members are created with
 * `uhdMemberId = null`, so every write stays local and never touches the real
 * upstream configured in config/uhd.json.
 *
 * Requires a dev server on 127.0.0.1:5001.
 * Run: nice -n 15 node scripts/team-ui-check.mjs
 */
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium, resolveChromiumExecutable, workspaceRoot } from './lib/browser-runtime.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio } from './lib/color.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = workspaceRoot(import.meta.url);
const EXE = resolveChromiumExecutable();
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'team-shots');

const OWNER = 'zz-team-ui';
const OWNER_PASS = 'TeamUi2026!';
const NOPLAN = 'zz-team-noplan';
const NOPLAN_PASS = 'NoPlan2026!';
const MEMBER_PREFIX = 'zztmember';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

/** Set once launched so `finally` can close it after a crash mid-run. */
let activeBrowser = null;

let checks = 0;
let failures = 0;
const failedChecks = [];
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    // Collected so the run can repeat them at the end: a full pass prints several
    // hundred lines, and a FAIL scrolled off above a `tail`-truncated readout is
    // indistinguishable from a clean run.
    failedChecks.push(`${name}${detail ? ' :: ' + detail : ''}`);
  }
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function printFailureSummary() {
  if (failedChecks.length === 0) return;
  console.log(`\n--- ${failedChecks.length} 条失败 ---`);
  for (const f of failedChecks) console.log(`FAIL ${f}`);
}

function dropUser(username) {
  const row = db.prepare('select id from User where username = ?').get(username);
  if (!row) return;
  for (const table of ['Session', 'SecurityFlow', 'NotifyLog']) {
    db.prepare(`delete from ${table} where userId = ?`).run(row.id);
  }
  db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
  db.prepare('delete from User where id = ?').run(row.id);
}

function cleanup() {
  for (const name of [OWNER, NOPLAN]) dropUser(name);
  for (const row of db.prepare("select id from User where username like ?").all(`${MEMBER_PREFIX}%`)) {
    db.prepare('delete from User where id = ?').run(row.id);
  }
  db.prepare('delete from Plan where name = ?').run('ZZ 代理商测试套餐');
}

/** A seat-bearing plan is what makes the API answer `plan_type: "team"`. */
function seed() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `insert into Plan (name, price, cycle, duration, traffic, features, isPopular, sortOrder,
       isActive, yearlyPrice, cnOptimized, isFamily, memberQuota, activeVideoDeliveryLimit,
       loginDeviceLimit, createdAt, updatedAt)
     values (?, 99, 'month', 30, 2000, '[]', 0, 999, 1, 999, 0, 0, 4, 0, 10, ?, ?)`,
  ).run('ZZ 代理商测试套餐', now, now);
  const planId = Number(db.prepare('select id from Plan where name = ?').get('ZZ 代理商测试套餐').id);

  const insertUser = (username, password, patch) => {
    db.prepare(
      `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
         autoRenew, createdAt, updatedAt) values (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
    ).run(username, `${username}@t.local`, bcrypt.hashSync(password, 8), password, now, now);
    const id = Number(db.prepare('select id from User where username = ?').get(username).id);
    const columns = Object.keys(patch || {});
    if (columns.length) {
      db.prepare(`update User set ${columns.map((k) => `${k} = ?`).join(', ')} where id = ?`)
        .run(...Object.values(patch), id);
    }
    return id;
  };

  const ownerId = insertUser(OWNER, OWNER_PASS, {
    planId,
    teamName: 'ZZ 测试代理商',
    expireDate: now + 86400000 * 30,
    trafficLimit: 2000,
    trafficUsed: 10,
    activeVideoDeliveryLimit: 0,
    allowDownload: 0,
    // Past timestamp: the upstream team card renders its 已取消 badge only when
    // cancelled_at has already elapsed.
    cancelledAt: now - 1000,
  });
  insertUser(NOPLAN, NOPLAN_PASS, null);

  // Three local-only members: one expired so the 已过期 filter has a row.
  const rows = [
    [`${MEMBER_PREFIX}01`, 500, 12800, now + 86400000 * 20, 5, 2],
    [`${MEMBER_PREFIX}02`, 300, 0, now + 86400000 * 90, 12, 0],
    [`${MEMBER_PREFIX}03`, 100, 4096, now - 86400000 * 3, 1, 1],
  ];
  for (const [username, limit, used, expire, renewDay, streams] of rows) {
    insertUser(username, 'MemberPass2026!', {
      inviterId: ownerId,
      trafficLimit: limit,
      trafficUsed: used,
      expireDate: expire,
      trafficResetDay: renewDay,
      activeVideoDeliveryLimit: streams,
      // Explicitly null: keeps PUT/DELETE on the local-only code path.
      uhdMemberId: null,
    });
  }
  return ownerId;
}

// collectRuns() lives in lib/color.mjs so this sweep and passkey-ui-check
// cannot drift apart on how a text run is measured.

async function main() {
  // /user/team 与后台成员页的 GET 会由服务端直调上游（uhdClient.getMembers），
  // 浏览器侧的 page.on('request') 根本看不见，所以闸门必须先于 seed 与 logStart。
  // 释放挂 'exit' 而不是 cleanup()：cleanup() 在 seed() 开头就会被调用，会把保护提前解除。
  const releaseUpstreamBlock = acquireUpstreamBlock('team-ui-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const ownerId = seed();
  console.log('seeded owner', ownerId);
  const fs = await import('node:fs');
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  activeBrowser = browser;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    deviceScaleFactor: 1,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  // Installs window.__px before any document loads so collectRuns() can
  // normalise oklch/oklab computed colours to real sRGB channels.
  await context.addInitScript(COLOR_PROBE_INIT);
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));

  const upstreamHits = [];
  page.on('request', (r) => {
    if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
  });

  /** Sign in through the API and hand the cookie to the context. */
  async function login(username, password) {
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username, password, rememberMe: true },
    });
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    if (setCookie.length) {
      await context.addCookies([
        {
          name: 'token',
          value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
          domain: new URL(BASE).hostname,
          path: '/',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ]);
    }
    return res.status();
  }

  async function gotoTeam() {
    await page.goto(BASE + '/user/team', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(1200);
  }

  /**
   * Every team dialog portals into `#user-dialog-root`. Selecting plain
   * `[role=dialog]` instead picks up the header's language menu, which stays in
   * the DOM (0x0, aria-hidden) on every page.
   */
  const dialog = () => page.locator('#user-dialog-root [role=dialog]').first();
  const dialogCount = () => page.locator('#user-dialog-root [role=dialog]').count();
  /**
   * Each member renders twice: once in the desktop table, once in the mobile
   * card list. Row-count assertions scope to the desktop table only.
   */
  const desktopRows = () =>
    page.locator(`.hidden.divide-y.md\\:block [aria-label^="编辑下级用户 ${MEMBER_PREFIX}"]`);
  const toast = (text) => page.locator(`[role=status]:has-text("${text}")`).first();
  /**
   * 等一条 toast 真的出现，而不是「睡固定时长再数」。
   *
   * dev 下写接口常常是当轮第一次被调，冷编译能到 ~2s
   * （实测 PUT /api/members/:id 200 in 1940ms，其中 compile 1928ms），
   * 而调用点写的是 waitForTimeout(1500) —— 服务端已经 200、库已经写对，
   * 只有 toast 还没渲染出来，于是稳定假红。等结果出现即消除这类时间耦合。
   */
  async function toastShown(text, timeoutMs = 60000) {
    return toast(text).waitFor({ timeout: timeoutMs }).then(() => true).catch(() => false);
  }
  /**
   * Poll a locator until its count reaches `expected`. Deleting a member writes
   * the DB synchronously while the table re-renders a beat later, and a single
   * `count()` read during that gap reports the stale number.
   */
  async function waitForCount(locator, expected, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    let seen = await locator.count();
    while (seen !== expected && Date.now() < deadline) {
      await page.waitForTimeout(200);
      seen = await locator.count();
    }
    return seen === expected;
  }

  /** The 添加下级用户 button appears in the toolbar and in empty states. */
  const addButton = () => page.locator('button:has-text("添加下级用户"):visible').first();

  /* --- 1. owner: header + plan card --- */
  check('代理商主账号登录成功', (await login(OWNER, OWNER_PASS)) === 200);
  await gotoTeam();
  check('页面标题为「代理商管理」', (await page.locator('h1').first().textContent())?.trim() === '代理商管理');
  check('页头图标框存在', (await page.locator('h1').locator('xpath=../..').locator('svg').count()) >= 1);
  await page.waitForSelector('text=代理商流量池', { timeout: 30000 });
  const planText = await page.locator('.pg-slab').first().innerText();
  check('套餐卡渲染四个数据格', ['下级用户配额', '代理商流量池', '同时播放', '套餐到期'].every((k) => planText.includes(k)), planText.replace(/\n/g, ' | ').slice(0, 200));
  check('套餐卡显示代理商版徽章', planText.includes('代理商版'));
  check('套餐卡显示 Global 线路徽章', planText.includes('Global'));
  check('套餐卡显示剩余名额', /剩余 \d+ 个下级用户名额/.test(planText), planText.slice(0, 160));
  check('已取消套餐显示「已取消」徽章', planText.includes('已取消'));
  check('下载权限开关已渲染', (await page.locator('[role=switch][aria-label*=下载]').count()) === 1);
  await page.screenshot({ path: SHOTS + '/01-owner-dark.png', fullPage: true });

  /* --- 2. member table --- */
  const table = page.locator('.hidden.divide-y.md\\:block').first();
  check('桌面下级用户表格已渲染', (await table.count()) === 1);
  check('表格含六个列头', (await table.locator('text=下级用户').count()) >= 1 && (await table.locator('text=重置日').count()) >= 1);
  const rowCount = await desktopRows().count();
  check('三条下级用户行已渲染', rowCount === 3, `rows=${rowCount}`);
  const listText = await page.locator('h2:has-text("下级用户账号")').locator('xpath=..').innerText();
  check('下级用户计数显示 3 个', listText.includes('3 个'), listText.replace(/\n/g, ' | '));
  const bodyText = await page.locator('body').innerText();
  check('过期下级用户显示「已过期」徽章', bodyText.includes('已过期'));
  check('有效下级用户显示「有效」徽章', bodyText.includes('有效'));
  check('流量按 used/limit 渲染', /\d+(\.\d+)? (KB|MB|GB|TB) \/ \d+(\.\d+)? (GB|TB)/.test(bodyText), bodyText.match(/\d+(\.\d+)? (KB|MB|GB|TB) \/ \d+(\.\d+)? (GB|TB)/)?.[0]);
  check('同时播放 0 渲染为「不限」', bodyText.includes('不限'));
  check('同时播放非 0 渲染为「N 路」', /\d+ 路/.test(bodyText));
  check('重置日渲染为「N 日」', /\d+ 日/.test(bodyText));

  /* --- 3. filters: draft pair only applies on 搜索 / Enter --- */
  await page.locator('input[placeholder="输入下级用户名称"]').fill(`${MEMBER_PREFIX}01`);
  check('输入关键字后未立即筛选', (await desktopRows().count()) === 3);
  await page.locator('button:has-text("搜索")').first().click();
  await page.waitForTimeout(500);
  check('点击搜索后只剩一条', (await desktopRows().count()) === 1);
  await page.locator('button:has-text("清除筛选")').first().click().catch(() => undefined);
  await page.locator('input[placeholder="输入下级用户名称"]').fill('');
  await page.locator('button:has-text("搜索")').first().click();
  await page.waitForTimeout(400);

  // Status filter through the UpSelect popover.
  await page.locator('[role=combobox][aria-label="状态"]').click();
  await page.waitForTimeout(400);
  check('状态选择器展开三项', (await page.locator('[role=listbox] [role=option]').count()) === 3);
  await page.locator('[role=listbox] [role=option]:has-text("已过期")').click();
  await page.waitForTimeout(500);
  check('筛选「已过期」只剩一条', (await desktopRows().count()) === 1);
  await page.locator('[role=combobox][aria-label="状态"]').click();
  await page.waitForTimeout(300);
  await page.locator('[role=listbox] [role=option]:has-text("全部状态")').click();
  await page.waitForTimeout(500);
  check('恢复全部状态后三条', (await desktopRows().count()) === 3);

  /* --- 4. create dialog: client-side validation, no request escapes --- */
  await addButton().click();
  await page.waitForTimeout(600);
  check('创建弹窗标题为「添加新下级用户」', (await dialog().textContent()).includes('添加新下级用户'));
  check('创建弹窗默认有效期 30 天', (await dialog().locator('input[aria-label="有效天数"]').inputValue()) === '30');
  // DOM order of the number inputs: 有效天数, 流量额度, 每月重置日, 同时播放.
  const numberInputs = dialog().locator('input[type=number]');
  const numberValues = [];
  for (let i = 0; i < (await numberInputs.count()); i += 1) numberValues.push(await numberInputs.nth(i).inputValue());
  check('创建弹窗默认流量 300 GB / 重置日今天', numberValues[1] === '300' && numberValues[2] === String(new Date().getDate()), JSON.stringify(numberValues));
  check('代理商方案可自定义同时播放', (await dialog().locator('text=同时播放').count()) >= 1);
  await dialog().locator('button:has-text("创建下级用户账号")').click();
  await page.waitForTimeout(600);
  check('空用户名被前端拦截', (await toast('用户名长度必须在 3 到 16 个字符之间').count()) >= 1);
  check('拦截时未发出创建请求', upstreamHits.length === 0, JSON.stringify(upstreamHits));
  await dialog().locator('input[placeholder="3-16 位字符"]').fill('ab');
  await dialog().locator('button:has-text("创建下级用户账号")').click();
  await page.waitForTimeout(500);
  check('两字符用户名同样被拦截', (await toast('用户名长度必须在 3 到 16 个字符之间').count()) >= 1);
  await dialog().locator('input[placeholder="3-16 位字符"]').fill(`${MEMBER_PREFIX}99`);
  await dialog().locator('button:has-text("创建下级用户账号")').click();
  await page.waitForTimeout(500);
  check('短密码提示按字节口径', (await toast('密码至少 8 字节').count()) >= 1);
  // Validity-mode switch and its three shortcuts.
  await dialog().locator('button:has-text("指定日期")').click();
  await page.waitForTimeout(500);
  check('切换到指定日期后渲染日期选择器', (await dialog().locator('input[placeholder="选择到期日期"], button[aria-haspopup="dialog"]').count()) >= 1);
  await dialog().locator('button:has-text("按天数")').click();
  await page.waitForTimeout(400);
  await dialog().locator('button:has-text("年度")').click();
  await page.waitForTimeout(300);
  check('年度快捷方式填入 365 天', (await dialog().locator('input[aria-label="有效天数"]').inputValue()) === '365');
  await dialog().locator('button[aria-label="显示初始密码"]').click();
  await page.waitForTimeout(300);
  check('密码可见性切换生效', (await dialog().locator('input[type="text"][placeholder="8-64 字节"]').count()) === 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  check('Esc 关闭创建弹窗', (await dialogCount()) === 0);

  /* --- 5. edit dialog on a local-only member --- */
  await page.locator(`[aria-label="编辑下级用户 ${MEMBER_PREFIX}01"]`).first().click();
  await page.waitForTimeout(700);
  const editText = await dialog().innerText();
  check('编辑弹窗标题为「编辑下级用户信息」', editText.includes('编辑下级用户信息'));
  check('编辑弹窗标注目标下级用户', editText.includes(`${MEMBER_PREFIX}01`));
  check(
    '密码留空提示文案一致',
    (await dialog().locator('input[placeholder="留空表示不修改（8-64 字节）"]').count()) === 1,
  );
  check('编辑弹窗含流量控制区块', editText.includes('流量控制') && editText.includes('一键清零'));
  check('编辑弹窗支持负数天数', (await dialog().locator('input[aria-label="有效天数"]').getAttribute('min')) === '-1096');
  await dialog().locator('input[placeholder="留空表示不修改（8-64 字节）"]').fill('123');
  await dialog().locator('button:has-text("确认修改")').click();
  await page.waitForTimeout(600);
  check('编辑弹窗校验密码字节数', (await toast('密码至少 8 字节').count()) >= 1);
  await dialog().locator('input[placeholder="留空表示不修改（8-64 字节）"]').fill('');
  await dialog().locator('button:has-text("一键清零")').click();
  await dialog().locator('input[aria-label="有效天数"]').fill('7');
  await dialog().locator('button:has-text("确认修改")').click();
  await page.waitForTimeout(700);
  check('已用流量与其他字段同存被拦截', (await toast('已用流量需要单独保存；请先提交密码或订阅修改').count()) >= 1);
  await dialog().locator('button:has-text("一键清零")').click().catch(() => undefined);
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  // Only the traffic reset, which the local route accepts.
  await page.locator(`[aria-label="编辑下级用户 ${MEMBER_PREFIX}02"]`).first().click();
  await page.waitForTimeout(700);
  await dialog().locator('button:has-text("一键清零")').click();
  await dialog().locator('button:has-text("确认修改")').click();
  check('单独保存已用流量成功', await toastShown('更新下级用户成功'));
  const usedAfter = db.prepare('select trafficUsed from User where username = ?').get(`${MEMBER_PREFIX}02`);
  check('数据库已用流量归零', Number(usedAfter.trafficUsed) === 0, JSON.stringify(usedAfter));

  /* --- 6. remove dialog --- */
  await page.locator(`[aria-label="删除下级用户 ${MEMBER_PREFIX}03"]`).first().click();
  await page.waitForTimeout(700);
  const removeText = await dialog().innerText();
  check('移除弹窗标题为「移除下级用户」', removeText.includes('移除下级用户'));
  check('移除弹窗警告不可撤销', removeText.includes('此操作无法撤销'));
  check('移除弹窗点名目标下级用户', removeText.includes(`${MEMBER_PREFIX}03`));
  await dialog().locator('button:has-text("确认移除")').first().click().catch(async () => {
    await dialog().locator('button:text-is("移除")').first().click();
  });
  check('删除下级用户成功 toast', await toastShown('删除下级用户成功'));
  const gone = db.prepare('select id from User where username = ?').get(`${MEMBER_PREFIX}03`);
  check('数据库下级用户已删除', !gone, JSON.stringify(gone));
  // The DB row is already gone; poll the row count instead of reading it once,
  // otherwise a re-render that lands a few ms late shows up as a false red.
  check('表格只剩两条', await waitForCount(desktopRows(), 2));

  /* --- 7. owner settings writes --- */
  const downloadSwitch = () => page.locator('[role=switch][aria-label*=下载]').first();
  /**
   * `aria-checked` 由 props 驱动（`onDownloadChanged` → `reload`），而 toast 是在
   * `await axios.put` 之后立刻弹的 —— 那一刻 reload 往往还在飞行中。
   * 不等它翻转就点第二次，`toggleDownload(!allowDownload)` 会拿**旧值**再算一遍，
   * 提交的仍是 `true`（开关根本没关），却报红在文案断言上，查不出原因。
   * 原先的 `waitForTimeout(1500)` 是顺带掩盖了这个竞态，删掉 sleep 后必须显式等。
   */
  const switchIs = async (state) =>
    page
      .locator(`[role=switch][aria-label*=下载][aria-checked="${state}"]`)
      .first()
      .waitFor({ timeout: 30000 })
      .then(() => true)
      .catch(() => false);

  await downloadSwitch().click();
  check('打开下载开关提示成功', await toastShown('已允许代理商下载影片'));
  check('下载开关状态已入库', Number(db.prepare('select allowDownload from User where username = ?').get(OWNER).allowDownload) === 1);
  // 写入成功后 UI 必须自己刷新成「已允许」，否则第二次点击会提交旧值。
  check('打开后开关翻转为 aria-checked=true', await switchIs('true'));
  await downloadSwitch().click();
  check('关闭下载开关提示成功', await toastShown('已禁止代理商下载影片'));
  check('关闭后开关翻转为 aria-checked=false', await switchIs('false'));

  await page.locator('[aria-label="修改同时播放数并同步下级用户"]').click();
  await page.waitForTimeout(700);
  const streamText = await dialog().innerText();
  check('同时播放弹窗标题正确', streamText.includes('修改代理商同时播放数'));
  check('同时播放弹窗说明同步范围', streamText.includes('同步到代理商主账号和全部下级用户'));
  await dialog().locator('input[type=number]').first().fill('4');
  await dialog().locator('button:has-text("保存并同步全部下级用户")').click();
  check('保存同时播放数成功', await toastShown('套餐及全部下级用户的同时播放数已更新'));
  check('主账号同时播放数已入库', Number(db.prepare('select activeVideoDeliveryLimit from User where username = ?').get(OWNER).activeVideoDeliveryLimit) === 4);
  check('下级用户同时播放数已同步', db.prepare('select activeVideoDeliveryLimit from User where username like ?').all(`${MEMBER_PREFIX}%`).every((r) => Number(r.activeVideoDeliveryLimit) === 4));
  await page.waitForTimeout(800);
  check('套餐卡刷新后显示 4 路', (await page.locator('.pg-slab').first().innerText()).includes('4 路'));

  /* --- 8. refresh button --- */
  await page.locator('[aria-label="刷新套餐数据"]').click();
  await page.waitForTimeout(1500);
  check('刷新后套餐卡仍在', (await page.locator('text=代理商流量池').count()) >= 1);

  /* --- 9. theme: no frozen foreground colours --- */
  // next-themes owns the root class, so switch through localStorage + reload
  // instead of poking the DOM (a manual class would be overwritten on re-render).
  async function snapshotRuns(theme) {
    await page.evaluate((t) => { try { localStorage.setItem('theme', t); } catch { /* noop */ } }, theme);
    await gotoTeam();
    await page.waitForSelector('text=代理商流量池', { timeout: 30000 });
    const applied = await page.evaluate(() => document.documentElement.className);
    check(`${theme} 主题类已应用`, applied.includes(theme), applied);
    return page.evaluate(collectRuns);
  }
  const darkRuns = await snapshotRuns('dark');
  await page.screenshot({ path: SHOTS + '/02-owner-dark-2.png', fullPage: true });
  const lightRuns = await snapshotRuns('light');
  await page.screenshot({ path: SHOTS + '/03-owner-light.png', fullPage: true });

  const lightByKey = new Map(lightRuns.map((r) => [`${r.text}@${r.x},${r.y}`, r]));
  check('两种主题都采集到文本', darkRuns.length > 0 && lightRuns.length > 0, `dark=${darkRuns.length} light=${lightRuns.length}`);
  const frozen = darkRuns
    .map((r) => ({ ...r, twin: lightByKey.get(`${r.text}@${r.x},${r.y}`) }))
    .filter((r) => r.twin && r.twin.color === r.color && r.twin.bg !== r.bg)
    .map((r) => `${r.text} ${r.color} bg ${r.bg}->${r.twin.bg}`);
  check('黑白模式下没有冻结的文字色', frozen.length === 0, frozen.slice(0, 8).join(' | '));

  // Legibility floor expressed as a real WCAG contrast ratio against the
  // composited backdrop. "Both sides look white enough" missed oklch(96%),
  // which lands at 1.12:1 on a white dialog - the exact bug class reported.
  const ratioOf = (r) => contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba);
  /**
   * Floor is "can a human read this at all" (3:1, which is also WCAG AA for
   * large text), not full AA for body copy. Measured baseline on this page is
   * 3.64:1 for 每页 and 4.07:1 for the muted sidebar labels in light mode -
   * deliberate dimming inherited from upstream, which a 4.5:1 default would
   * paint red on every run. Set MIN_TEXT_CONTRAST=4.5 for an AA audit.
   */
  const MIN_TEXT_CONTRAST = Number(process.env.MIN_TEXT_CONTRAST || 3);
  const dumpRuns = (label, runs) => {
    if (!process.env.DEBUG_CONTRAST) return;
    const sorted = runs.map((r) => ({ ...r, ratio: ratioOf(r) })).sort((a, b) => a.ratio - b.ratio);
    console.log(`DBG ${label} n=${sorted.length} floor=${MIN_TEXT_CONTRAST}`);
    for (const r of sorted.slice(0, 10)) {
      console.log(`DBG   ${r.ratio.toFixed(2)}:1 ${JSON.stringify(r.text).slice(0, 30)} ${r.color}`);
    }
  };
  dumpRuns('light-page', lightRuns);
  dumpRuns('dark-page', darkRuns);
  const tooFaint = (runs) => runs
    .map((r) => ({ ...r, ratio: ratioOf(r) }))
    .filter((r) => r.ratio < MIN_TEXT_CONTRAST)
    .sort((a, b) => a.ratio - b.ratio);
  const describe = (list) => list
    .slice(0, 8)
    .map((r) => `${r.text} ${r.color} on ${r.bg} = ${r.ratio.toFixed(2)}:1`)
    .join(' | ');

  const lightFaint = tooFaint(lightRuns);
  check('浅色模式没有低对比度正文', lightFaint.length === 0, describe(lightFaint));
  const darkFaint = tooFaint(darkRuns);
  check('暗色模式没有低对比度正文', darkFaint.length === 0, describe(darkFaint));

  /* --- 9b. same pass, scoped to an open dialog ---
   * snapshotRuns() reaches the theme by reloading, and a reload closes every
   * dialog, so the portal copy (#user-dialog-root) had never been measured in
   * either theme. The 40-odd dialogs in the app are exactly where the user
   * reported "text that did not switch", so re-open 添加下级用户 after each reload
   * and walk only the dialog subtree.
   */
  const DIALOG_SCOPE = '#user-dialog-root [role=dialog]';
  async function snapshotDialogRuns(theme) {
    await page.evaluate((t) => { try { localStorage.setItem('theme', t); } catch { /* noop */ } }, theme);
    await gotoTeam();
    await page.waitForSelector('text=代理商流量池', { timeout: 30000 });
    await addButton().click();
    await page.waitForSelector(DIALOG_SCOPE, { timeout: 30000 });
    await page.waitForTimeout(600);
    const applied = await page.evaluate(() => document.documentElement.className);
    check(`${theme} 主题下弹窗已打开`, applied.includes(theme) && (await dialogCount()) === 1, applied);
    return page.evaluate(collectRuns, DIALOG_SCOPE);
  }
  const darkDialogRuns = await snapshotDialogRuns('dark');
  await page.screenshot({ path: SHOTS + '/04-dialog-dark.png' });
  const lightDialogRuns = await snapshotDialogRuns('light');
  await page.screenshot({ path: SHOTS + '/05-dialog-light.png' });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);

  // A vacuous pass (dialog failed to render, zero runs collected) must not look
  // green, hence the count floor alongside the frozen-colour assertion.
  const lightDialogByKey = new Map(lightDialogRuns.map((r) => [`${r.text}@${r.x},${r.y}`, r]));
  const dialogFrozen = darkDialogRuns
    .map((r) => ({ ...r, twin: lightDialogByKey.get(`${r.text}@${r.x},${r.y}`) }))
    .filter((r) => r.twin && r.twin.color === r.color && r.twin.bg !== r.bg)
    .map((r) => `${r.text} ${r.color} bg ${r.bg}->${r.twin.bg}`);
  check(
    '弹窗内没有冻结的文字色',
    darkDialogRuns.length > 8 && lightDialogRuns.length > 8 && dialogFrozen.length === 0,
    `runs dark=${darkDialogRuns.length} light=${lightDialogRuns.length} | ${dialogFrozen.slice(0, 8).join(' | ')}`,
  );
  const lightDialogFaint = tooFaint(lightDialogRuns);
  check('浅色模式弹窗内没有低对比度正文', lightDialogFaint.length === 0, describe(lightDialogFaint));
  const darkDialogFaint = tooFaint(darkDialogRuns);
  check('暗色模式弹窗内没有低对比度正文', darkDialogFaint.length === 0, describe(darkDialogFaint));
  dumpRuns('light-dialog', lightDialogRuns);
  dumpRuns('dark-dialog', darkDialogRuns);

  await page.evaluate(() => { try { localStorage.setItem('theme', 'dark'); } catch { /* noop */ } });

  /* --- 10. mobile viewport --- */
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    if ((await page.evaluate(() => window.innerWidth)) === 390) break;
  }
  await gotoTeam();
  await page.waitForSelector('text=代理商流量池', { timeout: 30000 });
  check('移动端隐藏桌面表格', (await page.locator('.hidden.divide-y.md\\:block').first().isVisible().catch(() => false)) === false);
  const mobileCards = page.locator(`.md\\:hidden dl:has-text("有效期至")`);
  check('移动端渲染下级用户卡片', (await mobileCards.count()) >= 1);
  const mobileLabels = await mobileCards.first().innerText();
  check('移动卡片含五项字段', ['有效期至', '同时播放', '流量使用', '登录设备', '重置日'].every((k) => mobileLabels.includes(k)), mobileLabels.replace(/\n/g, ' | '));
  const overflow = await page.evaluate(() => {
    const inner = window.innerWidth;
    const shell = document.querySelector('.user-shell');
    if (!shell) return { ok: false };
    const scrollable = (n) => {
      for (let p = n.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
      return false;
    };
    const over = [...shell.querySelectorAll('*')]
      .map((n) => ({ n, w: n.getBoundingClientRect().width }))
      .filter((e) => e.w > inner + 1 && !scrollable(e.n))
      .sort((a, b) => b.w - a.w)
      .slice(0, 3)
      .map((e) => `${e.n.tagName}.${String(e.n.className).slice(0, 40)}=${Math.round(e.w)}`);
    return { ok: true, over };
  });
  check('移动端无横向溢出', overflow.ok && overflow.over.length === 0, JSON.stringify(overflow.over));
  await addButton().click();
  await page.waitForTimeout(700);
  const mobileDialog = await dialog().boundingBox();
  check('移动端弹窗宽度不超屏', mobileDialog && mobileDialog.width <= 390, JSON.stringify(mobileDialog));
  await page.screenshot({ path: SHOTS + '/04-mobile-create.png' });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  /* --- 11. tablet --- */
  await page.setViewportSize({ width: 834, height: 1112 });
  await page.waitForTimeout(400);
  await gotoTeam();
  const tabletOverflow = await page.evaluate(() => {
    const inner = window.innerWidth;
    const shell = document.querySelector('.user-shell');
    const over = [...shell.querySelectorAll('*')]
      .map((n) => n.getBoundingClientRect().width)
      .filter((w) => w > inner + 1);
    return over.length;
  });
  check('iPad 视口无横向溢出', tabletOverflow === 0, `overflowing=${tabletOverflow}`);
  await page.screenshot({ path: SHOTS + '/05-tablet.png', fullPage: true });

  /* --- 12. no-plan account: empty state + gated table --- */
  await context.clearCookies();
  check('无套餐账号登录成功', (await login(NOPLAN, NOPLAN_PASS)) === 200);
  await page.setViewportSize({ width: 1440, height: 950 });
  await gotoTeam();
  await page.waitForSelector('text=为代理商分配下级账号', { timeout: 30000 });
  const emptyText = await page.locator('.pg-slab').first().innerText();
  check('空态显示 Global 最低起订 10 TB', emptyText.includes('Global 最低起订') && emptyText.includes('10 TB'));
  check('空态显示 Premium 最低起订 5 TB', emptyText.includes('Premium 最低起订') && emptyText.includes('5 TB'));
  check('空态显示下级用户配额自动计算', emptyText.includes('下级用户配额') && emptyText.includes('自动计算'));
  check('空态提示先联系客服审核', emptyText.includes('支付前请先联系客服审核'));
  check('空态按钮为「创建代理商方案」', (await page.locator('button:has-text("创建代理商方案")').count()) === 1);
  check('无套餐时表格提示先开通', (await page.locator('text=请先开通代理商方案').count()) >= 1);
  const createButton = addButton();
  check('无套餐时添加下级用户按钮禁用', await createButton.isDisabled());
  await page.screenshot({ path: SHOTS + '/06-noplan.png', fullPage: true });

  /* --- 13. no upstream traffic escaped --- */
  check('整个流程未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits.slice(0, 4)));
  const noise = consoleErrors.filter((e) => !/favicon|Download the React DevTools|404/.test(e));
  check('无控制台报错', noise.length === 0, noise.slice(0, 4).join(' | '));

  await browser.close();
  // 日志切片在关闭浏览器之后再读：服务端直调上游的请求可能还在飞行中，先读会漏判。
  // 种子套餐没有团队席位时 /api/team/members 会在调上游之前短路，所以这里不强制
  // 要求日志留下「被拦下」的痕迹（requireTrace=false），只硬性要求零泄漏。
  checkUpstreamIsolation({ logStart, check, requireTrace: false });
  printFailureSummary();
  console.log(`\n${checks - failures}/${checks} passed  shots: ${SHOTS}`);
  return failures === 0 ? 0 : 1;
}

/**
 * `process.exit()` skips pending `.finally()` callbacks, so the browser must be
 * closed before exiting or a crash mid-run leaks a headless Chrome.
 */
async function finish(code) {
  try {
    if (activeBrowser) await activeBrowser.close();
  } catch { /* already gone */ }
  cleanup();
  process.exit(code);
}

main()
  .then((code) => finish(code))
  .catch((error) => { console.error('crashed:', error); finish(1); });
