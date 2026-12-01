/**
 * Coverage check for the five real feature pages the route audit found with no
 * automated verification at all:
 *
 *   /stream/hot                                  (components/media-service/HotPage.tsx)
 *   /stream/collections/[collectionID]           (CollectionPage.tsx)
 *   /stream/persons/[personID]                   (PersonPage.tsx)
 *   /user/help/tutorial/[id]                     (UserTutorialDetailPage.tsx)
 *   /user/help/media-requests/topics/[topicID]   (MediaRequestTopicDetail.tsx)
 *
 * The other six uncovered routes from that audit (/register and the five
 * /pub/* pages) are plain redirect() aliases and are asserted separately.
 *
 * Three signals per page, because "it renders" is not the same as "it works":
 *   1. contract - the real rows and payloads are on screen, and a write that
 *      the page offers (person favourite, sort param, topic request item)
 *      survives the round trip down to SQLite.
 *   2. theme - dark and light are both legible, and no text run keeps a frozen
 *      colour while its backdrop clearly changes. That is the bug class the
 *      user reported by hand ("黑白模式切换时有些文字颜色没跟着变"), so it is
 *      now a gate instead of something to notice on a screenshot.
 *   3. responsive - mobile / tablet / desktop with nothing clipped and no
 *      horizontal overflow.
 *
 * The no-plan account is checked too: the topic route must show upstream's
 * subscription gate rather than an empty detail.
 *
 * Everything serial, one headless browser. Requires a dev server on
 * 127.0.0.1:5001. Run:
 *   nice -n 15 node scripts/media-deep-pages-check.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, logMark, readLogDelta, UPSTREAM_BLOCK_MARKER,
} from './lib/upstream-guard.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const DEV_LOG = '/tmp/panel-dev.log';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const USER = 'zz-speed-ui';
const PASS = 'SpeedUi2026!';
const NOPLAN = 'zz-speed-noplan';
const NOPLAN_PASS = 'NoPlan2026!';

/** Seeded catalogue rows this script reads back. */
const COLLECTION = 'col-01';        // 华语电影, movie, 38 titles
const SIBLING = 'col-04';           // 欧美电影, movie, 41 titles
const TV_COLLECTION = 'col-02';     // 华语剧集, tv - must NOT be a pill tab here
const PERSON = 'p-001';             // Camille Iversen, 51 works
const TUTORIAL_ID = 1;              // 关于 视屿影业 服务简介
const TOPIC_ID = '20e4e197-c108-4b15-bd91-ab353d2a6170'; // Paper Circuit, in library

/** Throwaway request item so the topic detail is not asserted against an empty list. */
const TEMP_ITEM = 'zz-deep-pages-item';
const TEMP_ITEM_TEXT = 'ZZCHECK 第 3 集片源缺少中文字幕';

/** Unreadable below this; theme-sweep draws the same line as HARD_RATIO. */
const HARD_RATIO = 2.0;
/**
 * Floor for the share of text runs whose backdrop really could be resolved.
 * A `busy` run (gradient/photo behind it) is exempt from the contrast checks,
 * so if most of a page came back busy the theme gate would be green without
 * having judged anything. This keeps that silent no-op impossible.
 */
const MIN_JUDGED_RATIO = Number(process.env.MIN_JUDGED_RATIO || 0.6);

/**
 * `marker` is what proves the page really painted: these routes render a
 * spinner/gate first, so measuring before it resolves silently audits an empty
 * document (that is how the topic page came back with three text runs).
 */
const PAGES = [
  { key: 'hot', path: '/stream/hot', marker: 'h1:has-text("热播")' },
  { key: 'collection', path: `/stream/collections/${COLLECTION}`, marker: 'h1:has-text("华语电影")' },
  { key: 'person', path: `/stream/persons/${PERSON}`, marker: 'h1:has-text("Camille Iversen")' },
  { key: 'tutorial', path: `/user/help/tutorial/${TUTORIAL_ID}`, marker: 'h1:has-text("服务简介")' },
  { key: 'topic', path: `/user/help/media-requests/topics/${TOPIC_ID}`, marker: 'button[aria-label="返回请求列表"]' },
];
const VIEWPORTS = [[390, 844, 'mobile'], [834, 1112, 'tablet'], [1440, 950, 'desktop']];

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/* ------------------------------------------------------------------ */
/* SQLite truth                                                        */
/* ------------------------------------------------------------------ */

const account = db.prepare('SELECT id FROM User WHERE username = ?').get(USER);
if (!account) {
  console.error(`测试账号 ${USER} 不存在，先跑 scripts/speed-ui-check.mjs 建号`);
  process.exit(1);
}
const UID = Number(account.id);

/** Shelf names read back by id, so a reseeded catalogue cannot silently drift. */
const collectionName = (id) => db
  .prepare('SELECT name, mediaType FROM MediaCollection WHERE id = ?')
  .get(id);
const SHELF = collectionName(COLLECTION);
const SHELF_SIBLING = collectionName(SIBLING);
const SHELF_TV = collectionName(TV_COLLECTION);
/** Item counts straight from the catalogue join, so the copy checks stay honest. */
const shelfItemCount = (id) => Number(db.prepare(
  'SELECT COUNT(*) AS n FROM MediaItem WHERE collectionId = ?',
).get(id).n);
const SHELF_ITEM_COUNT = shelfItemCount(COLLECTION);
const SIBLING_ITEM_COUNT = shelfItemCount(SIBLING);
if (!SHELF || !SHELF_SIBLING || !SHELF_TV) {
  console.error('MediaCollection 种子数据缺失（col-01/col-02/col-04），先跑 scripts/seed-media.mjs');
  process.exit(1);
}

/** Views the tutorial API increments, restored in the teardown. */
const TUTORIAL_VIEWS_BEFORE = db
  .prepare('SELECT views FROM Document WHERE id = ?')
  .get(TUTORIAL_ID)?.views;

/**
 * Poll SQLite until `probe()` is truthy (or the deadline passes). Writes from
 * the page are async, so reading once right after a click is a race.
 */
async function untilDb(probe, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await new Promise((r) => setTimeout(r, 250));
  }
}

function cleanupRows() {
  db.prepare('DELETE FROM MediaFavorite WHERE userId = ?').run(UID);
  db.prepare('DELETE FROM MediaRequestItem WHERE id = ?').run(TEMP_ITEM);
  if (typeof TUTORIAL_VIEWS_BEFORE === 'number') {
    db.prepare('UPDATE Document SET views = ? WHERE id = ?').run(TUTORIAL_VIEWS_BEFORE, TUTORIAL_ID);
  }
}
cleanupRows(); // an aborted previous run must not poison the round-trip asserts

const topic = db
  .prepare('SELECT title, mediaType, tmdbId, libraryMediaId, year FROM MediaRequestTopic WHERE id = ?')
  .get(TOPIC_ID);
if (!topic) {
  console.error(`求片议题 ${TOPIC_ID} 不存在`);
  process.exit(1);
}
db.prepare(
  `INSERT INTO MediaRequestItem (id, topicId, userId, userName, requestType, content, status, autoComplete, createdAt)
   VALUES (?, ?, ?, ?, 'missing', ?, 'pending', 1, ?)`,
).run(TEMP_ITEM, TOPIC_ID, UID, USER, TEMP_ITEM_TEXT, Date.now());

/** Every visible text run with its own colour and the backdrop painted behind it. */
const collectRuns = () => {
  // Computed colours come back in whatever space the stylesheet used - this
  // theme is written in oklch()/color-mix(), which no regex can decode (that
  // dropped 46 runs on the topic page alone). Painting the string into a 1x1
  // canvas and reading it back resolves every colour space, as theme-sweep does.
  const cv = document.createElement('canvas');
  cv.width = 1;
  cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const parse = (value) => {
    if (!value) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return d[3] === 0 ? null : [d[0], d[1], d[2], d[3] / 255];
  };
  /** Composite a stack of rgba layers over an opaque base. */
  const flatten = (layers, base) =>
    layers.reduce((acc, [r, g, b, a]) => [
      r * a + acc[0] * (1 - a),
      g * a + acc[1] * (1 - a),
      b * a + acc[2] * (1 - a),
    ], base);

  const root = parse(getComputedStyle(document.documentElement).backgroundColor) ||
    parse(getComputedStyle(document.body).backgroundColor) ||
    [255, 255, 255];
  const canvas = flatten([root], [255, 255, 255]).slice(0, 3);

  const runs = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let index = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    index += 1;
    const text = (node.nodeValue || '').trim();
    if (!text) continue;
    const el = node.parentElement;
    if (!el) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;

    const fg = parse(style.color);
    if (!fg) continue; // unpaintable or fully transparent ink is not a text run
    // Nearest ancestors that actually paint something behind this text. A
    // gradient or photo in that chain makes the real backdrop unknowable from
    // computed styles, so the run is flagged `busy` instead of being judged
    // against a colour nobody painted (the brand "Z" badge sits on a gold
    // gradient with ink-950 text - legible, but its backgroundColor is empty).
    // `busy` runs are the only ones these checks cannot judge, so the ratio of
    // judgeable runs per page is asserted below: a page that came back mostly
    // `busy` would otherwise pass the theme gates by measuring almost nothing.
    const layers = [];
    let busy = false;
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const s = getComputedStyle(p);
      const bg = parse(s.backgroundColor);
      // Only a gradient/photo painted *between* the text and the nearest opaque
      // fill makes the backdrop unknowable. Anything above an opaque fill is
      // hidden by it, so the walk stops there instead of exempting the whole
      // page because <body> happens to carry the aurora background.
      if (s.backgroundImage !== 'none') { busy = true; break; }
      if (bg && bg[3] > 0) layers.unshift(bg);
      if (bg && bg[3] > 0.995) break; // opaque fill: nothing above it can show through
    }
    runs.push({
      key: `${index}:${el.tagName}:${text.slice(0, 48)}`,
      text: text.slice(0, 48),
      color: fg.slice(0, 3),
      bg: busy ? null : flatten(layers, canvas),
      busy,
    });
  }
  return { canvas, runs };
};

/** WCAG relative luminance of an sRGB triple. */
const luminance = ([r, g, b]) => {
  const f = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const maxDelta = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** Elements wider than the viewport that no scroller can reach. */
const measureOverflow = () => {
  const inner = window.innerWidth;
  const scrollable = (n) => {
    for (let p = n.parentElement; p; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    return false;
  };
  const over = [...document.body.querySelectorAll('*')]
    .map((n) => ({ n, w: n.getBoundingClientRect().width }))
    .filter((e) => e.w > inner + 1 && !scrollable(e.n))
    .sort((a, b) => b.w - a.w)
    .slice(0, 3)
    .map((e) => `${e.n.tagName}.${String(e.n.className).slice(0, 40)}=${Math.round(e.w)}`);
  return { inner, over, docOverflow: document.documentElement.scrollWidth - inner };
};

/* ------------------------------------------------------------------ */

async function main() {
  // 本页清单本身不碰上游，但后台调度器（备份前同步、自动续费、佣金对账）会在任意
  // 时刻真登录上游，那会让下面「dev 日志零触达」的闸门偶发误红。闸门先于 logStart。
  const releaseUpstreamBlock = acquireUpstreamBlock('media-deep-pages-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  // Byte offset, consumed by readLogDelta() below (see upstream-guard.mjs: a
  // byte offset must slice bytes, not characters).
  const logStart = logMark(DEV_LOG);
  const upstreamHits = [];
  const consoleErrors = [];
  const serverErrors = [];

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--no-proxy-server'],
  });

  async function newSurface(theme, viewport = { width: 1440, height: 950 }) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    await context.addInitScript((t) => {
      try { localStorage.setItem('theme', t); } catch { /* opaque origin */ }
    }, theme);
    const page = await context.newPage();
    page.on('request', (r) => {
      if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
    });
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160));
    });
    page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));
    page.on('response', (res) => {
      if (res.status() >= 400) serverErrors.push({ status: res.status(), url: res.url().replace(BASE, '') });
    });
    return { context, page };
  }

  /** Sign in over the API; the session cookie is httpOnly. */
  async function loginAs({ context, page }, user, pass, expect) {
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username: user, password: pass, rememberMe: true },
    });
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    check(`登录 ${user} 成功`, res.status() === 200 && setCookie.length === 1, `status=${res.status()}`);
    if (!setCookie.length) return false;
    await context.addCookies([{
      name: 'token',
      value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
      domain: new URL(BASE).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    }]);
    await page.goto(BASE + '/stream', { waitUntil: 'domcontentloaded', timeout: 90000 });
    check(`登录后落在受保护区`, expect.test(page.url()), page.url());
    return true;
  }

  /**
   * `domcontentloaded` fires before these pages have their payload, and a cold
   * route takes seconds to compile, so every navigation waits for the marker
   * that proves the real content is on screen.
   */
  const unpainted = [];
  async function goto(page, path, marker) {
    const paint = async () => {
      await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 90000 });
      if (!marker) return true;
      return page.waitForSelector(marker, { timeout: 60000 })
        .then(() => true)
        .catch(() => false);
    };
    // One retry: a dev server recompiling a cold route can stall past the wait,
    // and silently measuring that empty document is how this script once scored
    // a real page at three text runs.
    if (!(await paint())) await paint();
    if (marker && !(await page.locator(marker).count())) {
      unpainted.push(path);
      check(`页面已渲染 ${path}`, false, `marker=${marker} url=${page.url()}`);
    }
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(400);
    await page.mouse.move(8, Math.min(700, page.viewportSize().height - 20));
  }

  /* ================= 1. dark theme: contracts ================= */
  const dark = await newSurface('dark');
  const page = dark.page;
  if (!(await loginAs(dark, USER, PASS, /\/stream/))) {
    await browser.close();
    process.exit(1);
  }

  /* --- /stream/hot --- */
  await goto(page, '/stream/hot', 'h1:has-text("热播")');
  const hotBadge = page.locator('.lib-hot-badge').first();
  await hotBadge.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  const hotBadgeText = (await hotBadge.innerText().catch(() => '')).trim();
  check('hot 标题与当前中文徽标都在', await page.locator('h1:has-text("热播")').count() === 1
    && hotBadgeText === '热门', hotBadgeText || '徽标未渲染');
  const hotCount = await page.locator('ul.grid > li').count();
  check('hot 展示前 100 部', hotCount === 100, `卡片=${hotCount}`);
  check('hot 计数文案含总数 254', await page.locator('text=/254 部影片/').count() > 0);
  const firstHot = await page.locator('ul.grid > li a[aria-label^="播放"]').first().getAttribute('href');
  check('hot 卡片指向详情路由', /^\/stream\/(movies|tv)\//.test(firstHot || ''), String(firstHot));

  /* --- /stream/collections/[collectionID] --- */
  await goto(page, `/stream/collections/${COLLECTION}`, `h1:has-text("${SHELF.name}")`);
  check(`合辑标题是 ${SHELF.name}`, await page.locator(`h1:has-text("${SHELF.name}")`).count() === 1);
  check(`合辑计数 ${SHELF_ITEM_COUNT} 部`, await page.locator(`text=/${SHELF.name} · ${SHELF_ITEM_COUNT} 部/`).count() > 0);
  const tabLabels = await page.locator('button[aria-pressed]').allInnerTexts();
  check('pill 标签只含电影合辑', tabLabels.some((t) => t.includes(SHELF.name))
    && tabLabels.some((t) => t.includes(SHELF_SIBLING.name))
    && !tabLabels.some((t) => t.includes(SHELF_TV.name)),
    JSON.stringify(tabLabels.slice(0, 8)));
  check('当前合辑标签是选中态', await page.locator(`button[aria-pressed="true"]:has-text("${SHELF.name}")`).count() === 1);
  const colCards = await page.locator('.lib-grid a[aria-label^="播放"]').count();
  check(`合辑渲染 ${SHELF_ITEM_COUNT} 张卡片`, colCards === SHELF_ITEM_COUNT, `卡片=${colCards}`);
  check('合辑不足一页时没有加载更多', await page.locator('button:has-text("加载更多")').count() === 0);

  // Sort lives in the URL (router.replace), so it must survive a reload.
  await page.locator('button[title="排序方式"]').first().click();
  await page.locator('[role="option"]:has-text("名称")').click();
  // Next dev can spend longer than a fixed sleep compiling the route. Wait for
  // the actual navigation state so this check tests the URL contract rather
  // than a timing accident.
  await page.waitForURL(/sort_by=title(?:&|%26).*sort_order=asc|sort_order=asc(?:&|%26).*sort_by=title/, { timeout: 15000 });
  check('切换排序写入 URL', /sort_by=title/.test(page.url()) && /sort_order=asc/.test(page.url()), page.url());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`h1:has-text("${SHELF.name}")`, { timeout: 45000 }).catch(() => {});
  await page.locator('button[title="排序方式"] span:has-text("名称")').waitFor({ state: 'visible', timeout: 15000 });
  check('刷新后排序保持', /sort_by=title/.test(page.url())
    && await page.locator('button[title="排序方式"] span:has-text("名称")').count() > 0, page.url());

  // Switching pill tabs keeps the sort, exactly like upstream.
  const switchedUrl = page.waitForURL(
    new RegExp(`/stream/collections/${SIBLING}(?:\\?|$)`),
    { timeout: 45000 },
  ).catch(() => null);
  await page.locator(`button[aria-pressed="false"]:has-text("${SHELF_SIBLING.name}")`).click();
  await switchedUrl;
  await page.waitForSelector(`h1:has-text("${SHELF_SIBLING.name}")`, { timeout: 45000 }).catch(() => {});
  const switchedCountText = page.getByText(`${SHELF_SIBLING.name} · ${SIBLING_ITEM_COUNT} 部`, { exact: true });
  await switchedCountText.waitFor({ state: 'visible', timeout: 45000 }).catch(() => {});
  check('切换合辑保留排序参数', /sort_by=title/.test(page.url()), page.url());
  check(`切换后合辑计数 ${SIBLING_ITEM_COUNT} 部`,
    await switchedCountText.count() > 0);
  const switchedId = /\/stream\/collections\/([^/?]+)/.exec(page.url())?.[1];
  check('切换 pill 走到同类型合辑路由', switchedId === SIBLING, String(switchedId));

  /* --- /stream/persons/[personID] --- */
  await goto(page, `/stream/persons/${PERSON}`, 'h1:has-text("Camille Iversen")');
  check('人物姓名与 eyebrow', await page.locator('h1:has-text("Camille Iversen")').count() === 1
    && await page.locator('text=演职人员').count() > 0);
  check('人物作品数 51', await page.locator('text=/共参与/').count() > 0
    && await page.locator('text=/51 部/').count() > 0);
  const works = await page.locator('main a[aria-label^="播放"]').count();
  check('人物作品渲染 51 张卡片', works === 51, `卡片=${works}`);

  const favBtn = page.locator('button[aria-label="收藏"], button[aria-label="已收藏"]').first();
  check('人物收藏按钮初始未收藏', await favBtn.getAttribute('aria-label') === '收藏'
    && await favBtn.getAttribute('aria-pressed') === 'false');
  await favBtn.click();
  // The heart flips optimistically and the POST lands afterwards, so a fixed
  // sleep occasionally reads SQLite before the write is durable. Poll instead.
  await page.waitForSelector('button[aria-label="已收藏"][aria-pressed="true"]', { timeout: 30000 }).catch(() => {});
  check('人物收藏按钮翻到已收藏', await page.locator('button[aria-label="已收藏"][aria-pressed="true"]').count() === 1);
  const favRow = await untilDb(
    () => db.prepare("SELECT itemId FROM MediaFavorite WHERE userId = ? AND itemType = 'person' AND itemId = ?").get(UID, PERSON),
  );
  check('人物收藏写进 SQLite', Boolean(favRow), JSON.stringify(favRow ?? null));
  await page.locator('button[aria-label="已收藏"]').first().click();
  const removed = await untilDb(
    () => !db.prepare("SELECT id FROM MediaFavorite WHERE userId = ? AND itemType = 'person' AND itemId = ?").get(UID, PERSON),
  );
  check('取消收藏后 SQLite 行已删除', removed === true);

  await goto(page, `/stream/persons/zz-no-such-person`, 'text=未找到这个人物');
  check('不存在的人物显示未找到', await page.locator('text=未找到这个人物').count() > 0);

  /* --- /user/help/tutorial/[id] --- */
  await goto(page, `/user/help/tutorial/${TUTORIAL_ID}`, 'h1:has-text("服务简介")');
  check('教程标题渲染', await page.locator('h1:has-text("关于 视屿影业 服务简介")').count() === 1);
  check('教程分类徽标', await page.locator('text=新手必读').count() > 0);
  check('Markdown 正文渲染成 HTML', await page.locator('.prose h1').count() > 0
    && (await page.locator('.prose').first().innerText()).length > 60);
  check('教程在 .user-shell 内（浅色覆写才生效）', await page.locator('.user-shell .prose').count() > 0);
  // The sidebar carries a 文档教程 link to the same path, so match this page's own.
  const back = page.locator('a[href="/user/help/tutorial"]:has-text("返回教程列表")');
  check('教程详情有返回列表链接', await back.count() === 1, `count=${await back.count()}`);
  const viewsNow = db.prepare('SELECT views FROM Document WHERE id = ?').get(TUTORIAL_ID).views;
  check('教程浏览量已自增', viewsNow > TUTORIAL_VIEWS_BEFORE, `${TUTORIAL_VIEWS_BEFORE} -> ${viewsNow}`);

  await goto(page, '/user/help/tutorial/99999', 'text=教程未找到');
  check('不存在的教程显示未找到', await page.locator('text=教程未找到').count() > 0
    && await page.locator('text=/已下线或暂未公开/').count() > 0);

  /* --- /user/help/media-requests/topics/[topicID] --- */
  // Prisma and the route handler use separate SQLite connections. Let the
  // committed fixture row become observable through the real API before the
  // page assertions, otherwise a cold dev process can paint the topic header
  // before its item query sees the just-inserted row.
  const topicItemDeadline = Date.now() + 20000;
  while (Date.now() < topicItemDeadline) {
    const probe = await page.request.get(`${BASE}/api/media-requests/topics/${TOPIC_ID}`).catch(() => null);
    const payload = probe?.ok() ? await probe.json().catch(() => null) : null;
    if (payload?.ok && payload.data?.items?.some((item) => item.id === TEMP_ITEM)) break;
    await page.waitForTimeout(250);
  }
  await goto(page, `/user/help/media-requests/topics/${TOPIC_ID}`, 'button[aria-label="返回请求列表"]');
  check('议题详情返回按钮存在', await page.locator('button[aria-label="返回请求列表"]').count() === 1);
  check('议题影片标题', await page.locator(`h2:has-text("${topic.title}")`).count() > 0);
  check('议题影片类型与年份', await page.locator('text=/剧集 \\/ 2025/').count() > 0);
  check('议题链接到站内播放页', await page
    .locator(`a[href="/stream/tv/${topic.libraryMediaId}"]`).count() > 0);
  check('临时请求项已渲染', await page.locator(`text=${TEMP_ITEM_TEXT}`).count() > 0);
  check('请求项类型徽标为 求片', await page.locator('text=求片').count() > 0);
  check('请求项状态为 待处理', await page.locator('text=待处理').count() > 0);
  check('请求计数为 1 条', await page.locator('text=/^1 条$/').count() > 0);
  check('普通账号看不到议题管理菜单', await page.locator('[aria-label="议题管理"]').count() === 0);

  // Wait on the URL, not a fixed sleep: the plaza route can be cold-compiled by
  // the dev server on the first visit, which outruns any constant timeout.
  const plazaUrl = page.waitForURL(/\/user\/help\/media-requests\/plaza(?:\?|$)/, { timeout: 60000 }).catch(() => null);
  await page.locator('button[aria-label="返回请求列表"]').click();
  await plazaUrl;
  await page.waitForSelector('h1:has-text("请求广场")', { timeout: 60000 }).catch(() => {});
  check('返回按钮回到广场页', /\/user\/help\/media-requests\/plaza(?:\?|$)/.test(page.url())
    && await page.locator('h1:has-text("请求广场")').count() === 1, page.url());

  /* ================= 2. theme legibility ================= */
  const themeRuns = {};
  for (const theme of ['dark', 'light']) {
    const surface = theme === 'dark' ? dark : await newSurface('light');
    const target = surface.page;
    if (theme === 'light') await loginAs(surface, USER, PASS, /\/stream/);
    check(`${theme} 主题类已挂到 html`, await target.evaluate(
      (t) => document.documentElement.classList.contains(t), theme,
    ));
    for (const { key, path, marker } of PAGES) {
      await goto(target, path, marker);
      const snapshot = await target.evaluate(collectRuns);
      check(`${theme} ${key} 有可测文本`, snapshot.runs.length > 8, `runs=${snapshot.runs.length}`);
      const judged = snapshot.runs.filter((run) => run.bg).length;
      const judgedRatio = snapshot.runs.length ? judged / snapshot.runs.length : 0;
      check(
        `${theme} ${key} 主题断言覆盖足够 (非 busy 文本占比)`,
        judgedRatio >= MIN_JUDGED_RATIO,
        `judged=${judged}/${snapshot.runs.length} = ${(judgedRatio * 100).toFixed(1)}% (floor ${(MIN_JUDGED_RATIO * 100).toFixed(0)}%)`,
      );
      // Against the backdrop really painted behind each run, not the page canvas:
      // most of this ink sits on cards and panels. Busy backdrops are left to
      // theme-sweep's pixel diff, which can see through a gradient.
      const washed = snapshot.runs
        .filter((run) => run.bg)
        .map((run) => ({ ...run, ratio: contrast(run.color, run.bg) }))
        .filter((run) => run.ratio < HARD_RATIO)
        .slice(0, 3)
        .map((run) => `${run.text} ratio=${run.ratio.toFixed(2)}`);
      check(`${theme} ${key} 文字对自身底色可读`, washed.length === 0, washed.join(' | '));
      (themeRuns[key] ||= {})[theme] = snapshot;
    }
    if (theme === 'light') await surface.context.close();
  }

  for (const { key } of PAGES) {
    const pair = themeRuns[key];
    if (!pair?.dark || !pair?.light) continue;
    const byKey = new Map(pair.light.runs.map((run) => [run.key, run]));
    const frozen = [];
    for (const run of pair.dark.runs) {
      const twin = byKey.get(run.key);
      if (!twin || run.busy || twin.busy || !run.bg || !twin.bg) continue;
      // Text that never changed colour while its own backdrop clearly did.
      if (maxDelta(run.color, twin.color) < 2 && maxDelta(run.bg, twin.bg) > 12) {
        frozen.push(`${run.text} rgb(${run.color.join(',')})`);
      }
    }
    check(`${key} 明暗切换没有颜色冻结的文字`, frozen.length === 0, frozen.slice(0, 4).join(' | '));
  }

  /* ================= 3. responsive ================= */
  for (const [width, height, label] of VIEWPORTS) {
    const surface = await newSurface('dark', { width, height });
    await loginAs(surface, USER, PASS, /\/stream/);
    for (const { key, path, marker } of PAGES) {
      await goto(surface.page, path, marker);
      const measured = await surface.page.evaluate(measureOverflow);
      check(`${label}(${width}) ${key} 视口生效`, measured.inner === width, `inner=${measured.inner}`);
      check(`${label}(${width}) ${key} 无横向溢出`, measured.docOverflow <= 1, `overflow=${measured.docOverflow}`);
      check(`${label}(${width}) ${key} 没有被裁掉的超宽内容`, measured.over.length === 0, measured.over.join(' | '));
    }
    await surface.context.close();
  }

  /* ================= 4. no-plan gate ================= */
  const gate = await newSurface('dark');
  await loginAs(gate, NOPLAN, NOPLAN_PASS, /\/stream/);
  await goto(gate.page, `/user/help/media-requests/topics/${TOPIC_ID}`, 'text=有效套餐用户可参与');
  check('无套餐账号看到订阅门槛', await gate.page.locator('h2:has-text("有效套餐用户可参与")').count() === 1);
  check('无套餐账号不渲染议题内容', await gate.page.locator(`h2:has-text("${topic.title}")`).count() === 0
    && await gate.page.locator(`text=${TEMP_ITEM_TEXT}`).count() === 0);
  check('无套餐账号有去订阅入口', await gate.page
    .locator('a[href="/user/subscription/plans"]:has-text("查看订阅套餐")').count() === 1);
  await goto(gate.page, '/stream/hot', 'text=订阅后即可进入媒体服务');
  check('无套餐账号 /stream/hot 显示媒体门槛', await gate.page
    .locator('h1:has-text("订阅后即可进入媒体服务")').count() === 1);
  await gate.context.close();

  /* ================= 5. redirect aliases ================= */
  for (const [alias, target] of [
    ['/register', '/signup'],
    ['/pub/login', '/login'],
    ['/pub/signup', '/signup'],
    ['/pub/pricing', '/pricing'],
    ['/pub/forgot-password', '/forgot-password'],
    ['/pub/landing', '/pub'],
  ]) {
    const res = await page.request.get(BASE + alias, { maxRedirects: 0 });
    const location = res.headers()['location'] || '';
    check(`别名 ${alias} 重定向到 ${target}`, res.status() === 307 && location.endsWith(target),
      `${res.status()} ${location}`);
  }

  /* ================= gates ================= */
  cleanupRows();
  check('测试数据已清理', !db.prepare('SELECT id FROM MediaFavorite WHERE userId = ?').get(UID)
    && !db.prepare('SELECT id FROM MediaRequestItem WHERE id = ?').get(TEMP_ITEM)
    && db.prepare('SELECT views FROM Document WHERE id = ?').get(TUTORIAL_ID).views === TUTORIAL_VIEWS_BEFORE);
  db.close();

  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));
  const newLog = readLogDelta(logStart, DEV_LOG);
  const leak = /uhdnow\.com|\/owner\/member/.exec(newLog);
  check('dev 日志中没有触达上游', !leak, leak ? leak[0] : '');
  // 闸门生效期间后端可能压根没有上游调用可拦（本页清单确实不碰），所以这里只要求
  // 「要么没触发、要么被拦下」，不强制留下痕迹 —— 与 theme-sweep 的区别是有意的。
  if (leak === null && !newLog.includes(UPSTREAM_BLOCK_MARKER)) {
    console.log('note: 本轮没有触发上游调用，闸门处于待命状态');
  }

  // The 404 tutorial and the unknown person are deliberate negative paths.
  const DELIBERATE = [
    (e) => e.url.includes('/api/public/tutorials') && e.status === 404,
    (e) => e.url.includes('/api/stream/library/persons/') && e.status === 404,
  ];
  const unexpected = serverErrors.filter((e) => !DELIBERATE.some((t) => t(e)));
  check('没有意外失败的服务端响应', unexpected.length === 0, JSON.stringify(unexpected.slice(0, 4)));
  // /user/help/tutorial/99999 makes the page's own catch log the 404 we asked for.
  const TOLERATED_CONSOLE = [
    (m) => /status of 404|AxiosError: Request failed with status code 404/.test(m),
  ];
  const noisyConsole = consoleErrors.filter((m) => !TOLERATED_CONSOLE.some((t) => t(m)));
  check('过程没有意外控制台报错', noisyConsole.length === 0, noisyConsole.slice(0, 3).join(' | '));
  check('没有页面在未渲染状态下被测量', unpainted.length === 0, unpainted.join(' | '));

  await dark.context.close();
  await browser.close();

  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error('脚本异常退出：', error);
  try { cleanupRows(); db.close(); } catch { /* already closed */ }
  process.exit(1);
});
