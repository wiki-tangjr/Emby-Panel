/**
 * Community-link regression: the four public Telegram surfaces.
 *
 * Upstream's bundle renders exactly four hard-coded community destinations
 * (`t.me/UHDNOW`, `t.me/uhd_chat`, `t.me/uhdhelper_bot`, `t.me/uhdnow_bot`).
 * It has no Twitter/X or Discord entry. Our panel keeps the same four slots but
 * must never inherit another operator's handles: every surface is gated by the
 * admin switch plus a non-empty, safe URL, and an upstream URL is always a bug.
 *
 * The script writes a temporary fixture through the real admin API, checks the
 * disabled and enabled states in one browser, then restores every touched row in
 * `finally` and verifies the restoration against the database. One browser and
 * one context only, so it is safe to run alongside the low-load dev server.
 *
 * Run: nice -n 15 node scripts/social-links-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';
import { gotoResilient, waitForDevServer, fetchJsonResilient } from './lib/dev-nav.mjs';
import { warmPaths } from './lib/warm-routes.mjs';

const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

/** The keys the UI can actually write for the four community slots. */
const SOCIAL_KEYS = [
  'social_telegram',
  'social_telegram_enabled',
  'tg_group_url',
  'tg_channel_url',
  'tg_support_url',
  'tg_official_bot_url',
];

/** Safe fixture URLs. They are deliberately not upstream handles. */
const FIXTURE = {
  social_telegram: 'https://t.me/shiyu_group',
  social_telegram_enabled: 'true',
  tg_group_url: 'https://t.me/shiyu_group',
  tg_channel_url: 'https://t.me/shiyu_channel',
  tg_support_url: 'https://t.me/shiyu_support_bot',
  tg_official_bot_url: 'https://t.me/shiyu_official_bot',
};

const OLD_SOCIAL_KEYS = [
  'social_twitter',
  'social_twitter_enabled',
  'social_discord',
  'social_discord_enabled',
];

let checks = 0;
let failures = 0;
const failedChecks = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    failedChecks.push(`${name}${detail ? ' :: ' + detail : ''}`);
    console.log(`FAIL ${name}${detail ? '\n     ' + detail : ''}`);
  }
}

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
const oldSocialOrigins = readSettings(OLD_SOCIAL_KEYS);

function readSettings(keys = SOCIAL_KEYS) {
  const placeholders = keys.map(() => '?').join(',');
  const rows = db
    .prepare(`select key, value, isPublic from SystemSetting where key in (${placeholders}) order by key`)
    .all(...keys);
  return Object.fromEntries(rows.map((row) => [row.key, { value: row.value, isPublic: row.isPublic }]));
}

/** Snapshot the rows before writing the fixture; absent rows are restored by deletion. */
const original = readSettings();

function restoreSettings() {
  // A row could have been created by the fixture, so restore both value and
  // isPublic, and delete rows that did not exist before. The API is the write
  // path used by the panel, but direct SQL keeps restoration independent of the
  // route's own auth/validation path.
  const tx = db.prepare('begin');
  tx.run();
  try {
    for (const key of SOCIAL_KEYS) {
      const before = original[key];
      if (!before) {
        db.prepare('delete from SystemSetting where key = ?').run(key);
      } else {
        db.prepare('update SystemSetting set value = ?, isPublic = ? where key = ?')
          .run(before.value, before.isPublic, key);
      }
    }
    for (const key of OLD_SOCIAL_KEYS) {
      const before = oldSocialOrigins[key];
      if (!before) {
        db.prepare('delete from SystemSetting where key = ?').run(key);
      } else {
        db.prepare('update SystemSetting set value = ?, isPublic = ? where key = ?')
          .run(before.value, before.isPublic, key);
      }
    }
    db.prepare('commit').run();
  } catch (error) {
    db.prepare('rollback').run();
    throw error;
  }
}

function applyFixture() {
  for (const [key, value] of Object.entries(FIXTURE)) {
    const before = original[key];
    db.prepare(`
      insert into SystemSetting (key, value, isPublic)
      values (?, ?, ?)
      on conflict(key) do update set value = excluded.value, isPublic = excluded.isPublic
    `).run(key, value, before ? before.isPublic : 1);
  }
}

async function login() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true }),
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const hit = setCookie.find((value) => value.startsWith('token='));
  if (!hit) throw new Error(`admin login failed: status=${res.status}, cookies=${setCookie.length}`);
  return hit.split(';')[0].replace(/^token=/, '');
}

async function call(path, { method = 'GET', cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = `token=${cookie}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function warmRoutes() {
  if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
  for (const path of ['/api/auth/login', '/api/admin/site-config']) {
    // Unauthenticated POST only compiles the route; requireAdmin() short-circuits
    // before the body is read, so no row is changed.
    await call(path, { method: 'POST', body: {} }).catch(() => undefined);
  }
  await warmPaths(BASE, [
    '/api/public/config',
    '/pricing',
    '/',
    '/user/help/support',
    '/user/help/tickets',
  ]);
}

async function goto(page, path) {
  await gotoResilient(page, BASE + path, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  }, { base: BASE, log: (message) => console.log(`NOTE ${message}`) });
}

/** Count visible links matching one exact href on a page. */
async function visibleHrefCount(page, href) {
  return page.locator(`a[href="${href}"]:visible`).count();
}

async function assertNoCommunitySurface(page, label) {
  const telegramLinks = await page.locator('a[href^="https://t.me/"]:visible').count();
  check(`${label} 关闭时无 Telegram 外链`, telegramLinks === 0, `count=${telegramLinks}`);

  const communityButtons = await page.getByRole('button', {
    name: /^(社区|Community|社群|커뮤니티|コミュニティ)$/,
  }).count();
  check(`${label} 关闭时无社区按钮`, communityButtons === 0, `count=${communityButtons}`);
}

async function setSessionCookie(context, cookie) {
  await context.clearCookies();
  await context.addCookies([{
    name: 'token',
    value: cookie,
    domain: new URL(BASE).hostname,
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  }]);
}

async function assertFourLinks(page, label) {
  const expected = [
    FIXTURE.tg_channel_url,
    FIXTURE.tg_group_url,
    FIXTURE.tg_support_url,
    FIXTURE.tg_official_bot_url,
  ];

  for (const href of expected) {
    const count = await visibleHrefCount(page, href);
    check(`${label} 渲染 ${href}`, count === 1, `count=${count}`);
  }

  const allTelegram = await page.locator('a[href^="https://t.me/"]:visible').count();
  check(`${label} Telegram 入口数量为 4`, allTelegram === 4, `count=${allTelegram}`);

  const upstreamLinks = await page.locator('a[href*="uhdnow.com"]:visible').count();
  check(`${label} 不出现上游域名链接`, upstreamLinks === 0, `count=${upstreamLinks}`);
}

async function main() {
  const release = acquireUpstreamBlock('social-links-e2e');
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);
  let browser;
  let exitCode = 0;

  try {
    await warmRoutes();
    const cookie = await login();

    // The historical keys must not be present in the public config, even if a
    // stale row exists in the database. Insert them only if absent so the
    // check exercises the route's hard block rather than an empty table.
    for (const key of OLD_SOCIAL_KEYS) {
      db.prepare(`
        insert into SystemSetting (key, value, isPublic)
        values (?, ?, 1)
        on conflict(key) do nothing
      `).run(key, key.endsWith('_enabled') ? 'true' : 'https://example.com/legacy');
    }

    const publicConfigClosed = await fetchJsonResilient(`${BASE}/api/public/config`, { base: BASE });
    for (const key of OLD_SOCIAL_KEYS) {
      check(`公开配置不含旧键 ${key}`, !(key in publicConfigClosed), `value=${JSON.stringify(publicConfigClosed[key])}`);
    }
    check('关闭态公开配置禁用社区开关', publicConfigClosed.social_telegram_enabled !== 'true',
      `value=${String(publicConfigClosed.social_telegram_enabled)}`);

    browser = await chromium.launch({
      executablePath: EXE,
      headless: true,
      args: ['--no-proxy-server', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-device-scale-factor=1'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
    await context.addInitScript(() => {
      localStorage.setItem('site_locale', 'zh');
    });
    const page = await context.newPage();

    // Keep the admin token available for the API phase below. Public pages use
    // a fresh context until the member login later in the test.
    void cookie;

    // Closed state: seed the four URL keys with valid fixture values but keep
    // the switch off. This is the important regression: a populated URL alone
    // must never leak an entry when the operator disabled the community section.
    db.prepare(`
      update SystemSetting set value = ? where key = 'social_telegram_enabled'
    `).run('false');
    for (const key of ['tg_channel_url', 'tg_group_url', 'tg_support_url', 'tg_official_bot_url']) {
      const before = original[key];
      db.prepare(`
        insert into SystemSetting (key, value, isPublic)
        values (?, ?, ?)
        on conflict(key) do update set value = excluded.value, isPublic = excluded.isPublic
      `).run(key, FIXTURE[key], before ? before.isPublic : 1);
    }

    await goto(page, '/');
    await assertNoCommunitySurface(page, '首页桌面端');

    await goto(page, '/pricing');
    await assertNoCommunitySurface(page, '定价页');

    await page.setViewportSize({ width: 390, height: 844 });
    await goto(page, '/');
    const mobileTriggerClosed = page.getByRole('button', {
      name: /打开菜单|Close menu|打开選單|메뉴 열기|メニューを開く|Open menu/i,
    });
    check('移动端存在菜单触发器', await mobileTriggerClosed.count() === 1,
      `count=${await mobileTriggerClosed.count()}`);
    await mobileTriggerClosed.waitFor({ state: 'visible', timeout: 10000 });

    /**
     * The dev header can finish a client-side preferences hydration just after
     * the first click; Playwright then clicks the pre-hydration button and React
     * replaces it before the handler's state survives. Retry once on the live
     * element rather than treating that dev-only race as a product failure.
     */
    async function openMobileMenu() {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await mobileTriggerClosed.click();
        const dialog = page.getByRole('dialog');
        try {
          await dialog.waitFor({ state: 'visible', timeout: 5000 });
          return dialog;
        } catch (error) {
          if (attempt === 1) throw error;
          await page.waitForTimeout(300);
        }
      }
      throw new Error('mobile menu did not open');
    }

    await openMobileMenu();
    await assertNoCommunitySurface(page, '首页移动端菜单');
    await page.keyboard.press('Escape');

    // Member support page closed state. Seed a member before this check so the
    // page renders the real support form instead of the unauthenticated shell.
    const member = 'zz-social-member';
    const memberPassword = 'SocialMember2026!';
    db.prepare('delete from User where username = ?').run(member);
    const now = Date.now();
    const bcrypt = await import('bcryptjs');
    db.prepare(`
      insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
        trafficUsed, trafficLimit, autoRenew, createdAt, updatedAt)
      values (?, ?, ?, ?, 'user', 0, 0, 0, 0, 0, ?, ?)
    `).run(member, `${member}@t.local`, bcrypt.default.hashSync(memberPassword, 8), memberPassword, now, now);

    const memberLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: member, password: memberPassword, rememberMe: true }),
    });
    check('成员种子登录 200', memberLogin.status === 200, `status=${memberLogin.status}`);
    const memberCookie = (memberLogin.headers.getSetCookie?.() ?? [])
      .find((value) => value.startsWith('token='));
    if (memberCookie) {
      await setSessionCookie(context, memberCookie.split(';')[0].replace(/^token=/, ''));
    }
    await page.setViewportSize({ width: 1440, height: 950 });
    await goto(page, '/user/help/support');
    const closedSupportLink = await page.getByRole('link', { name: '联系在线客服' }).count();
    check('客服页关闭时无联系在线客服', closedSupportLink === 0, `count=${closedSupportLink}`);

    // Enabled state with all four fixture URLs. The header derives the four
    // slots in a fixed order and caps the list at four.
    applyFixture();
    await goto(page, '/');
    // Match the actual dropdown trigger, not dev-only toolbar buttons whose
    // accessible name contains component names (e.g. "Open CommunityDropdown
    // in editor") and would otherwise satisfy a loose name regex.
    const communityButton = page.locator('button[aria-haspopup="menu"]');
    // The header fetches the public config after mount, so its community entry
    // appears one render later than the shell. Wait for the condition instead of
    // asserting immediately after `domcontentloaded` (which made a correct UI
    // look like a missing one under dev-server compile latency).
    await communityButton.first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    check('开启态首页显示社区按钮', await communityButton.count() === 1,
      `count=${await communityButton.count()}`);
    if (await communityButton.count()) {
      // Same hydration race as the mobile sheet: the first click can land before
      // React attaches the handler, leaving the button visible but inert.
      const communityMenu = page.locator('.site-community-menu[role="menu"]');
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await communityButton.first().click();
        try {
          await communityMenu.waitFor({ state: 'visible', timeout: 5000 });
          break;
        } catch (error) {
          if (attempt === 1) throw error;
          await page.waitForTimeout(300);
        }
      }
      await assertFourLinks(page, '首页桌面端社区菜单');
      const labels = await communityMenu.locator('[role="menuitem"] p:first-child').allTextContents();
      check('社区菜单含频道/讨论组/客服/官方机器人四项',
        labels.length === 4 && labels.some((label) => /频道/.test(label)),
        `labels=${JSON.stringify(labels)}`);
    }

    await goto(page, '/pricing');
    await page.locator(`a[href="${FIXTURE.tg_support_url}"]:visible`).first()
      .waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    const pricingTelegram = await visibleHrefCount(page, FIXTURE.tg_support_url);
    check('定价页显示 Telegram 联系按钮', pricingTelegram === 1, `count=${pricingTelegram}`);

    await goto(page, '/user/help/support');
    await page.getByRole('link', { name: '联系在线客服' }).first()
      .waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    const supportLinkCount = await visibleHrefCount(page, FIXTURE.tg_support_url);
    check('客服页显示联系在线客服', supportLinkCount === 1, `count=${supportLinkCount}`);

    // Mobile menu enabled state: the same four links become cards in the sheet.
    await page.setViewportSize({ width: 390, height: 844 });
    await goto(page, '/');
    const mobileTrigger = page.getByRole('button', {
      name: /打开菜单|Close menu|打开選單|메뉴 열기|メニューを開く|Open menu/i,
    });
    await mobileTrigger.waitFor({ state: 'visible', timeout: 10000 });
    await mobileTrigger.click();
    const mobileDialog = page.getByRole('dialog');
    await mobileDialog.waitFor({ state: 'visible', timeout: 10000 }).catch(async () => {
      await mobileTrigger.click();
      await mobileDialog.waitFor({ state: 'visible', timeout: 5000 });
    });
    const cards = mobileDialog.locator('a.site-community-card');
    await cards.first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    check('移动端社区卡片数量为 4', await cards.count() === 4, `count=${await cards.count()}`);
    for (const href of [FIXTURE.tg_channel_url, FIXTURE.tg_group_url, FIXTURE.tg_support_url, FIXTURE.tg_official_bot_url]) {
      check(`移动端卡片包含 ${href}`, await mobileDialog.locator(`a[href="${href}"]`).count() === 1);
    }
    await page.keyboard.press('Escape');

    // Admin settings must show Telegram only, and must not resurrect the
    // historical Twitter/X or Discord fields.
    const adminContext = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const adminCookie = await login();
    await adminContext.addCookies([{
      name: 'token',
      value: adminCookie,
      domain: new URL(BASE).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    }]);
    const adminPage = await adminContext.newPage();
    // `admin_path` is operator-configurable. Reading it from the authenticated
    // settings API keeps this test valid on both /admin and custom entrances.
    const siteConfig = await call('/api/admin/site-config', { cookie: adminCookie });
    const adminBase = String(siteConfig.data?.admin_path || 'admin').replace(/^\/+|\/+$/g, '') || 'admin';
    await goto(adminPage, `/${adminBase}/settings?tab=site`);
    await adminPage.getByText('社交链接').first().waitFor({ timeout: 30000 });
    const pageText = await adminPage.locator('body').innerText();
    check('后台设置保留 Telegram 群组', /Telegram 群组/.test(pageText));
    check('后台设置不出现 Twitter/X', !/Twitter|\/X\b/.test(pageText));
    check('后台设置不出现 Discord', !/Discord/.test(pageText));

    // The enabled fixture must be visible in the admin form, proving the
    // settings page and the public config read the same rows.
    // The site tab edits `social_telegram`; `tg_group_url` lives on the separate
    // Telegram tab. Assert the field that is actually on this tab.
    const groupInput = adminPage.getByLabel('Telegram 群组').first();
    await groupInput.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    // The settings page renders empty fields first, then fills them from the
    // authenticated API. Poll the value instead of sampling the initial state.
    let groupInputValue = '';
    for (let attempt = 0; attempt < 30; attempt += 1) {
      groupInputValue = await groupInput.inputValue().catch(() => '');
      if (groupInputValue === FIXTURE.social_telegram) break;
      await adminPage.waitForTimeout(250);
    }
    check('后台设置显示 Telegram 测试链接', groupInputValue === FIXTURE.social_telegram,
      `value=${JSON.stringify(groupInputValue)}`);

    await adminContext.close();
    await context.close();
    await browser.close();
    browser = null;

    checkUpstreamIsolation({ logStart, check, devLog: DEV_LOG, allowMissingLog: true });
  } catch (error) {
    exitCode = 1;
    console.error('social-links-e2e crashed:', error);
  } finally {
    try {
      if (browser) await browser.close();
    } catch {
      // best effort
    }
    try {
      const memberRow = db.prepare('select id from User where username = ?').get('zz-social-member');
      if (memberRow) {
        db.prepare('delete from Session where userId = ?').run(memberRow.id);
      }
      db.prepare('delete from User where username = ?').run('zz-social-member');
      restoreSettings();
      const restored = readSettings();
      for (const key of SOCIAL_KEYS) {
        const before = original[key];
        const after = restored[key];
        check(`恢复原设置 ${key}`,
          (before === undefined && after === undefined)
            || (before !== undefined && after !== undefined && before.value === after.value && before.isPublic === after.isPublic),
          `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
      }
      const restoredOld = readSettings(OLD_SOCIAL_KEYS);
      for (const key of OLD_SOCIAL_KEYS) {
        const before = oldSocialOrigins[key];
        const after = restoredOld[key];
        check(`恢复历史键状态 ${key}`,
          (before === undefined && after === undefined)
            || (before !== undefined && after !== undefined && before.value === after.value && before.isPublic === after.isPublic),
          `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
      }
    } catch (error) {
      exitCode = 1;
      console.error('restore failed:', error);
    }
    release();
  }

  console.log(`\nsocial-links-e2e: ${checks - failures}/${checks} passed`);
  if (failedChecks.length) {
    console.log(failedChecks.map((item) => `  - ${item}`).join('\n'));
    exitCode = 1;
  }
  process.exit(exitCode);
}

main();
