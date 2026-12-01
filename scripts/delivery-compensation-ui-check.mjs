/** Browser proof for the admin-side local compensation transaction. */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium, resolveChromiumExecutable, workspaceRoot } from './lib/browser-runtime.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';

const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const ROOT = workspaceRoot(import.meta.url);
const EXE = resolveChromiumExecutable();
const RUN = crypto.randomBytes(5).toString('hex');
const USERNAME = `zz-comp-ui-${RUN}`;
const ADMIN = `zz-comp-ui-admin-${RUN}`;
const PASSWORD = `CompUi-${RUN}-Pass!`;
const ADMIN_PASSWORD = `AdminUi-${RUN}-Pass!`;
const MEMBER_ID = `comp-ui-member-${RUN}`;
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');

let userId = 0;
let adminId = 0;
let orderId = 0;
let taskId = '';
let browser;
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) { return db.prepare(sql).run(...args); }
function one(sql, ...args) { return db.prepare(sql).get(...args); }

function seed() {
  const now = Date.now();
  const beforeExpiry = new Date(now + 10 * 86400000).toISOString();
  const afterExpiry = new Date(now + 40 * 86400000).toISOString();
  userId = Number(run(
    `INSERT INTO User (username, email, password, role, uhdMemberId, balance, trafficUsed, trafficLimit, expireDate, createdAt, updatedAt)
     VALUES (?, ?, ?, 'user', ?, 18, 512, 100, ?, ?, ?)`,
    USERNAME, `${USERNAME}@local.test`, bcrypt.hashSync(PASSWORD, 8), MEMBER_ID, afterExpiry, now, now,
  ).lastInsertRowid);
  adminId = Number(run(
    `INSERT INTO User (username, email, password, role, createdAt, updatedAt) VALUES (?, ?, ?, 'admin', ?, ?)`,
    ADMIN, `${ADMIN}@local.test`, bcrypt.hashSync(ADMIN_PASSWORD, 8), now, now,
  ).lastInsertRowid);
  orderId = Number(run(
    `INSERT INTO "Order" (userId, amount, type, status, createdAt, details) VALUES (?, 2, 'plan_purchase', 'success', ?, ?)`,
    userId, now, JSON.stringify({ planName: 'UI compensation fixture', action: 'new' }),
  ).lastInsertRowid);
  const localSnapshot = {
    version: 1,
    orderType: 'plan_purchase',
    userBefore: {
      id: userId, balance: 20, planId: null, uhdMemberId: MEMBER_ID, trafficUsed: 512,
      trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: null,
    },
    userAfter: {
      id: userId, balance: 18, planId: null, uhdMemberId: MEMBER_ID, trafficUsed: 512,
      trafficLimit: 100, expireDate: afterExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: null,
    },
  };
  taskId = crypto.randomUUID();
  run(
    `INSERT INTO UpstreamDeliveryTask
      (id, orderId, userId, kind, payload, idempotencyKey, status, compensationStatus, attempts, nextAttemptAt, createdAt, updatedAt, lastError)
     VALUES (?, ?, ?, 'subscription.purchase', ?, ?, 'failed', 'eligible', 1, ?, ?, ?, ?)`,
    taskId,
    orderId,
    userId,
    JSON.stringify({ action: 'new', planId: 1, planName: 'UI compensation fixture', trafficLimit: 100, days: 30, expireDate: afterExpiry, upstreamMemberId: MEMBER_ID, localSnapshot }),
    `ui-comp:${RUN}`,
    now,
    now,
    now,
    'stub business rejection',
  );
}

function cleanup() {
  const ids = [userId, adminId].filter(Boolean);
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    for (const table of ['PaymentLog', 'UpstreamDeliveryTask', 'Order', 'Session', 'AuthThrottle']) {
      const cols = db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name);
      if (cols.includes('userId')) run(`DELETE FROM "${table}" WHERE userId IN (${marks})`, ...ids);
      else if (table === 'AuthThrottle') {
        run('DELETE FROM AuthThrottle WHERE id IN (?, ?)', `login:${USERNAME}`, `login:${ADMIN}`);
      }
    }
    run(`DELETE FROM User WHERE id IN (${marks})`, ...ids);
  }
}

async function main() {
  const release = acquireUpstreamBlock('delivery-compensation-ui-check');
  const logStart = logMark('/tmp/panel-dev.log');
  try {
    assertUpstreamBlocked();
    seed();
    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const page = await context.newPage();
    const adminLogin = await page.request.post(`${BASE}/api/auth/login`, {
      data: { username: ADMIN, password: ADMIN_PASSWORD, rememberMe: true },
    });
    check('后台补偿测试管理员登录成功', adminLogin.status() === 200, `status=${adminLogin.status()}`);
    const configResponse = await page.request.get(`${BASE}/api/admin/site-config`);
    const config = await configResponse.json().catch(() => ({}));
    const adminPath = String(config.admin_path || 'studio-console').replace(/^\/+|\/+$/g, '') || 'studio-console';
    check('后台配置接口在登录会话中可访问', configResponse.status() === 200, `status=${configResponse.status()}`);
    const upstreamHits = [];
    const consoleErrors = [];
    page.on('request', (request) => {
      if (/uhdnow\.com|\/owner\/member/i.test(request.url())) upstreamHits.push(request.url());
    });
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('pageerror', (error) => consoleErrors.push(String(error)));

    await page.goto(`${BASE}/${adminPath}/orders`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    const displayOrderId = `#${String(orderId).padStart(6, '0')}`;
    await page.getByText(displayOrderId, { exact: false }).first().waitFor({ timeout: 60000 }).catch(async (error) => {
      console.error('compensation UI route debug', { url: page.url(), body: (await page.locator('body').innerText()).slice(0, 800) });
      throw error;
    });
    check('后台订单列表显示待补偿订单', (await page.getByText(displayOrderId, { exact: false }).count()) > 0);

    await page.getByRole('button', { name: new RegExp(`查看订单 ${orderId} 详情`) }).click();
    await page.getByText('上游权益交付', { exact: true }).waitFor({ timeout: 30000 });
    check('订单详情显示业务失败状态', (await page.locator('body').innerText()).includes('业务失败'));
    check('订单详情显示可补偿状态', (await page.locator('body').innerText()).includes('可补偿'));
    const compensateButton = page.getByRole('button', { name: '执行本地补偿' });
    check('订单详情显示本地补偿操作', await compensateButton.count() === 1);
    const responsePromise = page.waitForResponse((response) => (
      response.url().includes('/api/admin/upstream-deliveries')
      && response.request().method() === 'POST'
      && response.status() === 200
    ));
    await compensateButton.click();
    const response = await responsePromise;
    check('浏览器补偿请求返回成功', response.status() === 200);
    await page.getByText('已补偿', { exact: true }).waitFor({ timeout: 30000 });
    check('详情刷新为已补偿', (await page.locator('body').innerText()).includes('已补偿'));

    const restored = one('SELECT balance, planId, expireDate FROM User WHERE id = ?', userId);
    const task = one('SELECT status, compensationStatus FROM UpstreamDeliveryTask WHERE id = ?', taskId);
    const order = one('SELECT status FROM "Order" WHERE id = ?', orderId);
    check('浏览器操作恢复本地账户', restored?.balance === 20 && restored?.planId === null);
    check('浏览器操作写入补偿与订单审计状态', task?.compensationStatus === 'applied' && order?.status === 'failed', JSON.stringify({ task, order }));

    await page.setViewportSize({ width: 390, height: 844 });
    const detailDialog = page.getByRole('dialog', { name: '订单详情' });
    const dialogBox = await detailDialog.boundingBox();
    const viewportMetrics = await page.evaluate(() => ({
      width: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      dialogs: document.querySelectorAll('[role="dialog"]').length,
    }));
    check('移动端订单详情仍在视口内', await detailDialog.count() === 1
      && Boolean(dialogBox)
      && dialogBox.x >= 0
      && dialogBox.x + dialogBox.width <= 390,
    JSON.stringify({ dialogBox, viewportMetrics }));
    check('浏览器未直连上游', upstreamHits.length === 0, JSON.stringify(upstreamHits));
    check('浏览器无非预期控制台错误', consoleErrors.filter((message) => !/favicon/i.test(message)).length === 0, consoleErrors.slice(0, 3).join(' | '));
    checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
  } finally {
    await browser?.close().catch(() => undefined);
    cleanup();
    release();
  }
  console.log(`\n${checks - failures}/${checks} passed`);
  process.exitCode = failures ? 1 : 0;
}

main().catch((error) => {
  failures += 1;
  console.error('delivery-compensation-ui-check crashed:', error);
  cleanup();
  console.log(`\n${checks - failures}/${checks} passed`);
  process.exitCode = 1;
});
