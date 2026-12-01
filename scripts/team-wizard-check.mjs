/**
 * Browser check for the team settlement wizard (the port of upstream's `fs`).
 *
 * One headless browser, everything serial. It seeds two throwaway accounts:
 * a team owner on a generated Premium plan (so 升级 / 降级 / 续费 are all
 * reachable) and a no-plan account for the 新购 path. Members are local-only
 * (`uhdMemberId = null`), so no write ever reaches the real upstream configured
 * in config/uhd.json - asserted at the end.
 *
 * Requires a dev server on 127.0.0.1:5001.
 * Run: nice -n 15 node scripts/team-wizard-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { requestJsonResilient } from './lib/dev-nav.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio } from './lib/color.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = process.env.SHOTS_DIR || '/tmp/team-wizard-shots';

const OWNER = 'zz-wiz-owner';
const OWNER_PASS = 'WizOwner2026!';
const NOPLAN = 'zz-wiz-noplan';
const NOPLAN_PASS = 'WizNoPlan2026!';
const MEMBER_PREFIX = 'zzwizmember';
const OWNER_PLAN = 'ZZ 向导测试代理商套餐';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

/** Defaults from lib/payment/team.ts, restated so the expectations are explicit. */
const RATE = { global: 0.006, premium: 0.012 };
const FEE_RATE = 0.1;

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

/** Set once launched so `finish()` can close it after a crash mid-run. */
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

const money = (value) => Number(value).toFixed(2);

function dropUser(username) {
  const row = db.prepare('select id from User where username = ?').get(username);
  if (!row) return;
  db.prepare('delete from "Order" where userId = ?').run(row.id);
  for (const table of ['Session', 'SecurityFlow', 'NotifyLog']) {
    db.prepare(`delete from ${table} where userId = ?`).run(row.id);
  }
  db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
  db.prepare('delete from User where id = ?').run(row.id);
}

function cleanup() {
  for (const name of [OWNER, NOPLAN]) dropUser(name);
  for (const row of db.prepare('select username from User where username like ?').all(`${MEMBER_PREFIX}%`)) {
    dropUser(row.username);
  }
  db.prepare('delete from Plan where name = ?').run(OWNER_PLAN);
  for (const row of db.prepare("select id from Plan where cycle = 'team'").all()) {
    const inUse = db.prepare('select count(*) as n from User where planId = ?').get(row.id).n;
    if (!inUse) db.prepare('delete from Plan where id = ?').run(row.id);
  }
}

function insertUser(username, password, patch) {
  const now = Date.now();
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
}

/**
 * The owner sits on a generated team plan priced exactly one month of Premium
 * 25,000 GB (¥300), which makes 升级 (more traffic), 降级 (Premium minimum) and
 * 续费 (identical values) all reachable from the same seed.
 */
function seed() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `insert into Plan (name, price, cycle, duration, traffic, features, isPopular, sortOrder,
       isActive, yearlyPrice, cnOptimized, isFamily, memberQuota, activeVideoDeliveryLimit,
       loginDeviceLimit, createdAt, updatedAt)
     values (?, 300, 'team', 30, 25000, '[]', 0, 999, 0, null, 1, 0, 12, 0, 10, ?, ?)`,
  ).run(OWNER_PLAN, now, now);
  const planId = Number(db.prepare('select id from Plan where name = ?').get(OWNER_PLAN).id);

  const ownerId = insertUser(OWNER, OWNER_PASS, {
    planId,
    teamName: 'ZZ 向导代理商',
    expireDate: now + 86400000 * 30,
    trafficLimit: 25000,
    trafficUsed: 10,
    activeVideoDeliveryLimit: 0,
    allowDownload: 0,
    balance: 5000,
  });
  const noPlanId = insertUser(NOPLAN, NOPLAN_PASS, { balance: 0 });

  // Two local-only members so the 同时播放 fan-out has rows to update.
  for (const [username, streams] of [[`${MEMBER_PREFIX}01`, 0], [`${MEMBER_PREFIX}02`, 9]]) {
    insertUser(username, 'MemberPass2026!', {
      inviterId: ownerId,
      trafficLimit: 300,
      trafficUsed: 0,
      expireDate: now + 86400000 * 20,
      trafficResetDay: 5,
      activeVideoDeliveryLimit: streams,
      uhdMemberId: null,
    });
  }
  return { ownerId, noPlanId, planId };
}

async function main() {
  // 向导会读写 /user/team，而该页 GET 由服务端直调上游（uhdClient.getMembers），
  // 浏览器侧 page.on('request') 看不见。闸门先于 seed 与 logStart；释放挂 'exit'
  // 而不是 cleanup()——cleanup() 在 seed() 开头就会被调用，会提前解除保护。
  const releaseUpstreamBlock = acquireUpstreamBlock('team-wizard-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const seeded = seed();
  console.log('seeded', JSON.stringify(seeded));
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
  });
  // Installs window.__px before any document loads so the colour measurements
  // in section 12 can normalise oklch/oklab computed values to real sRGB.
  await context.addInitScript(COLOR_PROBE_INIT);
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // Sections 6 and 10 deliberately drive the settlement route into 400s, and
    // Chromium logs every failed fetch; only unexpected resources count.
    const url = m.location()?.url || '';
    if (/Failed to load resource/.test(m.text()) && url.includes('/api/team/settlement')) return;
    consoleErrors.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));

  const upstreamHits = [];
  const settlementCalls = [];
  page.on('request', (r) => {
    if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
    if (r.url().includes('/api/team/settlement')) settlementCalls.push(r.method());
  });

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

  /** Team dialogs portal into `#user-dialog-root`; plain `[role=dialog]` would
   *  hit the header's language menu, which is always in the DOM. */
  const dialog = () => page.locator('#user-dialog-root [role=dialog]').first();
  const dialogCount = () => page.locator('#user-dialog-root [role=dialog]').count();
  const toast = (text) => page.locator(`[role=status]:has-text("${text}")`).first();
  const trafficInput = () => dialog().locator('input[type=number][aria-label="代理商流量池"]');
  const streamInput = () => dialog().locator('input[type=number][aria-label="同时播放"]');
  const trafficSlider = () => dialog().locator('input[type=range][aria-label="代理商流量池"]');
  const monthsSlider = () => dialog().locator('input[type=range][aria-label="订购时长"]');
  const previewButton = () => dialog().locator('button:has-text("预览结算金额")');
  const confirmButton = () => dialog().locator('button:has-text("确认")').first();
  const nameInput = () => dialog().locator('input#team-wizard-name');

  /* --- 1. no-plan account: 新购 path, config step --- */
  check('无套餐账号登录成功', (await login(NOPLAN, NOPLAN_PASS)) === 200);
  await gotoTeam();
  await page.waitForSelector('text=为代理商分配下级账号', { timeout: 30000 });
  await page.locator('button:has-text("创建代理商方案")').click();
  await page.waitForTimeout(800);
  check('空态按钮打开结算向导', (await dialogCount()) === 1);

  const configText = await dialog().innerText();
  check('配置步标题为「开通 / 升级代理商方案」', configText.includes('开通 / 升级代理商方案'));
  check(
    '配置步含四个区块',
    ['方案类型', '同时播放', '代理商流量池', '订购时长'].every((k) => configText.includes(k)),
    configText.replace(/\n/g, ' | ').slice(0, 200),
  );
  check('同时播放提示文案一致', configText.includes('代理商通用值，修改时同步现有下级用户；新下级用户默认使用，0 表示不限'));
  check('Global 卡片为默认选中', (await dialog().locator('button[data-active=true]:has-text("Global")').count()) === 1);
  check('Premium 卡片未选中', (await dialog().locator('button[data-active=true]:has-text("Premium")').count()) === 0);
  check('默认代理商流量池为 10000 GB', (await trafficInput().inputValue()) === '10000');
  check('默认 TB 换算显示 10 TB', configText.includes('10 TB'));
  check('默认订购时长为 1 个月', (await monthsSlider().inputValue()) === '1');
  check('默认同时播放为 0 路', (await streamInput().inputValue()) === '0');
  check('流量滑杆下限为起订量 10000', (await trafficSlider().getAttribute('min')) === '10000');
  check('流量滑杆上限为 1000000', (await trafficSlider().getAttribute('max')) === '1000000');
  check('流量滑杆步长为 1000', (await trafficSlider().getAttribute('step')) === '1000');
  check('流量底标显示最低/最高', configText.includes('最低 10,000 GB') && configText.includes('最高 1,000,000 GB'));
  check('时长滑杆范围为 1-12', (await monthsSlider().getAttribute('min')) === '1' && (await monthsSlider().getAttribute('max')) === '12');
  check('底部三格摘要渲染', ['类型', '流量', '时长'].every((k) => configText.includes(k)));
  check('主按钮文案为「预览结算金额」', (await previewButton().count()) === 1);
  check('弹窗不带遮罩外的多余滚动条', (await dialog().evaluate((el) => el.scrollHeight <= el.clientHeight + 2)))
  await page.screenshot({ path: SHOTS + '/01-config-defaults.png' });

  /* --- 2. client-side interception: no network at all --- */
  const callsBeforeGuards = settlementCalls.length;
  await trafficInput().fill('4000');
  await previewButton().click();
  await page.waitForTimeout(600);
  check('低于起订量被前端拦截', (await toast('起订流量最低为 10,000 GB').count()) >= 1);
  await streamInput().fill('65');
  await trafficInput().fill('10000');
  await previewButton().click();
  await page.waitForTimeout(600);
  check('同时播放超上限被前端拦截', (await toast('同时播放数必须在 0 到 64 之间').count()) >= 1);
  check(
    '两次本地拦截均未发请求',
    settlementCalls.length === callsBeforeGuards,
    JSON.stringify(settlementCalls),
  );
  await streamInput().fill('0');

  /* --- 3. line switch re-floors the traffic value --- */
  await dialog().locator('button:has-text("Premium")').click();
  await page.waitForTimeout(500);
  check('Premium 卡片切换为选中', (await dialog().locator('button[data-active=true]:has-text("Premium")').count()) === 1);
  check('Premium 起订量为 5000', (await trafficSlider().getAttribute('min')) === '5000');
  const premiumText = await dialog().innerText();
  check('Premium 底标同步更新', premiumText.includes('最低 5,000 GB'));
  check('摘要类型格显示 Premium', premiumText.includes('Premium'));
  await trafficInput().fill('5000');
  await page.waitForTimeout(300);
  await dialog().locator('button:has-text("Global")').click();
  await page.waitForTimeout(500);
  check(
    '切回 Global 时流量被抬回起订量',
    (await trafficInput().inputValue()) === '10000',
    await trafficInput().inputValue(),
  );

  /* --- 4. preview step: 新购 with no active plan --- */
  await trafficInput().fill('10000');
  await monthsSlider().fill('1');
  await page.waitForTimeout(300);
  await previewButton().click();
  await page.waitForSelector('text=结算预览', { timeout: 30000 });
  await page.waitForTimeout(700);
  const previewText = await dialog().innerText();
  check('进入预览步', previewText.includes('结算预览'));
  check('预览步副题文案一致', previewText.includes('确认前请仔细核对，点击左侧可返回修改'));
  check('新购徽章', previewText.includes('新购'));
  check(
    '信息条渲染线路/流量/时长/同时播放',
    previewText.includes('Global') && previewText.includes('10,000 GB') && previewText.includes('1 个月') && previewText.includes('同时播放不限'),
    previewText.replace(/\n/g, ' | ').slice(0, 200),
  );
  check('费用明细含四项', ['新套餐总价', '净额（新 - 抵扣）', '子账号上限', '费用明细'].every((k) => previewText.includes(k)));
  check('新购无抵扣行', !previewText.includes('旧套餐可抵扣'));
  const expectedTotal = 10000 * RATE.global;
  check(
    `新套餐总价为 ¥${money(expectedTotal)}`,
    previewText.includes(`¥${money(expectedTotal)}`),
    previewText.match(/¥[\d,.]+/g)?.join(' '),
  );
  check('子账号上限按 2000 GB/席 推导为 5 个', previewText.includes('子账号上限5 个') || previewText.includes('子账号上限\n5 个') || /子账号上限\s*5\s*个/.test(previewText));
  check('结算卡为「还需补差价」', previewText.includes('还需补差价'));
  check('确认按钮为「确认支付 ¥60.00」', previewText.includes('确认支付 ¥60.00'));
  check('代理商名称输入框 placeholder 一致', (await nameInput().getAttribute('placeholder')) === '为你的代理商起个名字（如：我的代理商）');
  await page.screenshot({ path: SHOTS + '/02-preview-new.png' });

  /* --- 5. empty team name is blocked client-side --- */
  const callsBeforeName = settlementCalls.length;
  await confirmButton().click();
  await page.waitForTimeout(600);
  check('代理商名称为空被前端拦截', (await toast('请输入代理商名称').count()) >= 1);
  check('拦截时未发下单请求', settlementCalls.length === callsBeforeName + 0, JSON.stringify(settlementCalls));

  /* --- 6. insufficient balance is rejected by the server --- */
  await nameInput().fill('我的家庭');
  await confirmButton().click();
  await page.waitForTimeout(1500);
  check('余额不足被服务端拒绝', (await toast('余额不足，请先充值后再结算').count()) >= 1);
  check(
    '余额不足时未落库',
    Number(db.prepare('select count(*) as n from User where username = ?').get(NOPLAN).n) === 1 &&
      db.prepare('select planId from User where username = ?').get(NOPLAN).planId === null,
  );

  /* --- 7. funded commit: plan / user / order all land --- */
  db.prepare('update User set balance = 200 where username = ?').run(NOPLAN);
  await confirmButton().click();
  await page.waitForSelector('[role=status]:has-text("订购成功")', { timeout: 30000 });
  await page.waitForTimeout(1800);
  check('提交成功 toast 为「订购成功！」', (await toast('订购成功！').count()) >= 1);
  check('成功后弹窗关闭', (await dialogCount()) === 0);

  const buyer = db.prepare('select id, balance, planId, teamName, trafficLimit, activeVideoDeliveryLimit, expireDate from User where username = ?').get(NOPLAN);
  check('余额扣减 60.00', money(buyer.balance) === money(140), `balance=${buyer.balance}`);
  check('代理商名称落库', buyer.teamName === '我的家庭', `teamName=${buyer.teamName}`);
  check('流量上限落库为 10000 GB', Number(buyer.trafficLimit) === 10000, `traffic=${buyer.trafficLimit}`);
  check('同时播放数落库为 0', Number(buyer.activeVideoDeliveryLimit) === 0);
  const boughtPlan = db.prepare('select * from Plan where id = ?').get(buyer.planId);
  check('生成的代理商方案 cycle 为 team', boughtPlan.cycle === 'team', `cycle=${boughtPlan.cycle}`);
  check('生成的代理商方案 isActive=0（不进目录）', Number(boughtPlan.isActive) === 0);
  check('生成的代理商方案 memberQuota=5', Number(boughtPlan.memberQuota) === 5, `quota=${boughtPlan.memberQuota}`);
  check('生成的代理商方案 traffic=10000', Number(boughtPlan.traffic) === 10000);
  check('生成的代理商方案 cnOptimized=0（Global）', Number(boughtPlan.cnOptimized) === 0);
  check('生成的代理商方案月价 60', money(boughtPlan.price) === money(60), `price=${boughtPlan.price}`);
  check('套餐名称含线路与流量', boughtPlan.name === '代理商方案 Global 10,000 GB', `name=${boughtPlan.name}`);
  const order = db.prepare('select * from "Order" where userId = ? order by id desc limit 1').get(buyer.id);
  check('订单类型为 team_settlement', order.type === 'team_settlement', `type=${order.type}`);
  check('订单金额为 60.00', money(order.amount) === money(60), `amount=${order.amount}`);
  check('订单状态为 success', order.status === 'success');
  const details = JSON.parse(order.details);
  check('订单快照记录 switchType=new', details.switchType === 'new', JSON.stringify(details).slice(0, 160));
  check('订单快照记录配额与线路', details.memberQuota === 5 && details.orderType === 'global');
  check('到期时间为 30 天后', Math.abs((new Date(buyer.expireDate).getTime() - Date.now()) / 86400000 - 30) < 1.2);

  /* --- 8. the console refreshes into the team-plan state --- */
  await page.waitForSelector('text=代理商流量池', { timeout: 30000 });
  const cardText = await page.locator('.pg-slab').first().innerText();
  check('套餐卡显示代理商版徽章', cardText.includes('代理商版'), cardText.replace(/\n/g, ' | ').slice(0, 200));
  check('套餐卡显示 Global 徽章', cardText.includes('Global'));
  check('套餐卡显示子账号配额 5', /下级用户配额[\s\S]*?5/.test(cardText));
  check('空态已被套餐卡替换', (await page.locator('text=为代理商分配下级账号').count()) === 0);
  check('代理商名称显示在套餐卡上', cardText.includes('我的家庭'), cardText.slice(0, 160));
  await page.screenshot({ path: SHOTS + '/03-after-purchase.png' });

  /* --- 9. owner account: initialValues + 续费 / 升级 / 降级 --- */
  check('代理商主账号登录成功', (await login(OWNER, OWNER_PASS)) === 200);
  await page.setViewportSize({ width: 1440, height: 950 });
  await gotoTeam();
  await page.waitForSelector('text=代理商流量池', { timeout: 30000 });
  await page.locator('button:has-text("升级或续费")').click();
  await page.waitForTimeout(900);
  check('套餐卡按钮打开结算向导', (await dialogCount()) === 1);
  check('回填线路为 Premium', (await dialog().locator('button[data-active=true]:has-text("Premium")').count()) === 1);
  check('回填流量为 25000 GB', (await trafficInput().inputValue()) === '25000', await trafficInput().inputValue());
  check('回填同时播放数为 0', (await streamInput().inputValue()) === '0');

  // 续费: identical values stack days and forgo the credit.
  await monthsSlider().fill('1');
  await page.waitForTimeout(300);
  await previewButton().click();
  await page.waitForSelector('text=结算预览', { timeout: 30000 });
  await page.waitForTimeout(700);
  const renewText = await dialog().innerText();
  check(
    '回填代理商名称到预览步输入框',
    (await nameInput().inputValue()) === 'ZZ 向导代理商',
    await nameInput().inputValue(),
  );
  check('同参数结算识别为续费', renewText.includes('续费'), renewText.slice(0, 120));
  check('续费不产生抵扣行', !renewText.includes('旧套餐可抵扣'));
  check('续费应付全额 ¥300.00', renewText.includes('确认支付 ¥300.00'), renewText.match(/¥[\d,.]+/g)?.join(' '));
  await dialog().locator('button[aria-label="返回修改"]').click();
  await page.waitForTimeout(700);
  check('返回键回到配置步', (await dialog().innerText()).includes('开通 / 升级代理商方案'));

  // 升级: more traffic than the current plan.
  await trafficInput().fill('30000');
  await monthsSlider().fill('1');
  await page.waitForTimeout(300);
  await previewButton().click();
  await page.waitForSelector('text=结算预览', { timeout: 30000 });
  await page.waitForTimeout(700);
  const upgradeText = await dialog().innerText();
  const upgradeTotal = 30000 * RATE.premium;
  check('加流量识别为升级', upgradeText.includes('升级'));
  check(`升级总价为 ¥${money(upgradeTotal)}`, upgradeText.includes(`¥${money(upgradeTotal)}`), upgradeText.match(/¥[\d,.]+/g)?.join(' '));
  check('升级显示抵扣行', upgradeText.includes('旧套餐可抵扣'));
  check('升级无手续费提示', !upgradeText.includes('手续费'));
  check('升级子账号上限为 15 个', /子账号上限\s*15\s*个/.test(upgradeText));
  check('升级应付差额 ¥60.00', upgradeText.includes('确认支付 ¥60.00'), upgradeText.match(/¥[\d,.]+/g)?.join(' '));

  const ownerBefore = db.prepare('select balance, planId, trafficLimit from User where username = ?').get(OWNER);
  const membersBefore = db
    .prepare('select username, activeVideoDeliveryLimit from User where username like ? order by username')
    .all(`${MEMBER_PREFIX}%`);
  await dialog().locator('button[aria-label="返回修改"]').click();
  await page.waitForTimeout(700);
  await streamInput().fill('4');
  await trafficInput().fill('30000');
  await monthsSlider().fill('1');
  await page.waitForTimeout(300);
  await previewButton().click();
  await page.waitForSelector('text=结算预览', { timeout: 30000 });
  await page.waitForTimeout(700);
  check('预览步信息条显示同时播放 4 路', (await dialog().innerText()).includes('同时播放 4 路'));
  await nameInput().fill('ZZ 向导代理商');
  await confirmButton().click();
  await page.waitForSelector('[role=status]:has-text("订购成功")', { timeout: 30000 });
  await page.waitForTimeout(1800);
  check('升级下单成功', (await toast('订购成功！').count()) >= 1);

  const ownerAfter = db.prepare('select balance, planId, trafficLimit, activeVideoDeliveryLimit, teamName from User where username = ?').get(OWNER);
  check('主账号余额扣减差额 60.00', money(ownerAfter.balance) === money(ownerBefore.balance - 60), `${ownerBefore.balance} -> ${ownerAfter.balance}`);
  check('主账号流量上限更新为 30000', Number(ownerAfter.trafficLimit) === 30000);
  check('主账号同时播放数更新为 4', Number(ownerAfter.activeVideoDeliveryLimit) === 4);
  const newPlan = db.prepare('select * from Plan where id = ?').get(ownerAfter.planId);
  check('升级后指向新的代理商方案行', newPlan.id !== ownerBefore.planId && newPlan.cycle === 'team', `planId=${ownerAfter.planId}`);
  check('新套餐为 Premium 线路', Number(newPlan.cnOptimized) === 1);
  check('新套餐配额为 15', Number(newPlan.memberQuota) === 15, `quota=${newPlan.memberQuota}`);
  const membersAfter = db
    .prepare('select username, activeVideoDeliveryLimit from User where username like ? order by username')
    .all(`${MEMBER_PREFIX}%`);
  check(
    '同时播放数扇出到全部下级用户',
    membersAfter.length === membersBefore.length && membersAfter.every((m) => Number(m.activeVideoDeliveryLimit) === 4),
    JSON.stringify(membersAfter),
  );
  const upgradeOrder = db.prepare('select * from "Order" where userId = ? order by id desc limit 1').get(seeded.ownerId);
  check('升级订单记录 upgrade', JSON.parse(upgradeOrder.details).switchType === 'upgrade');
  check('升级订单记录手续费率为 0', Number(JSON.parse(upgradeOrder.details).feeRate) === 0);

  // 降级: the Premium minimum, which is worth less than the credit.
  await page.locator('button:has-text("升级或续费")').click();
  await page.waitForTimeout(900);
  await trafficInput().fill('5000');
  await monthsSlider().fill('1');
  await page.waitForTimeout(300);
  await previewButton().click();
  await page.waitForSelector('text=结算预览', { timeout: 30000 });
  await page.waitForTimeout(700);
  const downgradeText = await dialog().innerText();
  check('减少流量识别为降级', downgradeText.includes('降级'));
  check('降级显示手续费黄条', downgradeText.includes('降级含 10% 手续费，已从抵扣金额中扣除'), downgradeText.slice(0, 200));
  check('降级抵扣行标注已扣手续费', downgradeText.includes('旧套餐可抵扣（已扣手续费）'));
  // credit = 360 (one month of the $360 plan) * 0.9 = 324; new total = 60.
  const downgradeCredit = 360 * (1 - FEE_RATE);
  check(
    `降级抵扣额为 ¥${money(downgradeCredit)}`,
    downgradeText.includes(`- ¥${money(downgradeCredit)}`),
    downgradeText.match(/¥[\d,.]+/g)?.join(' '),
  );
  check(
    `降级净额为 ¥${money(60 - downgradeCredit)}`,
    downgradeText.includes(`¥${money(60 - downgradeCredit)}`),
  );
  check('降级结算卡为「预计退款」', downgradeText.includes('预计退款'));
  check(
    `降级确认按钮为「确认，将退款」`,
    downgradeText.includes(`确认，将退款 ¥${money(downgradeCredit - 60)}`),
    downgradeText.match(/确认[^\n]*/)?.[0],
  );
  check('降级子账号上限为 2 个', /子账号上限\s*2\s*个/.test(downgradeText));
  await page.screenshot({ path: SHOTS + '/04-preview-downgrade.png' });

  const balanceBeforeDowngrade = Number(
    db.prepare('select balance from User where username = ?').get(OWNER).balance,
  );
  await nameInput().fill('ZZ 向导代理商');
  await confirmButton().click();
  await page.waitForSelector('[role=status]:has-text("订购成功")', { timeout: 30000 });
  await page.waitForTimeout(1800);
  check('降级下单成功', (await toast('订购成功！').count()) >= 1);
  const ownerDowngraded = db.prepare('select balance, trafficLimit from User where username = ?').get(OWNER);
  check(
    '降级差额退回余额',
    money(ownerDowngraded.balance) === money(balanceBeforeDowngrade + (downgradeCredit - 60)),
    `${balanceBeforeDowngrade} -> ${ownerDowngraded.balance}`,
  );
  check('降级后流量上限为 5000', Number(ownerDowngraded.trafficLimit) === 5000);
  const downgradeOrder = db.prepare('select * from "Order" where userId = ? order by id desc limit 1').get(seeded.ownerId);
  check('降级订单金额为 0', money(downgradeOrder.amount) === money(0), `amount=${downgradeOrder.amount}`);
  check('降级订单记录 downgrade 与费率', JSON.parse(downgradeOrder.details).switchType === 'downgrade' && Number(JSON.parse(downgradeOrder.details).feeRate) === FEE_RATE);

  /* --- 10. server-side validation via the API (no browser) --- */
  const apiCall = (body) =>
    requestJsonResilient(page.request, BASE + '/api/team/settlement', { method: 'POST', data: body });
  const badTraffic = await apiCall({ order_type: 'global', team_traffic_gb: 100, months: 1 });
  check('服务端拒绝低于起订量', badTraffic.status === 400 && badTraffic.body.msg === '起订流量最低为 10,000 GB', `${badTraffic.status}`);
  const badType = await apiCall({ order_type: 'gold', team_traffic_gb: 10000, months: 1 });
  check('服务端拒绝未知线路', badType.status === 400 && badType.body.msg === '无效参数');
  const badStreams = await apiCall({ order_type: 'global', team_traffic_gb: 10000, months: 1, active_video_delivery_limit: 99 });
  check('服务端拒绝同时播放越界', badStreams.status === 400 && badStreams.body.msg === '同时播放数必须在 0 到 64 之间');
  const badMonths = await apiCall({ order_type: 'global', team_traffic_gb: 10000, months: 99 });
  check('服务端把时长夹到 12 个月', badMonths.status === 200 && badMonths.body.data.months === 12, JSON.stringify(badMonths.body.data?.months));
  const noName = await apiCall({ commit: true, order_type: 'global', team_traffic_gb: 10000, months: 1 });
  check('提交时缺代理商名称被拒', noName.status === 400 && noName.body.msg === '请输入代理商名称');
  const hugeTraffic = await apiCall({ order_type: 'global', team_traffic_gb: 99999999, months: 1 });
  check('服务端拒绝超上限流量', hugeTraffic.status === 400 && hugeTraffic.body.msg === '代理商流量池最高为 1,000,000 GB');
  const previewOnly = await apiCall({ order_type: 'premium', team_traffic_gb: 8000, months: 3 });
  const previewBody = previewOnly.body;
  check('预览返回上游全部字段', previewBody.ok === true && previewBody.preview === true &&
    ['switch_type', 'new_total_amount', 'refund_amount', 'fee_rate', 'net_amount', 'member_quota', 'payable_amount', 'refundable_amount']
      .every((k) => k in previewBody.data), JSON.stringify(Object.keys(previewBody.data)));
  check('预览不落库', db.prepare('select planId from User where username = ?').get(NOPLAN).planId === buyer.planId);
  check(
    '多月预览按 8000 GB Premium 计',
    money(previewBody.data.new_total_amount) === money(8000 * RATE.premium * 3),
    `total=${previewBody.data.new_total_amount}`,
  );

  /* --- 11. generated team plans never reach the catalogue --- */
  const publicPlans = await requestJsonResilient(page.request, BASE + '/api/public/plans');
  const publicBody = publicPlans.body;
  check(
    '目录接口不含生成的代理商方案',
    Array.isArray(publicBody) && publicBody.every((p) => p.cycle !== 'team'),
    JSON.stringify((Array.isArray(publicBody) ? publicBody : []).map((p) => p.cycle)),
  );
  // The console route is admin-only, so it gets its own throwaway context;
  // reusing `page.request` would hand it the owner's non-admin cookie.
  const adminContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const adminPage = await adminContext.newPage();
  const adminLogin = await adminPage.request.post(BASE + '/api/auth/login', {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  const adminCookie = (await adminLogin.headersArray())
    .filter((h) => h.name.toLowerCase() === 'set-cookie')
    .map((h) => h.value.split(';')[0].replace(/^token=/, ''))[0];
  await adminContext.addCookies([
    { name: 'token', value: adminCookie, domain: new URL(BASE).hostname, path: '/', httpOnly: true, sameSite: 'Lax' },
  ]);
  check('管理员上下文登录 200', adminLogin.status() === 200, `${adminLogin.status()}`);
  const adminPlans = await requestJsonResilient(adminPage.request, BASE + '/api/admin/plans');
  const adminBody = adminPlans.body;
  await adminContext.close();
  check(
    '后台产品管理仍能看到代理商方案',
    Array.isArray(adminBody) && adminBody.some((p) => p.cycle === 'team'),
    JSON.stringify((Array.isArray(adminBody) ? adminBody : []).filter((p) => p.cycle === 'team').map((p) => p.name)),
  );

  /* --- 12. both themes render the wizard legibly --- */
  /**
   * The previous version reached "light" with classList.toggle('dark'), but the
   * app's dark tokens live on :root and the light theme is applied by adding a
   * `.light` class (224 `.light .user-shell` overrides in globals.css, zero
   * `.dark` ones). Toggling `.dark` off therefore left the *dark* palette in
   * place, so the light leg of this loop never measured light mode at all - the
   * paid checkout wizard's light theme went unchecked. next-themes owns the root
   * class, so switch through localStorage + reload, exactly as team-ui-check
   * does, and re-open the wizard afterwards (a reload closes every dialog).
   */
  const MIN_TEXT_CONTRAST = Number(process.env.MIN_TEXT_CONTRAST || 3);
  /**
   * One narrow, evidence-backed exemption. Upstream renders the slider hint as
   * `text-label text-foreground/35` verbatim (assets/team-*.js, minified chunk
   * line 561: "mt-2 flex items-center justify-between text-label
   * text-foreground/35"), and on its dark-only surface that measures 2.98:1.
   * Reproducing upstream 1:1 means keeping it, so dark mode gets a floor just
   * under the measured value. Light mode gets no exemption: there is no
   * upstream light theme, the raw token composites to 2.20:1 on cream, and
   * globals.css now remaps it to 0.52 alpha (3.43:1). The floor is still a
   * real floor - if the hint ever fades further, or if the exemption silently
   * stops matching (upstreamFaintHits), this fails.
   */
  const UPSTREAM_FAINT_CLASS = 'text-foreground/35';
  const UPSTREAM_FAINT_FLOOR = 2.9;
  let upstreamFaintHits = 0;
  const floorFor = (r, theme) =>
    theme === 'dark' && (r.cls || '').split(/\s+/).includes(UPSTREAM_FAINT_CLASS)
      ? UPSTREAM_FAINT_FLOOR
      : MIN_TEXT_CONTRAST;
  const ratioOf = (r) => contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba);
  const faint = (runs, theme) => {
    const scored = runs.map((r) => ({ ...r, ratio: ratioOf(r), floor: floorFor(r, theme) }));
    if (theme === 'dark') {
      upstreamFaintHits += scored.filter((r) => r.floor === UPSTREAM_FAINT_FLOOR).length;
    }
    return scored.filter((r) => r.ratio < r.floor).sort((a, b) => a.ratio - b.ratio);
  };
  const describeRuns = (list) => list.slice(0, 8)
    .map((r) => `${r.text} ${r.color} on ${r.bg} = ${r.ratio.toFixed(2)}:1 (<${r.floor})`)
    .join(' | ');

  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => { try { localStorage.setItem('theme', t); } catch { /* opaque */ } }, theme);
    await gotoTeam();
    await page.waitForSelector('text=代理商流量池', { timeout: 30000 });
    const applied = await page.evaluate(() => document.documentElement.className);
    check(`${theme} 主题类已应用`, applied.includes(theme), applied);
    await page.locator('button:has-text("升级或续费")').click();
    await page.waitForTimeout(900);

    // Config-step legibility, measured as real contrast on normalised channels.
    const runs = await dialog().evaluate(collectRuns);
    const faintCfg = faint(runs, theme);
    check(`${theme} 主题下向导文字可读`, runs.length > 12 && faintCfg.length === 0,
      `n=${runs.length} | ${describeRuns(faintCfg)}`);

    await previewButton().click();
    await page.waitForSelector('text=结算预览', { timeout: 30000 });
    await page.waitForTimeout(700);
    const previewRuns = await dialog().evaluate(collectRuns);
    const faintPreview = faint(previewRuns, theme);
    check(`${theme} 主题下预览步文字可读`, previewRuns.length > 4 && faintPreview.length === 0,
      `n=${previewRuns.length} | ${describeRuns(faintPreview)}`);
    await page.screenshot({ path: SHOTS + `/05-preview-${theme}.png` });
    await dialog().locator('button[aria-label="返回修改"]').click();
    await page.waitForTimeout(600);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
  }
  // An exemption that matches nothing is a disabled assertion. The slider hint
  // must have been seen under the upstream floor in dark mode.
  check('暗色下上游弱化标签确实被扫描到（豁免非空转）', upstreamFaintHits > 0,
    `hits=${upstreamFaintHits} class=${UPSTREAM_FAINT_CLASS}`);

  await page.evaluate(() => { try { localStorage.setItem('theme', 'dark'); } catch { /* opaque */ } });
  await gotoTeam();
  await page.waitForSelector('text=代理商流量池', { timeout: 30000 });

  /* --- 13. responsive: the dialog fits and the primary action stays visible --- */
  for (const [width, height] of [[390, 844], [834, 1112], [1440, 950]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(500);
    await page.locator('button:has-text("升级或续费")').click();
    await page.waitForTimeout(900);
    const box = await dialog().boundingBox();
    check(
      `${width}px 弹窗完整落在视口内`,
      box && box.x >= -1 && box.x + box.width <= width + 1 && box.y >= -1 && box.y + box.height <= height + 1,
      JSON.stringify(box),
    );
    const buttonBox = await previewButton().boundingBox();
    check(
      `${width}px 主按钮可见`,
      buttonBox && buttonBox.y >= 0 && buttonBox.y + buttonBox.height <= height + 1,
      JSON.stringify(buttonBox),
    );
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${width}px 无横向溢出`, overflow <= 1, `overflow=${overflow}`);
    await previewButton().click();
    await page.waitForSelector('text=结算预览', { timeout: 30000 });
    await page.waitForTimeout(700);
    const confirmBox = await confirmButton().boundingBox();
    check(
      `${width}px 预览步确认按钮可见`,
      confirmBox && confirmBox.y >= 0 && confirmBox.y + confirmBox.height <= height + 1,
      JSON.stringify(confirmBox),
    );
    await page.screenshot({ path: SHOTS + `/06-${width}-preview.png` });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
  }

  /* --- 14. no upstream traffic escaped --- */
  check('整个流程未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits.slice(0, 4)));
  const noise = consoleErrors.filter((e) => !/favicon|Download the React DevTools|404/.test(e));
  check('无控制台报错', noise.length === 0, noise.slice(0, 4).join(' | '));

  await browser.close();
  activeBrowser = null;
  // 日志切片在浏览器关闭之后再读，避免漏掉仍在飞行中的服务端上游请求。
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
