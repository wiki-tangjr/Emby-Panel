#!/usr/bin/env node
/**
 * Pricing page parity and CTA regression check.
 *
 * One browser/context/page runs serially so this check stays cheap and does not
 * create concurrent writes against the development SQLite database.
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';

const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';
const USERNAME = process.env.PRICING_CHECK_USER || 'zz-pricing-ui';
const PASSWORD = process.env.PRICING_CHECK_PASS || 'PricingCheck2026!';
const EMAIL = `${USERNAME}@t.local`;
const LOCALES = [
  ['zh', '选择适合你的方案'],
  ['zh-TW', '選擇適合你的方案'],
  ['en', 'Choose your way to watch'],
  ['ko', '나에게 맞는 요금제 선택'],
  ['ja', 'あなたに合うプランを選ぶ'],
];
const VIEWPORTS = [
  [390, 844],
  [834, 900],
  [1440, 900],
];
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
let checks = 0;
let failures = 0;
const failed = [];
let browser;
let releaseUpstream;
let logStart = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    failed.push(`${name}${detail ? ` :: ${detail}` : ''}`);
  }
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function cleanupUser() {
  const row = db.prepare('select id from User where username = ?').get(USERNAME);
  if (row) {
    for (const table of ['Session', 'SecurityFlow', 'NotifyLog', 'MediaFavorite', 'MediaPlaybackState', 'SpeedTestSession']) {
      try { db.prepare(`delete from ${table} where userId = ?`).run(row.id); } catch { /* optional table in old fixtures */ }
    }
    try { db.prepare('delete from InviteCode where ownerId = ?').run(row.id); } catch { /* optional relation */ }
    db.prepare('delete from User where id = ?').run(row.id);
  }
  db.prepare('delete from VerificationCode where email = ?').run(EMAIL);
}

function seedUser() {
  cleanupUser();
  const plan = db.prepare('select id from Plan order by id limit 1').get();
  const planId = plan ? Number(plan.id) : null;
  const now = Date.now();
  db.prepare(`
    insert into User (username, email, password, plainPassword, role, balance,
      commissionBalance, planId, trafficUsed, trafficLimit, expireDate,
      autoRenew, createdAt, updatedAt)
    values (?, ?, ?, ?, 'user', 0, 0, ?, 0, 700, ?, 0, ?, ?)
  `).run(
    USERNAME,
    EMAIL,
    bcrypt.hashSync(PASSWORD, 8),
    PASSWORD,
    planId,
    now + 365 * 24 * 60 * 60 * 1000,
    now,
    now,
  );
}

async function chooseLocale(page, locale, expectedTitle) {
  await page.evaluate((value) => localStorage.setItem('site_locale', value), locale);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.locator('.pricing-page').waitFor({ timeout: 90000 });
  await page.waitForFunction(
    (title) => document.querySelector('.pricing-intro h1')?.textContent?.trim() === title,
    expectedTitle,
    { timeout: 30000 },
  );
  await page.waitForLoadState('load', { timeout: 30000 }).catch(() => undefined);
  // A matching SSR title does not prove that React has attached handlers yet.
  await page.waitForTimeout(300);
}

async function openCompactControls(page, width) {
  if (width <= 767) {
    const mobileMenu = page.locator('.site-mobile-sheet[role="dialog"]');
    if (!await mobileMenu.isVisible().catch(() => false)) {
      const trigger = page.locator('button.site-mobile-trigger:visible');
      await trigger.click();
      try {
        await mobileMenu.waitFor({ state: 'visible', timeout: 2000 });
      } catch {
        // Next dev can finish SSR before the client chunk hydrates. If the first
        // click was discarded, retry only after proving the sheet never opened.
        await page.waitForTimeout(300);
        await trigger.click();
        await mobileMenu.waitFor({ state: 'visible', timeout: 30000 });
      }
    }
    return mobileMenu;
  }
  return null;
}

async function setTheme(page, width, theme) {
  const dialog = await openCompactControls(page, width);
  const currentTheme = await page.evaluate(() => {
    const root = document.documentElement;
    return root.classList.contains('dark') ? 'dark' : root.classList.contains('light') ? 'light' : null;
  });

  if (currentTheme !== theme) {
    const controls = dialog || page;
    // The compact drawer is still settling when its contents first become visible.
    // Re-resolve the locator after each render and treat a detached click as
    // successful when the requested theme has already been applied.
    await page.waitForTimeout(250);
    let clicked = false;
    let lastError;
    for (let attempt = 0; attempt < 3 && !clicked; attempt += 1) {
      const button = controls.locator('button.theme-toggle-button:visible').first();
      try {
        await button.waitFor({ state: 'visible', timeout: 30000 });
        await button.click({ timeout: 10000 });
        clicked = true;
      } catch (error) {
        lastError = error;
        const applied = await page.evaluate((value) => document.documentElement.classList.contains(value), theme);
        if (applied) {
          clicked = true;
          break;
        }
        if (attempt < 2) await page.waitForTimeout(250);
      }
    }
    if (!clicked) throw lastError;
  }

  await page.waitForFunction(
    (value) => {
      const root = document.documentElement;
      return root.classList.contains(value) && !root.classList.contains('theme-vt');
    },
    theme,
    { timeout: 30000 },
  );
  if (dialog) {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 30000 }).catch(() => undefined);
  }
}

async function assertPage(page, width, locale, expectedTitle) {
  const actualTitle = (await page.locator('h1').first().innerText()).trim();
  check(`${locale}/${width} 标题正确`, actualTitle === expectedTitle, actualTitle);
  const configuredPlanCount = await page.evaluate(async () => {
    const response = await fetch('/api/public/plans', { cache: 'no-store' });
    if (!response.ok) return null;
    const payload = await response.json();
    return Array.isArray(payload) ? payload.length : null;
  });
  const cards = page.locator('section.pricing-plans article');
  const cardCount = await cards.count();
  const ctas = page.locator('section.pricing-plans a');
  const ctaCount = await ctas.count();
  check(`${locale}/${width} 公开套餐配置可用`, configuredPlanCount !== null && configuredPlanCount > 0, String(configuredPlanCount));
  check(`${locale}/${width} 配置驱动的套餐 CTA`, configuredPlanCount !== null && cardCount === configuredPlanCount && ctaCount === configuredPlanCount, `cards=${cardCount}, ctas=${ctaCount}, configured=${configuredPlanCount}`);
  const hrefs = await ctas.evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  check(`${locale}/${width} 游客 CTA 带回跳`, hrefs.every((href) => href === '/login?redirect=/user/subscription/plans'), JSON.stringify(hrefs));
  const overflow = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    body: document.body.scrollWidth - document.body.clientWidth,
  }));
  check(`${locale}/${width} 无横向溢出`, overflow.doc <= 1 && overflow.body <= 1, JSON.stringify(overflow));
  const accent = await page.locator('section.pricing-plans .text-primary').first().evaluate((node) => getComputedStyle(node).color);
  check(`${locale}/${width} accent 可见`, accent !== 'rgba(0, 0, 0, 0)' && accent !== 'rgb(255, 255, 255)', accent);
}

async function assertHoverStates(page) {
  const card = page.locator('section.pricing-plans article').first();
  const beforeCard = await card.evaluate((node) => getComputedStyle(node).translate);
  await card.hover();
  await page.waitForTimeout(240);
  const afterCard = await card.evaluate((node) => getComputedStyle(node).translate);
  check('套餐卡悬停会上移', beforeCard !== afterCard, `${beforeCard} -> ${afterCard}`);

  const cta = page.locator('section.pricing-plans a').first();
  const visualSignature = (node) => {
    const style = getComputedStyle(node);
    return [style.borderColor, style.backgroundColor, style.color, style.transform, style.translate, style.boxShadow].join('|');
  };
  const beforeButton = await cta.evaluate(visualSignature);
  await cta.hover();
  await page.waitForFunction((before) => {
    const node = document.querySelector('section.pricing-plans a');
    if (!node) return false;
    const style = getComputedStyle(node);
    const current = [style.borderColor, style.backgroundColor, style.color, style.transform, style.translate, style.boxShadow].join('|');
    return current !== before;
  }, beforeButton, { timeout: 3000 });
  const afterButton = await cta.evaluate(visualSignature);
  check('套餐 CTA 悬停有视觉反馈', beforeButton !== afterButton, `${beforeButton} -> ${afterButton}`);

  const faq = page.locator('.pricing-faq-item').first();
  const beforeFaq = await faq.evaluate((node) => getComputedStyle(node).borderColor);
  await faq.hover();
  await page.waitForTimeout(240);
  const afterFaq = await faq.evaluate((node) => getComputedStyle(node).borderColor);
  check('FAQ 悬停有边框反馈', beforeFaq !== afterFaq, `${beforeFaq} -> ${afterFaq}`);
}

async function main() {
  releaseUpstream = acquireUpstreamBlock('pricing-parity-check');
  assertUpstreamBlocked();
  logStart = logMark(DEV_LOG);
  cleanupUser();
  seedUser();
  const context = await (browser = await chromium.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-proxy-server', '--no-sandbox'],
  })).newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const consoleErrors = [];
  const requestFailures = [];
  const badResponses = [];
  const upstreamHits = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const source = message.location().url || '';
    if (source.endsWith('/api/auth/me') && /401|Failed to load resource/.test(message.text())) return;
    consoleErrors.push(`${message.text()}${source ? ` @ ${source}` : ''}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText || '';
    // Page reloads and CTA navigation intentionally cancel the old document's
    // RSC, profile and config fetches. Keep transport failures, not cancellations.
    if (failure === 'net::ERR_ABORTED') return;
    requestFailures.push(`${request.method()} ${request.url()} ${failure}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 500) badResponses.push(`${response.status()} ${response.url()}`);
    if (/uhdnow\.com|\/owner\/member/.test(response.url())) upstreamHits.push(response.url());
  });

  try {
    for (const [width, height] of VIEWPORTS) {
      await page.setViewportSize({ width, height });
      for (const [locale, expectedTitle] of LOCALES) {
        await page.goto(`${BASE}/pricing`, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await page.locator('.pricing-page').waitFor({ timeout: 90000 });
        await chooseLocale(page, locale, expectedTitle);
        await assertPage(page, width, locale, expectedTitle);
        await setTheme(page, width, 'light');
        const lightAccent = await page.locator('section.pricing-plans .text-primary').first().evaluate((node) => getComputedStyle(node).color);
        check(`${locale}/${width} 亮色主题蓝色 accent`, /45, 99, 158/.test(lightAccent), lightAccent);
        await setTheme(page, width, 'dark');
        const darkAccent = await page.locator('section.pricing-plans .text-primary').first().evaluate((node) => getComputedStyle(node).color);
        check(`${locale}/${width} 暗色主题蓝色 accent`, /130, 179, 255/.test(darkAccent), darkAccent);
        if (width === 1440 && locale === 'zh') await assertHoverStates(page);
      }
    }

    await page.goto(`${BASE}/pricing`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await chooseLocale(page, 'zh', '选择适合你的方案');
    const guestCta = page.locator('section.pricing-plans a').first();
    await guestCta.click();
    await page.waitForURL((url) => url.pathname === '/login' && url.searchParams.get('redirect') === '/user/subscription/plans', { timeout: 90000 });
    check('游客点击 CTA 进入登录并保留回跳', true, page.url());

    await page.getByRole('textbox', { name: '用户名', exact: true }).fill(USERNAME);
    await page.getByRole('textbox', { name: '密码', exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/user/subscription/plans', { timeout: 90000 });
    check('定价专项临时账号真实表单登录并按 redirect 回跳', true, page.url());
    await page.goto(`${BASE}/pricing`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.locator('.pricing-page').waitFor({ timeout: 90000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('section.pricing-plans a'))
      .every((link) => link.getAttribute('href') === '/user/subscription/plans'), null, { timeout: 30000 });
    const signedInHrefs = await page.locator('section.pricing-plans a').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    check('登录用户套餐 CTA 进入订阅套餐', signedInHrefs.length > 0 && signedInHrefs.every((href) => href === '/user/subscription/plans'), JSON.stringify(signedInHrefs));
    await page.locator('section.pricing-plans a').first().click();
    await page.waitForURL((url) => url.pathname === '/user/subscription/plans', { timeout: 90000 });
    check('登录用户点击 CTA 打开订阅套餐页', new URL(page.url()).pathname === '/user/subscription/plans', page.url());
  } finally {
    await browser?.close();
    cleanupUser();
    if (releaseUpstream) releaseUpstream();
    checkUpstreamIsolation({ logStart, check, requireTrace: false, devLog: DEV_LOG, allowMissingLog: true });
  }
  check('浏览器无 console error', consoleErrors.length === 0, consoleErrors.slice(0, 4).join(' | '));
  check('浏览器无请求失败', requestFailures.length === 0, requestFailures.slice(0, 4).join(' | '));
  check('浏览器无 5xx', badResponses.length === 0, badResponses.slice(0, 4).join(' | '));
  check('浏览器零上游触达', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));
  if (failures) {
    console.error(`FAILED ${checks - failures}/${checks}`);
    for (const item of failed) console.error(`  ${item}`);
    process.exitCode = 1;
  } else {
    console.log(`ALL GREEN ${checks}/${checks}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
