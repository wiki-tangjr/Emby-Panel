/**
 * Browser coverage for the admin invitation/rebate center.
 *
 * The page has three independently loaded views: overview, commission ledger,
 * and withdrawal review.  This check seeds only local throwaway rows, drives
 * the real browser controls and withdrawal handler, then verifies the final
 * database state.  The upstream circuit breaker is installed before login so
 * a future admin-shell change cannot silently call the partner API.
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const INVITER = 'zz-referrals-ui-inviter';
const INVITEE_A = 'zz-referrals-ui-invitee-a';
const INVITEE_B = 'zz-referrals-ui-invitee-b';
const PREFIX = 'zz-referrals-ui-';
const INVITER_EMAIL = `${INVITER}@t.local`;
const INVITEE_A_EMAIL = `${INVITEE_A}@t.local`;
const INVITEE_B_EMAIL = `${INVITEE_B}@t.local`;
const PASS = 'ReferralsUi2026!';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );

let checks = 0;
let failures = 0;
let browser = null;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function q(sql, ...args) {
  return db.prepare(sql).all(...args);
}

function one(sql, ...args) {
  return db.prepare(sql).get(...args);
}

function run(sql, ...args) {
  return db.prepare(sql).run(...args);
}

function lastId() {
  return Number(one('SELECT last_insert_rowid() AS id').id);
}

function adminPath() {
  const value = one("SELECT value FROM SystemSetting WHERE key = 'admin_path'")?.value;
  return String(value || 'admin').replace(/^\/+|\/+$/g, '') || 'admin';
}

function deleteUserRows(username) {
  const user = one('SELECT id FROM User WHERE username = ?', username);
  if (!user) return;
  const id = Number(user.id);
  run('DELETE FROM PaymentLog WHERE orderId IN (SELECT id FROM "Order" WHERE userId = ?)', id);
  run('DELETE FROM CommissionLog WHERE inviterId = ? OR inviteeId = ?', id, id);
  run('DELETE FROM WithdrawRequest WHERE userId = ?', id);
  run('DELETE FROM InviteCode WHERE ownerId = ?', id);
  run('DELETE FROM "Order" WHERE userId = ?', id);
  for (const table of ['Session', 'SecurityFlow', 'NotifyLog', 'MediaFavorite', 'VerificationCode']) {
    try {
      if (table === 'VerificationCode') run('DELETE FROM VerificationCode WHERE email = ?', `${username}@t.local`);
      else run(`DELETE FROM ${table} WHERE userId = ?`, id);
    } catch {
      // Optional tables differ between older local migration snapshots.
    }
  }
  run('DELETE FROM User WHERE id = ?', id);
}

function cleanup() {
  deleteUserRows(INVITER);
  deleteUserRows(INVITEE_A);
  deleteUserRows(INVITEE_B);
  for (const row of q('SELECT id FROM User WHERE username LIKE ?', `${PREFIX}%`)) {
    deleteUserRows(row.username);
  }
}

function seed() {
  cleanup();
  const now = Date.now();
  const created = new Date(now).toISOString();
  const older = new Date(now - 3600000).toISOString();
  const hash = bcrypt.hashSync(PASS, 8);

  run(
    `INSERT INTO User (username, email, password, plainPassword, role, balance, commissionBalance,
       createdAt, updatedAt) VALUES (?, ?, ?, ?, 'user', 0, 42.5, ?, ?)`,
    INVITER,
    INVITER_EMAIL,
    hash,
    PASS,
    created,
    created,
  );
  const inviterId = lastId();
  run(
    `INSERT INTO User (username, email, password, plainPassword, role, balance, commissionBalance,
       inviterId, expireDate, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'user', 0, 0, ?, ?, ?, ?)`,
    INVITEE_A,
    INVITEE_A_EMAIL,
    hash,
    PASS,
    inviterId,
    new Date(now + 86400000 * 30).toISOString(),
    created,
    created,
  );
  const inviteeAId = lastId();
  run(
    `INSERT INTO User (username, email, password, plainPassword, role, balance, commissionBalance,
       inviterId, expireDate, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'user', 0, 0, ?, ?, ?, ?)`,
    INVITEE_B,
    INVITEE_B_EMAIL,
    hash,
    PASS,
    inviterId,
    new Date(now + 86400000 * 10).toISOString(),
    older,
    older,
  );
  const inviteeBId = lastId();
  run(
    'INSERT INTO InviteCode (code, ownerId, uses, createdAt) VALUES (?, ?, ?, ?)',
    'ZREFUI26',
    inviterId,
    2,
    older,
  );

  run(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, paidAt, details)
       VALUES (?, 88, 'recharge', 'success', ?, ?, '{}')`,
    inviteeAId,
    older,
    older,
  );
  const orderA = lastId();
  run(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, paidAt, details)
       VALUES (?, 20, 'recharge', 'success', ?, ?, '{}')`,
    inviteeBId,
    older,
    older,
  );
  const orderB = lastId();
  run(
    `INSERT INTO CommissionLog
       (orderId, inviterId, inviteeId, amount, rate, orderAmount, target, status, createdAt)
       VALUES (?, ?, ?, 8.8, 10, 88, 'commission', 'settled', ?)`,
    orderA,
    inviterId,
    inviteeAId,
    older,
  );
  run(
    `INSERT INTO CommissionLog
       (orderId, inviterId, inviteeId, amount, rate, orderAmount, target, status, createdAt)
       VALUES (?, ?, ?, 2, 10, 20, 'commission', 'reversed', ?)`,
    orderB,
    inviterId,
    inviteeBId,
    older,
  );

  run(
    `INSERT INTO WithdrawRequest (userId, amount, method, account, status, note, createdAt)
       VALUES (?, 12.5, 'USDT', 'TReferralsReject0001', 'pending', '脚本待驳回提现', ?)`,
    inviterId,
    older,
  );
  const rejectId = lastId();
  run(
    `INSERT INTO WithdrawRequest (userId, amount, method, account, status, note, createdAt)
       VALUES (?, 5, '支付宝', 'referrals-approve@example.test', 'pending', '脚本待核销提现', ?)`,
    inviterId,
    created,
  );
  const approveId = lastId();
  return { inviterId, inviteeAId, inviteeBId, orderA, orderB, rejectId, approveId };
}

async function login(context) {
  const response = await context.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  const cookies = (await response.headersArray()).filter(
    (header) => header.name.toLowerCase() === 'set-cookie',
  );
  const tokenCookie = cookies.find((header) => /^token=/.test(header.value));
  if (tokenCookie) {
    await context.addCookies([{
      name: 'token',
      value: tokenCookie.value.split(';')[0].replace(/^token=/, ''),
      domain: new URL(BASE).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    }]);
  }
  return response.status();
}

async function waitForText(page, text, timeout = 30000) {
  const locator = page.getByText(text, { exact: true }).first();
  await locator.waitFor({ state: 'visible', timeout });
  return locator;
}

async function setTheme(page, theme) {
  await page.evaluate((next) => {
    localStorage.setItem('theme', next);
    document.documentElement.classList.toggle('dark', next === 'dark');
    document.documentElement.classList.toggle('light', next === 'light');
    document.documentElement.style.colorScheme = next;
  }, theme);
  await page.waitForTimeout(160);
}

async function selectOption(page, label) {
  const trigger = page.locator('.ui-select-trigger').first();
  await trigger.click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

async function waitForWithdrawStatus(id, status, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const row = one('SELECT status FROM WithdrawRequest WHERE id = ?', id);
    if (row?.status === status) return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

async function main() {
  const release = acquireUpstreamBlock('referrals-ui-check');
  process.on('exit', release);
  assertUpstreamBlocked();
  const logStart = logMark();
  const seeded = seed();
  const upstreamHits = [];
  const consoleErrors = [];
  const path = `/${adminPath()}/referrals`;

  try {
    browser = await chromium.launch({
      executablePath: EXE,
      headless: true,
      args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const page = await context.newPage();
    page.on('request', (request) => {
      if (/uhdnow\.com|\/owner\/member/.test(request.url())) upstreamHits.push(request.url());
    });
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => consoleErrors.push(String(error)));

    check('管理员登录成功', (await login(context)) === 200);
    await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.locator('main h1').filter({ hasText: /^邀请返利$/ }).last().waitFor({ timeout: 60000 });
    check('邀请返利页面保持可配置后台路径', new URL(page.url()).pathname === path, page.url());
    check('概览说明可见', await page.getByText('邀请关系、自动结算的佣金流水与用户提现核销。', { exact: true }).isVisible());

    // Overview row and detail dialog.
    const overviewRow = page.locator('tbody tr').filter({ hasText: INVITER }).first();
    await overviewRow.waitFor({ state: 'visible', timeout: 30000 });
    check('邀请概览显示邀请人', await overviewRow.getByText(INVITER, { exact: true }).isVisible());
    check('邀请概览显示邀请码与邀请人数', (await overviewRow.innerText()).includes('ZREFUI26') && (await overviewRow.innerText()).includes('2 人'));
    check('邀请概览显示返利余额', (await overviewRow.innerText()).includes('42.50'));
    await overviewRow.getByRole('button', { name: '查看明细', exact: true }).click();
    const details = page.getByRole('dialog').first();
    await details.waitFor({ state: 'visible', timeout: 10000 });
    check('邀请明细弹窗打开', await details.getByText(`${INVITER} 的邀请明细`, { exact: true }).isVisible());
    check('邀请明细包含两个被邀请用户', (await details.innerText()).includes(INVITEE_A) && (await details.innerText()).includes(INVITEE_B));
    check('邀请明细保留订单金额', (await details.innerText()).includes('¥88.00') && (await details.innerText()).includes('¥20.00'));
    await details.getByRole('button', { name: '关闭邀请明细弹窗', exact: true }).click();
    await details.waitFor({ state: 'detached', timeout: 10000 });

    // Commission ledger: both status rows, search, and status filter.
    await page.getByRole('tab', { name: '佣金流水', exact: true }).click();
    await waitForText(page, '订单支付成功后自动结算的返利记录，撤销订单会同步回滚对应佣金。');
    const commissionRows = page.locator('tbody tr');
    await commissionRows.filter({ hasText: INVITEE_A }).first().waitFor({ state: 'visible', timeout: 30000 });
    check('佣金流水显示已结算记录', (await commissionRows.filter({ hasText: INVITEE_A }).first().innerText()).includes('已结算'));
    check('佣金流水显示已撤销记录', (await commissionRows.filter({ hasText: INVITEE_B }).first().innerText()).includes('已撤销'));
    check('佣金统计显示两条流水', (await page.locator('body').innerText()).includes('流水条数') && (await page.locator('body').innerText()).includes('2'));

    const commissionSearch = page.locator('input[placeholder="搜索邀请人或被邀请人"]');
    await commissionSearch.fill(INVITEE_B);
    await commissionSearch.press('Enter');
    await commissionRows.filter({ hasText: INVITEE_B }).first().waitFor({ state: 'visible', timeout: 30000 });
    check('佣金流水搜索筛选生效', await commissionRows.filter({ hasText: INVITEE_B }).count() === 1);
    await selectOption(page, '已撤销');
    await page.locator('tbody tr').filter({ hasText: INVITEE_B }).first().waitFor({ state: 'visible', timeout: 30000 });
    check('佣金流水状态筛选生效', (await page.locator('tbody tr').filter({ hasText: INVITEE_B }).first().innerText()).includes('已撤销'));
    check('佣金状态筛选隐藏已结算行', await page.locator('tbody tr').filter({ hasText: INVITEE_A }).count() === 0);

    // Withdrawal queue: reject one row (refund path) and approve another row.
    await page.getByRole('tab', { name: '提现核销', exact: true }).click();
    await waitForText(page, '用户提交提现时佣金已冻结扣除，核销只需标记打款完成，驳回会自动退回佣金余额。');
    const rejectRow = page.locator('tbody tr').filter({ hasText: 'TReferralsReject0001' }).first();
    const approveRow = page.locator('tbody tr').filter({ hasText: 'referrals-approve@example.test' }).first();
    await rejectRow.waitFor({ state: 'visible', timeout: 30000 });
    await approveRow.waitFor({ state: 'visible', timeout: 30000 });
    check('提现队列显示待审核申请', (await rejectRow.innerText()).includes('待审核') && (await approveRow.innerText()).includes('待审核'));
    check('提现队列显示申请金额与方式', (await rejectRow.innerText()).includes('12.50') && (await rejectRow.innerText()).includes('USDT'));

    await rejectRow.getByRole('button', { name: '驳回', exact: true }).click();
    const rejectDialog = page.getByRole('dialog').last();
    await rejectDialog.waitFor({ state: 'visible', timeout: 10000 });
    check('驳回提现确认弹窗打开', await rejectDialog.getByText(`驳回提现 #${seeded.rejectId}`, { exact: true }).isVisible());
    await rejectDialog.locator('#withdraw-note').fill('浏览器验收驳回原因');
    const rejectResponse = page.waitForResponse(
      (response) => response.url().includes(`/api/admin/withdrawals/${seeded.rejectId}`) && response.request().method() === 'PUT',
      { timeout: 30000 },
    ).catch(() => null);
    await rejectDialog.getByRole('button', { name: '确认驳回并退款', exact: true }).click();
    const rejected = await rejectResponse;
    check('驳回提现请求成功', rejected?.status() === 200, `status=${rejected?.status() ?? 'none'}`);
    check('驳回提现状态落库', await waitForWithdrawStatus(seeded.rejectId, 'rejected'));
    await page.getByText('已驳回提现', { exact: false }).first().waitFor({ state: 'visible', timeout: 30000 });
    check('驳回成功提示可见', await page.getByText('已驳回提现', { exact: false }).first().isVisible());

    await approveRow.getByRole('button', { name: '核销', exact: true }).click();
    const approveDialog = page.getByRole('dialog').last();
    await approveDialog.waitFor({ state: 'visible', timeout: 10000 });
    check('核销提现确认弹窗打开', await approveDialog.getByText(`核销提现 #${seeded.approveId}`, { exact: true }).isVisible());
    await approveDialog.locator('#withdraw-note').fill('浏览器验收打款流水');
    const approveResponse = page.waitForResponse(
      (response) => response.url().includes(`/api/admin/withdrawals/${seeded.approveId}`) && response.request().method() === 'PUT',
      { timeout: 30000 },
    ).catch(() => null);
    await approveDialog.getByRole('button', { name: '确认已打款', exact: true }).click();
    const approved = await approveResponse;
    check('核销提现请求成功', approved?.status() === 200, `status=${approved?.status() ?? 'none'}`);
    check('核销提现状态落库', await waitForWithdrawStatus(seeded.approveId, 'approved'));
    await page.getByText('已核销提现', { exact: false }).first().waitFor({ state: 'visible', timeout: 30000 });
    check('核销成功提示可见', await page.getByText('已核销提现', { exact: false }).first().isVisible());

    const wallet = one('SELECT commissionBalance FROM User WHERE id = ?', seeded.inviterId);
    check('驳回提现退回佣金余额且核销不重复退款', Number(wallet?.commissionBalance) === 55, JSON.stringify(wallet));

    // The custom Select supports a rejected/approved status view after writes.
    await selectOption(page, '已驳回');
    await page.locator('tbody tr').filter({ hasText: 'TReferralsReject0001' }).first().waitFor({ state: 'visible', timeout: 30000 });
    check('提现状态筛选可查看已驳回', await page.locator('tbody tr').filter({ hasText: 'TReferralsReject0001' }).count() === 1);
    await selectOption(page, '已核销');
    await page.locator('tbody tr').filter({ hasText: 'referrals-approve@example.test' }).first().waitFor({ state: 'visible', timeout: 30000 });
    check('提现状态筛选可查看已核销', await page.locator('tbody tr').filter({ hasText: 'referrals-approve@example.test' }).count() === 1);

    // Three target widths and both themes are checked on the actual final tab.
    for (const [width, height] of [[390, 844], [834, 1112], [1440, 950]]) {
      await page.setViewportSize({ width, height });
      for (const theme of ['light', 'dark']) {
        await setTheme(page, theme);
        const metrics = await page.evaluate(() => ({
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          headingVisible: Boolean(document.querySelector('h1')),
          theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        }));
        check(`${width}px ${theme} 视口无横向溢出`, metrics.scrollWidth <= metrics.innerWidth + 1, JSON.stringify(metrics));
        check(`${width}px ${theme} 页面标题可见`, metrics.headingVisible && metrics.theme === theme, JSON.stringify(metrics));
      }
    }

    check('浏览器未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits));
    const unexpectedConsole = consoleErrors.filter((message) => !/favicon|ResizeObserver/i.test(message));
    check('浏览器无非预期控制台错误', unexpectedConsole.length === 0, unexpectedConsole.slice(0, 3).join(' | '));
    checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
  } finally {
    await browser?.close().catch(() => {});
  }
}

main()
  .catch((error) => {
    failures += 1;
    console.error('referrals-ui-check crashed:', error);
  })
  .finally(() => {
    try {
      cleanup();
    } catch (error) {
      console.error('cleanup err:', error);
      failures += 1;
    }
    db.close();
    console.log(`${checks}/${checks} checks, ${failures === 0 ? 'ALL GREEN' : `${failures} FAILURES`}`);
    process.exit(failures ? 1 : 0);
  });
