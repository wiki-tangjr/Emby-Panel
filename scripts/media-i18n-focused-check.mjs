/**
 * Focused i18n check for the media home row, player subtitle menu and the
 * terminal network-error card.
 *
 * One headless Chromium, one context, one page, strictly serial. The home
 * assertions wait for the playback feed instead of sampling the first paint;
 * the player assertions exercise the real delay controls, Escape dismissal,
 * and a controlled `play()` failure chain through all four retry backoffs.
 *
 * Run: nice -n 15 node scripts/media-i18n-focused-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const USER = 'zz-speed-ui';
const PASS = 'SpeedUi2026!';
const MEDIA_ID = 'm-0001';
// The home row is account data, not catalogue seed data. Keep a deterministic
// series fixture so the i18n assertions do not depend on another test leaving
// playback history behind.
const NEXT_UP_MEDIA_ID = 'm-0039';
const NEXT_UP_EPISODE_ID = 'm-0039:m-0039-s01-ep-001';
const NEXT_UP_SEASON_ID = 'm-0039-s01';

const LOCALES = [
  {
    locale: 'zh',
    lang: 'zh-CN',
    next: '下一集',
    earlier: '字幕提前 100ms (Ctrl -)',
    later: '字幕延后 100ms (Ctrl +)',
    auto: '按字幕文件自己的字号显示',
    networkTitle: '播放中断',
    networkBody: '网络连接出现问题，暂停后恢复播放可能导致此错误。',
    networkTech: '技术细节',
    networkReason: '播放器需要重新加载',
  },
  {
    locale: 'zh-TW',
    lang: 'zh-TW',
    next: '下一集',
    earlier: '字幕提前 100ms (Ctrl -)',
    later: '字幕延後 100ms (Ctrl +)',
    auto: '依字幕檔自己的字級顯示',
    networkTitle: '播放中斷',
    networkBody: '網路連線出現問題,暫停後恢復播放可能導致此錯誤。',
    networkTech: '技術細節',
    networkReason: '播放器需要重新載入',
  },
  {
    locale: 'en',
    lang: 'en',
    next: 'Next episode',
    earlier: 'Subtitles 100ms earlier (Ctrl -)',
    later: 'Subtitles 100ms later (Ctrl +)',
    auto: 'Use the subtitle file’s own size',
    networkTitle: 'Playback interrupted',
    networkBody: 'A network problem occurred; resuming after a pause can trigger this error.',
    networkTech: 'Technical details',
    networkReason: 'The player needs to reload',
  },
  {
    locale: 'ko',
    lang: 'ko',
    next: '다음 화',
    earlier: '자막 100ms 앞당김 (Ctrl -)',
    later: '자막 100ms 늦춤 (Ctrl +)',
    auto: '자막 파일의 크기 사용',
    networkTitle: '재생 중단',
    networkBody: '네트워크에 문제가 생겼습니다. 일시정지 후 다시 재생하면 이 오류가 발생할 수 있습니다.',
    networkTech: '기술 세부 정보',
    networkReason: '플레이어를 다시 불러와야 합니다',
  },
  {
    locale: 'ja',
    lang: 'ja',
    next: '次のエピソード',
    earlier: '字幕を100ms早く (Ctrl -)',
    later: '字幕を100ms遅く (Ctrl +)',
    auto: '字幕ファイル自身のサイズを使用',
    networkTitle: '再生が中断されました',
    networkBody: 'ネットワークに問題が発生しました。一時停止後の復帰でこのエラーが起きることがあります。',
    networkTech: '技術詳細',
    networkReason: 'プレイヤーの再読み込みが必要です',
  },
];

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

async function setLocale(page, locale, lang) {
  await page.evaluate((value) => {
    localStorage.setItem('site_locale', value);
    window.dispatchEvent(new Event('storage'));
  }, locale);
  await page.waitForFunction((expected) => document.documentElement.lang === expected, lang);
}

async function main() {
  const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
  const user = db.prepare('SELECT id FROM User WHERE username = ?').get(USER);
  if (!user) throw new Error(`找不到测试账号 ${USER}`);
  db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ? AND (itemId = ? OR mediaId = ?)').run(
    user.id,
    MEDIA_ID,
    MEDIA_ID
  );
  // A completed first episode plus an untouched second episode is the smallest
  // valid state that makes the server derive a `next_up` entry. Clear any
  // leftovers from an interrupted run before inserting our own row.
  db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ? AND mediaId = ?').run(
    user.id,
    NEXT_UP_MEDIA_ID,
  );
  const now = Date.now();
  db.prepare(
    `INSERT INTO MediaPlaybackState
      (id, userId, itemType, itemId, mediaId, seasonId, positionTicks, progressPct,
       durationSec, played, hidden, cleared, createdAt, updatedAt)
     VALUES (?, ?, 'episode', ?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?)`,
  ).run(
    `zz-media-i18n-next-up-${user.id}`,
    user.id,
    NEXT_UP_EPISODE_ID,
    NEXT_UP_MEDIA_ID,
    NEXT_UP_SEASON_ID,
    23110000000,
    100,
    2311,
    now,
    now,
  );

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await context.newPage();

  try {
    const login = await page.request.post(`${BASE}/api/auth/login`, {
      data: { username: USER, password: PASS, rememberMe: true },
    });
    const setCookie = (await login.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    check('媒体定向测试账号登录成功', login.status() === 200 && setCookie.length === 1, `status=${login.status()}`);
    if (setCookie.length) {
      await context.addCookies([
        {
          name: 'token',
          value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
          domain: new URL(BASE).hostname,
          path: '/',
          httpOnly: true,
          sameSite: 'Lax',
        },
      ]);
    }

    await page.goto(`${BASE}/stream`, { waitUntil: 'domcontentloaded' });
    const nextSection = page.locator('section').filter({ has: page.getByRole('heading', { name: '下一集', exact: true }) });
    await nextSection.waitFor({ state: 'visible', timeout: 20000 });
    const nextBadge = nextSection.locator('.lib-gold').first();
    await nextBadge.waitFor({ state: 'visible', timeout: 15000 });
    for (const item of LOCALES) {
      await setLocale(page, item.locale, item.lang);
      await page.waitForFunction(
        (text) => [...document.querySelectorAll('.lib-gold')].some((node) => node.textContent?.trim() === text),
        item.next
      );
      check(`${item.locale} 首页“下一集”徽标已本地化`, true);
    }

    await setLocale(page, 'zh', 'zh-CN');
    await page.goto(`${BASE}/stream/play?media=${MEDIA_ID}`, { waitUntil: 'domcontentloaded' });
    const startButton = page.getByRole('button', { name: /^(开始播放|从头播放)$/ }).first();
    await startButton.waitFor({ state: 'visible', timeout: 20000 });
    await startButton.click();
    await page.locator('video').waitFor({ state: 'attached', timeout: 20000 });
    await page.getByRole('button', { name: '字幕' }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByRole('button', { name: '字幕' }).click();
    const menu = page.locator('[role=menu]:not([aria-hidden="true"])');
    await menu.waitFor({ state: 'visible', timeout: 10000 });

    await menu.locator('button[title*="延后"]').click();
    await page.waitForTimeout(250);
    check('字幕延迟 +100 ms 已显示', /\+100\s*ms/.test((await menu.innerText()).replace(/\s+/g, ' ')));
    await menu.getByRole('button', { name: '重置字幕延迟' }).click();
    await page.waitForTimeout(250);
    check('字幕延迟可重置到 0 ms', /(^|\s)0\s*ms/.test((await menu.innerText()).replace(/\s+/g, ' ')));
    await menu.locator('button[title*="提前"]').click();
    await page.waitForTimeout(250);
    check('字幕延迟 -100 ms 已显示', /[−-]100\s*ms/.test((await menu.innerText()).replace(/\s+/g, ' ')));
    await menu.getByRole('button', { name: '重置字幕延迟' }).click();
    await page.waitForTimeout(250);

    for (const item of LOCALES) {
      await setLocale(page, item.locale, item.lang);
      const hints = await menu.locator('button[title]').evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute('title'))
      );
      check(`${item.locale} 字幕提前提示已本地化`, hints.includes(item.earlier), JSON.stringify(hints));
      check(`${item.locale} 字幕延后提示已本地化`, hints.includes(item.later), JSON.stringify(hints));
      check(`${item.locale} 字幕默认字号提示已本地化`, hints.includes(item.auto), JSON.stringify(hints));
    }

    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    check('Escape 可关闭字幕菜单', (await menu.count()) === 0);

    // --- terminal network-error card ------------------------------------
    // Force only `HTMLMediaElement.play()` in this disposable page to reject,
    // then let the component's real 1s/3s/8s/15s retry chain run under a fake
    // clock. No request is made to upstream, and the rejection deliberately
    // carries no message so the localized fallback reason is exercised.
    await setLocale(page, 'zh', 'zh-CN');
    const video = page.locator('video');
    await video.waitFor({ state: 'attached', timeout: 10000 });
    await video.evaluate((node) => node.pause());
    await page.clock.install();
    await page.evaluate(() => {
      HTMLMediaElement.prototype.play = () => Promise.reject(new Error('forced retry failure'));
    });

    const errorCard = page.locator('[data-player-network-error]');
    const playButton = page.getByRole('button', { name: '播放 (空格)' });
    const retryWaits = [1000, 3000, 8000, 15000];
    for (let index = 0; index < retryWaits.length + 1; index += 1) {
      await playButton.click();
      // Let the rejected play promise settle and `retry()` schedule its timer
      // before the fake clock advances to that backoff.
      await page.waitForTimeout(250);
      if (index < retryWaits.length) {
        await page.clock.fastForward(retryWaits[index]);
        await page.waitForTimeout(150);
      }
    }
    await errorCard.waitFor({ state: 'visible', timeout: 5000 });
    check('连续播放失败耗尽 4 次退避后显示网络错误卡', true);

    for (const item of LOCALES) {
      await setLocale(page, item.locale, item.lang);
      await page.waitForFunction(
        (text) => document.querySelector('[data-player-network-error]')?.textContent?.includes(text),
        item.networkTitle
      );
      const text = (await errorCard.innerText()).replace(/\s+/g, ' ');
      const reason = (await errorCard.locator('pre').textContent()) ?? '';
      check(`${item.locale} 错误卡标题已本地化`, text.includes(item.networkTitle), text);
      check(`${item.locale} 错误卡正文已本地化`, text.includes(item.networkBody), text);
      check(`${item.locale} 错误卡技术标题已本地化`, text.includes(item.networkTech), text);
      check(`${item.locale} 错误卡默认原因已本地化`, reason.trim() === item.networkReason, reason);
    }
  } finally {
    await context.close();
    await browser.close();
    // This account is shared by the focused checks, so leave it at the same
    // clean state as before the fixture was created.
    db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ? AND (itemId = ? OR mediaId = ?)').run(
      user.id,
      MEDIA_ID,
      MEDIA_ID,
    );
    db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ? AND mediaId = ?').run(
      user.id,
      NEXT_UP_MEDIA_ID,
    );
    db.close();
  }

  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error('MEDIA I18N FOCUSED CHECK CRASHED:', error);
  process.exit(2);
});
