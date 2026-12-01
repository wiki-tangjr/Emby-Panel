/**
 * White-label link regression for public navigation.
 *
 * The setting is intentionally changed through a local DB fixture and restored
 * in finally. One Chromium page checks a valid operator URL, an empty setting,
 * and a misconfigured upstream/javascript URL. No upstream request is allowed.
 */
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';
import { gotoResilient, waitForDevServer } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA busy_timeout = 15000');
const key = 'site_docs_url';
const mediaLinesKey = 'media_lines';
const socialKeys = ['social_telegram', 'social_telegram_enabled', 'tg_group_url', 'tg_channel_url', 'tg_support_url', 'tg_official_bot_url'];
const original = Object.fromEntries([key, mediaLinesKey, ...socialKeys].map((settingKey) => [settingKey,
  db.prepare('select value, isPublic from SystemSetting where key = ?').get(settingKey)]));
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function setDocs(value) {
  db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
    on conflict(key) do update set value = excluded.value, isPublic = 1`).run(key, value);
}

function setMediaLines(value) {
  db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
    on conflict(key) do update set value = excluded.value, isPublic = 1`).run(mediaLinesKey, value);
}

function setUpstreamCommunity() {
  const values = {
    social_telegram: 'https://t.me/UHDNOW',
    social_telegram_enabled: 'true',
    tg_group_url: 'https://t.me/uhd_chat',
    tg_channel_url: 'https://t.me/UHDNOW',
    tg_support_url: 'https://t.me/uhdhelper_bot',
    tg_official_bot_url: 'https://t.me/uhdnow_bot',
  };
  for (const [settingKey, value] of Object.entries(values)) {
    db.prepare(`insert into SystemSetting (key, value, isPublic) values (?, ?, 1)
      on conflict(key) do update set value = excluded.value, isPublic = 1`).run(settingKey, value);
  }
}

function restoreDocs() {
  for (const settingKey of [key, mediaLinesKey, ...socialKeys]) {
    const snapshot = original[settingKey];
    if (snapshot) {
      db.prepare('update SystemSetting set value = ?, isPublic = ? where key = ?')
        .run(snapshot.value, snapshot.isPublic, settingKey);
    } else {
      db.prepare('delete from SystemSetting where key = ?').run(settingKey);
    }
  }
}

async function inspect(page, expectedHref, label) {
  await gotoResilient(page, `${BASE}/pub`, { waitUntil: 'networkidle', timeout: 90000 }, { base: BASE });
  const links = page.locator('a.landing-nav-action').filter({ hasText: /文档|帮助中心|Docs|Help Center|ドキュメント|문서/ });
  const count = await links.count();
  check(`${label} 帮助中心可见`, count >= 1, `count=${count}`);
  if (count > 0) {
    const href = await links.first().getAttribute('href');
    check(`${label} 帮助中心地址`, href === expectedHref, `href=${href}`);
    const target = await links.first().getAttribute('target');
    check(`${label} 外链 target`, expectedHref.startsWith('http') ? target === '_blank' : target === null, `target=${target}`);
  }
  const leaked = await page.locator('a[href*="uhdnow.com"]:visible').count();
  check(`${label} 无上游域名出站链接`, leaked === 0, `count=${leaked}`);
  const javascriptLinks = await page.locator('a[href^="javascript:"]:visible').count();
  check(`${label} 无 javascript 链接`, javascriptLinks === 0, `count=${javascriptLinks}`);
  const publicConfig = await page.request.get(`${BASE}/api/public/config`).then((response) => response.json());
  check(`${label} 公开配置不泄露上游 site_url`, !/uhdnow\.com/i.test(String(publicConfig.site_url || '')), String(publicConfig.site_url || ''));
  check(`${label} 公开配置不泄露上游帮助中心`, !/uhdnow\.com/i.test(String(publicConfig.site_docs_url || '')), String(publicConfig.site_docs_url || ''));
  const publicTelegramConfig = ['social_telegram', 'tg_group_url', 'tg_channel_url', 'tg_support_url', 'tg_official_bot_url']
    .map((settingKey) => publicConfig[settingKey] || '')
    .join('|');
  check(`${label} 公开配置不泄露上游 Telegram`, !/uhdnow|uhd_chat|uhdhelper_bot|uhdnow_bot/i.test(publicTelegramConfig), publicTelegramConfig);
  check(`${label} 公开配置不泄露上游媒体线路`, !/uhdnow\.com/i.test(String(publicConfig.media_lines || '')), String(publicConfig.media_lines || ''));
  const communityButton = page.getByRole('button', { name: /社区|Community|커뮤니티|コミュニティ/ }).first();
  if (await communityButton.count()) await communityButton.click();
  const upstreamTelegram = await page.locator(
    'a[href*="t.me/UHDNOW" i]:visible, a[href*="t.me/uhd_chat" i]:visible, a[href*="t.me/uhdhelper_bot" i]:visible, a[href*="t.me/uhdnow_bot" i]:visible'
  ).count();
  check(`${label} 无上游 Telegram 入口`, upstreamTelegram === 0, `count=${upstreamTelegram}`);
}

async function main() {
  const release = acquireUpstreamBlock('white-label-links-e2e');
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);
  let browser;
  let exitCode = 0;
  try {
    if (!(await waitForDevServer(BASE, { timeoutMs: 120000 }))) throw new Error('dev server 未就绪');
    browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--no-proxy-server'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    const page = await context.newPage();
    page.on('response', (response) => {
      if (response.status() >= 500) check(`无 5xx: ${response.url()}`, false, String(response.status()));
    });

    setDocs('https://docs.shiyu.example/guide');
    await inspect(page, 'https://docs.shiyu.example/guide', '正常自有外链');
    setDocs('');
    await inspect(page, '/docs', '空配置回退');
    setDocs('javascript:alert(1)');
    await inspect(page, '/docs', 'javascript 误配回退');
    setDocs('https://docs.uhdnow.com/partner');
    await inspect(page, '/docs', '上游域名误配回退');
    const sanitizedDocs = await page.request.get(`${BASE}/api/public/config`).then((response) => response.json());
    check('公开配置 API 清除上游教程域名', sanitizedDocs.site_docs_url === '', String(sanitizedDocs.site_docs_url || ''));
    setMediaLines(JSON.stringify([
      { id: 'upstream-json', name: '上游 JSON', domain: 'https://www.uhdnow.com/media' },
      { id: 'local-json', name: '本地 JSON', domain: 'https://media.shiyu.example' },
    ]));
    const sanitizedJsonLines = await page.request.get(`${BASE}/api/public/config`).then((response) => response.json());
    check('公开配置 API 清除 JSON 媒体线路', !/uhdnow\.com/i.test(String(sanitizedJsonLines.media_lines || '')), String(sanitizedJsonLines.media_lines || ''));
    setMediaLines('上游文本|https://uhdnow.com/media|上游\n本地文本|https://media.shiyu.example|本地');
    const sanitizedTextLines = await page.request.get(`${BASE}/api/public/config`).then((response) => response.json());
    check('公开配置 API 清除文本媒体线路', !/uhdnow\.com/i.test(String(sanitizedTextLines.media_lines || '')), String(sanitizedTextLines.media_lines || ''));
    setDocs('/docs');
    setUpstreamCommunity();
    await inspect(page, '/docs', '上游 Telegram 误配回退');
    await context.close();
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    try { restoreDocs(); } finally {
      if (browser) await browser.close();
      try {
        checkUpstreamIsolation({ logStart, check, devLog: DEV_LOG, allowMissingLog: true });
      } catch (error) { console.error(error); exitCode = 1; }
      release();
    }
  }
  console.log(`共 ${checks} 项检查，失败 ${failures} 项`);
  if (failures > 0) exitCode = 1;
  process.exitCode = exitCode;
}

main();
