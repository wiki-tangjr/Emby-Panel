/**
 * Public auth parity and behaviour check.
 *
 * Covers login/signup/recovery across the supported locales, themes and
 * responsive breakpoints, then exercises both signup-email branches and a
 * real no-email registration. Runs one Chromium instance serially.
 */
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock,
  assertUpstreamBlocked,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';
import { gotoResilient } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');

const locales = ['zh', 'zh-TW', 'en', 'ko', 'ja'];
const themes = ['dark', 'light'];
const viewports = [
  { name: 'mobile', width: 390, height: 834 },
  { name: 'tablet', width: 834, height: 1112 },
  { name: 'desktop', width: 1440, height: 950 },
];
const paths = ['/login', '/signup', '/forgot-password'];
const languageMap = { zh: 'zh-CN', 'zh-TW': 'zh-TW', en: 'en', ko: 'ko', ja: 'ja' };
const settingKey = 'email_verification_required';
const savedSetting = db.prepare('select value, isPublic from SystemSetting where key = ?').get(settingKey);
const username = `zzap${String(Date.now()).slice(-9)}`.slice(0, 16);

let checks = 0;
let failures = 0;
let browser;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function setEmailVerification(value) {
  db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 0)
    on conflict(key) do update set value = excluded.value`).run(settingKey, String(value));
}

function restoreSetting() {
  if (savedSetting) {
    db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, ?)
      on conflict(key) do update set value = excluded.value, isPublic = excluded.isPublic`)
      .run(settingKey, savedSetting.value, savedSetting.isPublic);
  } else {
    db.prepare('delete from SystemSetting where key = ?').run(settingKey);
  }
}

function deleteUser() {
  const row = db.prepare('select id from User where username = ?').get(username);
  if (!row) return;
  for (const table of ['Session', 'SecurityFlow', 'SecurityChallenge', 'SecurityEvent', 'NotifyLog', 'Order']) {
    db.prepare(`delete from \`${table}\` where userId = ?`).run(row.id);
  }
  db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
  db.prepare('delete from User where id = ?').run(row.id);
}

async function hydrated(page) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await page.locator('form.public-account-form').waitFor({ timeout: 60000 });
    try {
      await page.waitForFunction(() => {
        const form = document.querySelector('form.public-account-form');
        const key = form && Object.keys(form).find((item) => item.startsWith('__reactProps$'));
        return Boolean(key && typeof form[key]?.onSubmit === 'function');
      }, undefined, { timeout: 25000 });
      return;
    } catch (error) {
      lastError = error;
      if (attempt === 2) break;
      console.log(`NOTE ${page.url()} 首次 hydration 探针超时，重新导航后复查`);
      await gotoResilient(page, page.url(), { waitUntil: 'domcontentloaded', timeout: 90000 }, { base: BASE });
    }
  }
  throw lastError;
}

async function newContext(viewport, locale = 'zh', theme = 'dark') {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addInitScript(({ localeValue, themeValue }) => {
    localStorage.setItem('site_locale', localeValue);
    localStorage.setItem('theme', themeValue);
  }, { localeValue: locale, themeValue: theme });
  return context;
}

async function runMatrix() {
  for (const viewport of viewports) {
    for (const theme of themes) {
      for (const locale of locales) {
        const context = await newContext(viewport, locale, theme);
        const page = await context.newPage();
        const badResponses = [];
        page.on('response', (response) => {
          if (response.status() >= 500) badResponses.push(`${response.status()} ${response.url()}`);
        });
        for (const path of paths) {
          await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
          await hydrated(page);
          const state = await page.evaluate(() => ({
            lang: document.documentElement.lang,
            light: document.documentElement.classList.contains('light'),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            formCount: document.querySelectorAll('form.public-account-form').length,
          }));
          check(`${viewport.name}/${theme}/${locale}${path} 页面与 lang`,
            state.formCount === 1 && state.lang === languageMap[locale], JSON.stringify(state));
          check(`${viewport.name}/${theme}/${locale}${path} 无横向溢出`, !state.overflow);
          check(`${viewport.name}/${theme}/${locale}${path} 主题生效`, state.light === (theme === 'light'));
        }
        check(`${viewport.name}/${theme}/${locale} 无 5xx`, badResponses.length === 0, badResponses.join(' | '));
        await context.close();
      }
    }
  }
}

async function runDisabledBranch() {
  setEmailVerification(false);
  const context = await newContext({ width: 390, height: 834 });
  const page = await context.newPage();
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle', timeout: 90000 });
  await hydrated(page);
  check('关闭邮箱验证时隐藏邮箱字段', await page.locator('#signup-email-local').count() === 0);
  check('关闭邮箱验证时隐藏验证码字段', await page.locator('#signup-email-code').count() === 0);
  check('邀请码保持六格', await page.locator('.public-account-code-input').count() === 6);

  const signupCopy = await page.evaluate(() => ({
    eyebrow: document.querySelector('.public-account-mobile-intro .public-account-eyebrow')?.textContent,
    title: document.querySelector('.public-account-mobile-intro h1')?.textContent,
    formTitle: document.querySelector('.public-account-form-heading h2')?.textContent,
    points: [...document.querySelectorAll('.public-account-points p')].map((element) => element.textContent),
  }));
  const publicConfig = await page.request.get(`${BASE}/api/public/config`).then((response) => response.json());
  const configuredBrand = String(publicConfig.site_name || '视屿影业').trim();
  check('注册页沿用上游统一账户标题与卖点',
    signupCopy.eyebrow === `${configuredBrand} ACCOUNT`
      && signupCopy.title === `创建${configuredBrand}账户`
      && signupCopy.formTitle === signupCopy.title
      && signupCopy.points.join('|') === '简洁直达的账户流程|稳定、安全的访问体验|面向流媒体业务的统一账户体系',
    JSON.stringify(signupCopy));

  const inviteStyle = await page.locator('.public-account-code-input').first().evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      height: rect.height,
      radius: style.borderRadius,
      fontSize: style.fontSize,
      padding: style.padding,
      gap: getComputedStyle(element.parentElement).gap,
      background: style.backgroundColor,
      boxShadow: style.boxShadow,
    };
  });
  check('移动邀请码格几何对齐上游',
    inviteStyle.height === 44 && inviteStyle.radius === '17.6px'
      && inviteStyle.fontSize === '16px' && inviteStyle.padding === '0px' && inviteStyle.gap === '8px',
    JSON.stringify(inviteStyle));
  check('邀请码格使用上游 5% 前景底色且无阴影',
    inviteStyle.background.includes('/ 0.05)') && inviteStyle.boxShadow === 'none', JSON.stringify(inviteStyle));

  const firstCell = page.locator('.public-account-code-input').first();
  await firstCell.hover();
  await page.waitForTimeout(220);
  const inviteHover = await firstCell.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, transform: style.transform, boxShadow: style.boxShadow };
  });
  check('邀请码格悬停不位移且保持上游底色',
    inviteHover.background.includes('/ 0.05)')
      && inviteHover.transform === 'none' && inviteHover.boxShadow === 'none',
    JSON.stringify(inviteHover));
  await firstCell.focus();
  await page.waitForTimeout(220);
  const inviteFocus = await firstCell.evaluate((element) => {
    const style = getComputedStyle(element);
    return { border: style.borderColor, transform: style.transform, boxShadow: style.boxShadow };
  });
  check('邀请码格聚焦使用上游 primary 环且不位移',
    inviteFocus.border.includes('/ 0.8)')
      && inviteFocus.transform === 'none' && inviteFocus.boxShadow.includes('2px'),
    JSON.stringify(inviteFocus));

  const signupFooter = await page.locator('.public-account-form-content > div:last-child').evaluate((element) => {
    const style = getComputedStyle(element);
    return { textAlign: style.textAlign, lineHeight: style.lineHeight, color: style.color };
  });
  check('注册页脚左对齐并使用上游 muted 文本',
    signupFooter.textAlign === 'start' && signupFooter.lineHeight === '21px'
      && signupFooter.color.includes('0.72'), JSON.stringify(signupFooter));

  const cells = page.locator('.public-account-code-input');
  await cells.nth(0).fill('a');
  await cells.nth(1).pressSequentially('b');
  check('邀请码输入自动大写', (await cells.nth(0).inputValue()) === 'A' && (await cells.nth(1).inputValue()) === 'B');
  // Start the real registration from a fresh hydrated form so the keyboard
  // assertion cannot leave React's invite-code state in the submission.
  await page.reload({ waitUntil: 'networkidle', timeout: 90000 });
  await hydrated(page);

  await page.locator('#signup-username').fill(username);
  await page.locator('#signup-password').fill('Auth2026!pass');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname.startsWith('/user'), { timeout: 90000 });
  const user = db.prepare('select email from User where username = ?').get(username);
  check('浏览器无邮箱注册成功', Boolean(user));
  check('浏览器无邮箱注册写入 null', user?.email == null);
  await context.close();
}

async function runEnabledBranch() {
  setEmailVerification(true);
  const context = await newContext({ width: 1440, height: 950 });
  const page = await context.newPage();
  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle', timeout: 90000 });
  await hydrated(page);
  check('开启邮箱验证时显示邮箱字段', await page.locator('#signup-email-local').count() === 1);
  check('开启邮箱验证时显示验证码字段', await page.locator('#signup-email-code').count() === 1);
  check('邮箱与验证码字段保持 required',
    await page.locator('#signup-email-local').getAttribute('required') !== null &&
    await page.locator('#signup-email-code').getAttribute('required') !== null);

  const submitStyle = await page.locator('button[type="submit"]').evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, border: style.borderColor };
  });
  check('主提交按钮使用上游 input 语义底色', submitStyle.background.includes('0.31'), JSON.stringify(submitStyle));

  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle', timeout: 90000 });
  await hydrated(page);
  check('登录输入字号为 16px', await page.locator('#login-username').evaluate((el) => getComputedStyle(el).fontSize) === '16px');
  const loginFooter = await page.locator('.public-account-form-content > div:last-child').evaluate((element) => {
    const style = getComputedStyle(element);
    return { textAlign: style.textAlign, fontSize: style.fontSize, lineHeight: style.lineHeight, color: style.color };
  });
  check('登录页脚左对齐并使用上游 muted 文本',
    loginFooter.textAlign === 'start' && loginFooter.fontSize === '14px'
      && loginFooter.lineHeight === '21px' && loginFooter.color.includes('0.72'),
    JSON.stringify(loginFooter));

  await page.goto(`${BASE}/forgot-password`, { waitUntil: 'networkidle', timeout: 90000 });
  await hydrated(page);
  check('恢复方式卡圆角对齐上游', await page.locator('.public-account-recovery-choice').first().evaluate((el) => getComputedStyle(el).borderRadius) === '21.6px');
  const forgotStyles = await page.evaluate(() => {
    const input = getComputedStyle(document.querySelector('#recovery-username'));
    const submit = getComputedStyle(document.querySelector('.public-account-recovery-submit'));
    const active = getComputedStyle(document.querySelector('.public-account-recovery-choice.is-active'));
    const card = getComputedStyle(document.querySelector('.public-account-card'));
    return {
      inputBorderWidth: input.borderWidth,
      inputBackground: input.backgroundColor,
      submitBackground: submit.backgroundColor,
      choiceDisplay: active.display,
      choicePadding: active.padding,
      cardRadius: card.borderRadius,
    };
  });
  check('找回输入框保留上游 1px 边框', forgotStyles.inputBorderWidth === '1px', JSON.stringify(forgotStyles));
  check('找回提交按钮与输入框使用同一语义底色',
    forgotStyles.submitBackground === forgotStyles.inputBackground, JSON.stringify(forgotStyles));
  check('恢复方式卡使用上游流式布局与 16px 内边距',
    forgotStyles.choiceDisplay === 'block' && forgotStyles.choicePadding === '16px', JSON.stringify(forgotStyles));
  check('恢复面板使用上游 1.6rem 圆角', forgotStyles.cardRadius === '25.6px', JSON.stringify(forgotStyles));
  const inactiveChoice = page.locator('.public-account-recovery-choice:not(.is-active)');
  await inactiveChoice.hover();
  await page.waitForTimeout(220);
  const choiceHover = await inactiveChoice.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, transform: style.transform };
  });
  check('未选恢复方式悬停使用上游中性底色且不位移',
    choiceHover.background.includes('0.27') && choiceHover.transform === 'none', JSON.stringify(choiceHover));
  const recoverySubmit = page.locator('.public-account-recovery-submit');
  await recoverySubmit.hover();
  await page.waitForTimeout(220);
  const submitHover = await recoverySubmit.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, transform: style.transform };
  });
  check('找回提交按钮悬停只提高上游 input 底色且不位移',
    submitHover.background.includes('0.31') && submitHover.background.includes('/ 0.5)')
      && submitHover.transform === 'none', JSON.stringify(submitHover));
  await page.setViewportSize({ width: 390, height: 834 });
  await inactiveChoice.click();
  const totpMobile = await page.evaluate(() => {
    const card = document.querySelector('.public-account-card');
    const panel = document.querySelector('.public-account-recovery-totp-choice');
    const actions = document.querySelector('.public-account-recovery-totp-actions');
    const buttons = [...actions.querySelectorAll('button')].map((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, width: element.getBoundingClientRect().width };
    });
    const cardRect = card.getBoundingClientRect();
    const panelStyle = getComputedStyle(panel);
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      card: { top: cardRect.top, left: cardRect.left, width: cardRect.width },
      panelRadius: panelStyle.borderRadius,
      panelPadding: panelStyle.padding,
      actionColumns: getComputedStyle(actions).gridTemplateColumns,
      buttons,
    };
  });
  check('移动找回卡与 TOTP 面板位置尺寸对齐上游',
    totpMobile.card.top === 32 && totpMobile.card.left === 16 && totpMobile.card.width === 358
      && totpMobile.panelRadius === '21.6px' && totpMobile.panelPadding === '16px',
    JSON.stringify(totpMobile));
  check('移动 TOTP 操作保持单列且无横向溢出',
    !totpMobile.actionColumns.includes(' ') && totpMobile.overflow <= 0, JSON.stringify(totpMobile));
  check('TOTP 当前密码选项使用上游 secondary/input 状态色',
    totpMobile.buttons[0]?.background.includes('0.28')
      && totpMobile.buttons[1]?.background.includes('0.31'), JSON.stringify(totpMobile));
  await page.evaluate(() => localStorage.setItem('theme', 'light'));
  await page.reload({ waitUntil: 'networkidle', timeout: 90000 });
  await hydrated(page);
  await page.locator('.public-account-recovery-choice:not(.is-active)').click();
  const lightTotpButtons = await page.locator('.public-account-recovery-totp-actions button').evaluateAll(
    (elements) => elements.map((element) => {
      const style = getComputedStyle(element);
      return { selected: element.classList.contains('is-selected'), background: style.backgroundColor };
    }),
  );
  check('浅色 TOTP 选中态与未选中态保持可辨',
    lightTotpButtons[0]?.selected
      && lightTotpButtons[0]?.background !== lightTotpButtons[1]?.background,
    JSON.stringify(lightTotpButtons));
  await context.close();
}

async function main() {
  const release = acquireUpstreamBlock('auth-public-parity-check');
  process.on('exit', release);
  assertUpstreamBlocked();
  const logStart = logMark();
  deleteUser();
  setEmailVerification(false);
  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  await runMatrix();
  await runDisabledBranch();
  await runEnabledBranch();
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });
  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  return failures ? 1 : 0;
}

async function finish(code) {
  await browser?.close().catch(() => undefined);
  restoreSetting();
  deleteUser();
  db.close();
  process.exit(code);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => finish(130));
}

main().then(finish).catch((error) => {
  console.error(error);
  finish(1);
});
