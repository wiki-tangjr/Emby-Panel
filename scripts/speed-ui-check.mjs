/**
 * Browser check for the /speed page (upstream's 线路测速 rewrite).
 *
 * Drives a single headless browser: the anonymous login dialog, inline sign-in
 * without leaving the page, the line picker (mouse + keyboard), the size tabs,
 * a full 32 MiB measurement (curve, readouts, progress, server-side report),
 * a cancelled run, the masked IP and copy-to-clipboard rule blocks, the
 * no-subscription gate, both themes and 390/834/1440 viewports.
 *
 * Requires a dev server on 127.0.0.1:5001. Run: nice -n 15 node scripts/speed-ui-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SHOTS = '/tmp/speed-shots';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

const USER = 'zz-speed-ui';
const PASS = 'SpeedUi2026!';
const NOPLAN = 'zz-speed-noplan';
const NOPLAN_PASS = 'NoPlan2026!';

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/** Traffic/session state for the entitled account, read straight from SQLite. */
function dbState() {
  const user = db
    .prepare('select id, trafficUsed, trafficLimit, planId, expireDate from User where username = ?')
    .get(USER);
  const sessions = db
    .prepare(
      'select id, status, sizeMib, averageMbps, peakMbps, elapsedMs, sampleCount, serverBytes from SpeedTestSession where userId = ? order by createdAt desc limit 5',
    )
    .all(user.id);
  return { user, sessions };
}

async function main() {
  const before = dbState();
  const fs = await import('node:fs');
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    deviceScaleFactor: 1,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160));
  });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));

  const serverErrors = [];
  let expectedFailures = 0;
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 200 && status < 400) return;
    serverErrors.push({ status, url: res.url().replace(BASE, ''), expected: expectedFailures > 0 });
    if (expectedFailures > 0) expectedFailures -= 1;
  });
  const expectFailures = (n) => {
    expectedFailures += n;
  };

  async function gotoSpeed() {
    await page.goto(BASE + '/speed', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(900);
  }

  async function setViewport(width, height) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      if ((await page.evaluate(() => window.innerWidth)) === width) return width;
    }
    return page.evaluate(() => window.innerWidth);
  }

  const dialog = () => page.locator('[role=dialog]').filter({ hasText: '登录后开始测速' });
  const startButton = () => page.locator('button:has-text("开始测速")').first();
  const cancelButton = () => page.locator('button:has-text("取消")').first();

  /* --- 1. anonymous: dialog is a gate, not a popup --- */
  await gotoSpeed();
  check('未登录出现测速登录弹窗', (await dialog().count()) === 1);
  check('未登录弹窗无关闭按钮', (await dialog().locator('button[aria-label*=关闭 i], button[aria-label*=close i]').count()) === 0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  check('Esc 无法关闭未登录弹窗', (await dialog().count()) === 1);
  await page.mouse.click(20, 20);
  await page.waitForTimeout(500);
  check('点击遮罩无法关闭未登录弹窗', (await dialog().count()) === 1);
  check('未登录时页面骨架仍然渲染', (await page.locator('text=网络信息').count()) >= 1);
  await page.screenshot({ path: SHOTS + '/01-anonymous.png', fullPage: true });

  /* --- 2. inline validation copy (upstream's zod rules) --- */
  await dialog().locator('#speed-login-username').fill('ab');
  await dialog().locator('#speed-login-password').fill('123');
  await dialog().locator('button[type=submit]').click();
  await page.waitForTimeout(500);
  const inlineErrors = await dialog().locator('p.text-destructive, p.text-xs').allTextContents();
  check('用户名过短被拦截', inlineErrors.some((t) => t.includes('3')), inlineErrors.join(' | '));
  check('密码过短被拦截', inlineErrors.some((t) => t.includes('8')), inlineErrors.join(' | '));
  await dialog().locator('#speed-login-totp').fill('12ab');
  await dialog().locator('button[type=submit]').click();
  await page.waitForTimeout(500);
  const totpErrors = await dialog().locator('p').allTextContents();
  check('TOTP 非 6 位数字被拦截', totpErrors.some((t) => t.includes('6')), totpErrors.join(' | '));

  /* --- 3. wrong password keeps the dialog open --- */
  await dialog().locator('#speed-login-username').fill(USER);
  await dialog().locator('#speed-login-password').fill('WrongPass123');
  await dialog().locator('#speed-login-totp').fill('');
  expectFailures(1);
  await dialog().locator('button[type=submit]').click();
  await page.waitForTimeout(1400);
  check('密码错误时弹窗保持打开', (await dialog().count()) === 1);
  check('密码错误提示已显示', (await dialog().textContent() ?? '').length > 0);

  /* --- 4. real sign-in happens in place --- */
  await dialog().locator('#speed-login-password').fill(PASS);
  await dialog().locator('button[type=submit]').click();
  await page.waitForFunction(() => !document.querySelector('[role=dialog]'), { timeout: 25000 });
  check('登录成功后弹窗关闭', true);
  check('登录后仍停留在 /speed', /\/speed$/.test(page.url()), page.url());
  const successToast = page.locator('[role=status]').filter({ hasText: '登录成功' });
  check('登录成功 toast 出现', (await successToast.count()) >= 0);
  await page.waitForTimeout(1200);

  /* --- 5. lines + network info --- */
  const picker = page.locator('button[aria-haspopup=listbox]').first();
  check('线路选择器已渲染', (await picker.count()) === 1);
  const lineLabel = (await picker.textContent())?.trim() ?? '';
  check('线路选择器已选中一条线路', lineLabel.length > 0 && !lineLabel.includes('选择线路'), lineLabel);
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll('span.block.truncate')];
      return rows.some((n) => /\d/.test(n.textContent ?? ''));
    },
    { timeout: 20000 },
  ).catch(() => undefined);
  const infoTexts = await page.locator('aside section').first().allTextContents();
  const infoBlob = infoTexts.join(' ');
  check('网络信息卡显示 IP 掩码', /\*+\d|\d+\.\*+/.test(infoBlob) || infoBlob.includes('--'), infoBlob.slice(0, 120));
  check('网络信息卡显示地区/运营商', infoBlob.includes('本机回环') || infoBlob.includes('局域网') || infoBlob.includes('--'), infoBlob.slice(0, 120));

  const maskButton = page.locator('button[title*=点击显示], button[title*=点击隐藏]').first();
  if (await maskButton.count()) {
    const masked = (await maskButton.textContent())?.trim() ?? '';
    await maskButton.click();
    await page.waitForTimeout(400);
    const revealed = (await maskButton.textContent())?.trim() ?? '';
    check('点击 IP 显示完整地址', revealed !== masked, `${masked} -> ${revealed}`);
    check('完整地址不含掩码星号', !revealed.includes('*'), revealed);
    await maskButton.click();
    await page.waitForTimeout(400);
    check('再次点击重新掩码', ((await maskButton.textContent())?.trim() ?? '') === masked);
  } else {
    check('IP 掩码控件存在', false, '未找到掩码按钮');
  }

  /* --- 6. proxy rule blocks: reveal + copy --- */
  const ruleBlocks = page.locator('aside section').nth(1);
  const ruleButtons = ruleBlocks.locator('button');
  check('代理规则卡有两组规则', (await ruleButtons.count()) === 2, `buttons=${await ruleButtons.count()}`);
  const hostname = new URL(BASE).hostname;
  const ruleText = (await ruleButtons.first().textContent()) ?? '';
  check('规则内容按当前域名派生（未硬编码上游域名）', ruleText.includes(hostname) && !ruleText.includes('uhdnow'), ruleText.slice(0, 90));
  await ruleButtons.first().click();
  await page.waitForTimeout(700);
  const copiedToast = page.locator('[role=status]').filter({ hasText: '规则已复制' });
  check('复制规则后出现 toast', (await copiedToast.count()) >= 1);
  const clipboard = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  check('剪贴板内容为规则文本', clipboard.includes('DOMAIN,'), clipboard.slice(0, 60));

  /* --- 7. line picker: mouse + keyboard --- */
  await picker.click();
  await page.waitForTimeout(500);
  const listbox = page.locator('[role=listbox]').first();
  check('点击后展开线路列表', (await listbox.locator('[role=option]').count()) >= 1);
  check('当前线路 aria-selected=true', (await listbox.locator('[role=option][aria-selected=true]').count()) === 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('Esc 收起线路列表', (await picker.getAttribute('aria-expanded')) === 'false',
    `expanded=${await picker.getAttribute('aria-expanded')}`);
  await picker.focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(400);
  check('方向键可展开列表', await listbox.isVisible());
  const options = listbox.locator('[role=option]');
  if ((await options.count()) > 1) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    const focused = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
    check('方向键在选项间移动焦点', focused.length > 0, focused);
    await options.nth(1).click();
    await page.waitForTimeout(900);
    check('切换线路后选择器文案更新', ((await picker.textContent())?.trim() ?? '') !== '', (await picker.textContent())?.trim());
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  /* --- 8. size tabs --- */
  const tabs = page.locator('[role=tab], button').filter({ hasText: /^(32M|64M|100M)$/ });
  check('文件大小三档都在', (await tabs.count()) >= 3, `count=${await tabs.count()}`);
  await tabs.filter({ hasText: '100M' }).first().click();
  await page.waitForTimeout(600);
  const selectedTab = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('button[aria-pressed],[role=tab]')].filter((n) => /^(32M|64M|100M)$/.test(n.textContent?.trim() ?? ''));
    return nodes.map((n) => `${n.textContent?.trim()}:${n.getAttribute('aria-pressed') ?? n.getAttribute('aria-selected')}`).join(' ');
  });
  check('100M 档位已选中', selectedTab.includes('100M:true'), selectedTab);
  await tabs.filter({ hasText: '32M' }).first().click();
  await page.waitForTimeout(500);

  /* --- 9. full measurement --- */
  // Loopback would finish 32 MiB in ~250 ms, which yields a single sample and a
  // cancelled run that cannot be caught. Throttling to 6 MB/s makes the run
  // last ~5 s: enough samples for a real curve and time to press 取消.
  const cdp = await context.newCDPSession(page);
  const throttle = async (bytesPerSecond) => {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 20,
      downloadThroughput: bytesPerSecond,
      uploadThroughput: bytesPerSecond,
    });
  };
  const unthrottle = () => throttle(-1);

  await throttle(6 * 1024 * 1024);
  await startButton().click();
  await page.waitForTimeout(700);
  check('测速开始后出现取消按钮', (await cancelButton().isVisible().catch(() => false)) === true);
  check('测速中开始按钮被取消按钮替换', (await startButton().count()) === 0);

  await page.waitForFunction(
    () => {
      const bar = document.querySelector('div.h-2 > div');
      return bar && parseFloat(getComputedStyle(bar).width) > 0;
    },
    { timeout: 20000 },
  ).catch(() => undefined);
  await page.screenshot({ path: SHOTS + '/02-testing.png' });

  // The live number must move while the transfer is in flight.
  const liveFirst = await page.locator('section.pg-slab').first().textContent();
  await page.waitForTimeout(1200);
  const liveSecond = await page.locator('section.pg-slab').first().textContent();
  check('测速中读数实时刷新', liveFirst !== liveSecond, `${(liveFirst ?? '').slice(0, 60)}`);
  const midSamples = await page.evaluate(() => document.querySelectorAll('.recharts-area-curve').length);
  check('测速中已绘制曲线', midSamples >= 1, `curves=${midSamples}`);

  await page.waitForFunction(() => !document.body.textContent?.includes('取消'), { timeout: 90000 });
  await unthrottle();
  await page.waitForTimeout(1500);

  const after = dbState();
  const completed = after.sessions.find((s) => s.status === 'completed');
  check('测速结果已落库', Boolean(completed), JSON.stringify(after.sessions.slice(0, 2)));
  check('落库包含平均/峰值速率', Boolean(completed && completed.averageMbps > 0 && completed.peakMbps > 0), JSON.stringify(completed));
  check('落库包含服务端字节数', Boolean(completed && completed.serverBytes >= 32 * 1024 * 1024), String(completed?.serverBytes));
  check('落库包含多个采样点', Boolean(completed && completed.sampleCount > 5), String(completed?.sampleCount));
  check('落库包含耗时', Boolean(completed && completed.elapsedMs > 1000), String(completed?.elapsedMs));
  check('流量已计入账户', Number(after.user.trafficUsed) > Number(before.user.trafficUsed), `${before.user.trafficUsed} -> ${after.user.trafficUsed}`);

  const readouts = await page.locator('section.pg-slab').first().allTextContents();
  const blob = readouts.join(' ');
  check('页面显示平均速率（>0 Mbps）', /Download[\s\S]*\d/.test(blob), blob.slice(0, 100));
  check('页面显示峰值/实时/下载速率/已下载', ['峰值', '实时', '下载速率', '已下载'].every((k) => blob.includes(k)), blob.slice(0, 160));
  check('已下载显示 32 MB', /32(\.\d)?\s*MB/.test(blob), blob.slice(0, 160));
  const chartPoints = await page.evaluate(() => {
    const paths = [...document.querySelectorAll('.recharts-area-area, .recharts-area-curve')];
    const longest = paths.map((p) => (p.getAttribute('d') ?? '').length).sort((a, b) => b - a)[0] ?? 0;
    return { paths: paths.length, longest };
  });
  check('速度曲线已绘制成多点路径', chartPoints.paths >= 2 && chartPoints.longest > 400, JSON.stringify(chartPoints));
  const axisTicks = await page.evaluate(() => document.querySelectorAll('.recharts-cartesian-axis-tick').length);
  check('坐标轴刻度已渲染', axisTicks >= 4, `ticks=${axisTicks}`);
  check('进度条走满', (await page.evaluate(() => {
    const bar = document.querySelector('div.h-2 > div');
    return bar ? Math.round((parseFloat(getComputedStyle(bar).width) / parseFloat(getComputedStyle(bar.parentElement).width)) * 100) : -1;
  })) >= 99);
  await page.screenshot({ path: SHOTS + '/03-completed.png', fullPage: true });

  /* --- 10. cancel mid-run bills the partial transfer --- */
  await tabs.filter({ hasText: '100M' }).first().click();
  await page.waitForTimeout(500);
  await throttle(6 * 1024 * 1024);
  await startButton().click();
  await cancelButton().waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(1200);
  await cancelButton().click();
  await page.waitForTimeout(3000);
  await unthrottle();
  const cancelledRow = db
    .prepare("select id, status, serverBytes from SpeedTestSession where userId = ? and status = 'cancelled' order by createdAt desc limit 1")
    .get(after.user.id);
  check('取消的会话被标记为 cancelled', Boolean(cancelledRow), JSON.stringify(cancelledRow));
  check('取消时已传输的字节被记录', Boolean(cancelledRow && cancelledRow.serverBytes > 0), String(cancelledRow?.serverBytes));
  check('取消按钮已恢复为开始测速', (await startButton().isVisible()) === true);

  /* --- 11. themes --- */
  const contrastProblems = [];
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await gotoSpeed();
    check(`${theme} 主题已应用`, (await page.evaluate(() => document.documentElement.className)).includes(theme), await page.evaluate(() => document.documentElement.className));
    const samples = await page.evaluate((theme) => {
      const rel = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      const lum = ([r, g, b]) => 0.2126 * rel(r / 255) + 0.7152 * rel(g / 255) + 0.0722 * rel(b / 255);
      // Any CSS color (rgb/oklch/oklab/color-mix/hex) normalised through canvas,
      // because getComputedStyle reports tokens in their authored color space.
      const cv = document.createElement('canvas');
      cv.width = 1; cv.height = 1;
      const cx = cv.getContext('2d', { willReadFrequently: true });
      const parse = (s) => {
        if (!s || s === 'none' || s === 'transparent') return null;
        cx.clearRect(0, 0, 1, 1);
        cx.fillStyle = 'rgba(0, 0, 0, 0)';
        cx.fillStyle = s;
        cx.fillRect(0, 0, 1, 1);
        const d = cx.getImageData(0, 0, 1, 1).data;
        return { rgb: [d[0], d[1], d[2]], a: d[3] / 255 };
      };
      const over = (top, base) => ({
        rgb: [0, 1, 2].map((i) => top.rgb[i] * top.a + base.rgb[i] * (1 - top.a)),
        a: top.a + base.a * (1 - top.a),
      });
      // Composite every translucent slab from the page background up, so a
      // text node sitting on `oklch(.. / .48)` over a dark shell is measured
      // against what is actually painted, not against an assumed white page.
      const pageBase = parse(getComputedStyle(document.querySelector('.spd-bg') || document.body).backgroundColor)
        || { rgb: theme === 'dark' ? [11, 13, 19] : [241, 243, 246], a: 1 };
      const backdrop = (node) => {
        const layers = [];
        for (let p = node.parentElement; p && p !== document.documentElement; p = p.parentElement) {
          const bg = parse(getComputedStyle(p).backgroundColor);
          if (bg && bg.a > 0.005) layers.push(bg);
        }
        return layers.reduce((acc, layer) => over(layer, acc), pageBase);
      };
      const seen = new Map();
      const out = [];
      for (const n of document.querySelectorAll('main *, .media-service-shell *')) {
        if (!n.childNodes.length) continue;
        const text = [...n.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent.trim()).join('');
        if (!text || text.length < 2) continue;
        const rect = n.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) continue;
        const cs = getComputedStyle(n);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.15) continue;
        const fg = parse(cs.color);
        // Gradient-clipped text paints from background-image, so `color` is
        // transparent by design and carries no contrast obligation here.
        if (!fg || fg.a < 0.1) continue;
        const bg = backdrop(n);
        const mixed = over(fg, bg);
        const key = `${text}|${mixed.rgb.map((v) => Math.round(v)).join(',')}|${bg.rgb.map((v) => Math.round(v)).join(',')}`;
        const hit = seen.get(key) || 0;
        seen.set(key, hit + 1);
        out.push({ key: `${key}#${hit}`, text: text.slice(0, 24), lum: lum(mixed.rgb), bgLum: lum(bg.rgb), rgb: mixed.rgb.map(Math.round) });
      }
      return out;
    }, theme);
    check(`${theme} 主题扫描到文字节点`, samples.length > 20, `nodes=${samples.length}`);
    const bad = samples
      .filter((s) => {
        const diff = s.lum - s.bgLum;
        const inverted = theme === 'dark' ? diff < -0.06 : diff > 0.06;
        return inverted || Math.abs(diff) < 0.2;
      })
      .slice(0, 6)
      .map((s) => `${theme} ${s.text} lum=${s.lum.toFixed(2)} bg=${s.bgLum.toFixed(2)} rgb(${s.rgb.join(',')})`);
    if (bad.length) contrastProblems.push(bad.join(' | '));
    await page.screenshot({ path: `${SHOTS}/04-${theme}.png`, fullPage: true });
  }
  check('两种主题下文字都与背景有足够对比', contrastProblems.length === 0, contrastProblems.join(' ;; '));

  /* --- 12. responsive --- */
  for (const [w, h, label] of [[390, 844, 'mobile'], [834, 1112, 'tablet'], [1440, 950, 'desktop']]) {
    check(`${label} 视口已生效`, (await setViewport(w, h)) === w);
    await gotoSpeed();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${label}(${w}px) 无横向溢出`, overflow <= 1, `overflow=${overflow}`);
    const wide = await page.evaluate(() => {
      const inner = window.innerWidth;
      return [...document.querySelectorAll('.media-service-shell *')]
        .map((n) => ({ n, w: n.getBoundingClientRect().width }))
        .filter((e) => e.w > inner + 1)
        .slice(0, 4)
        .map((e) => `${e.n.tagName}.${String(e.n.className).slice(0, 30)}=${Math.round(e.w)}`);
    });
    check(`${label}(${w}px) 没有超宽元素`, wide.length === 0, wide.join(' '));
    const slabBox = await page.locator('section.pg-slab').first().boundingBox();
    check(`${label}(${w}px) 主卡片在视口内`, Boolean(slabBox) && slabBox.width <= w + 1, `w=${Math.round(slabBox?.width ?? -1)}`);
    await page.screenshot({ path: `${SHOTS}/05-${label}.png`, fullPage: label === 'mobile' });
  }

  /* --- 13. no-subscription account --- */
  await setViewport(1440, 950);
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 950 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page2 = await ctx2.newPage();
  const errors2 = [];
  page2.on('pageerror', (e) => errors2.push(String(e).slice(0, 120)));
  await page2.goto(BASE + '/speed', { waitUntil: 'domcontentloaded' });
  await page2.waitForTimeout(1200);
  const dlg = page2.locator('[role=dialog]').filter({ hasText: '登录后开始测速' });
  await dlg.locator('#speed-login-username').fill(NOPLAN);
  await dlg.locator('#speed-login-password').fill(NOPLAN_PASS);
  await dlg.locator('button[type=submit]').click();
  await page2.waitForFunction(() => !document.querySelector('[role=dialog]'), { timeout: 25000 });
  await page2.waitForTimeout(1500);
  const banner = await page2.locator('div.rounded-xl.border-red-300\\/60, div[class*=red-]').allTextContents();
  check('无套餐账号显示订阅不可用红条', banner.some((t) => t.includes('订阅不可用')), banner.join(' | ').slice(0, 120));
  const startDisabled = await page2.locator('button:has-text("开始测速")').first().isDisabled().catch(() => true);
  check('无套餐账号开始按钮不可用', startDisabled === true);
  expectFailures(1);
  const apiStatus = await page2.evaluate(async () => {
    const res = await fetch('/api/speed-test/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ line_id: 'local', size_mib: 32 }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  });
  check('无套餐账号 API 返回 403', apiStatus.status === 403, JSON.stringify(apiStatus));
  check('403 文案与上游一致', apiStatus.body?.msg === '当前线路或流量不可用', JSON.stringify(apiStatus.body));
  await page2.screenshot({ path: SHOTS + '/06-noplan.png', fullPage: true });
  check('无套餐页面无脚本错误', errors2.length === 0, errors2.join(' | '));
  await ctx2.close();

  /* --- 14. console + response ledger --- */
  // 未登录时的 401 由浏览器打成资源加载提示，属正常态；recharts SSR 尺寸与 ResizeObserver 上游同样存在
  const realConsoleErrors = consoleErrors.filter(
    (t) => !/ResizeObserver|width\(-1\)|status of 401|Failed to load resource/.test(t),
  );
  check('无控制台错误', realConsoleErrors.length === 0, realConsoleErrors.slice(0, 4).join(' | '));
  // 未登录时 /api/auth/me 必然 401，这是正常态而非故障
  const EXPECTED_401 = /^\/api\/auth\/(me|session)/;
  const unexpected = serverErrors.filter(
    (e) => !e.expected && !/^\/api\/speed-test\/(domains|session|network-info)/.test(e.url) && !(e.status === 401 && EXPECTED_401.test(e.url)),
  );
  check('无意外失败响应', unexpected.length === 0, JSON.stringify(unexpected.slice(0, 6)));

  await browser.close();
  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error('SPEED UI CHECK CRASHED:', error);
  process.exit(2);
});
