#!/usr/bin/env node
/** Native transition interruption regression. No accounts or database writes. */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
let checks = 0, failures = 0;
function check(name, pass) { checks++; if (!pass) failures++; console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}`); }
const browser = await chromium.launch({ executablePath: EXE, args: ['--disable-gpu', '--no-proxy-server'] });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // Use the browser's real transition and skip it before its animation starts.
  // The product must still execute the DOM callback and handle ready rejection.
  await context.addInitScript(() => {
    localStorage.setItem('site_locale', 'zh');
    localStorage.setItem('theme', 'dark');
    const native = document.startViewTransition?.bind(document);
    window.transitionProbe = { count: 0, skip: false, skipped: 0 };
    if (native) document.startViewTransition = (...args) => {
      window.transitionProbe.count++;
      const transition = native(...args);
      if (window.transitionProbe.skip) { window.transitionProbe.skipped++; transition.skipTransition(); }
      return transition;
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 90000 });
  await page.evaluate(() => { window.transitionProbe.skip = true; });
  await page.locator('button.theme-toggle-button[title="切换到亮色主题"]:visible').click();
  await page.waitForFunction(() => document.documentElement.classList.contains('light') && !document.documentElement.classList.contains('theme-vt'));
  check('跳过主题动画仍正确更新主题并移除过渡标记', true);
  check('确实中断原生主题动画', await page.evaluate(() => window.transitionProbe.skipped === 1));
  // Replace a still-pending transition before its 420ms animation finishes.
  // The new control is a single toggle, so wait for React to publish its new
  // action label before clicking it back to the final light state.
  await page.locator('button.theme-toggle-button[title="切换到暗色主题"]:visible').click();
  await page.locator('button.theme-toggle-button[title="切换到亮色主题"]:visible').waitFor();
  await page.locator('button.theme-toggle-button[title="切换到亮色主题"]:visible').click();
  await page.waitForFunction(() => window.transitionProbe.skipped === 3 && !document.documentElement.classList.contains('theme-vt'));
  check('快速切换以最后一次选择为准', await page.locator('html').evaluate(el => el.classList.contains('light')));
  await page.keyboard.press('Escape');
  const docs = page.locator('header nav a[href="/docs"]');
  if (await docs.count() !== 1) throw new Error('The local documentation navigation is required for this fixture');
  await docs.click();
  await page.waitForURL('**/docs', { timeout: 90000 });
  await page.locator('.docs-page').waitFor({ timeout: 90000 });
  check('跳过路由动画仍能进入文档页面', true);
  check('确实中断原生路由动画', await page.evaluate(() => window.transitionProbe.skipped === 4));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const count = await page.evaluate(() => window.transitionProbe.count);
  await page.locator('button.theme-toggle-button[title="切换到暗色主题"]:visible').click();
  check('减少动态效果模式直接切换主题', await page.evaluate(n => document.documentElement.classList.contains('dark') && window.transitionProbe.count === n, count));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.startViewTransition = undefined; });
  await page.locator('button.theme-toggle-button[title="切换到亮色主题"]:visible').click();
  check('不支持过渡 API 时仍可切换主题', await page.locator('html').evaluate(el => el.classList.contains('light')));
  // One event-loop turn allows the browser to emit any unhandled rejections.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check('全部中断与降级路径零浏览器异常', errors.length === 0);
  if (errors.length) console.log(errors);
} catch (error) { failures++; console.error(error); }
finally { await browser.close(); console.log(`${failures ? 'FAILED' : 'ALL GREEN'} ${checks - failures}/${checks}`); if (failures) process.exitCode = 1; }
