/**
 * Agent dashboard API regression through real Chromium contexts.
 *
 * The endpoint is not rendered by the current admin shell, so this intentionally
 * drives the same cookie-authenticated fetch a browser client uses. It protects
 * two contracts that are easy to miss in a page-only review: only a current
 * database-role agent may read the endpoint, and consumption belongs to referred
 * customers (paid orders only), not the agent's own wallet.
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const PREFIX = `zz-agent-stats-${Date.now()}-`;
const PASSWORD = 'AgentStats2026!';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db');
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
function check(label, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) {
  for (let attempt = 1; ; attempt += 1) {
    try { return db.prepare(sql).run(...args); } catch (error) {
      if (error?.code !== 'ERR_SQLITE_ERROR' || error?.errcode !== 5 || attempt > 8) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150 * attempt);
    }
  }
}

function cleanup() {
  run('delete from AgentPermissionGrant where agentId in (select id from User where username like ?)', `${PREFIX}%`);
  run('delete from PaymentLog where orderId in (select id from "Order" where userId in (select id from User where username like ?))', `${PREFIX}%`);
  run('delete from "Order" where userId in (select id from User where username like ?)', `${PREFIX}%`);
  run('delete from Session where userId in (select id from User where username like ?)', `${PREFIX}%`);
  run('delete from User where username like ?', `${PREFIX}%`);
}

function seed() {
  cleanup();
  const hash = bcrypt.hashSync(PASSWORD, 8);
  const now = Date.now();
  const insert = db.prepare(`
    insert into User (username,email,password,plainPassword,role,balance,commissionBalance,
      agentDiscount,agentPlanPrices,createdAt,updatedAt)
    values (?,?,?,?,?,?,?,?,?,?,?)
  `);
  insert.run(`${PREFIX}agent`, `${PREFIX}agent@t.local`, hash, PASSWORD, 'agent', 12.5, 4.25, 0.84, '{"starter":0.8}', now, now);
  const agentId = Number(db.prepare('select id from User where username = ?').get(`${PREFIX}agent`).id);
  run(`insert into AgentPermissionGrant
    (id, agentId, parentAgentId, permissions, maxDepth, status, createdAt, updatedAt)
    values (?, ?, null, ?, 0, 'active', ?, ?)`,
    crypto.randomUUID(), agentId, JSON.stringify(['dashboard.read']), now, now);
  insert.run(`${PREFIX}buyer`, `${PREFIX}buyer@t.local`, hash, PASSWORD, 'user', 0, 0, null, null, now, now);
  const buyerId = Number(db.prepare('select id from User where username = ?').get(`${PREFIX}buyer`).id);
  insert.run(`${PREFIX}outsider`, `${PREFIX}outsider@t.local`, hash, PASSWORD, 'user', 0, 0, null, null, now, now);
  const outsiderId = Number(db.prepare('select id from User where username = ?').get(`${PREFIX}outsider`).id);
  run('update User set inviterId = ? where id = ?', agentId, buyerId);

  const insertOrder = db.prepare(`insert into "Order" (userId,amount,type,status,createdAt,paidAt,details) values (?,?,?, ?,?,?,?)`);
  insertOrder.run(buyerId, 100, 'recharge', 'success', now, now, '{}');
  insertOrder.run(buyerId, 999, 'recharge', 'pending', now, null, '{}');
  insertOrder.run(agentId, 50, 'recharge', 'completed', now, now, '{}');
  insertOrder.run(outsiderId, 200, 'recharge', 'paid', now, now, '{}');
  return { agentId, buyerId };
}

async function main() {
  const seeded = seed();
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: EXE,
      headless: true,
      args: ['--disable-gpu', '--no-proxy-server', '--no-sandbox'],
    });

    async function contextFor(username, expectedLogin = 200) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${BASE}/api/ping`, { waitUntil: 'domcontentloaded' });
      const login = await page.evaluate(async ({ base, username: name, password }) => {
        const response = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ username: name, password, rememberMe: true }),
        });
        return { status: response.status, body: await response.text() };
      }, { base: BASE, username, password: PASSWORD });
      check(`${username} 登录状态 ${expectedLogin}`, login.status === expectedLogin, login.body);
      return { context, page };
    }

    async function stats(page) {
      return page.evaluate(async (base) => {
        const response = await fetch(`${base}/api/agent/stats`, { credentials: 'include' });
        const text = await response.text();
        let data; try { data = JSON.parse(text); } catch { data = text; }
        return { status: response.status, data };
      }, BASE);
    }

    const anonymous = await browser.newContext();
    const anonymousPage = await anonymous.newPage();
    await anonymousPage.goto(`${BASE}/api/ping`, { waitUntil: 'domcontentloaded' });
    const anonymousStats = await stats(anonymousPage);
    check('未登录读取代理统计返回 401', anonymousStats.status === 401, JSON.stringify(anonymousStats.data));
    await anonymous.close();

    const agentCtx = await contextFor(`${PREFIX}agent`);
    const first = await stats(agentCtx.page);
    check('当前代理读取统计返回 200', first.status === 200, JSON.stringify(first.data));
    check('代理折扣字段精确返回', first.data?.agentDiscount === 0.84, JSON.stringify(first.data));
    check('代理套餐价格 JSON 返回对象', first.data?.agentPlanPrices?.starter === 0.8, JSON.stringify(first.data));
    check('邀请人数只统计当前代理下级', first.data?.totalUsers === 1, JSON.stringify(first.data));
    check('今日新增人数只统计当前代理下级', first.data?.todayUsers === 1, JSON.stringify(first.data));
    check('消费统计只计受邀客户已支付订单', first.data?.totalConsumption === 100, JSON.stringify(first.data));
    check('消费统计排除代理本人、未支付和外部订单', first.data?.totalConsumption !== 1349, JSON.stringify(first.data));
    check('余额与代理配置一并返回', first.data?.balance === 12.5, JSON.stringify(first.data));

    run('update User set agentPlanPrices = ? where id = ?', '{malformed', seeded.agentId);
    const malformedPrices = await stats(agentCtx.page);
    check('损坏的历史套餐价格不会让代理统计 500', malformedPrices.status === 200, JSON.stringify(malformedPrices.data));
    check('损坏的套餐价格安全回落为空对象', JSON.stringify(malformedPrices.data?.agentPlanPrices) === '{}', JSON.stringify(malformedPrices.data));

    run("update User set role = 'user' where id = ?", seeded.agentId);
    const revoked = await stats(agentCtx.page);
    check('旧 Cookie 在数据库降权后立即返回 403', revoked.status === 403, JSON.stringify(revoked.data));
    await agentCtx.context.close();

    const regularCtx = await contextFor(`${PREFIX}buyer`);
    const regularStats = await stats(regularCtx.page);
    check('普通会员读取代理统计返回 403', regularStats.status === 403, JSON.stringify(regularStats.data));
    await regularCtx.context.close();

    const count = Number(db.prepare('select count(*) as n from User where username like ?').get(`${PREFIX}%`).n);
    check('测试账号在浏览器流程中仍保持可精确清理', count === 3, String(count));
  } finally {
    await browser?.close().catch(() => {});
    cleanup();
    db.close();
  }

  check('测试账号最终清理完成', Number(new DatabaseSync(process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db').prepare('select count(*) as n from User where username like ?').get(`${PREFIX}%`).n) === 0);
  console.log(`\n${checks - failures}/${checks} passed`);
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  try { cleanup(); } catch { /* best effort */ }
  process.exitCode = 1;
});
