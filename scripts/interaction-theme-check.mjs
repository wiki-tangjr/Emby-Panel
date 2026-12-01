/**
 * Focused light/dark audit for admin dialogs.
 *
 * The page-level theme sweep proves the resting state of a route. It does not
 * open dialogs, drawers or confirmation layers, so a hard-coded dark surface
 * inside a modal can stay invisible to it. This script seeds the smallest real
 * records that make each high-risk dialog reachable, then opens the same dialog
 * once in each theme and checks:
 *
 *   1. the painted panel flips from dark to light (screenshot luminance);
 *   2. every visible text run in the dialog stays above the broken-text floor;
 *   3. the dialog contains enough text to make the result meaningful.
 *
 * One Chromium, serial operations, throwaway records only. The upstream guard
 * is acquired before any browser navigation because /admin/* mounts a status
 * component that calls the Node-side upstream probe.
 *
 * Run: nice -n 15 node scripts/interaction-theme-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import sharp from 'sharp';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio } from './lib/color.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

const MEMBER = 'zz-dialog-ui';
const MEMBER_PASS = 'DialogUi2026!';
const AGENT = 'zz-dialog-agent';
const TICKET_TITLE = 'ZZ dialog theme probe';
const TICKET_TEXT = 'A seeded member message used to measure the ticket dialog.';
const ORDER_DETAILS = 'ZZ dialog order probe';
const SETTLED_ORDER_DETAILS = 'ZZ dialog settled order probe';
const PANEL_LIGHT_FLOOR = Number(process.env.PANEL_LIGHT_FLOOR || 0.55);
const PANEL_DARK_CEILING = Number(process.env.PANEL_DARK_CEILING || 0.42);
const TEXT_RATIO_FLOOR = Number(process.env.TEXT_RATIO_FLOOR || 2.0);

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
let checks = 0;
let failures = 0;
let browser = null;
let createdAdminId = null;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function cleanup() {
  const users = db.prepare('select id from User where username in (?, ?)').all(MEMBER, AGENT);
  db.prepare(`delete from "Order" where details in (?, ?)`).run(ORDER_DETAILS, SETTLED_ORDER_DETAILS);
  for (const { id } of users) {
    db.prepare('delete from TicketMessage where ticketId in (select id from Ticket where userId = ?)').run(id);
    db.prepare('delete from Ticket where userId = ?').run(id);
    db.prepare('delete from "Order" where userId = ?').run(id);
    db.prepare('delete from Session where userId = ?').run(id);
    db.prepare('delete from User where id = ?').run(id);
  }
  if (createdAdminId !== null) {
    db.prepare('delete from Session where userId = ?').run(createdAdminId);
    db.prepare('delete from User where id = ?').run(createdAdminId);
    createdAdminId = null;
  }
}

function ensureAdmin() {
  const existing = db.prepare('select id, role from User where username = ?').get(ADMIN_USER);
  if (existing) {
    if (existing.role !== 'admin') throw new Error(`PANEL_ADMIN_USER is not an admin: ${ADMIN_USER}`);
    return;
  }
  const now = Date.now();
  const result = db.prepare(
    `insert into User (username, email, password, role, adminRole, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, 'admin', 'super', 0, 0, 0, ?, ?)`,
  ).run(ADMIN_USER, `${ADMIN_USER}@t.local`, bcrypt.hashSync(ADMIN_PASS, 10), now, now);
  createdAdminId = Number(result.lastInsertRowid);
}

function seed() {
  cleanup();
  ensureAdmin();
  const now = Date.now();
  const password = bcrypt.hashSync(MEMBER_PASS, 10);
  const member = db.prepare(
    `insert into User (username, email, password, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
  ).run(MEMBER, `${MEMBER}@t.local`, password, now, now);
  const memberId = Number(member.lastInsertRowid);

  db.prepare(
    `insert into User (username, email, password, role, balance, commissionBalance,
       agentDiscount, autoRenew, createdAt, updatedAt)
     values (?, ?, ?, 'agent', 42.5, 12.25, 0.8, 0, ?, ?)`,
  ).run(AGENT, `${AGENT}@t.local`, password, now - 1000, now - 1000);

  const ticket = db.prepare(
    `insert into Ticket (userId, title, content, status, createdAt, updatedAt,
       lastMessageAt, userUnread, adminUnread)
     values (?, ?, ?, 'open', ?, ?, ?, 0, 1)`,
  ).run(memberId, TICKET_TITLE, TICKET_TEXT, now, now, now);
  db.prepare(
    `insert into TicketMessage (ticketId, authorRole, authorName, content, createdAt)
     values (?, 'user', ?, ?, ?)`,
  ).run(Number(ticket.lastInsertRowid), MEMBER, TICKET_TEXT, now);

  const order = db.prepare(
    `insert into "Order" (userId, amount, type, status, createdAt, details)
     values (?, 66.6, 'recharge', 'pending', ?, ?)`,
  ).run(memberId, now, ORDER_DETAILS);

  const settledOrder = db.prepare(
    `insert into "Order" (userId, amount, type, status, createdAt, details)
     values (?, 88.8, 'recharge', 'completed', ?, ?)`,
  ).run(memberId, now - 1000, SETTLED_ORDER_DETAILS);

  return {
    memberId,
    orderId: Number(order.lastInsertRowid),
    settledOrderId: Number(settledOrder.lastInsertRowid),
  };
}

async function panelLuminance(dialog) {
  const png = await dialog.screenshot();
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  let count = 0;
  // Avoid rounded corners and any one-pixel border. Sampling the middle band is
  // enough: the assertion is about the panel surface, not about icon colours.
  for (let y = Math.floor(info.height * 0.2); y < info.height * 0.8; y += 4) {
    for (let x = Math.floor(info.width * 0.2); x < info.width * 0.8; x += 4) {
      const i = (y * info.width + x) * info.channels;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      sum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      count += 1;
    }
  }
  return count ? sum / count : 0;
}

function describeRuns(runs) {
  // A text run can sit on a gradient. Judge the least-readable stop, otherwise
  // the transparent `background-color` is falsely reported as the backdrop and
  // a dark-on-brand button looks like white ink on an orange surface.
  const rows = runs.flatMap((run) => {
    const backdrops = run.backdrops?.length ? run.backdrops : [run.bgrgba || [255, 255, 255, 1]];
    return backdrops.map((bg) => ({
      text: run.text,
      cls: run.cls,
      ratio: contrastRatio(composite(run.crgba || [0, 0, 0, 1], bg), bg),
    }));
  });
  const low = rows
    .filter((row) => row.ratio < TEXT_RATIO_FLOOR)
    .sort((a, b) => a.ratio - b.ratio)
    .slice(0, 5);
  return { min: rows.length ? Math.min(...rows.map((row) => row.ratio)) : null, low };
}

async function auditDialog({ page, theme, route, open, dialogName }) {
  await page.goto(`${BASE}${route}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  // next-themes is the only owner of the root theme class. Poking the DOM
  // directly can measure a frame that the provider would immediately overwrite,
  // and the light class would never be added by the old toggle. Persist the real
  // preference and reload so the provider's pre-hydration script applies it.
  await page.evaluate((value) => {
    try { localStorage.setItem('theme', value); } catch { /* ignore */ }
  }, theme);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForLoadState('load', { timeout: 30000 }).catch(() => undefined);
  // A dev-mode route can finish DOM parsing before React has hydrated. Clicking a
  // hydration-only button in that window is silently discarded, which previously
  // looked like a missing dark-theme dialog.
  await page.waitForTimeout(400);
  const appliedTheme = await page.evaluate(() => (
    document.documentElement.classList.contains('light') ? 'light' : 'dark'
  ));
  check(`${dialogName}/${theme} 主题由 Provider 应用`, appliedTheme === theme, `applied=${appliedTheme}`);
  await open();
  const dialog = page.locator('[role="dialog"]:visible').last();
  await dialog.waitFor({ timeout: 30000 });
  await page.waitForTimeout(250);

  const runs = await dialog.evaluate(collectRuns);
  const stats = describeRuns(runs);
  const luminance = await panelLuminance(dialog);
  const label = `${dialogName}/${theme}`;
  check(`${label} 文本量足够`, runs.length >= 4, `runs=${runs.length}`);
  check(
    `${label} 文本没有低对比度残留`,
    stats.min === null || stats.min >= TEXT_RATIO_FLOOR,
    `min=${stats.min?.toFixed(2) ?? 'n/a'} ${stats.low.map((x) => `${x.ratio.toFixed(2)}:${x.text}`).join(' | ')}`,
  );
  if (theme === 'light') {
    check(`${label} 面板已切换为浅色`, luminance >= PANEL_LIGHT_FLOOR, `luminance=${luminance.toFixed(3)}`);
  } else {
    check(`${label} 面板保持深色`, luminance <= PANEL_DARK_CEILING, `luminance=${luminance.toFixed(3)}`);
  }

  await page.keyboard.press('Escape').catch(() => undefined);
  await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(async () => {
    await dialog.getByRole('button', { name: /关闭|取消|返回列表/ }).first().click().catch(() => undefined);
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined);
  });
}

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('interaction-theme-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);
  const { orderId, settledOrderId } = seed();
  console.log(`seeded member=${MEMBER} order=${orderId} settledOrder=${settledOrderId}`);

  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await context.addInitScript(COLOR_PROBE_INIT);
  const page = await context.newPage();

  const login = await page.request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  check('管理员登录 200', login.status() === 200, `status=${login.status()}`);
  const setCookie = (await login.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  if (setCookie.length) {
    await context.addCookies([{
      name: 'token',
      value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
      domain: new URL(BASE).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    }]);
  }

  const targets = [
    {
      name: '工单详情',
      route: '/admin/requests',
      open: async () => {
        await page.getByPlaceholder('搜索标题、内容或下级用户用户名').fill(TICKET_TITLE);
        await page.locator('table:visible tbody tr', { hasText: TICKET_TITLE }).waitFor({ timeout: 30000 });
        await page.locator('button:text-is("查看 / 回复")').first().click();
      },
    },
    {
      name: '订单详情',
      route: '/admin/orders',
      open: async () => {
        await page.getByPlaceholder('搜索订单号或用户...').fill(MEMBER);
        await page.locator('table:visible tbody tr', { hasText: MEMBER }).first().waitFor({ timeout: 30000 });
        await page.getByRole('button', { name: new RegExp(`查看订单 ${orderId} 详情`) }).click();
      },
    },
    {
      name: '订单人工处理',
      route: '/admin/orders',
      open: async () => {
        await page.getByPlaceholder('搜索订单号或用户...').fill(MEMBER);
        await page.locator('table:visible tbody tr', { hasText: MEMBER }).first().waitFor({ timeout: 30000 });
        await page.getByRole('button', { name: new RegExp(`人工确认订单 ${orderId} 到账`) }).click();
      },
    },
    {
      name: '订单撤销结算',
      route: '/admin/orders',
      open: async () => {
        await page.getByPlaceholder('搜索订单号或用户...').fill(MEMBER);
        await page.locator('table:visible tbody tr', { hasText: MEMBER }).first().waitFor({ timeout: 30000 });
        await page.getByRole('button', { name: new RegExp(`撤销订单 ${settledOrderId} 的结算`) }).click();
      },
    },
    {
      name: '代理折扣',
      route: '/admin/agents',
      open: async () => {
        await page.getByPlaceholder('搜索代理用户名或邮箱...').fill(AGENT);
        // The leaderboard table also contains this throwaway agent, so target the
        // management table's own row instead of relying on strict-mode first().
        const row = page.locator('table:visible tbody tr:has(button[title="修改折扣"])', { hasText: AGENT }).first();
        await row.waitFor({ timeout: 30000 });
        await row.locator('button[title="修改折扣"]').click();
      },
    },
    {
      name: '取消代理确认',
      route: '/admin/agents',
      open: async () => {
        await page.getByPlaceholder('搜索代理用户名或邮箱...').fill(AGENT);
        const row = page.locator('table:visible tbody tr:has(button[title="取消代理资格"])', { hasText: AGENT }).first();
        await row.waitFor({ timeout: 30000 });
        await row.locator('button[title="取消代理资格"]').click();
      },
    },
    {
      name: '备份删除确认',
      route: '/admin/backup',
      open: async () => {
        await page.locator('button[title="删除备份"]').first().click();
      },
    },
    {
      name: '自动备份设置',
      route: '/admin/backup',
      open: async () => {
        await page.getByRole('button', { name: '设置', exact: true }).click();
      },
    },
    {
      name: '备份恢复确认',
      route: '/admin/backup',
      open: async () => {
        await page.locator('button[title="恢复此备份"]').first().click();
      },
    },
    {
      name: '新增用户',
      route: '/admin/users',
      open: async () => {
        await page.getByRole('button', { name: '新增用户' }).first().click();
      },
    },
    {
      name: '导入用户数据',
      route: '/admin/users',
      open: async () => {
        await page.getByRole('button', { name: '导入', exact: true }).click();
      },
    },
    {
      name: '到期通知',
      route: '/admin/users',
      open: async () => {
        await page.getByRole('button', { name: '到期通知' }).first().click();
      },
    },
  ];

  const targetFilter = process.env.TARGET || '';
  const selectedTargets = targetFilter
    ? targets.filter((target) => target.name.includes(targetFilter))
    : targets;
  if (selectedTargets.length === 0) {
    throw new Error(`TARGET did not match any dialog: ${targetFilter}`);
  }

  for (const target of selectedTargets) {
    for (const theme of ['light', 'dark']) {
      await auditDialog({ page, theme, route: target.route, open: target.open, dialogName: target.name });
    }
  }

  checkUpstreamIsolation({ logStart, check, devLog: DEV_LOG, allowMissingLog: true });
}

let releaseUpstreamBlock = () => undefined;
try {
  await main();
} finally {
  if (browser) await browser.close().catch(() => undefined);
  cleanup();
  releaseUpstreamBlock();
}

console.log(`\n${failures ? 'FAIL' : 'PASS'} ${checks - failures}/${checks}`);
process.exitCode = failures ? 1 : 0;
