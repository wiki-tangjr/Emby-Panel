/**
 * Low-load narrow viewport check for the public, member and admin surfaces.
 *
 * The full responsive sweep deliberately stays on 390 / 834 / 1440 because it
 * visits every route and a wider viewport matrix makes a dev machine hot. This
 * companion check fills the two gaps that matter most on phones: 320px (older
 * iPhone SE / small Android) and 430px (large phones). It touches only the
 * routes that have the densest controls or the highest overflow risk.
 *
 * One Chromium, one context, one page, strictly serial. The upstream circuit
 * breaker is acquired before the first request so backend route handlers can
 * never fall through to the real upstream.
 *
 * Run:
 *   nice -n 15 PANEL_USER=... PANEL_USER_PASS=... PANEL_ADMIN_USER=... \
 *     PANEL_ADMIN_PASS=... node scripts/narrow-viewport-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { gotoResilient } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';

// The recharge dialog requires an email before it can open. Keep that product
// guard intact and give the responsive suite its own disposable account rather
// than mutating the persistent media fixture.
const DIALOG_USER = 'zz-narrow-ui';
const DIALOG_PASS = 'NarrowUi2026!';
const DIALOG_EMAIL = 'zz-narrow-ui@t.local';
const DIALOG_PLAN_ID = 2;

const USER = process.env.PANEL_USER || '';
const USER_PASS = process.env.PANEL_USER_PASS || '';
const ADMIN = process.env.PANEL_ADMIN_USER || '';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || '';
const ADMIN_ROOT = process.env.PANEL_ADMIN_PATH || '/studio-console';

if (!USER || !USER_PASS || !ADMIN || !ADMIN_PASS) {
  throw new Error(
    'narrow-viewport-check needs PANEL_USER, PANEL_USER_PASS, PANEL_ADMIN_USER and PANEL_ADMIN_PASS; '
    + 'credentials are intentionally never stored in this repository',
  );
}

const VIEWPORTS = [
  { width: 320, height: 700, label: 'phone-320' },
  { width: 430, height: 932, label: 'phone-430' },
];

const ROUTES = [
  {
    surface: 'public',
    path: '/login',
    shell: 'body',
    action: 'form button[type="submit"]',
  },
  {
    surface: 'public',
    path: '/pricing',
    shell: 'body',
    // Guests now enter the login flow with a subscription return target;
    // retain the legacy signup selector only for older configured variants.
    action: 'article a[href*="/login"], article a[href*="/user/subscription/plans"], article a[href*="/signup"]',
  },
  {
    surface: 'public',
    path: `${ADMIN_ROOT}/login`,
    shell: '.admin-login',
    action: 'form button[type="submit"]',
  },
  {
    surface: 'user',
    path: '/user',
    shell: '.user-shell',
    action: '.user-shell main a[href="/user/subscription/plans"]',
    actionLabel: '订阅/续费入口',
    light: true,
    dialogs: [
      {
        name: '流量包弹窗',
        trigger: '[data-testid="user-overview-page"] button:has-text("购买流量")',
        controls: [
          { label: '时间换流量标签', selector: 'button:has-text("时间换流量")' },
          { label: '余额购买标签', selector: 'button:has-text("余额购买")' },
          { label: '半月包', selector: 'button:has-text("半月包")' },
          { label: '关闭按钮', selector: 'button[aria-label]' },
        ],
      },
      {
        name: '线路弹窗',
        trigger: '[data-testid="user-overview-page"] button:has-text("导入 Emby")',
        controls: [
          { label: '刷新线路按钮', selector: 'button[title]' },
        ],
      },
    ],
  },
  {
    surface: 'user',
    path: '/user/subscription/plans',
    shell: '.user-shell',
    action: '.user-shell main a[href="/user/agent"]',
    actionLabel: '代理商中心入口',
    light: true,
    auth: 'dialog',
    waitFor: '.user-shell main a[href="/user/agent"]',
    dialogs: [
      {
        name: '充值弹窗',
        trigger: '#btn-recharge',
        ready: 'button:has-text("法币支付")',
        controls: [
          { label: '10 元档位', selector: 'button[data-slot="button"]:has-text("¥10")' },
          { label: '法币支付', selector: 'button:has-text("法币支付")' },
          { label: '数字货币', selector: 'button:has-text("数字货币")' },
        ],
      },
    ],
  },
  {
    surface: 'user',
    path: '/stream/play?media=m-0001',
    shell: '.media-service-shell',
    waitFor: '[data-preplay-action]:visible',
    action: '[data-preplay-action]:visible',
    actionLabel: '播放按钮',
  },
  {
    surface: 'admin',
    path: ADMIN_ROOT,
    shell: '.admin-shell',
    action: '.admin-shell button:has-text("刷新数据")',
    actionLabel: '刷新数据按钮',
  },
];

let checks = 0;
let failures = 0;
const upstreamHits = [];
let releaseUpstreamBlock = () => undefined;
let dialogUserId = null;

const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );

function cleanupDialogUser() {
  if (dialogUserId == null) {
    dialogUserId = db.prepare('SELECT id FROM User WHERE username = ?').get(DIALOG_USER)?.id ?? null;
  }
  if (dialogUserId == null) return;
  for (const table of ['Session', 'SecurityFlow', 'NotifyLog']) {
    db.prepare(`DELETE FROM ${table} WHERE userId = ?`).run(dialogUserId);
  }
  db.prepare(
    'DELETE FROM PaymentLog WHERE orderId IN (SELECT id FROM "Order" WHERE userId = ?)',
  ).run(dialogUserId);
  db.prepare('DELETE FROM "Order" WHERE userId = ?').run(dialogUserId);
  db.prepare('DELETE FROM User WHERE id = ?').run(dialogUserId);
  dialogUserId = null;
}

function seedDialogUser() {
  cleanupDialogUser();
  const now = Date.now();
  const result = db.prepare(
    `INSERT INTO User (
       username, email, password, role, planId, expireDate, balance,
       commissionBalance, createdAt, updatedAt
     ) VALUES (?, ?, ?, 'user', ?, ?, 0, 0, ?, ?)`,
  ).run(
    DIALOG_USER,
    DIALOG_EMAIL,
    bcrypt.hashSync(DIALOG_PASS, 8),
    DIALOG_PLAN_ID,
    now + 365 * 24 * 60 * 60 * 1000,
    now,
    now,
  );
  dialogUserId = Number(result.lastInsertRowid);
}

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

async function login(context, page, username, password, label) {
  await context.clearCookies();
  const response = await page.request.post(`${BASE}/api/auth/login`, {
    data: { username, password, rememberMe: true },
  });
  const setCookies = (await response.headersArray())
    .filter((header) => header.name.toLowerCase() === 'set-cookie');
  check(`${label} 登录成功`, response.status() === 200 && setCookies.length > 0,
    `status=${response.status()} cookies=${setCookies.length}`);
  if (!setCookies.length) return false;
  await context.addCookies([{
    name: 'token',
    value: setCookies[0].value.split(';')[0].replace(/^token=/, ''),
    domain: new URL(BASE).hostname,
    path: '/',
    httpOnly: true,
    secure: false,
    sameSite: 'Lax',
  }]);
  return true;
}

async function settle(page, shell) {
  await page.waitForSelector(shell, { state: 'attached', timeout: 30000 });
  let previous = -1;
  let stable = 0;
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline && stable < 2) {
    const textLength = await page.evaluate(() => document.body?.innerText?.length ?? 0);
    stable = textLength === previous ? stable + 1 : 0;
    previous = textLength;
    if (stable < 2) await page.waitForTimeout(350);
  }
}

async function measure(page, shellSelector) {
  return page.evaluate((selector) => {
    const inner = window.innerWidth;
    const shell = selector === 'body' ? document.body : document.querySelector(selector);
    if (!shell) return { missingShell: true };

    const isScrollable = (node) => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const overflowX = getComputedStyle(parent).overflowX;
        if (overflowX === 'auto' || overflowX === 'scroll') return true;
      }
      return false;
    };
    const isDecorative = (node) => (
      getComputedStyle(node).pointerEvents === 'none'
      && node.children.length === 0
      && !(node.textContent || '').trim()
    );
    const isClipped = (node) => {
      const style = getComputedStyle(node);
      return style.overflowX !== 'visible' || style.overflowY !== 'visible';
    };
    const croppedByShell = (node) => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent === shell) return true;
        if (isClipped(parent)) return false;
      }
      return true;
    };
    const overflowing = [...shell.querySelectorAll('*')]
      .map((node) => ({ node, width: node.getBoundingClientRect().width }))
      .filter(({ node, width }) => (
        width > inner + 1
        && !isScrollable(node)
        && !isDecorative(node)
        && croppedByShell(node)
      ))
      .sort((a, b) => b.width - a.width)
      .slice(0, 4)
      .map(({ node, width }) => `${node.tagName}.${String(node.className).slice(0, 50)}=${Math.round(width)}`);

    const shellRect = shell.getBoundingClientRect();
    return {
      missingShell: false,
      inner,
      shellWidth: Math.round(shellRect.width),
      shellLeft: Math.round(shellRect.left),
      documentOverflow: document.documentElement.scrollWidth - inner,
      overflowing,
      theme: document.documentElement.classList.contains('light') ? 'light'
        : document.documentElement.classList.contains('dark') ? 'dark' : 'unknown',
    };
  }, shellSelector);
}

async function checkAction(page, selector) {
  const locator = page.locator(selector);
  const count = await locator.count();
  if (!count) return { ok: false, detail: `找不到 ${selector}` };
  const viewport = page.viewportSize();
  if (!viewport) return { ok: false, detail: '没有视口尺寸' };

  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    if (!(await candidate.isVisible().catch(() => false))) continue;
    await candidate.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => undefined);
    const box = await candidate.boundingBox();
    if (!box) continue;
    // Off-canvas drawers stay in the accessibility tree even while translated
    // outside the page. They are not the key control this route wants to prove,
    // so skip them and keep looking for a candidate that is really on screen.
    if (box.x < -1 || box.x + box.width > viewport.width + 1) continue;
    try {
      await candidate.click({ trial: true, timeout: 5000 });
    } catch (error) {
      return { ok: false, detail: `${selector} trial click 失败: ${error.message}` };
    }
    return { ok: true, detail: '' };
  }

  return { ok: false, detail: `${selector} 在视口内没有可点击候选（共 ${count} 个）` };
}

async function auditDialog(page, {
  tag,
  trigger,
  ready,
  controls = [],
}) {
  const triggerLocator = page.locator(trigger).first();
  if (!(await triggerLocator.isVisible().catch(() => false))) {
    check(`${tag} 弹窗入口可见`, false, `找不到可见入口 ${trigger}`);
    return;
  }

  await triggerLocator.scrollIntoViewIfNeeded().catch(() => undefined);
  await triggerLocator.click({ timeout: 8000 });

  const dialog = page.locator('[role="dialog"]:visible').last();
  try {
    await dialog.waitFor({ state: 'visible', timeout: 12000 });
  } catch {
    check(`${tag} 弹窗可打开`, false, '12s 内没有出现可见 dialog');
    return;
  }

  if (ready) {
    try {
      await dialog.locator(ready).first().waitFor({ state: 'visible', timeout: 12000 });
    } catch {
      check(`${tag} 弹窗内容加载完成`, false, `12s 内没有出现 ${ready}`);
      return;
    }
  }

  // Let the upstream-style zoom/fade transition finish before measuring.
  await page.waitForTimeout(250);
  const result = await dialog.evaluate((node) => {
    const viewportWidth = window.innerWidth;
    const rect = node.getBoundingClientRect();
    const inHorizontalScroller = (element) => {
      for (let parent = element.parentElement; parent && parent !== node; parent = parent.parentElement) {
        const overflowX = getComputedStyle(parent).overflowX;
        if (overflowX === 'auto' || overflowX === 'scroll') return true;
      }
      return false;
    };
    const isVisible = (element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden'
        && Number(style.opacity) !== 0 && box.width > 0 && box.height > 0;
    };
    const isDecorative = (element) => (
      getComputedStyle(element).pointerEvents === 'none'
      && element.children.length === 0
      && !(element.textContent || '').trim()
    );
    const isScreenReaderOnly = (element) => element.classList.contains('sr-only');
    const problems = [...node.querySelectorAll('*')]
      .filter((element) => isVisible(element) && !isDecorative(element) && !isScreenReaderOnly(element))
      .map((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const outsideViewport = box.left < -1 || box.right > viewportWidth + 1;
        const outsideDialog = !inHorizontalScroller(element)
          && (box.left < rect.left - 1 || box.right > rect.right + 1);
        const textClipped = Boolean((element.textContent || '').trim())
          && style.overflowX === 'hidden'
          && element.scrollWidth > element.clientWidth + 1;
        return (outsideViewport || outsideDialog || textClipped)
          ? `${element.tagName}.${String(element.className).slice(0, 52)}`
            + `[${Math.round(box.left)}..${Math.round(box.right)}]`
          : null;
      })
      .filter(Boolean)
      .slice(0, 5);

    return {
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      width: Math.round(rect.width),
      viewportWidth,
      scrollOverflow: node.scrollWidth - node.clientWidth,
      documentOverflow: document.documentElement.scrollWidth - viewportWidth,
      problems,
    };
  });

  check(`${tag} 弹窗可打开`, true);
  check(`${tag} 弹窗贴合视口宽度`, result.left >= -1 && result.right <= viewportWidthSafe(page) + 1,
    `left=${result.left} right=${result.right} viewport=${result.viewportWidth}`);
  check(`${tag} 弹窗自身无横向滚动`, result.scrollOverflow <= 1, `overflow=${result.scrollOverflow}`);
  check(`${tag} 文档无横向溢出`, result.documentOverflow <= 1, `overflow=${result.documentOverflow}`);
  check(`${tag} 弹窗内没有越界或裁切内容`, result.problems.length === 0, result.problems.join(' | '));

  for (const control of controls) {
    const locator = dialog.locator(control.selector).first();
    const visible = await locator.isVisible().catch(() => false);
    if (!visible) {
      check(`${tag} ${control.label}可见`, false, control.selector);
      continue;
    }
    await locator.scrollIntoViewIfNeeded().catch(() => undefined);
    try {
      await locator.click({ trial: true, timeout: 5000 });
      check(`${tag} ${control.label}可点击`, true);
    } catch (error) {
      check(`${tag} ${control.label}可点击`, false, error.message);
    }
  }

  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined);
}

function viewportWidthSafe(page) {
  return page.viewportSize()?.width ?? 0;
}

async function runRoute(page, route, viewport) {
  const tag = `${viewport.label} ${route.path}`;
  await gotoResilient(page, `${BASE}${route.path}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  }, { base: BASE, log: (message) => console.log(`NOTE ${message}`) });
  await settle(page, route.shell);
  if (route.waitFor) {
    await page.locator(route.waitFor).first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => undefined);
    await settle(page, route.shell);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);

  const result = await measure(page, route.shell);
  if (result.missingShell) {
    check(`${tag} 布局外壳存在`, false, `找不到 ${route.shell}`);
    return;
  }
  check(`${tag} 布局外壳存在`, true);
  check(`${tag} 外壳宽度贴合视口`, result.shellWidth <= viewport.width + 1 && result.shellLeft >= -1,
    `shellWidth=${result.shellWidth} left=${result.shellLeft} inner=${result.inner}`);
  check(`${tag} 文档无横向溢出`, result.documentOverflow <= 1,
    `overflow=${result.documentOverflow}`);
  check(`${tag} 没有被裁掉的超宽内容`, result.overflowing.length === 0,
    result.overflowing.join(' | '));

  const action = await checkAction(page, route.action);
  check(`${tag} ${route.actionLabel || '关键操作'}可点击`, action.ok, action.detail);

  if (route.dialogs?.length) {
    for (const dialog of route.dialogs) {
      await auditDialog(page, {
        tag: `${tag} ${dialog.name}`,
        trigger: dialog.trigger,
        ready: dialog.ready,
        controls: dialog.controls,
      });
    }
  }
}

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('narrow-viewport-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  seedDialogUser();

  const logStart = logMark(DEV_LOG);
  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({
    viewport: { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on('request', (request) => {
    if (/uhdnow\.com|\/owner\/member/.test(request.url())) upstreamHits.push(request.url());
  });

  try {
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      check(`${viewport.label} 视口已生效`, (await page.evaluate(() => window.innerWidth)) === viewport.width);

      for (const route of ROUTES) {
        if (route.surface === 'public') await context.clearCookies();
        else if (route.surface === 'user') {
          const credentials = route.auth === 'dialog'
            ? [DIALOG_USER, DIALOG_PASS, `${viewport.label} 充值测试会员`]
            : [USER, USER_PASS, `${viewport.label} 会员`];
          if (!(await login(context, page, credentials[0], credentials[1], credentials[2]))) continue;
        } else if (!(await login(context, page, ADMIN, ADMIN_PASS, `${viewport.label} 管理员`))) continue;

        await runRoute(page, route, viewport);

        if (route.light) {
          await page.evaluate(() => localStorage.setItem('theme', 'light'));
          await gotoResilient(page, `${BASE}${route.path}`, {
            waitUntil: 'domcontentloaded',
            timeout: 60000,
          }, { base: BASE, log: (message) => console.log(`NOTE ${message}`) });
          await settle(page, route.shell);
          const light = await measure(page, route.shell);
          check(`${viewport.label} ${route.path} 浅色主题已生效`, light.theme === 'light', `theme=${light.theme}`);
          check(`${viewport.label} ${route.path} 浅色主题无横向溢出`, light.documentOverflow <= 1,
            `overflow=${light.documentOverflow}`);
          check(`${viewport.label} ${route.path} 浅色主题无超宽内容`, light.overflowing.length === 0,
            light.overflowing.join(' | '));
        }
      }
    }
  } finally {
    await browser.close();
    cleanupDialogUser();
    db.close();
  }

  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));
  checkUpstreamIsolation({ logStart, check, devLog: DEV_LOG, allowMissingLog: true });
  console.log(`\n${checks - failures}/${checks} passed`);
  return failures === 0 ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error('narrow viewport check crashed:', error);
    process.exit(1);
  });
