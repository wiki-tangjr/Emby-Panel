#!/usr/bin/env node
/**
 * Browser/API regression for the agent self-restock flow.
 *
 * The fixture is local-only. The browser owns authentication and all HTTP
 * requests; the SQLite reads are only used to assert atomic wallet/order/ledger
 * state and to clean the throwaway fixture. The upstream circuit breaker is
 * held for the entire run, so this test cannot contact the real provider.
 */
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked } from './lib/upstream-guard.mjs';

const ROOT = process.cwd();
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = process.env.CHROMIUM_PATH
  || '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const PREFIX = `zz-agent-purchase-${Date.now()}-`;
const PASSWORD = 'AgentPurchase2026!';
const SETTING_KEY = 'agent_restock_price_cny_per_gb';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db`);
db.exec('PRAGMA busy_timeout = 15000');

const names = {
  root: `${PREFIX}root`,
  noPermission: `${PREFIX}no-permission`,
  ordinary: `${PREFIX}ordinary`,
};
const ids = {};
let checks = 0;
let failures = 0;
let databaseClosed = false;
let originalSetting;

function check(label, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return db.prepare(sql).run(...args);
    } catch (error) {
      if (error?.errcode !== 5 || attempt > 10) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 75 * attempt);
    }
  }
}

function query(sql, ...args) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return db.prepare(sql).get(...args);
    } catch (error) {
      if (error?.errcode !== 5 || attempt > 10) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 75 * attempt);
    }
  }
}

function closeDb() {
  if (databaseClosed) return;
  db.close();
  databaseClosed = true;
}

function cleanup() {
  const rows = db.prepare('select id from User where username like ?').all(`${PREFIX}%`);
  const userIds = rows.map((row) => Number(row.id));
  if (userIds.length) {
    const marks = userIds.map(() => '?').join(',');
    run(`delete from AgentWalletEntry where agentId in (${marks})`, ...userIds);
    run(`delete from AgentPermissionGrant where agentId in (${marks}) or parentAgentId in (${marks})`, ...userIds, ...userIds);
    run(`delete from UpstreamDeliveryTask where orderId in (select id from "Order" where userId in (${marks}))`, ...userIds);
    run(`delete from PaymentLog where orderId in (select id from "Order" where userId in (${marks}))`, ...userIds);
    run(`delete from "Order" where userId in (${marks})`, ...userIds);
    run(`delete from Session where userId in (${marks})`, ...userIds);
    run(`delete from User where id in (${marks})`, ...userIds);
  }

  if (originalSetting === undefined) return;
  if (originalSetting) {
    run('update SystemSetting set value = ?, description = ?, isPublic = ? where key = ?',
      originalSetting.value, originalSetting.description, originalSetting.isPublic, SETTING_KEY);
  } else {
    run('delete from SystemSetting where key = ?', SETTING_KEY);
  }
}

function insertUser(key, role, extra = {}) {
  const now = Date.now();
  const result = db.prepare(`
    insert into User
      (username,email,password,plainPassword,role,adminRole,balance,commissionBalance,
       agentTrafficPool,agentTrafficUsed,trafficLimit,trafficUsed,inviterId,createdAt,updatedAt)
    values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    names[key], `${names[key]}@local.test`, bcrypt.hashSync(PASSWORD, 8), PASSWORD,
    role, extra.adminRole || null, extra.balance || 0, extra.commissionBalance || 0,
    extra.agentTrafficPool || 0, extra.agentTrafficUsed || 0, extra.trafficLimit ?? null,
    extra.trafficUsed || 0, extra.inviterId || null, now, now,
  );
  ids[key] = Number(result.lastInsertRowid);
  return ids[key];
}

function seed() {
  originalSetting = query('select value, description, isPublic from SystemSetting where key = ?', SETTING_KEY) ?? null;
  cleanup();
  run(`insert into SystemSetting (key,value,description,isPublic) values (?,?,?,0)
    on conflict(key) do update set value=excluded.value, description=excluded.description, isPublic=excluded.isPublic`,
    SETTING_KEY, '0.10', 'agent self-restock unit price, CNY per GB');

  insertUser('root', 'agent', { balance: 25, agentTrafficPool: 4, agentTrafficUsed: 7 });
  insertUser('noPermission', 'agent', { balance: 25, agentTrafficPool: 4 });
  insertUser('ordinary', 'user', { balance: 25 });

  const now = Date.now();
  run(`insert into AgentPermissionGrant
    (id,agentId,parentAgentId,permissions,maxDepth,status,createdAt,updatedAt)
    values (?,?,?,?,?,'active',?,?)`,
    crypto.randomUUID(), ids.root, null,
    JSON.stringify(['dashboard.read', 'finance.read', 'finance.recharge', 'traffic.read', 'orders.read']),
    0, now, now);
}

async function login(context, username) {
  const page = await context.newPage();
  await page.goto(`${BASE}/api/ping`, { waitUntil: 'domcontentloaded' });
  const result = await page.evaluate(async ({ base, name, password }) => {
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username: name, password, rememberMe: true }),
    });
    return { status: response.status, body: await response.text() };
  }, { base: BASE, name: username, password: PASSWORD });
  check(`${username} 登录成功`, result.status === 200, result.body.slice(0, 160));
  return page;
}

async function api(page, path, options = {}) {
  return page.evaluate(async ({ base, path: target, options: input }) => {
    const response = await fetch(`${base}${target}`, {
      method: input.method || 'GET',
      credentials: 'include',
      headers: input.body === undefined ? undefined : { 'content-type': 'application/json' },
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    });
    const text = await response.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* CSV/plain response */ }
    return { status: response.status, data, text };
  }, { base: BASE, path, options });
}

async function concurrentPurchases(page, count, trafficGB) {
  return page.evaluate(async ({ base, count: total, traffic }) => {
    const results = await Promise.all(Array.from({ length: total }, async () => {
      const response = await fetch(`${base}/api/agent/purchase`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trafficGB: traffic }),
      });
      return { status: response.status, text: await response.text() };
    }));
    return results;
  }, { base: BASE, count, traffic: trafficGB });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

async function main() {
  const releaseUpstreamBlock = acquireUpstreamBlock('agent-purchase-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  seed();

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--no-proxy-server', '--no-sandbox'],
  });
  const anonymousContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const rootContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const deniedContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const ordinaryContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  let anonymousPage;
  let rootPage;
  let deniedPage;
  let ordinaryPage;

  try {
    anonymousPage = await anonymousContext.newPage();
    // Establish a same-origin document before the anonymous fetches.
    // Calling fetch from about:blank makes Chromium reject the request as CORS.
    await anonymousPage.goto(`${BASE}/api/ping`, { waitUntil: 'domcontentloaded' });
    const anonymousGet = await api(anonymousPage, '/api/agent/purchase');
    const anonymousPost = await api(anonymousPage, '/api/agent/purchase', { method: 'POST', body: { trafficGB: 1 } });
    check('未登录读取进货配置返回 401', anonymousGet.status === 401, `status=${anonymousGet.status}`);
    check('未登录提交进货返回 401', anonymousPost.status === 401, `status=${anonymousPost.status}`);

    rootPage = await login(rootContext, names.root);
    deniedPage = await login(deniedContext, names.noPermission);
    ordinaryPage = await login(ordinaryContext, names.ordinary);

    const deniedGet = await api(deniedPage, '/api/agent/purchase');
    const deniedPost = await api(deniedPage, '/api/agent/purchase', { method: 'POST', body: { trafficGB: 1 } });
    const ordinaryGet = await api(ordinaryPage, '/api/agent/purchase');
    check('无 finance.recharge 权限的代理读取进货配置返回 403', deniedGet.status === 403, `status=${deniedGet.status}`);
    check('无 finance.recharge 权限的代理提交进货返回 403', deniedPost.status === 403, `status=${deniedPost.status}`);
    check('普通用户不能读取代理进货配置', ordinaryGet.status === 401 || ordinaryGet.status === 403, `status=${ordinaryGet.status}`);

    const configured = await api(rootPage, '/api/agent/purchase');
    check('GET 返回人民币进货配置', configured.status === 200
      && configured.data?.currency === 'CNY'
      && configured.data?.currencyLabel === '人民币'
      && Number(configured.data?.unitPriceCny) === 0.1
      && Number(configured.data?.balance) === 25
      && Number(configured.data?.trafficPool) === 4
      && Number(configured.data?.trafficUsed) === 7,
    `status=${configured.status} body=${configured.text}`);

    const invalidResponses = await Promise.all([
      api(rootPage, '/api/agent/purchase', { method: 'POST', body: { trafficGB: 0 } }),
      api(rootPage, '/api/agent/purchase', { method: 'POST', body: { trafficGB: 1.5 } }),
      api(rootPage, '/api/agent/purchase', { method: 'POST', body: { trafficGB: 1_000_001 } }),
    ]);
    check('非法进货数量全部被拒绝', invalidResponses.every((item) => item.status === 400),
      invalidResponses.map((item) => item.status).join(','));

    const insufficient = await api(rootPage, '/api/agent/purchase', { method: 'POST', body: { trafficGB: 1_000 } });
    const insufficientRow = query('select balance, agentTrafficPool, agentTrafficUsed from User where id = ?', ids.root);
    check('余额不足返回 409 且不改变库存', insufficient.status === 409
      && Number(insufficientRow.balance) === 25
      && Number(insufficientRow.agentTrafficPool) === 4
      && Number(insufficientRow.agentTrafficUsed) === 7,
    `status=${insufficient.status} body=${insufficient.text}`);

    const baselineOrderCount = Number(query('select count(*) as count from "Order" where userId = ?', ids.root).count);
    const baselineLedgerCount = Number(query('select count(*) as count from AgentWalletEntry where agentId = ?', ids.root).count);
    const purchase = await api(rootPage, '/api/agent/purchase', { method: 'POST', body: { trafficGB: 10 } });
    const purchaseData = parseJson(purchase.text);
    const purchasedOrderId = Number(purchaseData?.order?.id);
    const afterPurchase = query('select balance, agentTrafficPool, agentTrafficUsed from User where id = ?', ids.root);
    const order = query('select id, amount, type, status, details from "Order" where id = ?', purchasedOrderId);
    const ledger = query('select kind, amount, trafficDelta, balanceBefore, balanceAfter, trafficBefore, trafficAfter, reference from AgentWalletEntry where reference = ?', `order:${purchasedOrderId}`);
    const task = query('select id from UpstreamDeliveryTask where orderId = ?', purchasedOrderId);
    let details = null;
    try { details = JSON.parse(order?.details || '{}'); } catch { /* asserted below */ }
    check('正常进货返回 201 并原子扣款入库', purchase.status === 201
      && Number(purchaseData?.balance) === 24
      && Number(purchaseData?.trafficPool) === 14
      && Number(afterPurchase?.balance) === 24
      && Number(afterPurchase?.agentTrafficPool) === 14
      && Number(afterPurchase?.agentTrafficUsed) === 7
      && Number(order?.amount) === 1
      && order?.type === 'agent_restock'
      && order?.status === 'success'
      && details?.currency === 'CNY'
      && Number(details?.trafficGB) === 10
      && details?.upstreamDelivery === false
      && Number(ledger?.amount) === -1
      && Number(ledger?.trafficDelta) === 10
      && Number(ledger?.balanceBefore) === 25
      && Number(ledger?.balanceAfter) === 24
      && Number(ledger?.trafficBefore) === 4
      && Number(ledger?.trafficAfter) === 14
      && !task
      && Number(query('select count(*) as count from "Order" where userId = ?', ids.root).count) === baselineOrderCount + 1
      && Number(query('select count(*) as count from AgentWalletEntry where agentId = ?', ids.root).count) === baselineLedgerCount + 1,
    `status=${purchase.status} order=${purchase.text}`);

    const orders = await api(rootPage, '/api/agent/orders?pageSize=50');
    const wallet = await api(rootPage, '/api/agent/wallet');
    const orderVisible = orders.status === 200 && orders.data?.orders?.some((item) => Number(item.id) === purchasedOrderId && item.type === 'agent_restock');
    const ledgerVisible = wallet.status === 200 && wallet.data?.entries?.some((item) => item.kind === 'agent_restock' && item.reference === `order:${purchasedOrderId}`);
    check('代理订单接口显示本人自主进货订单', orderVisible, `status=${orders.status} orderId=${purchasedOrderId}`);
    check('代理流水接口显示进货审计流水', ledgerVisible, `status=${wallet.status}`);

    run('update User set balance = ?, agentTrafficPool = ?, agentTrafficUsed = ? where id = ?', 2, 0, 7, ids.root);
    const concurrent = await concurrentPurchases(rootPage, 5, 10);
    const concurrentStatuses = concurrent.map((item) => item.status).sort((a, b) => a - b);
    const concurrentState = query('select balance, agentTrafficPool, agentTrafficUsed from User where id = ?', ids.root);
    const concurrentOrderCount = Number(query('select count(*) as count from "Order" where userId = ? and type = ?', ids.root, 'agent_restock').count);
    const concurrentLedgerCount = Number(query('select count(*) as count from AgentWalletEntry where agentId = ? and kind = ?', ids.root, 'agent_restock').count);
    check('并发进货只允许余额覆盖的请求成功', concurrent.filter((item) => item.status === 201).length === 2
      && concurrent.filter((item) => item.status === 409).length === 3
      && concurrent.every((item) => item.status === 201 || item.status === 409)
      && Number(concurrentState?.balance) === 0
      && Number(concurrentState?.agentTrafficPool) === 20
      && Number(concurrentState?.agentTrafficUsed) === 7
      && concurrentOrderCount === 3
      && concurrentLedgerCount === 3,
    `statuses=${concurrentStatuses.join(',')} responses=${concurrent.map((item) => `${item.status}:${item.text}`).join(' | ')} state=${JSON.stringify(concurrentState)}`);

    // Restore an affordable balance for the real browser interaction, then
    // exercise the same flow through the rendered agent console.
    run('update User set balance = ?, agentTrafficPool = ?, agentTrafficUsed = ? where id = ?', 20, 20, 7, ids.root);
    const pageErrors = [];
    rootPage.on('pageerror', (error) => pageErrors.push(`pageerror:${error.message}`));
    rootPage.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(`console:${message.text()}`);
    });
    await rootPage.goto(`${BASE}/user/agent`, { waitUntil: 'domcontentloaded' });
    await rootPage.getByRole('main').getByText('代理商中心', { exact: true }).waitFor({ timeout: 30000 });
    await rootPage.getByRole('button', { name: '财务与订单', exact: true }).click();
    await rootPage.getByTestId('agent-purchase-traffic').waitFor({ state: 'visible', timeout: 30000 });
    check('桌面代理后台显示人民币自主进货面板', await rootPage.getByTestId('agent-purchase-submit').count() === 1);

    await rootPage.getByTestId('agent-purchase-traffic').fill('2');
    const uiResponsePromise = rootPage.waitForResponse((response) => response.url().endsWith('/api/agent/purchase') && response.request().method() === 'POST');
    await rootPage.getByTestId('agent-purchase-submit').click();
    const uiResponse = await uiResponsePromise;
    await rootPage.getByText(/已进货 2 GB/).waitFor({ timeout: 30000 });
    const uiState = query('select balance, agentTrafficPool, agentTrafficUsed from User where id = ?', ids.root);
    check('桌面浏览器提交进货并反馈成功', uiResponse.status() === 201
      && Number(uiState?.balance) === 19.8
      && Number(uiState?.agentTrafficPool) === 22
      && Number(uiState?.agentTrafficUsed) === 7
      && pageErrors.length === 0,
    `response=${uiResponse.status()} errors=${pageErrors.join('|')}`);

    const themeToggle = rootPage.locator('[data-theme-toggle="true"]').first();
    const themeBefore = await rootPage.evaluate(() => document.documentElement.classList.contains('dark'));
    await themeToggle.click();
    await rootPage.waitForFunction((before) => document.documentElement.classList.contains('dark') !== before, themeBefore);
    const themeAfter = await rootPage.evaluate(() => document.documentElement.classList.contains('dark'));
    check('主题切换后代理后台仍可用', themeAfter !== themeBefore && await rootPage.getByTestId('agent-purchase-submit').count() === 1);

    const responsiveCases = [
      ['平板', 834, 1112],
      ['移动', 390, 844],
    ];
    for (const [label, width, height] of responsiveCases) {
      await rootPage.setViewportSize({ width, height });
      await rootPage.reload({ waitUntil: 'domcontentloaded' });
      await rootPage.getByRole('main').getByText('代理商中心', { exact: true }).waitFor({ timeout: 30000 });
      await rootPage.getByRole('button', { name: '财务与订单', exact: true }).click();
      await rootPage.getByTestId('agent-purchase-traffic').waitFor({ state: 'visible', timeout: 30000 });
      const overflow = await rootPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`${label}代理后台无横向溢出且进货面板存在`, overflow <= 1
        && await rootPage.getByTestId('agent-purchase-traffic').count() === 1,
      `overflow=${overflow}`);
    }

    check('进货请求未产生上游投递任务', Number(query('select count(*) as count from UpstreamDeliveryTask where orderId in (select id from "Order" where userId = ? and type = ?)', ids.root, 'agent_restock').count) === 0);
  } finally {
    await browser.close();
    try { cleanup(); } finally { closeDb(); }
  }

  console.log(`\n${checks - failures}/${checks} passed`);
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  try { if (!databaseClosed) cleanup(); } catch { /* best effort */ }
  closeDb();
  process.exitCode = 1;
});
