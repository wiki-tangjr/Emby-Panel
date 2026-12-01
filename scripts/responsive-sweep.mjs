/**
 * Responsive sweep for every surface: public, member center and admin console.
 *
 * `.user-shell` and `.admin-shell` both clip overflow-x, so `document.scrollWidth`
 * stays clean even when a column is pushed wider than the viewport: the content is
 * cut off on the right instead of scrolling. This measures the elements themselves,
 * on every route and viewport, and fails when something unscrollable overflows.
 *
 * Two measurement prerequisites, both learned the hard way elsewhere:
 *
 * 1. **The backend must never reach the real upstream.** `/user/team` and
 *    `/admin/members` render through route handlers that merge live upstream rows
 *    (`uhdClient.getMembers`), which Node sends directly - invisible to any
 *    browser-side interception. So this sweep takes the circuit breaker
 *    (`config/.upstream-blocked`) before it starts and proves at the end that it
 *    actually held. Without that this script was quietly calling upstream.
 * 2. **Measure the page, not the skeleton.** A cold dev compile can outrun
 *    `networkidle` (a route measured at 11.8s + a 15.6s data call), leaving the
 *    layout checks to audit a shell and pass vacuously. Text length is therefore
 *    settled by polling, and compared against a per-(viewport,route) baseline.
 *
 * Seeds its own throwaway user (with a plan, so media routes render the real page
 * instead of the access gate) and admin. Requires a dev server on 127.0.0.1:5001.
 *
 * Run: nice -n 15 node scripts/responsive-sweep.mjs
 * Record a baseline after a confirmed-good run: WRITE_BASELINE=1 <same command>
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { assertSweepCoverage } from './lib/app-routes.mjs';
import { gotoResilient } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = process.env.SHOTS_DIR || '/tmp/responsive-sweep';
const DEV_LOG = '/tmp/panel-dev.log';

const USERNAME = process.env.SWEEP_USER || 'zz-sweep-ui';
const PASSWORD = process.env.SWEEP_PASS || 'SweepPass2026!';
const EMAIL = `${USERNAME}@t.local`;
/**
 * The sweep's *throwaway* admin, seeded and deleted by this script alone.
 *
 * Do NOT read `PANEL_ADMIN_USER` here: that name belongs to the persistent
 * verify admin (`zz-admin-ui`), and this script's `cleanup()` deletes its admin
 * on exit. Reading the shared name once deleted the persistent account out from
 * under `verify.mjs` (90/91 with a 401 login). Dedicated names make the
 * collision impossible; the guard below makes it fatal-before-harm if someone
 * still points this at a persistent account.
 */
const ADMIN_USER = process.env.SWEEP_ADMIN_USER || 'zz-resp-admin';
const ADMIN_PASS = process.env.SWEEP_ADMIN_PASS || 'RespAdmin2026!';
const ADMIN_EMAIL = `${ADMIN_USER}@t.local`;
/** Accounts no sweep may ever seed-over or delete (persistent, shared fixtures). */
const PROTECTED_USERS = ['zz-admin-ui', 'zz-speed-ui', 'zz-speed-noplan', 'Tannel'];
for (const u of [USERNAME, ADMIN_USER]) {
  if (PROTECTED_USERS.includes(u)) {
    throw new Error(`refusing to seed/delete protected account ${u}; use a throwaway name`);
  }
}
/** Seeded request topic, so the topic detail is not swept as an empty shell. */
const TOPIC_ID = process.env.SWEEP_TOPIC_ID || '20e4e197-c108-4b15-bd91-ab353d2a6170';
/**
 * 媒体深链页需要的**稳定种子 id**（口径与 theme-sweep 一致）。
 * `lib/media/generator.ts` 保证 `m-0001`（首部影片）/ `m-0039`（首部剧集）
 * 跨重建不变；绝不能用随机 id，否则换库后量到的是 404 壳。
 */
const MOVIE_ID = process.env.SWEEP_MOVIE_ID || 'm-0001';
const TV_ID = process.env.SWEEP_TV_ID || 'm-0039';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

/**
 * Same three surfaces as `theme-sweep.mjs`, so the two sweeps cover the same
 * route set from different angles (ink/contrast here vs. geometry there).
 */
/**
 * Per-route shell selector. The media service is a *separate* shell from the
 * member center: `/stream/*` and `/speed` render `.media-service-shell` (see
 * `MediaServiceShell.tsx` / `SpeedShell`), so asking them for `.user-shell`
 * reports "layout missing" on every viewport.
 */
const SHELL_FOR = (path) => {
  // `/admin/login` renders its own shell (app/admin/layout.tsx returns the bare
  // children for that path), so it cannot be measured against `.admin-shell`.
  if (path === '/admin/login') return '.admin-login';
  return path === '/speed' || path === '/stream' || path.startsWith('/stream/')
    ? '.media-service-shell'
    : null;
};

const SURFACES = {
  public: {
    root: 'body',
    // `/admin/login` belongs to the *logged-out* surface: proxy.ts redirects it to
    // `/admin` whenever a token cookie is present, so sweeping it from the admin
    // surface silently measured the dashboard and never the login page itself.
    pages: ['/', '/pricing', '/login', '/signup', '/forgot-password', '/docs', '/unsubscribe', '/admin/login'],
  },
  user: {
    root: '.user-shell',
    pages: [
      '/user/agent', '/user', '/user/security', '/user/invite', '/user/redeem', '/user/fund-orders', '/user/team',
      '/user/subscription/plans', '/user/subscription/records', '/user/help/announcements',
      '/user/help/tutorial', '/user/help/support', '/user/help/tickets', '/user/help/media-requests',
      '/user/help/media-requests/mine', '/user/help/media-requests/plaza',
      '/user/help/media-requests/title-blocks', '/user/help/media-requests/user-restrictions',
      '/stream', '/speed',
      // Deep media routes. They need the entitled seed above: without a plan they
      // render the access gate and the sweep would measure the gate, not the page.
      '/stream/hot', '/stream/collections/col-01', '/stream/persons/p-001',
      // 分类库、收藏、播放页与影片/剧集详情：原先全部漏扫
      // （见 scripts/lib/app-routes.mjs）。同样需要带套餐的种子账号。
      '/stream/movies', '/stream/series', '/stream/favorites',
      `/stream/movies/${MOVIE_ID}`, `/stream/tv/${TV_ID}`, `/stream/play?media=${MOVIE_ID}`,
      '/user/help/tutorial/1', `/user/help/media-requests/topics/${TOPIC_ID}`,
    ],
  },
  admin: {
    root: '.admin-shell',
    pages: [
      '/admin', '/admin/users', '/admin/members', '/admin/agents', '/admin/orders',
      '/admin/payments', '/admin/products', '/admin/coupons', '/admin/redeem-codes', '/admin/referrals',
      '/admin/requests', '/admin/notices', '/admin/tutorials', '/admin/traffic', '/admin/settings',
      '/admin/backup',
      // 兑换记录页：有专属功能检查却从没进过多端视口扫描。
      '/admin/redeem-records',
      // 媒体资产页在 2026-09-22 上线时漏登记，反逃逸闸门已抓到。
      '/admin/media-assets',
      '/admin/agent-permissions',
    ],
  },
};

// 反逃逸闸门（与 theme-sweep 同一份规则）：`app/` 里每条路由要么出现在
// SURFACES 的三张清单中，要么在 SWEEP_EXEMPT 里写明理由。检查的是完整清单而非
// ONLY 过滤后的子集——ONLY 只决定本轮跑哪些页，不该让漏扫变得看不见。
const COVERAGE = assertSweepCoverage(
  Object.values(SURFACES).flatMap((cfg) => cfg.pages),
  'responsive-sweep',
);
const VIEWPORTS = [[390, 844, 'mobile'], [834, 1112, 'tablet'], [1440, 950, 'desktop']];
/** Plan + traffic the media pages require; `hasAccess` wants all three. */
const PLAN_ID = Number(process.env.SWEEP_PLAN_ID || 2);   // China 优化版, 700 GB
const PLAN_TRAFFIC_GB = Number(process.env.SWEEP_TRAFFIC_GB || 700);

/**
 * Recorded `innerText.length` per `${viewport}|${route}`, written by a run that
 * was confirmed to have settled every page. A route that comes back with far
 * fewer characters was measured before it painted - and every geometry check
 * below then passes without judging the real layout.
 */
const BASELINE_FILE = `${ROOT}/scripts/responsive-sweep-baseline.json`;
const WRITE_BASELINE = process.env.WRITE_BASELINE === '1';
const TEXT_FLOOR_FRACTION = Number(process.env.TEXT_FLOOR_FRACTION || 0.6);
const SETTLE_MAX_MS = Number(process.env.SETTLE_MAX_MS || 20000);
const SETTLE_POLL_MS = 500;
/**
 * Absolute text floor, applied even while recording a baseline.
 *
 * Without it `floor` is null in WRITE_BASELINE mode, the retry below never fires,
 * and a cold-compile skeleton gets baked into the baseline as if it were the page.
 * That is exactly what happened: `/stream` recorded 54 chars at the tablet
 * viewport (real value 5512) because a 17.6s compile outran `networkidle`'s 15s
 * budget, the timeout was swallowed, and a skeleton's text is *stable* - so the
 * settle loop happily declared it settled.
 *
 * 100 is chosen from the two observed ends, not guessed: the recorded skeleton
 * was 54 chars (media shell nav only), while the smallest *legitimate* page is
 * `/login` at 125 on mobile (`/unsubscribe` 163, `/signup` 159). Anything under
 * 100 is a page that never painted.
 */
const MIN_TEXT_CHARS = Number(process.env.MIN_TEXT_CHARS || 100);
/**
 * Routes that are legitimately thinner than the absolute floor.
 *
 * `/admin/login` is the real counterexample: logged out (its only reachable
 * state, since proxy.ts bounces a token-holding visit to `/admin`) it paints a
 * heading, two field labels, a checkbox and two buttons - 80 chars of
 * `innerText` on a 390px phone, verified against the served HTML. Form pages are
 * genuinely text-light, so a single global floor would make the sweep either
 * fail them forever or, worse, get lowered until a real skeleton passes.
 * Each floor is still tight enough that a shell-only render trips it.
 *
 * The two media pages are thin for a different reason - they are visual, not
 * textual. `/stream/favorites` shows one tab's worth of cards (the sweep seeds
 * exactly one favourite per tab) plus a heading and three tabs: 98 chars on
 * 390px. `/stream/play` lands on the pre-play screen, which is a poster, a back
 * button, a play button and a title block: 93 chars. Both were eyeballed at
 * 390/tablet/desktop and painted fully (see
 * `/tmp/responsive-sweep/user_stream_favorites-390.png`,
 * `user_stream_play_media_m-0001-390.png`). 80 still trips on a shell-only
 * render, which measures ~54-60 chars (media nav alone).
 */
const MIN_TEXT_OVERRIDES = {
  // Eyeballed 2026-09-18 (shots at 390/834/1440 all fully painted): the page's
  // real text is 54 chars. The old 80-char baseline was recorded while the page
  // still rendered the five language self-names inside the compact language popover;
  // `hideLanguageSwitcher` removed them on 2026-09-18 16:47 (admin is Chinese-only
  // by design), so the baseline went stale. 40 sits above the catastrophic-hide
  // state (~20-25 chars: title + subtitle + back link only) and below the real
  // value. Note this page has no async data and no loading.tsx, so its SSR text
  // equals its final text - the floor cannot distinguish "skeleton" here, and the
  // structural assertions (`布局外壳存在`, clip/overflow) carry the real signal.
  '/admin/login': 40,
  '/stream/favorites': 80,
  // Keyed with the query string because the manifest entry is
  // `/stream/play?media=${MOVIE_ID}` and `floorFor` matches on the exact path.
  [`/stream/play?media=${MOVIE_ID}`]: 80,
};
const floorFor = (path) => (
  path in MIN_TEXT_OVERRIDES ? MIN_TEXT_OVERRIDES[path] : MIN_TEXT_CHARS
);

/** Recording a baseline for a page this thin deserves a human glance. Pages with
 *  an explicit `MIN_TEXT_OVERRIDES` entry skip this warning: the override *is*
 *  the human glance (each one records what was eyeballed and what it measured). */
const THIN_BASELINE_CHARS = MIN_TEXT_CHARS * 1.6;
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;

let BASELINE = {};
if (fs.existsSync(BASELINE_FILE)) BASELINE = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));

let checks = 0;
let failures = 0;
const warnings = [];
/** Routes measured below their baseline, collected instead of failing per page so
 *  a retry can run first (the second visit hits a warm compile). */
const unpainted = [];
const gated = [];
const upstreamHits = [];
const recorded = {};
let releaseUpstreamBlock = () => undefined;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    console.log(`FAIL ${name}${detail ? ' :: ' + detail : ''}`);
  }
}

function dropUser(username, email) {
  const row = db.prepare('select id from User where username = ?').get(username);
  if (row) {
    for (const t of ['Session', 'SecurityFlow', 'NotifyLog', 'MediaFavorite', 'MediaPlaybackState']) {
      db.prepare(`delete from ${t} where userId = ?`).run(row.id);
    }
    const cols = db.prepare('pragma table_info(InviteCode)').all().map((c) => c.name);
    if (cols.includes('ownerId')) db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
    db.prepare('delete from User where id = ?').run(row.id);
  }
  db.prepare('delete from VerificationCode where email = ?').run(email);
}

function cleanup() {
  // Belt and braces: dropUser must never touch a persistent account, even if a
  // future edit re-introduces a shared env name.
  for (const u of [USERNAME, ADMIN_USER]) {
    if (PROTECTED_USERS.includes(u)) throw new Error(`cleanup would delete protected ${u}`);
  }
  dropUser(USERNAME, EMAIL);
  dropUser(ADMIN_USER, ADMIN_EMAIL);
}

function seed() {
  cleanup();
  const now = Date.now();
  // MediaFavorite rows are not guaranteed to cascade away with the throwaway
  // user. Use an execution-unique primary key so a previous interrupted run
  // cannot make the next sweep fail before the browser is exercised.
  const favoriteRunId = `${process.pid}-${now}`;
  // An entitled account, not a bare one. Without planId/expireDate/trafficLimit
  // every /stream route renders MediaAccessGate instead of the real page, and the
  // sweep happily measures the gate's layout while reporting green.
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       planId, trafficUsed, trafficLimit, expireDate,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, ?, 'user', 0, 0, ?, 0, ?, ?, 0, ?, ?)`,
  ).run(
    USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD,
    PLAN_ID, PLAN_TRAFFIC_GB, now + 365 * 24 * 3600 * 1000,
    now, now,
  );
  const userId = Number(db.prepare('select id from User where username = ?').get(USERNAME).id);
  // One favourite per tab: without them /stream/favorites renders three empty
  // states and the sweep measures the empty-state layout, not the page.
  for (const [itemType, itemId] of [['movie', MOVIE_ID], ['tv', TV_ID], ['person', 'p-001']]) {
    db.prepare(
      'insert into MediaFavorite (id, userId, itemType, itemId, createdAt) values (?, ?, ?, ?, ?)',
    ).run(`sweep-fav-${favoriteRunId}-${itemType}`, userId, itemType, itemId, now);
  }
  // A few credentials so the security card renders its filter and three rows.
  const rows = [
    ['platform', 'Chrome · macOS', '127.0.0.1', 0],
    ['stream', 'Infuse · Apple TV', '203.0.113.7', 0],
    ['platform_api_key', '自动化测试 Key', '127.0.0.1', 0],
  ];
  for (const [type, name, ip, locked] of rows) {
    db.prepare(
      `insert into Session (id, userId, credentialType, deviceName, ip, locked, lastActiveAt, expiresAt, createdAt, tokenHash)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(crypto.randomUUID(), userId, type, name, ip, locked, now, now + 86400000 * 30, now,
      crypto.createHash('sha256').update(crypto.randomUUID()).digest('hex'));
  }
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, ?, 'admin', 0, 0, 0, ?, ?)`,
  ).run(ADMIN_USER, ADMIN_EMAIL, bcrypt.hashSync(ADMIN_PASS, 8), ADMIN_PASS, now, now);
  return userId;
}

/**
 * Wait for the shell to exist, then for the document to stop growing.
 *
 * Stability alone is not enough: a skeleton's text is stable too. So require the
 * route's shell element first, and let the caller retry when the settled text is
 * still under the floor.
 */
async function settleContent(page, rootSel) {
  const deadline = Date.now() + SETTLE_MAX_MS;
  while (Date.now() < deadline) {
    const ready = await page.evaluate((sel) => (
      sel === 'body' ? Boolean(document.body) : Boolean(document.querySelector(sel))
    ), rootSel);
    if (ready) break;
    await page.waitForTimeout(SETTLE_POLL_MS);
  }
  let prev = -1;
  let stable = 0;
  while (Date.now() < deadline && stable < 3) {
    const n = await page.evaluate(() => document.body?.innerText?.length ?? 0);
    stable = n === prev ? stable + 1 : 0;
    prev = n;
    if (stable < 3) await page.waitForTimeout(SETTLE_POLL_MS);
  }
  return stable >= 3;
}

async function main() {
  // The breaker must land before logStart: the calls it blocks are written into
  // the dev log as "Upstream blocked", and the closing gate only reads the delta.
  releaseUpstreamBlock = acquireUpstreamBlock('responsive-sweep');
  // Released on 'exit', not in cleanup(): cleanup() also runs at the top of
  // seed(), which would drop the protection right as the sweep starts.
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();

  const userId = seed();
  // Byte offset, consumed by readLogDelta() below (see upstream-guard.mjs: a
  // byte offset must slice bytes, not characters).
  const logStart = logMark(DEV_LOG);
  const total = Object.values(SURFACES).reduce((n, s) => n + s.pages.length, 0) * VIEWPORTS.length;
  console.log(`seeded user ${userId} + admin - sweeping ${total} page x viewport pairs (${WRITE_BASELINE ? 'writing baseline' : 'checking'})`);
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('request', (r) => {
    if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
  });

  /** The session cookie is httpOnly, so log in over the API and plant it directly. */
  async function login(user, pass) {
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username: user, password: pass, rememberMe: true },
    });
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    if (!setCookie.length) return false;
    await context.addCookies([{
      name: 'token',
      value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
      domain: new URL(BASE).hostname,
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'Lax',
    }]);
    return true;
  }

  /** A fullPage screenshot can restore the old window size; confirm the resize stuck. */
  async function setViewport(width, height) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(220);
      if ((await page.evaluate(() => window.innerWidth)) === width) return true;
    }
    return false;
  }

  const measure = (rootSel) => {
    const inner = window.innerWidth;
    const shell = document.querySelector(rootSel) || document.body;
    const hasRoot = rootSel === 'body' || Boolean(document.querySelector(rootSel));
    // Wide content inside an overflow-x-auto scroller is reachable by swiping, so
    // it is not clipped; everything else wider than the viewport is being cut off
    // by the shell's overflow-x-hidden.
    const scrollable = (n) => {
      for (let p = n.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
      return false;
    };
    /**
     * Only overflow the *shell itself* clips counts as a bug.
     *
     * A lot of oversized elements are oversized on purpose and get cropped by an
     * intermediate layer: the admin `.glow-orb`s sit at `left-[-160px]`, the
     * landing marquee `.landing-platform-track` is 6462px inside an
     * `overflow-hidden` rail, the browser hero background is `scale(1.02)` with a
     * drift animation inside an `overflow:hidden` frame, and the traffic bar's
     * shimmer sweep is `w-[200%]` sliding across a clipped track.
     *
     * The real failure this check exists for - a flex column missing `min-w-0`
     * that gets cut off by `.user-shell`'s own `overflow-x-hidden` - is exactly
     * the case where the *nearest* clipping ancestor is the shell. So test that
     * instead of guessing from `pointer-events` or text content.
     *
     * Document-level overflow is still caught independently by `docOverflow`, so
     * excusing mid-layer clipping cannot let a sideways scrollbar through.
     */
    const clips = (n) => {
      const cs = getComputedStyle(n);
      return cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
    };
    /**
     * Pure decoration, cropped on purpose.
     *
     * `.admin-shell` and `.admin-login` each paint two blurred `.glow-orb` discs
     * anchored at `left-[-160px]` / `right-[-140px]`: on a 390px phone they are
     * 448px and 480px wide and get clipped by the shell's own `overflow-hidden`.
     * They hold no text, no children and no interactive content
     * (`pointer-events: none`), so nothing readable or clickable is being cut off.
     *
     * The failure this check exists for - a content column missing `min-w-0`,
     * sliced by `.user-shell`'s `overflow-x-hidden` - always carries text or
     * element children, so it still trips the check below.
     */
    const decorative = (n) => (
      getComputedStyle(n).pointerEvents === 'none'
      && n.children.length === 0
      && !(n.textContent || '').trim()
    );
    const croppedByShell = (n) => {
      for (let p = n.parentElement; p; p = p.parentElement) {
        if (p === shell) return true;      // nothing cropped it before the shell
        if (clips(p)) return false;        // an intermediate layer owns the crop
      }
      return true;
    };
    const over = [...shell.querySelectorAll('*')]
      .map((n) => ({ n, w: n.getBoundingClientRect().width }))
      .filter((e) => e.w > inner + 1 && !scrollable(e.n) && !decorative(e.n) && croppedByShell(e.n))
      .sort((a, b) => b.w - a.w)
      .slice(0, 3)
      .map((e) => `${e.n.tagName}.${String(e.n.className).slice(0, 40)}=${Math.round(e.w)}`);
    const col = shell.querySelector(':scope > div.relative');
    // The admin shell keeps its drawer open through tablet widths and only
    // docks the 240px sidebar at the `xl` breakpoint (1280px). Keep this
    // assertion aligned with `app/admin/layout.tsx` (`xl:ml-60`) rather than
    // the older md:ml-72 assumption used by the first admin shell prototype.
    const adminMain = document.querySelector('.admin-shell main');
    const ml = adminMain ? Math.round(parseFloat(getComputedStyle(adminMain).marginLeft) || 0) : null;
    return {
      hasRoot,
      textLen: document.body?.innerText?.length ?? 0,
      inner,
      docOverflow: document.documentElement.scrollWidth - inner,
      shell: Math.round(shell.getBoundingClientRect().width),
      col: col ? Math.round(col.getBoundingClientRect().width) : -1,
      over,
      adminMarginLeft: ml,
      gate: Boolean(document.querySelector('.media-access-gate'))
        || document.body.innerText.includes('订阅后即可进入媒体服务'),
    };
  };

  const ENTITLED = ['/stream', '/speed'];
  for (const [width, height, label] of VIEWPORTS) {
    check(`${label} 视口已生效`, await setViewport(width, height), `inner=${await page.evaluate(() => window.innerWidth)}`);

    for (const [surface, cfg] of Object.entries(SURFACES)) {
      // Cookie is shared by the context, so surface switches must be explicit.
      if (surface === 'public') await context.clearCookies();
      else if (surface === 'user') check(`${label} 会员已登录`, await login(USERNAME, PASSWORD));
      else check(`${label} 管理员已登录`, await login(ADMIN_USER, ADMIN_PASS));

      for (const path of cfg.pages) {
        if (ONLY && !ONLY.test(path)) continue;
        const tag = `${label}(${width}) ${surface} ${path}`;
        let m = null;
        const key = `${label}|${path}`;
        const expected = BASELINE[key];
        // The relative floor only exists once a baseline is recorded; the absolute
        // one always applies, so recording a run cannot bake in a skeleton.
        const minChars = floorFor(path);
        const floor = expected === undefined
          ? minChars
          : Math.max(minChars, expected * TEXT_FLOOR_FRACTION);
        const rootSel = SHELL_FOR(path) || cfg.root;

        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            // Connection-layer aborts (dev memory restart) are waited out inside
            // the helper; anything else throws into this viewport's retry loop.
            await gotoResilient(page, BASE + path, { waitUntil: 'domcontentloaded', timeout: 90000 },
              { base: BASE, log: (m) => console.log(`NOTE ${m}`) });
            await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => undefined);
            await settleContent(page, rootSel);
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.waitForTimeout(300);
            m = await page.evaluate(measure, rootSel);
            // Below the floor means this pass measured a skeleton, not the page.
            // Retry: the second visit hits a warm compile.
            if (m.textLen < floor && attempt < 2) {
              await page.waitForTimeout(1500);
              continue;
            }
            break;
          } catch (error) {
            if (attempt === 2) { check(`${tag} 可访问`, false, error.message); m = null; }
            await page.waitForTimeout(1500);
          }
        }
        if (!m) continue;

        // A measurement that never reached the floor is a skeleton, not the page:
        // writing it would silently re-base the route on a broken render and let
        // every later run pass against that broken value. Only settled passes are
        // recorded, so a failed recording run leaves the previous baseline intact.
        if (m.textLen >= floor) recorded[key] = m.textLen;
        check(`${tag} 布局外壳存在`, m.hasRoot, `找不到 ${rootSel}`);
        check(`${tag} 列宽贴合视口`, m.col <= width + 1 && m.shell <= width + 1,
          `shell=${m.shell} col=${m.col} inner=${m.inner}`);
        check(`${tag} 没有被裁掉的超宽内容`, m.over.length === 0, m.over.join(' | '));
        check(`${tag} 文档无横向溢出`, m.docOverflow <= 1, `overflow=${m.docOverflow}`);
        if (m.adminMarginLeft !== null) {
          const want = width >= 1280 ? 240 : 0;
          check(`${tag} 后台侧栏断点正确`, m.adminMarginLeft === want,
            `marginLeft=${m.adminMarginLeft} 期望=${want} (xl:ml-60)`);
        }
        if (m.textLen < floor) {
          unpainted.push(`${tag} textLen=${m.textLen} < 下限 ${Math.round(floor)}`
            + (expected === undefined ? '' : ` (基线 ${expected})`));
        } else if (WRITE_BASELINE && !(path in MIN_TEXT_OVERRIDES)
          && m.textLen < Math.max(THIN_BASELINE_CHARS, minChars * 1.6)) {
          warnings.push(`${tag} 文本量偏低 (${m.textLen})，记录基线前请人工确认页面已画齐`);
        } else if (!WRITE_BASELINE && expected === undefined) {
          unpainted.push(`${tag} 无基线 (textLen=${m.textLen})，请用 WRITE_BASELINE=1 记录`);
        }
        if (m.gate && ENTITLED.some((p) => path === p || path.startsWith(`${p}/`))) {
          gated.push(tag);
        }
        if (label === 'mobile') {
          // 带 query 的 path（如 `/stream/play?media=m-0001`）要一并净化：
          // `?`/`=` 在文件名里合法但会破坏 shell glob，也让截图名难读。
          const shotName = `${surface}${String(path).replace(/[^a-z0-9._-]/gi, '_')}-390.png`;
          await page.screenshot({ path: `${SHOTS}/${shotName}`, fullPage: false });
        }
      }
    }
  }

  await browser.close();

  if (WRITE_BASELINE) {
    // Merge, never replace: an `ONLY=` run records a handful of routes, and
    // overwriting the file with just those would silently delete the baseline for
    // every other route - which then reports "无基线" on the next full run.
    const merged = { ...BASELINE, ...recorded };
    const sorted = Object.fromEntries(Object.keys(merged).sort().map((k) => [k, merged[k]]));
    fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(sorted, null, 1)}\n`);
    console.log(`\n基线已合并写入 ${BASELINE_FILE}（本轮 ${Object.keys(recorded).length} 条，共 ${Object.keys(sorted).length} 条）`);
  }
  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));
  // Dev server may be started from a foreground terminal, in which case its
  // stdout never reaches DEV_LOG. The breaker's structural proof already ran at
  // startup via assertUpstreamBlocked(), so an unavailable log target must be a
  // NOTE rather than a false failure. When the file does exist, the helper keeps
  // the zero-leak assertion hard; ONLY runs may legitimately miss tripwires.
  checkUpstreamIsolation({
    logStart,
    check,
    // The breaker is asserted before any navigation. A foreground dev server
    // may not persist its blocked-call trace in DEV_LOG, so a missing marker
    // is an unavailable log channel rather than a responsive failure.
    requireTrace: false,
    devLog: DEV_LOG,
    allowMissingLog: true,
  });
  check('没有页面在未渲染状态下被测量', unpainted.length === 0, unpainted.slice(0, 6).join(' | '));
  check('媒体页没有被门槛页顶替（种子账号具备订阅）', gated.length === 0, gated.slice(0, 6).join(' | '));

  if (warnings.length) {
    console.log(`\n--- ${warnings.length} 条警告 ---`);
    for (const w of warnings.slice(0, 30)) console.log('WARN ' + w);
  }
  console.log(`\n${checks - failures}/${checks} passed  (screenshots: ${SHOTS})`);
  return failures === 0 ? 0 : 1;
}

// 只校验路由覆盖：闸门在模块顶层已跑完，能走到这里就说明没有漏扫。
// 不启浏览器、不种子、不写库，可当秒级前置检查。
if (process.argv.includes('--coverage-only')) {
  const total = Object.values(SURFACES).reduce((n, cfg) => n + cfg.pages.length, 0);
  console.log(
    `coverage ok: routes=${COVERAGE.routes} covered=${COVERAGE.covered} exempt=${COVERAGE.exempt}` +
      `  (SURFACES 清单 ${total} 条 x ${VIEWPORTS.length} 视口)`,
  );
  process.exit(0);
}

main()
  .then((code) => { cleanup(); process.exit(code); })
  .catch((error) => { console.error('sweep crashed:', error); cleanup(); process.exit(1); });
