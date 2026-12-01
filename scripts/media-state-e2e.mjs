/**
 * End-to-end check for our own media user state: favourites, watched marks and
 * playback reporting (`lib/media-state.ts` + `lib/media-state-client.ts` +
 * the ten `/api/stream/*` routes).
 *
 * One headless browser, strictly serial. It walks the contract upstream
 * documents (`{ ok, data }` envelope, business failures on HTTP 200, 401 only
 * for an expired login), then proves the rows survive the round trip: write
 * through the API, read them back, and check the ported pages repaint from the
 * hydrated mirror - including the home "继续观看" row gaining and dropping a
 * title as its position changes.
 *
 * Requires a dev server on 127.0.0.1:5001. Run: nice -n 15 node scripts/media-state-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const USER = 'zz-speed-ui';
const PASS = 'SpeedUi2026!';
const EXPIRED_MSG = '登录已过期，请重新登录';

/** A movie the seeded catalogue leaves at position 0, so reports are unambiguous. */
const MOVIE = 'm-0001';
/** First series in the catalogue (华语剧集 opens at m-0039). */
const TV = 'm-0039';
const SEASON = `${TV}-s01`;
const EPISODE = `${TV}:${SEASON}-ep-001`;
const PERSON = 'p-001';
/** Everything this script touches, for the teardown at the bottom. */
const TOUCHED = [MOVIE, TV, SEASON, EPISODE, PERSON];

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
const account = db.prepare('SELECT id FROM User WHERE username = ?').get(USER);
if (!account) {
  console.error(`测试账号 ${USER} 不存在，先跑 scripts/speed-ui-check.mjs 建号`);
  process.exit(1);
}
const UID = account.id;

// Start from a clean slate: an aborted previous run must not turn the
// "nothing landed" assertions below into false failures.
db.prepare('DELETE FROM MediaFavorite WHERE userId = ?').run(UID);
db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ?').run(UID);

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/** Rows for one account, straight out of SQLite (bypasses any caching layer). */
function dbStates(itemIds) {
  const rows = db
    .prepare('SELECT itemType, itemId, mediaId, seasonId, positionTicks, progressPct, durationSec, played, hidden, cleared FROM MediaPlaybackState WHERE userId = ?')
    .all(UID);
  return itemIds ? rows.filter((row) => itemIds.includes(row.itemId)) : rows;
}
/**
 * Rows that still carry state.
 *
 * "移除观看记录" is stored as a tombstone row (`cleared = 1`) rather than a
 * deletion, because the catalogue's seeded demo state would otherwise show
 * through again. So "the row is gone" always means "no live row is left".
 */
function dbLiveStates(itemIds) {
  return dbStates(itemIds).filter((row) => !row.cleared);
}
/** Tombstone keys one clear is expected to have recorded. */
function dbTombstones() {
  return dbStates().filter((row) => row.cleared).map((row) => row.itemId);
}
function dbFavorites() {
  return db.prepare('SELECT itemType, itemId FROM MediaFavorite WHERE userId = ?').all(UID);
}

async function main() {
  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160));
  });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));

  const serverErrors = [];
  /** True only while section 0 deliberately probes the routes anonymously. */
  let anonymousPhase = true;

  /**
   * Navigation/hydration stamps.
   *
   * `navStamp` bumps on every committed navigation and `hydrateStamp` records
   * the navigation the last successful `/api/stream/me/state` bootstrap landed
   * on. `settle()` compares them, so an assertion never reads the seeded demo
   * catalogue just because the DOM committed before the account rows arrived.
   */
  let navStamp = 0;
  let hydrateStamp = -1;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navStamp += 1;
  });
  page.on('response', (res) => {
    if (res.url().includes('/api/stream/me/state') && res.status() === 200) hydrateStamp = navStamp;
  });
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 200 && status < 400) return;
    const url = res.url().replace(BASE, '');
    // The 401s section 0 asks for are the contract, not a failure.
    if (anonymousPhase && status === 401 && url.startsWith('/api/stream/')) return;
    serverErrors.push({ status, url });
  });

  /**
   * One API call, returned as `{ status, body }` so the envelope can be
   * asserted separately from the HTTP code: upstream keeps business failures
   * on 200 and only an expired login on 401.
   */
  async function api(method, path, body) {
    const init = { method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) init.data = JSON.stringify(body);
    const response = await page.request.fetch(BASE + path, init).catch(() => null);
    if (!response) return { status: 0, body: null };
    return { status: response.status(), body: await response.json().catch(() => null) };
  }

  /** `GET /api/stream/me/state` -> `{ favorites, states, hidden }`. */
  async function state() {
    const { status, body } = await api('GET', '/api/stream/me/state');
    if (status !== 200 || !body?.ok) return null;
    return body.data;
  }
  async function rowOf(itemId) {
    const data = await state();
    return data ? (data.states.find((row) => row.item_id === itemId) ?? null) : null;
  }

  /**
   * Waits for the page to actually commit instead of racing it with a sleep.
   *
   * The ported library pages render nothing while their shell is still
   * `loading` (and a first hit also pays the webpack compile), so a fixed
   * timeout can land before the hydrated rows are on screen.
   */
  async function settle(selector, timeout = 25000) {
    await page.waitForSelector(selector, { timeout, state: 'attached' });
    const deadline = Date.now() + 15000;
    while (hydrateStamp < navStamp && Date.now() < deadline) {
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(350);
  }

  /* ---------------------------------------------------------------- */
  /* 0. anonymous access is refused with upstream's 401 shape          */
  /* ---------------------------------------------------------------- */
  for (const path of [
    '/api/stream/me/state',
    '/api/stream/me/favorites',
    '/api/stream/me/playback-states',
  ]) {
    const { status, body } = await api('GET', path);
    check(`未登录 ${path} 返回 401`, status === 401, `status=${status}`);
    check(`未登录 ${path} 文案一致`, body?.ok === false && body?.msg === EXPIRED_MSG, JSON.stringify(body));
  }
  const anonWrite = await api('POST', '/api/stream/me/favorites', { item_type: 'movie', item_id: MOVIE });
  check('未登录写收藏返回 401', anonWrite.status === 401, `status=${anonWrite.status}`);
  check(
    '未登录写收藏不落库',
    dbFavorites().filter((row) => TOUCHED.includes(row.itemId)).length === 0,
    JSON.stringify(dbFavorites())
  );

  anonymousPhase = false;

  /* ---------------------------------------------------------------- */
  /* 1. sign in over the API; the session cookie is httpOnly           */
  /* ---------------------------------------------------------------- */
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

  /* ---------------------------------------------------------------- */
  /* 2. validation: bad params and unknown ids are HTTP 200 failures   */
  /* ---------------------------------------------------------------- */
  const badType = await api('POST', '/api/stream/me/favorites', { item_type: 'season', item_id: SEASON });
  check('收藏无效 item_type 走 200 业务失败', badType.status === 200 && badType.body?.ok === false, `status=${badType.status}`);
  check('收藏无效 item_type 文案为无效参数', badType.body?.msg === '无效参数', JSON.stringify(badType.body));

  const badId = await api('POST', '/api/stream/me/favorites', { item_type: 'movie', item_id: 'nope-9999' });
  check('收藏不存在的影片返回媒体不存在', badId.status === 200 && badId.body?.msg === '媒体不存在', JSON.stringify(badId.body));

  const badPlayed = await api('POST', '/api/stream/me/played', { item_type: 'movie', item_id: 'nope-9999' });
  check('标记已看不存在的影片返回媒体不存在', badPlayed.status === 200 && badPlayed.body?.msg === '媒体不存在', JSON.stringify(badPlayed.body));

  const badPlayedType = await api('POST', '/api/stream/me/played', { item_type: 'person', item_id: PERSON });
  check('标记已看拒绝 person 类型', badPlayedType.status === 200 && badPlayedType.body?.msg === '无效参数', JSON.stringify(badPlayedType.body));

  const badReport = await api('POST', '/api/stream/playback/progress', {
    item_type: 'season',
    item_id: SEASON,
    asset_id: 'demo-bbb-720',
    position_ticks: 1e12,
  });
  check('进度上报拒绝 season', badReport.status === 200 && badReport.body?.msg === '无效参数', JSON.stringify(badReport.body));

  const badReportId = await api('POST', '/api/stream/playback/stopped', {
    item_type: 'movie',
    item_id: 'nope-9999',
    position_ticks: 1e12,
  });
  check('进度上报不存在的影片返回媒体不存在', badReportId.status === 200 && badReportId.body?.msg === '媒体不存在', JSON.stringify(badReportId.body));

  const badHidden = await api('POST', '/api/stream/me/hidden', {});
  check('隐藏缺少 media_id 返回无效参数', badHidden.status === 200 && badHidden.body?.msg === '无效参数', JSON.stringify(badHidden.body));

  check('所有校验失败都没有落库', dbStates().length === 0 && dbFavorites().length === 0, JSON.stringify({ s: dbStates().length, f: dbFavorites().length }));

  /* ---------------------------------------------------------------- */
  /* 3. favourites: API write, read, remove                            */
  /* ---------------------------------------------------------------- */
  const favMovie = await api('POST', '/api/stream/me/favorites', { item_type: 'movie', item_id: MOVIE });
  check('收藏电影成功', favMovie.status === 200 && favMovie.body?.ok === true, JSON.stringify(favMovie.body));
  check('收藏响应回显 favorited=true', favMovie.body?.data?.favorited === true && favMovie.body?.data?.item_id === MOVIE, JSON.stringify(favMovie.body?.data));

  const favTv = await api('POST', '/api/stream/me/favorites', { item_type: 'tv', item_id: TV });
  const favPerson = await api('POST', '/api/stream/me/favorites', { item_type: 'person', item_id: PERSON });
  check('收藏剧集成功', favTv.body?.ok === true, JSON.stringify(favTv.body));
  check('收藏人物成功', favPerson.body?.ok === true, JSON.stringify(favPerson.body));

  const favAgain = await api('POST', '/api/stream/me/favorites', { item_type: 'movie', item_id: MOVIE });
  check('重复收藏幂等', favAgain.body?.ok === true && dbFavorites().filter((r) => r.itemId === MOVIE).length === 1, JSON.stringify(dbFavorites()));

  const favList = await api('GET', '/api/stream/me/favorites?type=movie&page_size=20');
  check('收藏列表按类型过滤', favList.body?.ok === true && favList.body?.data?.items?.length === 1, JSON.stringify(favList.body?.data?.total));
  check('收藏列表回显分页字段', favList.body?.data?.page === 1 && favList.body?.data?.page_size === 20 && favList.body?.data?.total === 1, JSON.stringify(favList.body?.data));
  // Upstream returns whole decorated objects here (`data.pages.flatMap(t => t.items)`),
  // not id rows - the favourites page feeds them straight into MovieCard.
  const favRow = favList.body?.data?.items?.[0];
  check('收藏行是装饰后的影片对象', favRow?.id === MOVIE && typeof favRow?.title === 'string' && Boolean(favRow?.user_state), JSON.stringify(favRow).slice(0, 160));

  const favAll = await api('GET', '/api/stream/me/favorites');
  check('收藏列表不带类型时返回全部', favAll.body?.data?.total === 3, JSON.stringify(favAll.body?.data?.total));

  const favBadType = await api('GET', '/api/stream/me/favorites?type=season');
  check('收藏列表未知类型返回空集', favBadType.body?.ok === true && favBadType.body?.data?.total === 0, JSON.stringify(favBadType.body?.data));

  const boot = await state();
  check('bootstrap 按类型分组收藏', boot?.favorites?.movie?.includes(MOVIE) && boot?.favorites?.tv?.includes(TV) && boot?.favorites?.person?.includes(PERSON), JSON.stringify(boot?.favorites));

  const favDel = await api('DELETE', `/api/stream/me/favorites/person/${PERSON}`);
  check('取消收藏成功', favDel.body?.ok === true && favDel.body?.data?.favorited === false, JSON.stringify(favDel.body));
  const favDelAgain = await api('DELETE', `/api/stream/me/favorites/person/${PERSON}`);
  check('重复取消收藏仍返回 ok', favDelAgain.body?.ok === true, JSON.stringify(favDelAgain.body));
  check('取消收藏已删行', dbFavorites().filter((r) => r.itemId === PERSON).length === 0, JSON.stringify(dbFavorites()));
  const bootAfter = await state();
  check('bootstrap 中人物收藏已消失', !bootAfter?.favorites?.person?.includes(PERSON), JSON.stringify(bootAfter?.favorites));

  /* ---------------------------------------------------------------- */
  /* 4. favourites through the UI, and they survive a reload            */
  /* ---------------------------------------------------------------- */
  await page.goto(`${BASE}/stream/movies/${MOVIE}`, { waitUntil: 'domcontentloaded' });
  await settle('button[aria-label="加入收藏"], button[aria-label="取消收藏"]');
  const favBtn = page.locator('button[aria-label="加入收藏"], button[aria-label="取消收藏"]').first();
  check('详情页渲染收藏按钮', (await favBtn.count()) === 1);
  check('详情页读到服务端收藏状态', (await favBtn.getAttribute('aria-pressed')) === 'true', `aria-pressed=${await favBtn.getAttribute('aria-pressed')}`);

  await api('DELETE', `/api/stream/me/favorites/movie/${MOVIE}`);
  await api('DELETE', `/api/stream/me/favorites/tv/${TV}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle('button[aria-label="加入收藏"], button[aria-label="取消收藏"]');
  const favBtn2 = page.locator('button[aria-label="加入收藏"], button[aria-label="取消收藏"]').first();
  check('清库后详情页收藏按钮回到未收藏', (await favBtn2.getAttribute('aria-pressed')) === 'false', `aria-pressed=${await favBtn2.getAttribute('aria-pressed')}`);

  await favBtn2.click();
  await page.waitForTimeout(1200);
  check('点击后收藏按钮选中', (await favBtn2.getAttribute('aria-pressed')) === 'true', `aria-pressed=${await favBtn2.getAttribute('aria-pressed')}`);
  check('点击收藏已写入数据库', dbFavorites().some((r) => r.itemId === MOVIE && r.itemType === 'movie'), JSON.stringify(dbFavorites()));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle('button[aria-label="加入收藏"], button[aria-label="取消收藏"]');
  const favBtn3 = page.locator('button[aria-label="加入收藏"], button[aria-label="取消收藏"]').first();
  check('刷新后收藏状态仍在（服务端持久化）', (await favBtn3.getAttribute('aria-pressed')) === 'true', `aria-pressed=${await favBtn3.getAttribute('aria-pressed')}`);

  await favBtn3.click();
  await page.waitForTimeout(1200);
  check('再次点击取消收藏', (await favBtn3.getAttribute('aria-pressed')) === 'false', `aria-pressed=${await favBtn3.getAttribute('aria-pressed')}`);
  check('取消收藏已删数据库行', dbFavorites().filter((r) => r.itemId === MOVIE).length === 0, JSON.stringify(dbFavorites()));

  /* ---------------------------------------------------------------- */
  /* 5. watched marks: movie, season cascade, series subtree clear      */
  /* ---------------------------------------------------------------- */
  const playedMovie = await api('POST', '/api/stream/me/played', { item_type: 'movie', item_id: MOVIE });
  check('标记电影已看成功', playedMovie.body?.ok === true && playedMovie.body?.data?.played === true, JSON.stringify(playedMovie.body));
  const movieRow = await rowOf(MOVIE);
  check('已看电影行 played=true', movieRow?.played === true, JSON.stringify(movieRow));
  check('已看电影行进度为 100%', movieRow?.progress_pct === 100, JSON.stringify(movieRow));
  check('已看电影行位置钉在片尾', movieRow?.duration_sec > 0 && movieRow?.position_ticks === movieRow.duration_sec * 1e7, JSON.stringify(movieRow));
  check('已看电影行 media_id 指向自身', movieRow?.media_id === MOVIE && movieRow?.season_id === null, JSON.stringify(movieRow));
  check('已看电影行落库', dbStates([MOVIE]).some((r) => r.played === 1), JSON.stringify(dbStates([MOVIE])));

  const playedSeason = await api('POST', '/api/stream/me/played', { item_type: 'season', item_id: SEASON });
  check('标记整季已看成功', playedSeason.body?.ok === true, JSON.stringify(playedSeason.body));
  const seasonRows = (await state()).states.filter((row) => row.item_id === SEASON || row.item_id.startsWith(`${TV}:${SEASON}-ep-`));
  check('整季已看写入季行', seasonRows.some((row) => row.item_id === SEASON && row.played), JSON.stringify(seasonRows.find((r) => r.item_id === SEASON)));
  const seasonEpisodes = seasonRows.filter((row) => row.item_type === 'episode');
  check('整季已看级联到所有分集', seasonEpisodes.length > 0 && seasonEpisodes.every((row) => row.played), `episodes=${seasonEpisodes.length}`);
  check('级联分集带正确 season_id', seasonEpisodes.every((row) => row.season_id === SEASON), JSON.stringify(seasonEpisodes[0]));
  check('级联分集 media_id 指向剧集', seasonEpisodes.every((row) => row.media_id === TV), JSON.stringify(seasonEpisodes[0]));

  const playedEpisode = await api('POST', '/api/stream/me/played', { item_type: 'episode', item_id: EPISODE });
  check('单独标记分集已看成功', playedEpisode.body?.ok === true, JSON.stringify(playedEpisode.body));

  const clearSeason = await api('DELETE', `/api/stream/me/played/season/${SEASON}`);
  check('清除整季记录成功', clearSeason.body?.ok === true, JSON.stringify(clearSeason.body));
  const afterSeasonClearBoot = await state();
  const afterSeasonClear = (afterSeasonClearBoot?.states ?? []).filter((row) => row.item_id === SEASON || row.item_id.startsWith(`${TV}:${SEASON}-ep-`));
  check('清除整季后季与分集行全部删除', afterSeasonClear.length === 0, JSON.stringify(afterSeasonClear.map((r) => r.item_id)));
  check('清除整季在库里留下墓碑而非残行', dbLiveStates([SEASON]).length === 0 && dbTombstones().includes(SEASON), JSON.stringify(dbTombstones()));
  check('bootstrap 把墓碑作为 cleared 键返回', afterSeasonClearBoot?.cleared?.includes(SEASON) && afterSeasonClearBoot?.cleared?.includes(`${TV}:${SEASON}*`), JSON.stringify(afterSeasonClearBoot?.cleared));

  await api('POST', '/api/stream/me/played', { item_type: 'season', item_id: SEASON });
  await api('POST', '/api/stream/me/played', { item_type: 'episode', item_id: EPISODE });
  const clearTv = await api('DELETE', `/api/stream/me/played/tv/${TV}`);
  check('清除整部剧集成功', clearTv.body?.ok === true, JSON.stringify(clearTv.body));
  const afterTvClear = (await state()).states.filter((row) => row.media_id === TV);
  check('清除整部后该剧子树全部删除', afterTvClear.length === 0, JSON.stringify(afterTvClear.map((r) => r.item_id)));
  check('清除整部只留一条剧级墓碑', dbLiveStates().filter((r) => r.mediaId === TV).length === 0 && dbTombstones().includes(TV), JSON.stringify(dbTombstones()));
  check('清除整部没有误删电影行', (await rowOf(MOVIE))?.played === true, JSON.stringify(await rowOf(MOVIE)));

  const clearAgain = await api('DELETE', `/api/stream/me/played/tv/${TV}`);
  check('重复清除整部仍返回 ok', clearAgain.body?.ok === true, JSON.stringify(clearAgain.body));

  const clearMovie = await api('DELETE', `/api/stream/me/played/movie/${MOVIE}`);
  check('清除电影记录成功', clearMovie.body?.ok === true, JSON.stringify(clearMovie.body));
  check('清除电影后行已删除', (await rowOf(MOVIE)) === null, JSON.stringify(await rowOf(MOVIE)));
  check('清除电影后没有活跃行', dbLiveStates([MOVIE]).length === 0, JSON.stringify(dbStates([MOVIE])));

  /* ---------------------------------------------------------------- */
  /* 6. playback reporting: progress / stopped / finished               */
  /* ---------------------------------------------------------------- */
  await api('POST', '/api/stream/me/played', { item_type: 'movie', item_id: MOVIE });
  const durationSec = (await rowOf(MOVIE))?.duration_sec ?? 0;
  check('取得电影真实时长', durationSec > 0, `durationSec=${durationSec}`);
  await api('DELETE', `/api/stream/me/played/movie/${MOVIE}`);

  const thirtyPct = Math.round(durationSec * 0.3) * 1e7;
  const progress = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: thirtyPct,
  });
  check('进度上报成功', progress.body?.ok === true && progress.body?.data?.played === false, JSON.stringify(progress.body));
  check('重新上报会撤销此前的清除墓碑', dbTombstones().includes(MOVIE) === false, JSON.stringify(dbTombstones()));
  const progressRow = await rowOf(MOVIE);
  check('进度上报按 ticks 原样存储', progressRow?.position_ticks === thirtyPct, JSON.stringify(progressRow));
  check('进度百分比由时长换算', progressRow?.progress_pct === 30, `pct=${progressRow?.progress_pct}`);
  check('进度上报不标记已看', progressRow?.played === false, JSON.stringify(progressRow));
  check('进度上报记录时长', progressRow?.duration_sec === durationSec, JSON.stringify(progressRow));
  check('进度上报落库', dbStates([MOVIE]).some((r) => r.positionTicks === thirtyPct), JSON.stringify(dbStates([MOVIE])));

  const overlong = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: 1e13,
  });
  check('超出片长的位置上报成功', overlong.body?.ok === true, JSON.stringify(overlong.body));
  const clamped = await rowOf(MOVIE);
  check('超出片长的位置被夹到片尾', clamped?.position_ticks === durationSec * 1e7 && clamped?.progress_pct === 100, JSON.stringify(clamped));

  const zero = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: 0,
  });
  check('位置为 0 的上报不覆盖已有进度', zero.body?.ok === true && (await rowOf(MOVIE))?.progress_pct === 100, JSON.stringify(await rowOf(MOVIE)));

  const negative = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: -5e12,
  });
  check('负数位置按 0 处理', negative.body?.ok === true && (await rowOf(MOVIE))?.progress_pct === 100, JSON.stringify(await rowOf(MOVIE)));

  await api('DELETE', `/api/stream/me/played/movie/${MOVIE}`);
  await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: thirtyPct,
  });
  const stopped = await api('POST', '/api/stream/playback/stopped', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: Math.round(durationSec * 0.45) * 1e7,
  });
  check('退出上报成功', stopped.body?.ok === true && stopped.body?.data?.played === false, JSON.stringify(stopped.body));
  const stoppedRow = await rowOf(MOVIE);
  check('退出上报更新到最新位置', stoppedRow?.progress_pct === 45, JSON.stringify(stoppedRow));
  check('退出上报不标记已看', stoppedRow?.played === false, JSON.stringify(stoppedRow));

  const finished = await api('POST', '/api/stream/playback/finished', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: Math.round(durationSec * 0.45) * 1e7,
  });
  check('完成上报成功', finished.body?.ok === true && finished.body?.data?.played === true, JSON.stringify(finished.body));
  const finishedRow = await rowOf(MOVIE);
  check('完成上报标记已看', finishedRow?.played === true, JSON.stringify(finishedRow));
  check('完成上报把进度钉到 100%', finishedRow?.progress_pct === 100, JSON.stringify(finishedRow));
  check('完成上报把位置钉到片尾', finishedRow?.position_ticks === durationSec * 1e7, JSON.stringify(finishedRow));

  const epReport = await api('POST', '/api/stream/playback/progress', {
    item_type: 'episode',
    item_id: EPISODE,
    asset_id: 'demo-bbb-720',
    position_ticks: 6e9,
  });
  check('分集进度上报成功', epReport.body?.ok === true, JSON.stringify(epReport.body));
  const epRow = await rowOf(EPISODE);
  check('分集行归属剧集', epRow?.media_id === TV && epRow?.season_id === SEASON, JSON.stringify(epRow));
  // The series tombstone left by section 5 covers this episode, and a stored
  // tombstone would zero the position the player just reported.
  check('上报分集撤销覆盖它的剧级墓碑', !dbTombstones().includes(TV) && dbLiveStates([EPISODE]).length === 1, JSON.stringify(dbTombstones()));

  const statesList = await api('GET', '/api/stream/me/playback-states?page_size=12');
  // Upstream's shape: `{ resume: [...], next_up: [...] }` grouped per title.
  const feed = statesList.body?.data;
  check('playback-states 返回上游分组形状', statesList.body?.ok === true && Array.isArray(feed?.resume) && Array.isArray(feed?.next_up), JSON.stringify({ resume: feed?.resume?.length, next_up: feed?.next_up?.length }));
  check('playback-states 每组含 media_id/title/resume/next_up', (feed?.resume ?? []).every((g) => 'media_id' in g && 'title' in g && 'resume' in g && 'next_up' in g), JSON.stringify(feed?.resume?.[0] ?? null).slice(0, 160));
  // The freshly reported row is the *episode* above: `MOVIE` was reported
  // `finished` a few calls earlier, so upstream's ordering rule (account rows
  // first, `last_played_at` desc) puts the episode at the head and drops the
  // finished movie out of "继续观看" entirely.
  const resumeIds = (feed?.resume ?? []).map((g) => g.resume?.item_id);
  check('playback-states 含刚上报的行', resumeIds.includes(EPISODE), JSON.stringify(resumeIds));
  check('刚上报的行排在继续观看首位', resumeIds[0] === EPISODE, JSON.stringify(resumeIds.slice(0, 3)));
  check('看完的电影不再出现在继续观看', !resumeIds.includes(MOVIE), JSON.stringify(resumeIds));

  /* ---------------------------------------------------------------- */
  /* 7. hidden: "remove from continue watching" persists                */
  /* ---------------------------------------------------------------- */
  await api('DELETE', `/api/stream/me/played/movie/${MOVIE}`);
  await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: thirtyPct,
  });
  const hide = await api('POST', '/api/stream/me/hidden', { media_id: MOVIE });
  check('隐藏继续观看条目成功', hide.body?.ok === true && hide.body?.data?.hidden === true, JSON.stringify(hide.body));
  const hiddenState = await state();
  check('bootstrap 返回 hidden 列表', hiddenState?.hidden?.includes(MOVIE), JSON.stringify(hiddenState?.hidden));
  check('隐藏写入数据库行', dbStates([MOVIE]).some((r) => r.hidden === 1), JSON.stringify(dbStates([MOVIE])));
  check('隐藏不删除进度', hiddenState?.states?.find((r) => r.item_id === MOVIE)?.progress_pct === 30, JSON.stringify(hiddenState?.states?.find((r) => r.item_id === MOVIE)));

  const unhide = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: Math.round(durationSec * 0.5) * 1e7,
  });
  check('重新上报进度成功', unhide.body?.ok === true, JSON.stringify(unhide.body));
  const unhidden = await state();
  check('再次上报后取消隐藏', !unhidden?.hidden?.includes(MOVIE), JSON.stringify(unhidden?.hidden));

  /* ---------------------------------------------------------------- */
  /* 8. the home rows repaint from the hydrated mirror                  */
  /* ---------------------------------------------------------------- */
  async function rowHrefs(title) {
    return page.evaluate((label) => {
      const section = [...document.querySelectorAll('section')].find(
        (node) => node.querySelector('h2')?.textContent?.trim() === label
      );
      if (!section) return null;
      return [...section.querySelectorAll('a[href^="/stream/"]')].map((a) => a.getAttribute('href'));
    }, title);
  }

  await page.goto(`${BASE}/stream`, { waitUntil: 'domcontentloaded' });
  await settle('section h2, [id^="ep-"]');
  await page.mouse.move(10, 940);

  let resume = await rowHrefs('继续观看');
  check('首页渲染继续观看行', Array.isArray(resume), JSON.stringify(resume));
  check('继续观看行含刚上报的电影', resume?.includes(`/stream/movies/${MOVIE}`), JSON.stringify(resume?.slice(0, 5)));

  const pctLabel = await page.evaluate((id) => {
    const section = [...document.querySelectorAll('section')].find(
      (node) => node.querySelector('h2')?.textContent?.trim() === '继续观看'
    );
    const link = section?.querySelector(`a[href="/stream/movies/${id}"]`);
    return link?.textContent ?? '';
  }, MOVIE);
  check('继续观看卡片显示已看百分比', /\d+%/.test(pctLabel), JSON.stringify(pctLabel.slice(0, 80)));

  await api('POST', '/api/stream/me/hidden', { media_id: MOVIE });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle('section h2, [id^="ep-"]');
  resume = await rowHrefs('继续观看');
  check('隐藏后继续观看行移除该片', !resume?.includes(`/stream/movies/${MOVIE}`), JSON.stringify(resume?.slice(0, 5)));

  await api('POST', '/api/stream/playback/finished', {
    item_type: 'movie',
    item_id: MOVIE,
    asset_id: 'demo-bbb-720',
    position_ticks: durationSec * 1e7,
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle('section h2, [id^="ep-"]');
  resume = await rowHrefs('继续观看');
  check('看完后电影从继续观看行消失', !resume?.includes(`/stream/movies/${MOVIE}`), JSON.stringify(resume?.slice(0, 5)));
  check('看完后继续观看行仍有其它内容', resume && resume.length > 0, `count=${resume?.length}`);

  /* ---------------------------------------------------------------- */
  /* 9. the detail page reflects watched state and the episode toggle   */
  /* ---------------------------------------------------------------- */
  await page.goto(`${BASE}/stream/tv/${TV}`, { waitUntil: 'domcontentloaded' });
  await settle('section h2, [id^="ep-"]');
  await page.mouse.move(10, 940);

  // Pin the assertions to ep-001's own row (`<li id="ep-...">`), not to
  // whichever toggle happens to be first: the page jumps to the season that
  // holds the resume pointer, so "first" is not necessarily our episode.
  const epRowDom = page.locator(`[id="ep-${EPISODE}"]`);
  check('剧集详情页渲染上报过的分集行', (await epRowDom.count()) === 1, `count=${await epRowDom.count()}`);
  const epToggle = epRowDom.locator('button[aria-label="标记已观看"], button[aria-label="移除观看记录"]');
  check('分集行渲染已看切换按钮', (await epToggle.count()) === 1, `count=${await epToggle.count()}`);
  const firstLabel = await epToggle.getAttribute('aria-label');
  check('已有上报的分集显示为移除观看记录', firstLabel === '移除观看记录', `label=${firstLabel}`);

  await epToggle.click();
  await page.waitForTimeout(1800);
  const afterClick = dbLiveStates().filter((r) => r.itemId.startsWith(`${TV}:`));
  check('点击移除后分集行已从数据库删除', afterClick.length === 0, JSON.stringify(afterClick.map((r) => r.itemId)));
  check('点击移除后库里留下墓碑（种子状态不会回灌）', dbTombstones().includes(EPISODE), JSON.stringify(dbTombstones()));
  const toggleNow = page.locator(`[id="ep-${EPISODE}"] button[aria-label="标记已观看"], [id="ep-${EPISODE}"] button[aria-label="移除观看记录"]`);
  check('移除后切换按钮回到标记已观看', (await toggleNow.getAttribute('aria-label')) === '标记已观看', `label=${await toggleNow.getAttribute('aria-label')}`);

  await toggleNow.click();
  await page.waitForTimeout(1800);
  check('点击标记已看写入数据库', dbLiveStates([EPISODE]).some((r) => r.played === 1), JSON.stringify(dbStates([EPISODE])));
  check('重新标记已看撤销墓碑', !dbTombstones().includes(EPISODE), JSON.stringify(dbTombstones()));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle('section h2, [id^="ep-"]');
  const afterReload = page.locator(`[id="ep-${EPISODE}"] button[aria-label="标记已观看"], [id="ep-${EPISODE}"] button[aria-label="移除观看记录"]`);
  check('刷新后分集已看状态仍在', (await afterReload.getAttribute('aria-label')) === '移除观看记录', `label=${await afterReload.getAttribute('aria-label')}`);
  check('刷新后分集行显示已观看角标', (await page.locator(`[id="ep-${EPISODE}"]`).innerText()).includes('已观看'), JSON.stringify((await page.locator(`[id="ep-${EPISODE}"]`).innerText()).slice(0, 60)));

  const seasonClear = page.locator('button', { hasText: '观看记录' }).first();
  check('季卡片渲染观看记录清除按钮', (await seasonClear.count()) >= 1, `count=${await seasonClear.count()}`);
  await api('POST', '/api/stream/me/played', { item_type: 'season', item_id: SEASON });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle('section h2, [id^="ep-"]');
  await page.mouse.move(10, 940);
  const beforeSeasonClear = dbLiveStates().filter((r) => r.itemId === SEASON || r.itemId.startsWith(`${TV}:`));
  check('整季已看后数据库有季与分集行', beforeSeasonClear.length > 1, `rows=${beforeSeasonClear.length}`);
  // The page opens on the season holding the resume pointer (s03 here), and the
  // "观看记录" pill always clears the *active* season - so pin s01 first.
  const seasonTab = page.locator('button', { hasText: '第 1 季' }).first();
  check('详情页渲染季选项卡', (await seasonTab.count()) === 1, `count=${await seasonTab.count()}`);
  await seasonTab.click();
  await page.waitForSelector(`[id="ep-${EPISODE}"]`, { timeout: 15000 });
  await page.waitForTimeout(400);
  await page.locator('button', { hasText: '观看记录' }).first().click();
  await page.waitForTimeout(2200);
  const seasonClearedRows = dbLiveStates().filter((r) => r.itemId === SEASON || r.itemId.startsWith(`${TV}:`));
  check('点击清除后整季子树从数据库删除', seasonClearedRows.length === 0, JSON.stringify(seasonClearedRows.map((r) => r.itemId)));
  check('点击清除后整季墓碑落库', dbTombstones().includes(SEASON), JSON.stringify(dbTombstones()));
  const clearedEpisodeRow = page.locator(`[id="ep-${EPISODE}"] button[aria-label="标记已观看"], [id="ep-${EPISODE}"] button[aria-label="移除观看记录"]`);
  check('整季清除后分集按钮回到标记已观看', (await clearedEpisodeRow.getAttribute('aria-label')) === '标记已观看', `label=${await clearedEpisodeRow.getAttribute('aria-label')}`);

  /* ---------------------------------------------------------------- */
  /* 10. the collection pages render with our rows in place             */
  /* ---------------------------------------------------------------- */
  for (const path of ['/stream', '/stream/movies', '/stream/series', '/stream/favorites', `/stream/movies/${MOVIE}`, `/stream/tv/${TV}`]) {
    await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
    // An h1 only exists past the access gate, so its presence proves the page
    // rendered; /stream has no h1 and reports its rows instead. Body length is
    // a bad proxy here - the favourites page is image-heavy and legitimately
    // short when the account has nothing saved.
    const heading = path === '/stream' ? 'section h2' : 'h1';
    await settle(heading);
    const rendered = await page.evaluate(() => ({
      chars: document.body.innerText.length,
      heading: document.querySelector('h1, section h2')?.textContent?.trim() ?? null,
      links: document.querySelectorAll('a[href^="/stream/"]').length,
    }));
    check(
      `${path} 正常渲染`,
      rendered.chars > 60 && Boolean(rendered.heading) && rendered.links > 0,
      JSON.stringify(rendered)
    );
  }

  /* ---------------------------------------------------------------- */
  /* teardown                                                          */
  /* ---------------------------------------------------------------- */
  db.prepare('DELETE FROM MediaFavorite WHERE userId = ?').run(UID);
  db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ?').run(UID);
  const leftovers = dbStates().length + dbFavorites().length;
  db.close();
  check('测试数据已清理', leftovers === 0, `leftovers=${leftovers}`);

  check('过程没有控制台报错', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  check('过程没有意外的服务端错误', serverErrors.length === 0, JSON.stringify(serverErrors.slice(0, 4)));

  await browser.close();

  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error('脚本异常退出：', error);
  process.exit(1);
});
