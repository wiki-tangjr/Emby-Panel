/**
 * Browser check for /stream/play (upstream's `Ml` page + `Ki` pre-play screen +
 * `Vi` player).
 *
 * Drives one headless browser, serially: the pre-play screen in both of its
 * shapes (solo play button, and the resume/from-start split pill with its
 * hover-widening halves), the native pipeline actually decoding frames, the
 * engine toast stages upstream prints (open-file / analyze / ready), keyboard
 * shortcuts, speed and subtitle menus, the stats panel, control auto-hide,
 * position persistence across reload, both themes, the touch build (lock +
 * gestures), 390/834/1440 viewports and the no-subscription gate.
 *
 * Requires a dev server on 127.0.0.1:5001. Run: nice -n 15 node scripts/play-ui-check.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = '/tmp/play-shots';

const USER = 'zz-speed-ui';
const PASS = 'SpeedUi2026!';
const NOPLAN = 'zz-speed-noplan';
const NOPLAN_PASS = 'NoPlan2026!';

/**
 * A catalogue entry with no watch state of its own.
 *
 * Sections 2/15/16/17 assert the *solo* pre-play shape, which only renders
 * while the title has no position. Since watch state now lives on the account
 * (`MediaPlaybackState`) instead of a per-run browser profile, playing this
 * title in an earlier section would leave it dirty - hence `resetFreshState()`.
 */
const FRESH_ID = 'm-0001';

/** Repo root, so the script can clear the rows it wrote. */
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const DB_PATH = process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db`;

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/** Video element facts, read straight from the DOM. */
function videoState(page) {
  return page.evaluate(() => {
    const v = document.querySelector('video');
    if (!v) return null;
    return {
      ready: v.readyState,
      paused: v.paused,
      time: v.currentTime,
      duration: v.duration,
      width: v.videoWidth,
      height: v.videoHeight,
      rate: v.playbackRate,
      volume: v.volume,
      muted: v.muted,
      error: v.error ? v.error.code : null,
    };
  });
}

async function main() {
  const fs = await import('node:fs');
  fs.mkdirSync(SHOTS, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 15000');
  const UID = db.prepare('SELECT id FROM User WHERE username = ?').get(USER).id;

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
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
    serverErrors.push({ status, url: res.url().replace(BASE, '') });
    if (expectedFailures > 0) expectedFailures -= 1;
  });

  /* --- 0. sign in over the API; the session cookie is httpOnly --- */
  const loginRes = await page.request.post(BASE + '/api/auth/login', {
    data: { username: USER, password: PASS, rememberMe: true },
  });
  const setCookie = (await loginRes.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  check('测试账号登录成功', loginRes.status() === 200 && setCookie.length === 1, `status=${loginRes.status()}`);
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

  /**
   * `domcontentloaded` fires before the client mirror exists, so a page whose
   * first paint depends on `/api/stream/*` is still a round trip away - and a
   * route Next has to compile cold can take several seconds. `until` waits for
   * that response instead of guessing a timeout.
   */
  async function goto(path, until = null) {
    const pending = until
      ? page.waitForResponse((r) => until.test(r.url()), { timeout: 30000 }).catch(() => {})
      : null;
    await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2200);
    if (pending) await pending;
    await parkMouse();
  }

  /**
   * Returns `target` to the untouched state the pre-play sections assume.
   *
   * The server rows are authoritative for the pill shape, so they are deleted
   * outright; the player's own localStorage position and the tombstone list are
   * dropped too so nothing stale survives the next hydration. The delete has to
   * happen *after* leaving the play page, because the player keeps reporting
   * while it is mounted (a `pagehide` upload plus a 3s heartbeat).
   */
  async function resetFreshState(target = page, id = FRESH_ID) {
    const origin = new URL(BASE).origin;
    const onOrigin = new URL(target.url()).origin === origin;

    // The player uploads its final position on `pagehide` with `keepalive`, so
    // that request outlives the document and lands *after* a delete issued
    // before navigating. Leave the play page first and let it settle, then
    // clear - otherwise the row we deleted is resurrected a moment later.
    if (onOrigin && /\/stream\/play/.test(target.url())) {
      await target.goto(BASE + '/stream', { waitUntil: 'domcontentloaded' });
      await target.waitForTimeout(1800);
    }

    db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ? AND (itemId = ? OR mediaId = ?)').run(UID, id, id);

    if (!onOrigin) return;
    await target.evaluate(({ key, userId }) => {
      try {
        window.localStorage.removeItem('shiyu_player_pos:' + key);
        window.localStorage.removeItem('shiyu_player_pos:' + userId + ':' + key);
        window.localStorage.removeItem('shiyu_media_play_state');
      } catch {
        /* a blocked localStorage just means nothing to clear */
      }
    }, { key: id, userId: UID });
  }

  // The split pre-play shape needs a real "continue watching" row. Keep this
  // fixture local to the dedicated playback account so the check does not
  // depend on another script having seeded state beforehand.
  function seedResumeState(id = FRESH_ID) {
    const now = Date.now();
    db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ? AND itemId = ?').run(UID, id);
    db.prepare(
      `INSERT INTO MediaPlaybackState
        (id, userId, itemType, itemId, mediaId, positionTicks, progressPct, durationSec,
         played, hidden, cleared, createdAt, updatedAt)
       VALUES (?, ?, 'movie', ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)`,
    ).run(`zz-play-ui-${UID}-${id}`, UID, id, id, 120000000, 2, 300, now, now);
  }

  /**
   * Park the pointer in a dead corner. The pre-play pill is hover-bistable
   * (upstream collapses the un-hovered half to 0px), so any leftover mouse
   * position from the previous page silently pre-selects a half.
   */
  async function parkMouse() {
    await page.mouse.move(10, 940);
    await page.waitForTimeout(450);
  }

  /**
   * The demo asset is only 10s long, so without this the playhead reaches
   * `ended` mid-script - which legitimately clears the saved position and pins
   * the controls visible (both upstream behaviours) and invalidates every later
   * assertion. Rewind to mid-roll and keep playing before each block.
   */
  async function pinPlaying(at = 4) {
    await page.evaluate((seekTo) => {
      const v = document.querySelector('video');
      if (!v) return;
      v.currentTime = seekTo;
      if (v.paused) v.play().catch(() => {});
    }, at);
    await page.waitForTimeout(1000);
  }

  /** Pick an id off the home "继续观看" row: those carry a saved position. */
  async function resumeId() {
    await goto('/stream');
    await page.waitForFunction(() => {
      const section = [...document.querySelectorAll('section')].find(
        (s) => s.querySelector('h2')?.textContent?.trim() === '继续观看'
      );
      return Boolean(section?.querySelector('a[href^="/stream/movies/"], a[href^="/stream/tv/"]'));
    }, null, { timeout: 15000 });
    return page.evaluate(() => {
      const section = [...document.querySelectorAll('section')].find(
        (s) => s.querySelector('h2')?.textContent?.trim() === '继续观看'
      );
      const link = section?.querySelector('a[href^="/stream/movies/"], a[href^="/stream/tv/"]');
      return link ? link.getAttribute('href').split('/').pop() : null;
    });
  }

  /* --- 1. unauthenticated: the play route is a gate, not a crash --- */
  const anonCtx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const anonPage = await anonCtx.newPage();
  await anonPage.goto(BASE + `/stream/play?media=${FRESH_ID}`, { waitUntil: 'domcontentloaded' });
  await anonPage.waitForTimeout(1200);
  check('未登录访问 /stream/play 跳转登录页', /\/login/.test(anonPage.url()), anonPage.url());
  await anonCtx.close();

  /* --- 2. pre-play screen, solo shape (no saved position) --- */
  await resetFreshState();
  await goto(`/stream/play?media=${FRESH_ID}`, /\/api\/stream\/me\/state/);
  check('前屏没有渲染播放器', (await page.locator('video').count()) === 0);
  const solo = page.getByRole('button', { name: '开始播放' });
  // The pill shape is decided by the mirrored state, so the button only paints
  // after that fetch resolves; wait for it rather than sampling an empty DOM.
  await solo.first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  check('前屏渲染开始播放按钮', (await solo.count()) === 1);
  const soloBox = await solo.boundingBox();
  check('开始播放按钮是圆形(w-14=56px)', Math.abs(soloBox.width - 56) < 3, `w=${Math.round(soloBox.width)}`);
  const eyebrow = await page.locator('body').innerText();
  check('前屏显示电影眉标与时长', /电影·/.test(eyebrow) && /720P/.test(eyebrow), eyebrow.replace(/\s+/g, ' ').slice(80, 200));
  check('前屏显示片源标签与码率', /SDR/.test(eyebrow) && /0\.8 Mbps/.test(eyebrow));
  await page.screenshot({ path: `${SHOTS}/01-preplay-solo.png` });

  // Upstream widens the pill on hover (w-14 -> w-44) and reveals the label.
  await solo.hover();
  await page.waitForTimeout(700);
  const soloHover = await solo.boundingBox();
  check('悬停后开始播放按钮变宽', soloHover.width > soloBox.width + 60, `${Math.round(soloBox.width)} -> ${Math.round(soloHover.width)}`);
  const soloLabel = await solo.evaluate((n) => {
    const span = n.querySelector('span');
    return span ? getComputedStyle(span).opacity : '0';
  });
  check('悬停后按钮文字显现', Number(soloLabel) > 0.9, `opacity=${soloLabel}`);
  await page.screenshot({ path: `${SHOTS}/02-preplay-solo-hover.png` });

  /* --- 3. pre-play screen, split pill (saved position) --- */
  seedResumeState();
  const withProgress = await resumeId();
  check('首页继续观看行有可播条目', Boolean(withProgress), String(withProgress));
  await goto(`/stream/play?media=${withProgress}`);
  await page.locator('button[data-preplay-action="resume"]:visible').waitFor({ timeout: 15000 });
  const resumeBtn = page.locator('button[data-preplay-action="resume"]').first();
  // The non-hovered half intentionally collapses to 0px, so Playwright's
  // `:visible` filter excludes it even though the button remains mounted.
  const startBtn = page.locator('button[data-preplay-action="start"]').first();
  check('有进度时前屏渲染继续播放半区', (await resumeBtn.count()) === 1);
  check('有进度时前屏渲染从头播放半区', (await startBtn.count()) === 1);
  check('前屏显示续播时间', /从 \d+:\d\d(:\d\d)? 继续/.test(await page.locator('body').innerText()));
  await page.screenshot({ path: `${SHOTS}/03-preplay-split.png` });

  // Drive the pill by pointer position the way a real user does: the collapsed
  // half is 0px wide, so `.hover()` on it would time out, and the box has to be
  // re-read after every state change because the pill itself grows.
  const pill = page.locator('div.pointer-events-auto.relative.inline-flex').first();
  const widths = async () => ({
    resume: Math.round((await resumeBtn.boundingBox())?.width ?? -1),
    start: Math.round((await startBtn.boundingBox())?.width ?? -1),
  });
  const divider = () =>
    pill.evaluate((n) => {
      const d = n.querySelectorAll(':scope > div')[1];
      return d ? { w: getComputedStyle(d).width, o: getComputedStyle(d).opacity } : null;
    });
  const hoverHalf = async (side) => {
    await parkMouse();
    const box = await pill.boundingBox();
    const x = side === 'resume' ? box.x + box.width * 0.25 : box.x + box.width * 0.75;
    await page.mouse.move(x, box.y + box.height / 2);
    await page.waitForTimeout(800);
  };
  await parkMouse();
  const idle = await widths();
  check('分体胶囊初始两半均为窄态(3.5rem)', Math.abs(idle.resume - 56) < 3 && Math.abs(idle.start - 56) < 3, JSON.stringify(idle));
  const idleDivider = await divider();
  check('初始分隔线为 1px 且可见', idleDivider?.w === '1px' && Number(idleDivider?.o) > 0.9, JSON.stringify(idleDivider));

  await hoverHalf('resume');
  const hoverResume = await widths();
  check('悬停左半区时继续播放展开', hoverResume.resume > 140 && hoverResume.start < 4, JSON.stringify(hoverResume));
  check('展开时分隔线收起', (await divider()).w === '0px', JSON.stringify(await divider()));
  const spotlightOpacity = await pill.evaluate((n) => {
    const overlay = n.querySelector('div.pointer-events-none.absolute.inset-0');
    return overlay ? getComputedStyle(overlay).opacity : 'missing';
  });
  check('指针聚光层已点亮', spotlightOpacity !== 'missing' && Number(spotlightOpacity) > 0.5, `opacity=${spotlightOpacity}`);
  await page.screenshot({ path: `${SHOTS}/04-preplay-split-hover.png` });

  await hoverHalf('start');
  const hoverStart = await widths();
  check('悬停右半区时从头播放展开', hoverStart.start > 140 && hoverStart.resume < 4, JSON.stringify(hoverStart));

  /* --- 4. commit playback: the shell flips to a fixed stage --- */
  await hoverHalf('resume');
  // Toasts live 2s each, so collect them with an observer instead of polling.
  await page.evaluate(() => {
    window.__playToasts = [];
    const seen = new Set();
    new MutationObserver(() => {
      for (const node of document.querySelectorAll('[aria-live=polite] *')) {
        const text = (node.textContent || '').trim();
        if (text && !seen.has(text)) {
          seen.add(text);
          window.__playToasts.push(text);
        }
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  // A real click on the visible half, not `force`, which would accept a 0px one.
  const resumeBox = await resumeBtn.boundingBox();
  await page.mouse.click(resumeBox.x + resumeBox.width / 2, resumeBox.y + resumeBox.height / 2);
  await page.waitForFunction(() => document.querySelector('video'), { timeout: 20000 });
  await page.waitForTimeout(3000);

  const stageFixed = await page.evaluate(() => {
    const shell = document.querySelector('.player-root')?.closest('div.fixed');
    return shell ? getComputedStyle(shell).zIndex : 'none';
  });
  check('播放后外壳切到 fixed z-[60]', stageFixed === '60', `z=${stageFixed}`);
  const playing = await videoState(page);
  check('原生管线已解码出画面', playing && playing.width > 0 && playing.height > 0, JSON.stringify(playing));
  check('点击后自动开始播放', playing && playing.paused === false, `paused=${playing?.paused}`);
  check('没有媒体错误', playing && playing.error === null, `error=${playing?.error}`);
  check('控件条已渲染', (await page.locator('[data-player-controls]').count()) >= 1);
  check('顶栏已渲染', (await page.locator('[data-player-top-bar]').count()) === 1);

  // ±10s controls must use playerCopy rather than hard-coded Chinese, including
  // the accessible name and the pointer hover title.
  const skipLocales = [
    { locale: 'zh', lang: 'zh-CN', back: '后退 10 秒', forward: '前进 10 秒' },
    { locale: 'zh-TW', lang: 'zh-TW', back: '後退 10 秒', forward: '前進 10 秒' },
    { locale: 'en', lang: 'en', back: 'Back 10 seconds', forward: 'Forward 10 seconds' },
    { locale: 'ko', lang: 'ko', back: '10초 뒤로', forward: '10초 앞으로' },
    { locale: 'ja', lang: 'ja', back: '10秒戻る', forward: '10秒進む' },
  ];
  for (const item of skipLocales) {
    await page.evaluate((locale) => {
      localStorage.setItem('site_locale', locale);
      window.dispatchEvent(new Event('storage'));
    }, item.locale);
    await page.waitForFunction((lang) => document.documentElement.lang === lang, item.lang);
    const skipLabels = await page.locator('[data-player-controls-surface] button').evaluateAll((buttons) =>
      buttons.map((button) => ({
        aria: button.getAttribute('aria-label'),
        title: button.getAttribute('title'),
      }))
    );
    const hasBack = skipLabels.some((label) => label.aria === item.back && label.title === item.back);
    const hasForward = skipLabels.some((label) => label.aria === item.forward && label.title === item.forward);
    check(`${item.locale} 后退按钮文案与悬停提示已本地化`, hasBack, JSON.stringify(skipLabels));
    check(`${item.locale} 前进按钮文案与悬停提示已本地化`, hasForward, JSON.stringify(skipLabels));
  }
  await page.evaluate(() => {
    localStorage.setItem('site_locale', 'zh');
    window.dispatchEvent(new Event('storage'));
  });
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');

  const t1 = (await videoState(page)).time;
  await page.waitForTimeout(2500);
  const t2 = (await videoState(page)).time;
  check('timeupdate 持续推进', t2 > t1 + 0.5, `${t1.toFixed(2)} -> ${t2.toFixed(2)}`);

  const toasts = await page.evaluate(() => window.__playToasts || []);
  check('toast 打印正在打开源', toasts.some((t) => t.includes('正在打开源')), toasts.join(' | '));
  check('toast 打印正在分析容器', toasts.some((t) => t.includes('正在分析容器')), toasts.join(' | '));
  check('toast 打印终态已就绪并带分辨率', toasts.some((t) => t.includes('已就绪') && /\d+×\d+/.test(t)), toasts.join(' | '));
  await page.screenshot({ path: `${SHOTS}/05-playing.png` });

  /* --- 5. resume landed on the catalogue position --- */
  // `savePosition` skips the last 1.5s of the asset, so measure from mid-roll.
  await pinPlaying(4);
  const resumedAt = await page.evaluate(
    (id) => Number(localStorage.getItem('shiyu_player_pos:' + id) || 0),
    `${UID}:${withProgress}`
  );
  check('续播位置已写入 localStorage', resumedAt > 1, `pos=${resumedAt}`);

  /* --- 6. keyboard shortcuts --- */
  await pinPlaying(2);
  // Upstream toggles play/pause when a stage click misses `[data-player-controls]`.
  await page.locator('.player-root').click({ position: { x: 400, y: 200 } });
  await page.waitForTimeout(600);
  check('点击舞台暂停播放', (await videoState(page)).paused === true);
  await page.keyboard.press('Space');
  await page.waitForTimeout(700);
  check('空格恢复播放', (await videoState(page)).paused === false);
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  const flash = await page.locator('.player-root').innerText();
  await page.keyboard.press('k');
  await page.waitForTimeout(700);
  check('k 键恢复播放', (await videoState(page)).paused === false, flash.slice(0, 40));

  const beforeSeek = (await videoState(page)).time;
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(600);
  const afterFwd = (await videoState(page)).time;
  check('→ 前进约 5s', afterFwd > beforeSeek + 3, `${beforeSeek.toFixed(1)} -> ${afterFwd.toFixed(1)}`);
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(600);
  check('← 后退约 5s', (await videoState(page)).time < afterFwd - 3, `${afterFwd.toFixed(1)} -> ${(await videoState(page)).time.toFixed(1)}`);

  // While paused → steps a single frame instead of seeking 5s (upstream `Cn`).
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  const stepBefore = (await videoState(page)).time;
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(500);
  const stepped = (await videoState(page)).time;
  check('暂停时 → 单帧步进而非跳 5s', stepped > stepBefore && stepped - stepBefore < 0.5, `${stepBefore.toFixed(2)} -> ${stepped.toFixed(2)}`);
  await page.keyboard.press('k');
  await page.waitForTimeout(500);

  // Measure both directions from wherever the store left the volume: at the
  // default 1.0 an ↑ has nowhere to go.
  const volBefore = (await videoState(page)).volume;
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(400);
  const volDown = (await videoState(page)).volume;
  check('↓ 降低音量 0.1', Math.abs(volDown - Math.max(0, volBefore - 0.1)) < 0.02, `${volBefore} -> ${volDown}`);
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(400);
  const volUp = (await videoState(page)).volume;
  check('↑ 提高音量 0.1', Math.abs(volUp - Math.min(1, volDown + 0.1)) < 0.02, `${volDown} -> ${volUp}`);

  await page.keyboard.press('m');
  await page.waitForTimeout(400);
  check('m 静音', (await videoState(page)).muted === true);
  await page.keyboard.press('m');
  await page.waitForTimeout(400);
  check('m 取消静音', (await videoState(page)).muted === false);

  await page.keyboard.press('f');
  await page.waitForTimeout(900);
  const fullState = await page.evaluate(() => ({
    fs: Boolean(document.fullscreenElement),
    pseudo: Boolean(document.querySelector('.player-root.fixed.inset-0')),
  }));
  check('f 进入全屏或伪全屏', fullState.fs || fullState.pseudo, JSON.stringify(fullState));
  await page.keyboard.press('f');
  await page.waitForTimeout(900);
  const exited = await page.evaluate(() => ({
    fs: Boolean(document.fullscreenElement),
    pseudo: Boolean(document.querySelector('.player-root.fixed.inset-0')),
  }));
  check('再按 f 退出全屏', !exited.fs && !exited.pseudo, JSON.stringify(exited));

  let downloaded = '';
  page.once('download', (d) => {
    downloaded = d.suggestedFilename();
  });
  await page.keyboard.press('p');
  await page.waitForTimeout(1800);
  check('p 触发截图下载', downloaded.endsWith('.png') || downloaded.length > 0, downloaded || '无下载');

  /* --- 7. controls auto-hide after 5s of no pointer movement --- */
  // Upstream only schedules the hide while `phase === 'playing'`.
  // Mid-roll at 1s: the 10s asset must still be playing when the 5s timer fires.
  await pinPlaying(1);
  await parkMouse();
  await page.waitForTimeout(6500);
  const hidden = await page.evaluate(() => !document.querySelector('.player-root').hasAttribute('data-controls-visible'));
  check('5s 无操作后控件自动隐藏', hidden);
  await page.mouse.move(700, 400);
  await page.waitForTimeout(600);
  check('移动鼠标后控件重新出现', await page.evaluate(() => document.querySelector('.player-root').hasAttribute('data-controls-visible')));

  /* --- 8. speed menu --- */
  await pinPlaying(4);
  await page.getByRole('button', { name: '倍速' }).click();
  await page.waitForTimeout(500);
  const speedSlider = page.getByRole('slider', { name: '倍速' });
  check('倍速弹层已打开', (await speedSlider.count()) === 1);
  await speedSlider.fill('5'); // SPEEDS[5] === 2
  await page.waitForTimeout(700);
  check('倍速设为 2x 已生效', Math.abs((await videoState(page)).rate - 2) < 0.01, `rate=${(await videoState(page)).rate}`);
  await speedSlider.fill('2'); // back to 1x
  await page.waitForTimeout(500);
  check('倍速恢复 1x', Math.abs((await videoState(page)).rate - 1) < 0.01);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  /* --- 9. subtitle menu: track, delay, size --- */
  await pinPlaying(4);
  await page.getByRole('button', { name: '字幕' }).click();
  await page.waitForTimeout(500);
  // Only the subtitle menu is open at this point. Keep a stable locator: the
  // surrounding text changes with `site_locale`, so filtering by Chinese copy
  // would make the later five-locale assertions silently match nothing.
  // Closed menus remain mounted for their exit animation and accessibility
  // semantics; only the visible menu is the active subtitle surface.
  // The track menu carries the responsive max-height class; unlike its copy,
  // that structural class is stable across all five locales.
  const subMenu = page.locator('[role=menu][class*="max-h-"]').first();
  check('字幕弹层含延迟与字号分区', (await subMenu.count()) === 1 && (await subMenu.innerText()).includes('字幕延迟'));
  // The demo cues cover 0.5-10s; park the playhead inside one, paused so the
  // 10s asset cannot run out from under the rest of this block.
  await page.evaluate(() => {
    const v = document.querySelector('video');
    v.pause();
    v.currentTime = 1.5;
  });
  await page.waitForTimeout(1200);
  const cueOn = await page.locator('[data-player-cue]').count();
  check('字幕开启时渲染 cue', cueOn === 1, `cues=${cueOn}`);
  const cueText = cueOn ? await page.locator('[data-player-cue]').innerText() : '';
  check('cue 文本来自外挂 vtt', cueText.includes('Big Buck Bunny'), cueText.slice(0, 60));

  await subMenu.locator('button[title*="延后"]').click();
  await page.waitForTimeout(500);
  // Upstream `ii` renders "+100 ms" with a space.
  check('延迟 +100 ms 已显示', /\+100\s*ms/.test(await subMenu.innerText()), (await subMenu.innerText()).replace(/\s+/g, ' ').slice(0, 120));
  await subMenu.getByRole('button', { name: '重置字幕延迟' }).click();
  await page.waitForTimeout(400);
  check('重置延迟回到 0 ms', /(^|\s)0\s*ms/.test((await subMenu.innerText()).replace(/\s+/g, ' ')), (await subMenu.innerText()).replace(/\s+/g, ' ').slice(0, 120));
  await subMenu.locator('button[title*="提前"]').click();
  await page.waitForTimeout(500);
  check('延迟 -100 ms 已显示', /[−-]100\s*ms/.test(await subMenu.innerText()), (await subMenu.innerText()).replace(/\s+/g, ' ').slice(0, 120));
  await subMenu.getByRole('button', { name: '重置字幕延迟' }).click();
  await page.waitForTimeout(400);

  const fsOf = () => page.evaluate(() => getComputedStyle(document.querySelector('.player-root')).getPropertyValue('--player-sub-fs').trim());
  const sizeDefault = await fsOf();
  // `exact` matters: the track row "简体中文 zh" also contains "中".
  await subMenu.getByRole('button', { name: '大', exact: true }).click();
  await page.waitForTimeout(500);
  const sizeLarge = await fsOf();
  check('字号切到大后 cue 字号变大', parseFloat(sizeLarge) > parseFloat(sizeDefault) + 2, `${sizeDefault} -> ${sizeLarge}`);
  await subMenu.getByRole('button', { name: '中', exact: true }).click();
  await page.waitForTimeout(400);

  // The delay and size hints must follow the active locale like the rest of
  // the player chrome. Keep the menu open while switching so the assertion
  // exercises the live subscription rather than a fresh page mount.
  const subtitleHintLocales = [
    { locale: 'zh', lang: 'zh-CN', earlier: '字幕提前 100ms (Ctrl -)', later: '字幕延后 100ms (Ctrl +)', auto: '按字幕文件自己的字号显示' },
    { locale: 'zh-TW', lang: 'zh-TW', earlier: '字幕提前 100ms (Ctrl -)', later: '字幕延後 100ms (Ctrl +)', auto: '依字幕檔自己的字級顯示' },
    { locale: 'en', lang: 'en', earlier: 'Subtitles 100ms earlier (Ctrl -)', later: 'Subtitles 100ms later (Ctrl +)', auto: 'Use the subtitle file’s own size' },
    { locale: 'ko', lang: 'ko', earlier: '자막 100ms 앞당김 (Ctrl -)', later: '자막 100ms 늦춤 (Ctrl +)', auto: '자막 파일의 크기 사용' },
    { locale: 'ja', lang: 'ja', earlier: '字幕を100ms早く (Ctrl -)', later: '字幕を100ms遅く (Ctrl +)', auto: '字幕ファイル自身のサイズを使用' },
  ];
  for (const item of subtitleHintLocales) {
    await page.evaluate((locale) => {
      localStorage.setItem('site_locale', locale);
      window.dispatchEvent(new Event('storage'));
    }, item.locale);
    await page.waitForFunction((lang) => document.documentElement.lang === lang, item.lang);
    const hints = await subMenu.locator('button[title]').evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('title'))
    );
    check(`${item.locale} 字幕提前悬停提示已本地化`, hints.includes(item.earlier), JSON.stringify(hints));
    check(`${item.locale} 字幕延后悬停提示已本地化`, hints.includes(item.later), JSON.stringify(hints));
    check(`${item.locale} 字幕默认字号提示已本地化`, hints.includes(item.auto), JSON.stringify(hints));
  }
  await page.evaluate(() => {
    localStorage.setItem('site_locale', 'zh');
    window.dispatchEvent(new Event('storage'));
  });
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');

  await subMenu.getByRole('button', { name: '关闭字幕' }).click();
  await page.waitForTimeout(900);
  check('关闭字幕后 cue 不再渲染', (await page.locator('[data-player-cue]').count()) === 0);
  await page.evaluate(() => localStorage.removeItem('shiyu-player-subtitle-pref'));
  await page.getByRole('button', { name: '字幕' }).click();
  await page.waitForTimeout(400);
  await page.locator('[role=menu]').getByRole('button', { name: '简体中文' }).click();
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    document.querySelector('video').currentTime = 1.5;
  });
  await page.waitForTimeout(900);
  check('重新开启中文字幕后 cue 回来', (await page.locator('[data-player-cue]').count()) === 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  /* --- 10. stats panel --- */
  await pinPlaying(4);
  await page.getByRole('button', { name: '更多' }).click();
  await page.waitForTimeout(400);
  await page.locator('[role=menu]').getByRole('button', { name: '显示统计' }).click();
  await page.waitForTimeout(1200);
  // The panel and the bottom bar both carry `data-player-controls`; pick by copy.
  const statsPanel = page.locator('[data-player-controls]').filter({ hasText: '播放链路' });
  check('统计面板已挂载', (await statsPanel.count()) === 1, `count=${await statsPanel.count()}`);
  const statsText = (await statsPanel.first().innerText()).replace(/\s+/g, ' ');
  check('统计面板已打开并显示播放链路', statsText.includes('播放链路'), statsText.slice(0, 120));
  check('统计面板报链路正常', statsText.includes('链路正常'), statsText.slice(0, 160));
  check('统计面板含源/网络/解码等分段', ['源', '网络', '解码'].every((k) => statsText.includes(k)), statsText.slice(0, 200));
  // Upstream's demux headline quotes the selected track indexes, not codec
  // names: `正在播放 视频#0 + 音频#1`. The per-track rows only paint once the
  // panel is expanded (upstream's `明细` toggle), and each row goes through `ir`.
  check(
    '解封装段标题按上游口径引用轨道序号',
    /正在播放 视频#0( \+ 音频#1)?/.test(statsText),
    statsText.match(/正在播放[^ ]*( [^ ]*)?/)?.[0] ?? statsText.slice(0, 160)
  );
  const detailBtn = statsPanel.first().getByRole('button', { name: '明细' });
  check('统计面板提供明细展开按钮', (await detailBtn.count()) === 1);
  await detailBtn.click();
  await page.waitForTimeout(400);
  const expandedText = (await statsPanel.first().innerText()).replace(/\s+/g, ' ');
  check('展开后解封装段列出视频轨道行', /视频 H\.264 · \d+×\d+/.test(expandedText), expandedText.slice(0, 240));
  check('展开后解码段的音频行走 ir 格式', /音频 AAC/.test(expandedText), expandedText.slice(0, 240));
  check('展开后列出外挂字幕轨道行', /字幕 webvtt · (zh|en)/.test(expandedText), expandedText.slice(0, 300));
  check('轨道行序号前缀带选中态标记', /▶ #0/.test(expandedText), expandedText.slice(0, 200));
  await detailBtn.click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/06-stats.png` });
  await page.getByRole('button', { name: '关闭诊断面板' }).click();
  await page.waitForTimeout(500);
  check('统计面板可关闭', (await page.locator('[data-player-controls]').count()) <= 3);

  /* --- 11. rail seek + buffered readout --- */
  await pinPlaying(3);
  const rail = page.locator('[aria-label=进度]').first();
  const railBox = await rail.boundingBox();
  if (railBox) {
    await page.mouse.click(railBox.x + railBox.width * 0.5, railBox.y + railBox.height / 2);
    await page.waitForTimeout(900);
    const v = await videoState(page);
    check('点击进度条跳到中点附近', Math.abs(v.time - v.duration * 0.5) < 1.5, `t=${v.time.toFixed(1)} dur=${v.duration}`);
  } else {
    check('进度条可定位', false, '未找到 [aria-label=进度]');
  }

  /* --- 12. exit back to the detail page --- */
  // Exit force-saves, but `savePosition` refuses the last 1.5s of the asset.
  await pinPlaying(5);
  const exitBtn = page.getByRole('button', { name: '退出播放' });
  check('顶栏有退出播放按钮', (await exitBtn.count()) === 1);
  await exitBtn.click();
  await page.waitForTimeout(1800);
  check('退出后离开播放页', !/\/stream\/play/.test(page.url()), page.url());

  /* --- 13. reload resumes from the stored position --- */
  await goto(`/stream/play?media=${withProgress}`);
  const stored = await page.evaluate((id) => Number(localStorage.getItem('shiyu_player_pos:' + id) || 0), `${UID}:${withProgress}`);
  check('退出时已保存播放位置', stored > 0, `pos=${stored}`);
  const resumeLabel = (await page.locator('body').innerText()).match(/从 (\d+:\d\d(?::\d\d)?) 继续/);
  check('前屏用保存位置显示续播时间', Boolean(resumeLabel), String(resumeLabel?.[1]));
  await hoverHalf('resume');
  const resumeBox2 = await resumeBtn.boundingBox();
  await page.mouse.click(resumeBox2.x + resumeBox2.width / 2, resumeBox2.y + resumeBox2.height / 2);
  await page.waitForFunction(() => document.querySelector('video'), { timeout: 20000 });
  await page.waitForTimeout(2000);
  const afterReload = await videoState(page);
  check('刷新后从保存位置继续播放', afterReload.time > 0.5, `t=${afterReload.time.toFixed(1)}`);

  /* --- 14. "从头播放" drops the saved position --- */
  await goto(`/stream/play?media=${withProgress}`);
  await hoverHalf('start');
  const startBox = await startBtn.boundingBox();
  await page.mouse.click(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2);
  await page.waitForFunction(() => document.querySelector('video'), { timeout: 20000 });
  await page.waitForTimeout(2000);
  const fromStart = await videoState(page);
  check('从头播放忽略续播位', fromStart.time < 3, `t=${fromStart.time.toFixed(1)}`);

  /* --- 15. themes: the stage stays dark, the pre-play screen follows --- */
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    // The previous theme round played this title, which writes a real resume
    // position; without the reset the pill flips to its split shape.
    await resetFreshState();
    await goto(`/stream/play?media=${FRESH_ID}`);
    const htmlClass = await page.evaluate(() => document.documentElement.className);
    check(`${theme} 主题已应用到根节点`, htmlClass.includes(theme), htmlClass);
    const canvasBg = await page.evaluate(() => {
      const node = document.querySelector('.bg-canvas');
      return node ? getComputedStyle(node).backgroundColor : 'missing';
    });
    check(`${theme} 前屏背景跟随主题`, canvasBg !== 'missing' && canvasBg !== 'rgba(0, 0, 0, 0)', canvasBg);
    await page.getByRole('button', { name: '开始播放' }).click();
    await page.waitForFunction(() => document.querySelector('video'), { timeout: 20000 });
    await page.waitForTimeout(2200);
    const stageBg = await page.evaluate(() => getComputedStyle(document.querySelector('.player-root')).backgroundColor);
    const surfaceBg = await page.evaluate(() => {
      const node = document.querySelector('[data-player-controls-surface]');
      return node ? getComputedStyle(node).backgroundColor : 'missing';
    });
    check(`${theme} 播放舞台恒为暗色(on-media)`, /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.test(stageBg) && Number(stageBg.match(/\d+/g)[0]) < 40, stageBg);
    check(`${theme} 控件面板恒为暗色`, surfaceBg !== 'missing' && Number(surfaceBg.match(/\d+/g)[0]) < 40, surfaceBg);
    const cueColor = await page.evaluate(() => {
      const node = document.querySelector('[data-player-cue] [data-text]');
      return node ? getComputedStyle(node).color : 'missing';
    });
    check(`${theme} 字幕文字为白色描边`, cueColor === 'missing' || /255,\s*255,\s*255/.test(cueColor), cueColor);
    await page.screenshot({ path: `${SHOTS}/07-theme-${theme}.png` });
  }

  /* --- 16. responsive: no horizontal overflow at three widths --- */
  await page.evaluate(() => localStorage.setItem('theme', 'dark'));
  for (const [w, h, label] of [[390, 844, 'mobile'], [834, 1112, 'tablet'], [1440, 950, 'desktop']]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(500);
    await resetFreshState();
    await goto(`/stream/play?media=${FRESH_ID}`);
    const preOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${label}(${w}px) 前屏无横向溢出`, preOverflow <= 1, `overflow=${preOverflow}`);
    await page.getByRole('button', { name: '开始播放' }).click();
    await page.waitForFunction(() => document.querySelector('video'), { timeout: 20000 });
    await page.waitForTimeout(2200);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${label}(${w}px) 播放页无横向溢出`, overflow <= 1, `overflow=${overflow}`);
    const controlsBox = await page.locator('[data-player-controls-surface]').boundingBox();
    check(`${label}(${w}px) 控件条在视口内`, Boolean(controlsBox) && controlsBox.width <= w + 1, `w=${Math.round(controlsBox?.width ?? -1)}`);
    const videoBox = await page.locator('video').boundingBox();
    check(`${label}(${w}px) 画面未超出视口`, Boolean(videoBox) && videoBox.width <= w + 1, `w=${Math.round(videoBox?.width ?? -1)}`);
    await page.screenshot({ path: `${SHOTS}/08-${label}.png` });
  }

  /* --- 17. touch build: lock button + gesture layer --- */
  await page.setViewportSize({ width: 1440, height: 950 });
  const touchCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
    acceptDownloads: true,
  });
  const touchPage = await touchCtx.newPage();
  const touchErrors = [];
  touchPage.on('pageerror', (e) => touchErrors.push(String(e).slice(0, 140)));
  const touchLogin = await touchPage.request.post(BASE + '/api/auth/login', {
    data: { username: USER, password: PASS, rememberMe: true },
  });
  const touchCookie = (await touchLogin.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  if (touchCookie.length) {
    await touchCtx.addCookies([
      {
        name: 'token',
        value: touchCookie[0].value.split(';')[0].replace(/^token=/, ''),
        domain: new URL(BASE).hostname,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
  }
  // Park the desktop page first: while it sits on the play page its heartbeat
  // keeps re-writing the row this section needs absent.
  await resetFreshState(page);
  await resetFreshState(touchPage);
  await touchPage.goto(BASE + `/stream/play?media=${FRESH_ID}`, { waitUntil: 'domcontentloaded' });
  await touchPage.waitForTimeout(2500);
  check('触屏前屏用实心播放按钮而非悬停胶囊', (await touchPage.getByRole('button', { name: '开始播放' }).count()) === 1);
  await touchPage.getByRole('button', { name: '开始播放' }).tap();
  await touchPage.waitForFunction(() => document.querySelector('video'), { timeout: 20000 });
  await touchPage.waitForTimeout(2500);
  check('触屏构建出现锁定按钮', (await touchPage.getByRole('button', { name: '锁定播放器,防止误触' }).count()) === 1);
  check('触屏构建隐藏悬停音量滑块', (await touchPage.getByRole('slider', { name: '音量' }).count()) === 0);
  await touchPage.getByRole('button', { name: '锁定播放器,防止误触' }).tap();
  await touchPage.waitForTimeout(800);
  check('锁定后控件隐藏', !(await touchPage.evaluate(() => document.querySelector('.player-root').hasAttribute('data-controls-visible'))));
  // Upstream only mounts the unlock chip after a stage tap raises the hint
  // (`locked && unlockHint`), and it auto-dismisses after 2.5s.
  check('锁定后未点舞台时不显示解锁按钮', (await touchPage.getByRole('button', { name: '解锁播放器' }).count()) === 0);
  await touchPage.touchscreen.tap(195, 420);
  await touchPage.waitForTimeout(400);
  check('锁定后点舞台出现解锁按钮', (await touchPage.getByRole('button', { name: '解锁播放器' }).count()) === 1);
  await touchPage.getByRole('button', { name: '解锁播放器' }).tap();
  await touchPage.waitForTimeout(800);
  check('解锁后控件恢复', await touchPage.evaluate(() => document.querySelector('.player-root').hasAttribute('data-controls-visible')));
  const touchOverflow = await touchPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('触屏播放页无横向溢出', touchOverflow <= 1, `overflow=${touchOverflow}`);
  await touchPage.screenshot({ path: `${SHOTS}/09-touch.png` });
  check('触屏构建无脚本错误', touchErrors.length === 0, touchErrors.join(' | '));
  await touchCtx.close();

  /* --- 18. no-subscription account hits the access gate --- */
  const gateCtx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const gatePage = await gateCtx.newPage();
  const gateLogin = await gatePage.request.post(BASE + '/api/auth/login', {
    data: { username: NOPLAN, password: NOPLAN_PASS, rememberMe: true },
  });
  const gateCookie = (await gateLogin.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
  check('无套餐账号登录成功', gateLogin.status() === 200 && gateCookie.length === 1, `status=${gateLogin.status()}`);
  if (gateCookie.length) {
    await gateCtx.addCookies([
      {
        name: 'token',
        value: gateCookie[0].value.split(';')[0].replace(/^token=/, ''),
        domain: new URL(BASE).hostname,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
  }
  await gatePage.goto(BASE + `/stream/play?media=${FRESH_ID}`, { waitUntil: 'domcontentloaded' });
  await gatePage.waitForTimeout(2500);
  const gateText = await gatePage.locator('.media-access-gate').innerText().catch(() => '');
  check('无套餐账号看到订阅门禁', gateText.includes('需要订阅') && gateText.includes('订阅后即可进入媒体服务'), gateText.replace(/\s+/g, ' ').slice(0, 100));
  check('门禁不渲染播放器', (await gatePage.locator('video').count()) === 0);
  check('门禁提供查看订阅方案入口', (await gatePage.getByRole('link', { name: '查看订阅方案' }).count()) === 1);
  await gatePage.screenshot({ path: `${SHOTS}/10-no-plan.png` });
  await gateCtx.close();

  /* --- 19. console + response ledger --- */
  const realConsoleErrors = consoleErrors.filter(
    (t) => !/ResizeObserver|width\(-1\)|status of 401|Failed to load resource|requestFullscreen|requestPictureInPicture|snapshot failed/.test(t)
  );
  check('无控制台错误', realConsoleErrors.length === 0, realConsoleErrors.slice(0, 4).join(' | '));
  const unexpected = serverErrors.filter((e) => !(e.status === 401 && /^\/api\/auth\//.test(e.url)));
  check('无意外失败响应', unexpected.length === 0, JSON.stringify(unexpected.slice(0, 6)));

  // This account is shared by the media browser checks; leave no playback
  // rows behind so a later run starts from the same catalogue state.
  db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ?').run(UID);
  db.close();
  await browser.close();
  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error('PLAY UI CHECK CRASHED:', error);
  process.exit(2);
});
