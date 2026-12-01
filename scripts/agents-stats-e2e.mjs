/**
 * Agent management E2E: global stats, leaderboard, CSV exports and page rendering.
 * Seeds an agent (zz-agt-agent), two referred users and paid orders, then:
 *   - GET /api/admin/agents verifies stats and leaderboard reflect ALL agents
 *     regardless of page size / search filter.
 *   - GET /api/admin/agents/export?type=conversion|consumption verifies CSV rows.
 * Cleans up all seeded rows. Requires dev server on 127.0.0.1:5001 and admin
 * token in /tmp/jar2.txt (or PANEL_TOKEN / PANEL_ADMIN_USER+PASS).
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';

const BASE = 'http://127.0.0.1:5001';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db');
let failures = 0;
function check(name, pass, detail = '') {
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function lastId() { return Number(db.prepare('select last_insert_rowid() as id').get().id); }

async function fetchRaw(path, { token } = {}) {
  const res = await fetch(BASE + path, { headers: token ? { cookie: `token=${token}` } : {} });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
async function fetchJson(path, opts) {
  const r = await fetchRaw(path, opts);
  try { return { status: r.status, data: JSON.parse(r.text) }; } catch { return { status: r.status, data: r.text }; }
}

async function putJson(path, body, { token } = {}) {
  const res = await fetch(BASE + path, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      ...(token ? { cookie: `token=${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  try { return { status: res.status, data: JSON.parse(text) }; } catch { return { status: res.status, data: text }; }
}

async function loginAdmin() {
  if (process.env.PANEL_TOKEN) return process.env.PANEL_TOKEN;
  const user = process.env.PANEL_ADMIN_USER, pass = process.env.PANEL_ADMIN_PASS;
  if (!user || !pass) throw new Error('set PANEL_TOKEN or PANEL_ADMIN_USER+PASS');
  const res = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: pass }) });
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) return pair.split('=').slice(1).join('=');
  }
  throw new Error('admin login failed: ' + res.status);
}

function seed() {
  const hash = bcrypt.hashSync('TestPass123', 8);
  const now = "datetime('now')";
  run(`insert into User (username,email,password,role,balance,commissionBalance,agentDiscount,createdAt,updatedAt) values (?,?,?,?,0,25,0.9,${now},${now})`, 'zz-agt-agent', 'zz-agt-agent@t.local', hash, 'agent');
  const agentId = lastId();
  run(`insert into User (username,email,password,role,balance,commissionBalance,inviterId,createdAt,updatedAt) values (?,?,?, 'user',0,0,?,${now},${now})`, 'zz-agt-buyer', 'zz-agt-buyer@t.local', hash, agentId);
  const buyerId = lastId();
  run(`insert into User (username,email,password,role,balance,commissionBalance,inviterId,createdAt,updatedAt) values (?,?,?, 'user',0,0,?,${now},${now})`, 'zz-agt-lurker', 'zz-agt-lurker@t.local', hash, agentId);
  const lurkerId = lastId();

  // Two zero-volume agents at the bottom also cover deterministic ordering for
  // tied scores and prove that agents without paid referrals are not dropped.
  run(`insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt) values (?,?,?,?,0,0,${now},${now})`, 'zz-agt-zero-a', 'zz-agt-zero-a@t.local', hash, 'agent');
  run(`insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt) values (?,?,?,?,0,0,${now},${now})`, 'zz-agt-zero-b', 'zz-agt-zero-b@t.local', hash, 'agent');

  run(`insert into "Order" (userId,amount,type,status,createdAt,paidAt,details) values (?,?, 'recharge', 'success', ${now}, ${now}, '{}')`, buyerId, 100);
  const order1 = lastId();
  run(`insert into "Order" (userId,amount,type,status,createdAt,paidAt,details) values (?,?, 'recharge', 'success', ${now}, ${now}, '{}')`, buyerId, 50);
  const order2 = lastId();
  run(`insert into "Order" (userId,amount,type,status,createdAt,details) values (?,?, 'recharge', 'pending', ${now}, '{}')`, buyerId, 999); // unpaid, must not count
  const order3 = lastId();

  run(`insert into CommissionLog (orderId,inviterId,inviteeId,amount,rate,orderAmount,target,status,createdAt) values (?,?,?,?,10,100,'commission','settled',${now})`, order1, agentId, buyerId, 10);
  run(`insert into CommissionLog (orderId,inviterId,inviteeId,amount,rate,orderAmount,target,status,createdAt) values (?,?,?,?,10,50,'commission','settled',${now})`, order2, agentId, buyerId, 5);
  run(`insert into CommissionLog (orderId,inviterId,inviteeId,amount,rate,orderAmount,target,status,createdAt) values (?,?,?,?,10,30,'commission','reversed',${now})`, order3, agentId, buyerId, 3); // reversed must not count in settledCommission
  return { agentId, buyerId, lurkerId, orders: [order1, order2, order3] };
}

function cleanup() {
  const like = 'zz-agt%';
  run('delete from CommissionLog where inviterId in (select id from User where username like ?) or inviteeId in (select id from User where username like ?)', like, like);
  run('delete from PaymentLog where orderId in (select id from "Order" where userId in (select id from User where username like ?))', like);
  run('delete from WithdrawRequest where userId in (select id from User where username like ?)', like);
  run('delete from "Order" where userId in (select id from User where username like ?)', like);
  run('delete from User where username like ?', like);
}

async function main() {
  // 第 6 段会导航到 /admin/agents，后台 layout 的 SystemStatus 会轮询
  // /api/admin/uhd-status，而那是**服务端**直调上游，浏览器侧 page.route 看不见。
  // 闸门必须先于 loginAdmin 与页面导航装上，否则"零触达"断言会是假绿。
  const releaseUpstreamBlock = acquireUpstreamBlock('agents-stats-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const adminToken = await loginAdmin();
  const seeded = seed();

  // 1. Global stats with pageSize=1 (page-based stats would only see 1 agent)
  const r1 = await fetchJson('/api/admin/agents?page=1&pageSize=1', { token: adminToken });
  check('agents list 200', r1.status === 200, `status=${r1.status}`);
  const s = r1.data?.stats;
  check('stats present', !!s, JSON.stringify(s));
  check('totalAgents counts all agents (seeded included)', s?.totalAgents >= 1, `totalAgents=${s?.totalAgents}`);
  check('commissionBalance includes seeded 25', s?.commissionBalance >= 25, `commissionBalance=${s?.commissionBalance}`);
  check('referredUsers = 2 seeded', s?.referredUsers === 2, `referredUsers=${s?.referredUsers}`);
  check('referredConsumption = 150 (paid only, pending excluded)', s?.referredConsumption === 150, `referredConsumption=${s?.referredConsumption}`);
  check('settledCommission = 15 (reversed excluded)', s?.settledCommission === 15, `settledCommission=${s?.settledCommission}`);

  const seedNames = ['zz-agt-agent', 'zz-agt-zero-a', 'zz-agt-zero-b'];
  const firstBoard = (r1.data?.leaderboard || []).filter((row) => seedNames.includes(row.username));
  check('leaderboard is present and global under pageSize=1', firstBoard.length === 3, JSON.stringify(firstBoard));
  check('leaderboard sorts paid consumption descending', firstBoard[0]?.username === 'zz-agt-agent' && firstBoard[0]?.referredConsumption === 150, JSON.stringify(firstBoard));
  check('leaderboard keeps zero-volume agents', firstBoard[1]?.username === 'zz-agt-zero-a' && firstBoard[2]?.username === 'zz-agt-zero-b', JSON.stringify(firstBoard));
  check('leaderboard row exposes referrer metrics',
    firstBoard[0]?.referralsCount === 2
      && firstBoard[0]?.settledCommission === 15
      && firstBoard[0]?.commissionBalance === 25
      && firstBoard[0]?.rank >= 1,
    JSON.stringify(firstBoard[0]));

  // 2. Stats unaffected by search filter (global scope)
  const r2 = await fetchJson('/api/admin/agents?page=1&pageSize=10&query=zz-agt-agent', { token: adminToken });
  check('filtered list returns seeded agent', r2.data?.list?.length === 1 && r2.data.list[0].username === 'zz-agt-agent', JSON.stringify(r2.data?.list?.map(a => a.username)));
  check('stats same under search filter', r2.data?.stats?.referredConsumption === 150 && r2.data?.stats?.settledCommission === 15, JSON.stringify(r2.data?.stats));
  const secondBoard = (r2.data?.leaderboard || []).filter((row) => seedNames.includes(row.username));
  check('leaderboard unaffected by search filter', JSON.stringify(secondBoard) === JSON.stringify(firstBoard), JSON.stringify(secondBoard));
  const rNoMatch = await fetchJson('/api/admin/agents?page=1&pageSize=10&query=zz-agt-no-such-user', { token: adminToken });
  check('empty page still reports global stats', rNoMatch.data?.list?.length === 0 && rNoMatch.data?.stats?.referredUsers === 2, JSON.stringify(rNoMatch.data?.stats));
  const emptySearchBoard = (rNoMatch.data?.leaderboard || []).filter((row) => seedNames.includes(row.username));
  check('leaderboard unaffected by empty search result', JSON.stringify(emptySearchBoard) === JSON.stringify(firstBoard), JSON.stringify(emptySearchBoard));

  // Pagination is clamped before it reaches Prisma. Invalid values must not
  // produce NaN/negative skip or take values, and an oversized page must not
  // turn this list endpoint into an unbounded table read.
  const badPage = await fetchJson('/api/admin/agents?page=0&pageSize=10000', { token: adminToken });
  check('invalid page and oversized pageSize are clamped',
    badPage.status === 200 && badPage.data?.page === 1 && badPage.data?.pageSize === 100,
    `status=${badPage.status} page=${badPage.data?.page} pageSize=${badPage.data?.pageSize}`);
  const nanPage = await fetchJson('/api/admin/agents?page=not-a-number&pageSize=not-a-number', { token: adminToken });
  check('non-numeric pagination falls back to defaults',
    nanPage.status === 200 && nanPage.data?.page === 1 && nanPage.data?.pageSize === 10,
    `status=${nanPage.status} page=${nanPage.data?.page} pageSize=${nanPage.data?.pageSize}`);
  const negativeSize = await fetchJson('/api/admin/agents?page=-3&pageSize=-10', { token: adminToken });
  check('negative pagination is clamped to safe minimums',
    negativeSize.status === 200 && negativeSize.data?.page === 1 && negativeSize.data?.pageSize === 1,
    `status=${negativeSize.status} page=${negativeSize.data?.page} pageSize=${negativeSize.data?.pageSize}`);

  const badDiscount = await putJson('/api/admin/agents', { id: seeded.agentId, discount: 'NaN' }, { token: adminToken });
  check('invalid agent discount is rejected', badDiscount.status === 400, `status=${badDiscount.status}`);
  const outOfRangeDiscount = await putJson('/api/admin/agents', { id: seeded.agentId, discount: 1.5 }, { token: adminToken });
  check('out-of-range agent discount is rejected', outOfRangeDiscount.status === 400, `status=${outOfRangeDiscount.status}`);
  const badRole = await putJson('/api/admin/agents', { id: seeded.agentId, role: 'admin' }, { token: adminToken });
  check('privilege-escalating agent role is rejected', badRole.status === 400, `status=${badRole.status}`);
  const patchDiscount = await putJson('/api/admin/agents', { id: seeded.agentId, discount: 0.8 }, { token: adminToken });
  check('valid agent discount updates', patchDiscount.status === 200 && patchDiscount.data?.success === true, `status=${patchDiscount.status}`);

  const noAuthAgents = await fetchRaw('/api/admin/agents?page=1&pageSize=10');
  check('agents endpoint unauthenticated 401', noAuthAgents.status === 401, `status=${noAuthAgents.status}`);
  const noAuthPut = await putJson('/api/admin/agents', { id: seeded.agentId, discount: 0.8 });
  check('agent update unauthenticated 401', noAuthPut.status === 401, `status=${noAuthPut.status}`);

  // 3. Exports: auth
  const noAuth = await fetchRaw('/api/admin/agents/export?type=conversion');
  check('export unauthenticated 401', noAuth.status === 401, `status=${noAuth.status}`);

  // 4. conversion CSV
  const conv = await fetchRaw('/api/admin/agents/export?type=conversion', { token: adminToken });
  check('conversion export 200', conv.status === 200, `status=${conv.status}`);
  check('conversion is CSV attachment', (conv.headers.get('content-disposition') || '').includes('agents-conversion-'), conv.headers.get('content-disposition'));
  const convLines = conv.text.trim().split('\n');
  const buyerRow = convLines.find(l => l.includes('zz-agt-buyer'));
  const lurkerRow = convLines.find(l => l.includes('zz-agt-lurker'));
  check('conversion has buyer row marked converted', buyerRow && buyerRow.includes(',yes,') && buyerRow.includes('150.00') && buyerRow.includes('15.00'), buyerRow);
  check('conversion has lurker row marked not converted', lurkerRow && lurkerRow.includes(',no,') && lurkerRow.includes('0.00'), lurkerRow);

  // 5. consumption CSV
  const cons = await fetchRaw('/api/admin/agents/export?type=consumption', { token: adminToken });
  check('consumption export 200', cons.status === 200, `status=${cons.status}`);
  const consLines = cons.text.trim().split('\n');
  const order1Row = consLines.find(l => l.startsWith(String(seeded.orders[0]) + ','));
  const order2Row = consLines.find(l => l.startsWith(String(seeded.orders[1]) + ','));
  check('consumption includes order1 with commission 10', order1Row && order1Row.includes('zz-agt-agent') && order1Row.includes('100.00') && order1Row.includes(',10.00,') && order1Row.includes(',no,'), order1Row);
  check('consumption includes order2 with commission 5', order2Row && order2Row.includes('50.00') && order2Row.includes(',5.00,'), order2Row);
  check('consumption excludes pending order', !consLines.some(l => l.startsWith(String(seeded.orders[2]) + ',')), 'pending order leaked');

  // 6. bad type
  const bad = await fetchRaw('/api/admin/agents/export?type=zzz', { token: adminToken });
  check('unknown export type 400', bad.status === 400, `status=${bad.status}`);

  // Browser rendering: one headless session verifies the visible ranking card,
  // including zero-volume rows, then closes immediately.
  let browser;
  try {
    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: 'token', value: adminToken, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage();
    await page.goto(BASE + '/admin/agents', { waitUntil: 'domcontentloaded', timeout: 30000 });
    const boardHeading = page.getByRole('heading', { name: '代理业绩排行榜' });
    await boardHeading.waitFor({ timeout: 30000 });
    const board = boardHeading.locator('xpath=ancestor::div[contains(@class, "rounded-2xl")][1]');
    await board.getByText('zz-agt-agent', { exact: true }).waitFor({ timeout: 10000 });
    check('leaderboard card renders seeded first place', await board.getByText('zz-agt-agent', { exact: true }).isVisible());
    check('leaderboard card renders zero-volume agents', await board.getByText('zz-agt-zero-b', { exact: true }).isVisible());
    check('leaderboard card labels global scope', await board.getByText('展示前 10 名', { exact: true }).isVisible());

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => localStorage.setItem('theme', 'light'));
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.getByRole('heading', { name: '代理业绩排行榜' }).waitFor({ timeout: 30000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('leaderboard page has no mobile page-level overflow', overflow <= 1, `overflow=${overflow}`);
    check('leaderboard card stays reachable on mobile', await page.getByRole('heading', { name: '代理业绩排行榜' }).isVisible());
  } catch (error) {
    check('leaderboard browser check', false, String(error?.message || error));
  } finally {
    await browser?.close().catch(() => {});
  }

  checkUpstreamIsolation({ logStart, check, requireTrace: false });
}

cleanup(); // safety: remove any leftovers from a crashed run
main()
  .catch((e) => { console.error('E2E crashed:', e); failures += 1; })
  .finally(() => { try { cleanup(); } catch (e) { console.error('cleanup err', e); } db.close(); console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURES`); process.exit(failures ? 1 : 0); });
