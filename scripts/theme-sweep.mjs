/**
 * Site-wide light/dark theme sweep.
 *
 * Two independent signals, because "text that never switched themes" shows up
 * in two different ways:
 *
 *  1. contrast - the text is unreadable against what is really painted behind
 *     it. Measured from screenshots rather than computed styles, so gradients,
 *     photos and stacked translucent slabs all count. Each page is captured
 *     twice: as-is, and again with every glyph painted transparent (a style
 *     override that cannot move layout). The second capture is the backdrop,
 *     the pixel difference between the two is the text.
 *  2. frozen color - the same text keeps an identical foreground color in both
 *     themes while its backdrop clearly changes. That is a hardcoded
 *     `text-white` with no `.light` override: readable in dark mode, invisible
 *     in light mode (or vice versa).
 *  3. selection - the `::selection` ink against its own highlight, composited
 *     over the painted backdrop of each run. Signal 1 reads an element's
 *     computed `color`, so a global pseudo-element rule that never follows the
 *     theme slips straight past it.
 *
 * Seeds its own throwaway member account and logs in as the UI admin for the
 * back-office pages. One headless browser, everything serial.
 * Run: nice -n 15 node scripts/theme-sweep.mjs
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import sharp from 'sharp';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, logMark, readLogDelta, UPSTREAM_BLOCK_MARKER,
} from './lib/upstream-guard.mjs';
import { assertSweepCoverage } from './lib/app-routes.mjs';
import { gotoResilient } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const SHOTS = process.env.SHOTS_DIR || '/tmp/theme-sweep';
const REPORT = `${SHOTS}/report.json`;
const DEV_LOG = '/tmp/panel-dev.log';

/**
 * Recorded text-run counts per route (`scripts/theme-sweep-baseline.json`),
 * written by a sweep that was confirmed to have painted every page.
 *
 * A page that comes back with far fewer runs than its baseline was measured
 * before it painted, or behind a gate - and every contrast check below then
 * passes without judging any text. That silent no-op is the failure mode this
 * sweep exists to catch, so it is a hard failure. An absolute floor cannot work
 * here: /unsubscribe really does carry 14 runs and /stream carries 546, so the
 * comparison has to be per route.
 */
const BASELINE_FILE = `${ROOT}/scripts/theme-sweep-baseline.json`;
const BASELINE = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
/** Fraction of the recorded count a page may drop to before it counts as unpainted. */
const RUNS_FLOOR_FRACTION = Number(process.env.RUNS_FLOOR_FRACTION || 0.5);
/**
 * Routes whose real content needs an entitled account. If the seed lost its
 * plan the sweep would audit the access gate instead of the page - and pass.
 */
const ENTITLED_PAGES = ['/stream', '/speed'];
// 说明：`/stream/movies`、`/stream/play?media=…` 等深链都以 `/stream/` 开头，
// 已被上面的 `path.startsWith(p + '/')` 分支覆盖，无需逐条列出。

const USERNAME = process.env.SWEEP_USER || 'zz-theme-ui';
const PASSWORD = process.env.SWEEP_PASS || 'ThemePass2026!';
const EMAIL = `${USERNAME}@t.local`;
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
/** Seeded request topic, so the topic detail is not swept as an empty shell. */
const TOPIC_ID = process.env.SWEEP_TOPIC_ID || '20e4e197-c108-4b15-bd91-ab353d2a6170';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';

// WCAG contrast floor. Decorative small-caps and disabled controls sit under it
// in upstream too, so 2.0 is the "definitely broken" line and 3.0 a warning.
const HARD_RATIO = Number(process.env.HARD_RATIO || 2.0);
const SOFT_RATIO = Number(process.env.SOFT_RATIO || 3.0);
// Form ink gets its own floors: a typed value is content and must clear the same
// bar as body copy, while a placeholder is deliberately muted by design (and by
// upstream), so it is only required to stay clearly distinguishable.
const FORM_RATIO = Number(process.env.FORM_RATIO || 3.0);
const PLACEHOLDER_RATIO = Number(process.env.PLACEHOLDER_RATIO || 2.0);
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
/**
 * 对外后台根路径。`app/admin` 是内部路由树，运营者可以在设置里把它暴露成
 * 任意单段路径（当前实例是 `studio-console`）。清单与基线继续使用稳定的
 * `/admin/*` 内部键，只有浏览器导航前才替换前缀，避免覆盖门槛与基线失效。
 */
let adminBase = 'admin';

/**
 * 媒体深链页需要的**稳定种子 id**。`lib/media/generator.ts` 明确保证
 * `m-0001`（首部影片）/ `m-0039`（首部剧集）/ `col-01` / `p-001` 跨重建不变，
 * 所以这里可以放心写死——但**绝不能**用随机 id：那样换库或重建目录后
 * 量到的就是 404 壳，扫描会静默通过（正是本文件 BASELINE 机制要防的事）。
 */
const MOVIE_ID = process.env.SWEEP_MOVIE_ID || 'm-0001';
const TV_ID = process.env.SWEEP_TV_ID || 'm-0039';

// `/admin/login` is a *logged-out* page: proxy.ts redirects it to `/admin` whenever
// a token cookie is present, so sweeping it in the admin pass (after logging in as
// admin) silently measured the dashboard twice. Proof it happened: this file's own
// baseline recorded the identical run count 136 for both `/admin` and
// `/admin/login`. The login page's light/dark ink was never actually checked.
const PUBLIC_PAGES = ['/', '/pricing', '/login', '/signup', '/forgot-password', '/docs',
  '/unsubscribe', '/admin/login'];
const USER_PAGES = [
  '/user/agent', '/user', '/user/security', '/user/invite', '/user/redeem', '/user/fund-orders', '/user/team',
  '/user/subscription/plans', '/user/subscription/records', '/user/help/announcements',
  '/user/help/tutorial', '/user/help/support', '/user/help/tickets', '/user/help/media-requests',
  '/user/help/media-requests/mine', '/user/help/media-requests/plaza',
  '/user/help/media-requests/title-blocks', '/user/help/media-requests/user-restrictions',
  '/stream', '/speed',
  // Deep media routes. They need the entitled seed above: without a plan they
  // render the access gate and the sweep would measure the gate, not the page.
  '/stream/hot', '/stream/collections/col-01', '/stream/persons/p-001',
  // 分类库、收藏、播放页与影片/剧集详情：原先全部漏扫（见 scripts/lib/app-routes.mjs）。
  // 都需要上面的 entitlement 种子，否则会量到 MediaAccessGate 而不是页面本身。
  '/stream/movies', '/stream/series', '/stream/favorites',
  `/stream/movies/${MOVIE_ID}`, `/stream/tv/${TV_ID}`, `/stream/play?media=${MOVIE_ID}`,
  '/user/help/tutorial/1', `/user/help/media-requests/topics/${TOPIC_ID}`,
];
const ADMIN_PAGES = [
  '/admin', '/admin/users', '/admin/members', '/admin/agents', '/admin/orders',
  '/admin/payments', '/admin/products', '/admin/coupons', '/admin/redeem-codes', '/admin/referrals',
  '/admin/requests', '/admin/notices', '/admin/tutorials', '/admin/traffic', '/admin/settings', '/admin/backup',
  // 兑换记录页有专属功能检查（admin-redeem-records-check.mjs）却从没进过主题扫描。
  '/admin/redeem-records',
  // 媒体资产页（真实版本 CRUD）在 2026-09-22 上线时漏登记，反逃逸闸门已抓到。
  '/admin/media-assets',
  '/admin/agent-permissions',
];

// 反逃逸闸门：`app/` 里每条路由要么在上面三张清单中，要么在
// `scripts/lib/app-routes.mjs` 的 SWEEP_EXEMPT 里写明理由。新增页面忘记接入时
// 这里直接抛错，而不是让 sweep 静默少扫一页（2026-09-18 就是这样漏掉 7 页的）。
// 注意它检查的是**完整清单**而非 ONLY 过滤后的子集：ONLY 只影响本轮跑哪些页，
// 不该让漏扫变得看不见。
const COVERAGE = assertSweepCoverage(
  [...PUBLIC_PAGES, ...USER_PAGES, ...ADMIN_PAGES],
  'theme-sweep',
);

let checks = 0;
let failures = 0;
const failedChecks = [];
const warnings = [];
const report = [];
/**
 * Collected across every surface, because `captureTheme` runs outside `main()`
 * while the closing gates that judge them run inside it.
 */
const upstreamHits = [];
const unpainted = [];
const gated = [];
/** 由 `main()` 取得、`cleanup()` 释放；崩溃退出时也必须摘掉标记文件。 */
let releaseUpstreamBlock = () => undefined;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    // Collected so the run can repeat them at the end: a full sweep prints several
    // hundred lines, and a FAIL scrolled off above a truncated readout is
    // indistinguishable from a clean run.
    failedChecks.push(`${name}${detail ? ' :: ' + detail : ''}`);
    console.log(`FAIL ${name}${detail ? '\n     ' + detail : ''}`);
  }
}

function printFailureSummary() {
  if (failedChecks.length === 0) return;
  console.log(`\n--- ${failedChecks.length} 条失败 ---`);
  for (const f of failedChecks) console.log(`FAIL ${f}`);
}

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
function cleanup() {
  const row = db.prepare('select id from User where username = ?').get(USERNAME);
  if (row) {
    for (const t of ['Session', 'SecurityFlow', 'NotifyLog', 'MediaFavorite', 'MediaPlaybackState']) {
      db.prepare(`delete from ${t} where userId = ?`).run(row.id);
    }
    const cols = db.prepare('pragma table_info(InviteCode)').all().map((c) => c.name);
    if (cols.includes('ownerId')) db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
    db.prepare('delete from User where id = ?').run(row.id);
  }
  db.prepare('delete from VerificationCode where email = ?').run(EMAIL);
}
/** Plan + traffic the media pages require; `hasAccess` wants all three. */
const PLAN_ID = Number(process.env.SWEEP_PLAN_ID || 2);   // China 优化版, 700 GB
const PLAN_TRAFFIC_GB = Number(process.env.SWEEP_TRAFFIC_GB || 700);
/**
 * `MediaServiceShell.hasAccess` needs planId, a future expireDate *and* a
 * positive trafficLimit. Setting this to 0 is the negative control for the
 * "media page was replaced by the access gate" gate below: it proves that check
 * really fires instead of passing because the seed happened to be entitled.
 */

function seed() {
  cleanup();
  const now = Date.now();
  // MediaFavorite rows are not guaranteed to cascade away with the throwaway
  // user. Use an execution-unique primary key so a previous interrupted run
  // cannot make the next sweep fail before the browser is exercised.
  const favoriteRunId = `${process.pid}-${now}`;
  // An entitled account, not a bare one. Without planId/expireDate/trafficLimit
  // every /stream route renders MediaAccessGate instead of the real page, and
  // the sweep happily audits ~14 runs of gate copy while reporting green.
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
  // One favourite per tab, or /stream/favorites renders three empty states and
  // the sweep measures the empty-state copy instead of the page (18 runs).
  for (const [itemType, itemId] of [['movie', MOVIE_ID], ['tv', TV_ID], ['person', 'p-001']]) {
    db.prepare(
      'insert into MediaFavorite (id, userId, itemType, itemId, createdAt) values (?, ?, ?, ?, ?)',
    ).run(`sweep-fav-${favoriteRunId}-${itemType}`, userId, itemType, itemId, now);
  }
  return userId;
}

/** Text runs on the page: every non-empty direct text node, with its own rect. */
const collectRuns = () => {
  const cv = document.createElement('canvas');
  cv.width = 1; cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const parse = (color) => {
    if (!color) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return d[3] === 0 ? null : [d[0], d[1], d[2], d[3] / 255];
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Map();
  const out = [];
  const sx = window.scrollX, sy = window.scrollY;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const el = node.parentElement;
    if (!el) continue;
    const cs = getComputedStyle(el);
    // Hidden or purely decorative text carries no theme obligation. A closed
    // popover keeps its items in the DOM at opacity 0 behind a clipped box, so
    // opacity has to be multiplied up the chain and clipping tested per ancestor.
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    let opacity = 1;
    let clippedOut = false;
    // Every ancestor that clips (and the element itself: `-webkit-line-clamp`
    // hides overflowed line boxes while `getClientRects` still reports them).
    const clipBoxes = [];
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      opacity *= Number(getComputedStyle(a).opacity ?? 1);
      const as = getComputedStyle(a);
      if (as.overflow === 'visible' && as.overflowX === 'visible' && as.overflowY === 'visible') continue;
      clipBoxes.push(a.getBoundingClientRect());
    }
    const elBox = el.getBoundingClientRect();
    if (elBox.width <= 0 || elBox.height <= 0) clippedOut = true;
    if (opacity < 0.15 || clippedOut) continue;
    // 打标记：这个文字节点已经被像素法（signal 1-4）判定过了。signal 5
    // 「隐藏表面墨色」据此跳过它们，只负责**从未被测量**的节点，两个信号
    // 既不重叠、也不会用一套阈值去掩盖另一套的结论。
    node.__sweepJudged = true;
    // Frosted-glass reveal widgets (the proxy-rule copy buttons) blur their
    // payload on purpose until hovered/clicked; upstream ships the same mask,
    // so the hidden text carries no contrast obligation while masked.
    for (let b = el; b && b !== document.body; b = b.parentElement) {
      if (b.tagName !== 'BUTTON') continue;
      const masked = [...b.querySelectorAll('div')].some(
        (d) => getComputedStyle(d).backdropFilter && getComputedStyle(d).backdropFilter !== 'none',
      );
      if (masked) { node.__sweepMasked = true; break; }
    }
    if (node.__sweepMasked) { node.__sweepJudged = true; continue; }
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width < 3 || rect.height < 5) continue;
      // A line box clamped away by line-clamp (or scrolled out of a clipped
      // ancestor) paints nothing; measuring it reads whatever sits behind.
      let lineVis = rect.width * rect.height;
      for (const box of clipBoxes) {
        lineVis = Math.max(0, Math.min(rect.right, box.right) - Math.max(rect.left, box.left))
          * Math.max(0, Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top));
        if (lineVis < rect.width * rect.height * 0.55) break;
      }
      if (lineVis < rect.width * rect.height * 0.55) continue;
      const x = Math.round(rect.left + sx), y = Math.round(rect.top + sy);
      if (x < 0 || y < 0) continue;
      const n = seen.get(text) || 0;
      seen.set(text, n + 1);
      // The selection highlight is a pseudo-element, so the contrast pass below
      // (which reads each run's own `color`) cannot see it. Carry its ink and
      // highlight here; the caller composites them over the painted backdrop.
      let selColor = null;
      let selBg = null;
      try {
        const ss = getComputedStyle(el, '::selection');
        selColor = parse(ss.color);
        selBg = parse(ss.backgroundColor);
      } catch { /* pseudo not queryable in this context */ }
      out.push({
        key: `${text}#${n}`, text: text.slice(0, 36),
        x, y, w: Math.round(rect.width), h: Math.round(rect.height),
        color: parse(cs.color), size: parseFloat(cs.fontSize),
        cls: String(el.className).slice(0, 60),
        selColor, selBg,
      });
    }
  }
  return out;
};

/**
 * Number of fields that paint anything, used to settle a page before measuring.
 * Some panels mount their inputs from a late effect (`/admin/backup` has none at
 * 1.5s and one at 5s), and measuring early makes signal 4's coverage depend on
 * timing rather than on the page - which is how an assertion silently degrades
 * into a no-op on exactly the page it should be guarding.
 */
const visibleFieldCount = () => {
  let n = 0;
  for (const el of document.querySelectorAll('input, textarea, select')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const type = (el.getAttribute('type') || el.tagName.toLowerCase()).toLowerCase();
    if (['hidden', 'checkbox', 'radio', 'range', 'file', 'color', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    n += 1;
  }
  return n;
};

/**
 * Signal 5 collector：隐藏表面（已挂载但从未被绘制）的墨色。
 *
 * 为什么必须有它：本项目的浅色主题不是靠 CSS 变量整体切换，而是靠 `app/globals.css`
 * 里那 800+ 条**按子树作用域**的 `.light .xxx` 覆盖规则（`.light .user-shell`、
 * `.light .admin-shell`、`.light .site-header` …）。组件里大量硬编码暗色
 * （`text-white/70`、`bg-[#161b22]`），全靠这张表反查回来。于是只要满足两个条件，
 * 就会出现「切到浅色主题、文字颜色没跟着切」：
 *
 *   1. 覆盖表漏了这个透明度值/这个组件/这个作用域；
 *   2. 这段文字在扫描时**没有画出来** —— 像素法（signal 1-4）读的是截图，
 *      画不出来的东西一律测不到。
 *
 * 条件 2 命中面很大，而且都是用户一点就会看见的表面：桌面视口下 `display:none` 的
 * 移动端抽屉、`opacity-0 pointer-events-none` 的下拉与 popover、条件类名控制的
 * tooltip/菜单、折叠面板里被 `overflow:hidden` 裁掉的行。这正是用户 2026-09-19 点名
 * 的那类 bug，此前 5 个信号一个都看不见。
 *
 * 测量方式与像素法的差别（也是它的局限，必须写清楚）：隐藏节点没有像素可读，所以
 * 背景只能沿祖先链取 computed `backgroundColor`，**读不到渐变与背景图**。带
 * `backgroundImage` 的表面因此标成 `decor`，只降级为警告而不是失败——那种表面上
 * 的对比度靠计算值算不准，硬判会造出假红（spec 里「一个被推翻的假设」同类教训）。
 * 找不到任何不透明背景时回落到主题画布色（body → html → 常数），浮层几乎都有自己的
 * panel 背景，所以这个回落很少被用到。
 *
 * 判据刻意从严，只报「两主题墨色相同 **且** 至少一侧合成对比度低于 HARD_RATIO」：
 * 同色但两侧都可读的（品牌强调色、蓝底白字按钮）是设计意图，不是 bug。
 */
const collectHiddenSurfaces = () => {
  // page.evaluate 会把本函数序列化到浏览器里执行，模块级的 over/relLum 都取不到，
  // 所以合成函数必须自带一份（语义与模块级 over 完全一致：source-over）。
  const over = (fg, bg) => (fg[3] >= 1
    ? [fg[0], fg[1], fg[2]]
    : [fg[0] * fg[3] + bg[0] * (1 - fg[3]),
       fg[1] * fg[3] + bg[1] * (1 - fg[3]),
       fg[2] * fg[3] + bg[2] * (1 - fg[3])]);
  /**
   * 画布底色（合成到根时的最后一层）。
   *
   * 取值顺序：body → html 的 computed backgroundColor → 主题变量 `--background`。
   * 第三条不是冗余：本站 body/html 的计算背景色经常是**透明的**（背景来自
   * `background-image` 渐变，或 `background:` 简写把 color 重置掉了），
   * 前两条都读不到时会一路回落到纯白 —— 而 `--background` 在 `:root`（暗）与
   * `.light`（亮）里都有定义，是确定性的画布色。回落纯白曾让暗色主题里的
   * 浅字被算成 ratio=1.12 的「白字压白底」假红。
   */
  const canvasProbe = () => {
    const cv0 = document.createElement('canvas'); cv0.width = 1; cv0.height = 1;
    const x0 = cv0.getContext('2d', { willReadFrequently: true });
    const rd = (c) => {
      if (!c || !c.trim()) return null;
      x0.clearRect(0, 0, 1, 1);
      x0.fillStyle = 'rgba(0,0,0,0)';
      x0.fillStyle = c;
      x0.fillRect(0, 0, 1, 1);
      const d = x0.getImageData(0, 0, 1, 1).data;
      return d[3] === 0 ? null : [d[0], d[1], d[2], d[3] / 255];
    };
    const opaque = (v) => (v && v[3] >= 0.999 ? v : null);
    return opaque(rd(getComputedStyle(document.body).backgroundColor))
      || opaque(rd(getComputedStyle(document.documentElement).backgroundColor))
      || opaque(rd(getComputedStyle(document.documentElement).getPropertyValue('--background')))
      || [255, 255, 255, 1];
  };
  const fallbackCanvas = canvasProbe();
  const cv = document.createElement('canvas');
  cv.width = 1; cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const parse = (color) => {
    if (!color) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return d[3] === 0 ? null : [d[0], d[1], d[2], d[3] / 255];
  };

  /**
   * 求这段文字实际坐在什么颜色上。
   *
   * 必须**逐层合成**，不能「取第一个有色背景就返回」：浮层的表面普遍是半透明的
   * （`bg-white/10`、`bg-[#121722]/95`），把半透明色直接当不透明色算亮度会得到
   * 荒谬的结论 —— 白字坐在 `rgba(255,255,255,0.10)` 上被算成 ratio=1.00 的假红，
   * 而真实底色其实是深色菜单面板。做法是从根向元素方向 source-over 叠每一层，
   * 一路合成到 alpha≈1；全程没有不透明层才回落到画布底色。
   */
  const surfaceOf = (el) => {
    const layers = [];
    let decorCls = '';
    // layers 收集顺序是「元素 → 根」，遇到第一层不透明就停：它把外面的一切都遮住了，
    // 再往外收只会引入不参与绘制的颜色（见下方合成的说明）。
    let occluded = false;
    /**
     * decor（计算值不可信）只看**最近那层真正上色的表面**，不看整条祖先链。
     *
     * 早前一版是「链上任何一层有 backgroundImage 就算 decor」，后果是实心色按钮
     * （`bg-blue-600 text-white`，两主题都该是白字）只要待在带渐变的页面里就被整体
     * 豁免 —— 而它恰恰是「切主题字不变色」最容易被误判、也最需要正确判定的一类。
     * 收窄之后：按钮自己那层不透明、无渐变 → decor=false → 合成出蓝底 → 白字通过。
     */
    let decorAt = false;
    let opaqueReached = false;
    let surfaceSeen = false;
    for (let a = el; a; a = a.parentElement) {
      const as = getComputedStyle(a);
      const hasImg = Boolean(as.backgroundImage && as.backgroundImage !== 'none');
      const bg = parse(as.backgroundColor);
      if (occluded) {
        // 已经越过遮挡层，剩下的祖先一律不参与这段文字的背景。
      } else if (bg && bg[3] > 0.002) {
        layers.push(bg);
        if (!surfaceSeen) {
          surfaceSeen = true;
          decorAt = hasImg;
          if (hasImg) decorCls = String(a.className || '').slice(0, 60);
        }
        if (bg[3] >= 0.999) { opaqueReached = true; occluded = true; }
      } else if (!surfaceSeen && hasImg) {
        // 最近的上色表面是一张渐变/图片，计算值读不出它画在文字底下的是什么颜色。
        surfaceSeen = true;
        decorAt = true;
        decorCls = String(a.className || '').slice(0, 60);
      }
      if (a === document.documentElement) break;
    }
    // fallbackCanvas 已经是 rgba 数组（canvasProbe 的产物），**不能**再过一次 parse：
    // parse 只接受 CSS 颜色字符串，喂数组会让 fillStyle 保持透明、返回 null，
    // 于是画布兜底色恒为纯白 —— 2026-09-19 那条「白字压白底」假警告就是这么来的。
    const canvasBg = Array.isArray(fallbackCanvas) ? fallbackCanvas : [255, 255, 255, 1];
    /**
     * layers 是「元素 → 根」，合成必须从最外层往回叠，并且**一路叠到最内层，不能中途 break**。
     *
     * 早前一版在遇到第一个不透明层时就 `break`，而循环方向是根→元素，于是停下来的是
     * **最外**那层不透明背景，内层全部被丢掉。后果是 2026-09-19 首页影院区的假红：
     * `section.landing-cinema` 自己是 `background:#000`（不透明），但它的祖先
     * `.landing-page` 是 `rgb(244,245,242)`（浅色画布，同样不透明）。收集顺序里
     * `.landing-page` 排在影院区之后，循环先撞上它 → acc = 米白 → break → 黑底从没
     * 参与合成，白字被算成 ratio=1.09 的「白压米白」。而真实绘制是影院区整块盖在
     * 米白之上，白字坐在纯黑上，对比度 21:1，是设计意图。
     *
     * 正确的语义：越靠内（越接近文字）的层越后画，所以 source-over 一路叠到 layers[0]，
     * 不透明层自然覆盖掉外面的一切。收集阶段的 `occluded` 已经把「被遮住的外层」排除，
     * 两处配合起来既不引入无关颜色，也不会丢掉真正画在文字底下的那一层。
     */
    let acc = [canvasBg[0], canvasBg[1], canvasBg[2], 1];
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const l = layers[i];
      acc = l[3] >= 0.999
        ? [l[0], l[1], l[2], 1]
        : [...over(l, acc), Math.min(1, l[3] + acc[3] * (1 - l[3]))];
    }
    return {
      bg: [acc[0], acc[1], acc[2], 1],
      decor: decorAt || !opaqueReached,
      cls: decorCls || String(el.className || '').slice(0, 60),
      tag: el.tagName.toLowerCase(),
    };
  };

  /** 隐藏原因。只有这几类算「隐藏表面」，屏幕外/极小文字不算（那会在别的视口被扫到）。 */
  const hiddenReason = (el, cs) => {
    if (cs.display === 'none') return 'display';
    let opacity = 1;
    let visibilityHidden = cs.visibility === 'hidden';
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const as = getComputedStyle(a);
      if (as.display === 'none') return 'display';
      if (as.visibility === 'hidden') visibilityHidden = true;
      opacity *= Number(as.opacity ?? 1);
    }
    if (visibilityHidden) return 'visibility';
    if (opacity * Number(cs.opacity ?? 1) < 0.15) return `opacity${(opacity * Number(cs.opacity ?? 1)).toFixed(2)}`;
    const r = rectOf(el);
    if (r.width === 0 || r.height === 0) return 'zero-box';
    // 完全被某个 overflow 祖先裁掉（折叠面板、收起的抽屉）
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const as = getComputedStyle(a);
      if (as.overflow === 'visible' && as.overflowX === 'visible' && as.overflowY === 'visible') continue;
      const box = rectOf(a);
      const inter = Math.max(0, Math.min(r.right, box.right) - Math.max(r.left, box.left))
        * Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top));
      if (inter < r.width * r.height * 0.05) return 'clipped';
    }
    return null;
  };

  /** 这个节点属于哪个浮层：给出最近的定位容器类名，诊断时能一眼认出是哪个组件。 */
  const surfaceLabel = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const as = getComputedStyle(a);
      const cls = String(a.className || '');
      if (/dialog|modal|menu|popover|tooltip|sheet|drawer|toast|dropdown|popup/i.test(cls)) {
        return cls.split(' ').find((c) => /dialog|modal|menu|popover|tooltip|sheet|drawer|toast|dropdown|popup/i.test(c)) || cls.slice(0, 40);
      }
      if (as.position === 'fixed' || as.position === 'absolute') {
        const first = cls.split(' ').filter((c) => !/^(absolute|fixed|z-\d+|top|left|right|bottom|inset)/.test(c))[0];
        if (first) return first.slice(0, 40);
      }
    }
    return '';
  };

  // 布局护栏：祖先链上每个 overflow 容器都要取 rect，隐藏文本节点可能上千个，
  // 逐个 getBoundingClientRect 会引发强制同步布局（跑一次 sweep 机器就烫）。
  // 同一次采集内布局不变，按元素缓存即可。
  const rectCache = new Map();
  const rectOf = (el) => {
    let r = rectCache.get(el);
    if (!r) { r = el.getBoundingClientRect(); rectCache.set(el, r); }
    return r;
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Map();
  const out = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    // collectRuns 先跑并打标：被像素法判定过的节点不在本信号职责内。
    if (node.__sweepJudged) continue;
    const el = node.parentElement;
    if (!el) continue;
    // 这些标签里的文本不渲染，纯浪费（也永远不会「点开就被看见」）。
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') continue;
    const cs = getComputedStyle(el);
    const reason = hiddenReason(el, cs);
    if (!reason) continue;
    const color = parse(cs.color);
    if (!color || color[3] === 0) continue;
    const n = seen.get(text) || 0;
    seen.set(text, n + 1);
    const surf = surfaceOf(el);
    out.push({
      key: `${text}#${n}`,
      text: text.slice(0, 36),
      reason,
      color,
      bg: surf.bg,
      decor: surf.decor,
      surface: surfaceLabel(el) || surf.cls || surf.tag,
      cls: String(el.className || '').slice(0, 60),
      size: parseFloat(cs.fontSize),
    });
  }
  return out;
};

/**
 * Signal 4 collector: form-field ink.
 *
 * The run pass walks text nodes, so an input's typed value and its placeholder
 * are both invisible to it - neither is a DOM text node. That is exactly the
 * blind spot that let "text that never switched themes" survive in form fields,
 * so fields are collected here and judged against the pixel backdrop of the
 * glyph-free capture (which `hideText` now blanks placeholders into too).
 */
const collectFields = () => {
  const cv = document.createElement('canvas');
  cv.width = 1; cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const parse = (color) => {
    if (!color) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return d[3] === 0 ? null : [d[0], d[1], d[2], d[3] / 255];
  };
  const sx = window.scrollX, sy = window.scrollY;
  const out = [];
  const seen = new Set();
  const els = document.querySelectorAll('input, textarea, select');
  for (const el of els) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const type = (el.getAttribute('type') || el.tagName.toLowerCase()).toLowerCase();
    // These paint no text of their own.
    if (['hidden', 'checkbox', 'radio', 'range', 'file', 'color', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
    // Multiply opacity up the chain and test clipping, same rule as the run
    // pass: a closed popover keeps its fields in the DOM behind a clipped box.
    let opacity = 1;
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      opacity *= Number(getComputedStyle(a).opacity ?? 1);
    }
    if (opacity < 0.15) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    const x = Math.round(r.left + sx), y = Math.round(r.top + sy);
    if (x < 0 || y < 0) continue;
    const key = `${type}#${x},${y}#${Math.round(r.width)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let phColor = null;
    try { phColor = parse(getComputedStyle(el, '::placeholder').color); } catch { /* not supported */ }
    const value = el.tagName === 'SELECT'
      ? (el.selectedOptions?.[0]?.textContent || '').trim()
      : String(el.value ?? '');
    out.push({
      key,
      kind: el.tagName.toLowerCase() + (type !== 'text' && el.tagName === 'INPUT' ? ':' + type : ''),
      // Inset by the border so the sampled backdrop is the field's own paint,
      // not its hairline border.
      x: x + 2, y: y + 2, w: Math.max(1, Math.round(r.width) - 4), h: Math.max(1, Math.round(r.height) - 4),
      ink: parse(cs.color),
      phColor,
      placeholder: (el.getAttribute && el.getAttribute('placeholder')) || '',
      hasValue: value.length > 0,
      label: (el.getAttribute('aria-label') || el.getAttribute('name') || el.getAttribute('id') || type).slice(0, 40),
      cls: String(el.className).slice(0, 60),
    });
  }
  return out;
};

/**
 * Freeze motion so the two captures of a page differ only by the glyphs.
 * `animation:none` is not enough: framer-motion drives transforms from
 * requestAnimationFrame, so a card still sliding into place between the
 * measurement pass and the screenshot puts every run's box in the wrong spot.
 * Ending the animations and neutering rAF makes the document truly static.
 */
const freeze = () => {
  const s = document.createElement('style');
  s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}';
  document.head.appendChild(s);
  window.requestAnimationFrame = () => 0;
  window.cancelAnimationFrame = () => undefined;
  for (let i = 0; i < 6; i += 1) {
    const running = document.getAnimations();
    if (!running.length) break;
    for (const a of running) { try { a.finish(); } catch { try { a.cancel(); } catch { /* detached */ } } }
  }
};
const hideText = () => {
  const s = document.createElement('style');
  s.id = 'sweep-hide-text';
  // `*` does not match pseudo-elements, so an input's placeholder would survive
  // this rule and paint into the "glyph-free" backdrop capture - which is then
  // read as the field's background by the form-ink signal below.
  // SVG chart labels use the presentation attribute `fill`, which is not
  // affected by `color:transparent`. Hide SVG ink explicitly so the second
  // capture really is glyph-free; otherwise Recharts axis text is reported as
  // "invisible" even though it is visibly readable in the real page.
  s.textContent = '*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important}'
    + '*::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important}'
    + 'svg text,svg tspan{fill:transparent!important;stroke:transparent!important}';
  document.head.appendChild(s);
};

const relLum = ([r, g, b]) => {
  const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a, b) => {
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
};

/** Source-over compositing of an rgba layer onto an opaque backdrop. */
const over = (fg, bg) => (fg[3] >= 1
  ? [fg[0], fg[1], fg[2]]
  : [fg[0] * fg[3] + bg[0] * (1 - fg[3]),
     fg[1] * fg[3] + bg[1] * (1 - fg[3]),
     fg[2] * fg[3] + bg[2] * (1 - fg[3])]);

/**
 * Median painted RGB behind a run, read from the glyph-free capture. Sampling
 * pixels rather than walking `backgroundColor` up the ancestor chain is what
 * makes this correct for pages whose backdrop comes from a child container, a
 * gradient or a photo: a computed-style walk silently falls back to white.
 */
function backdropRgb(img, run) {
  const x0 = Math.max(0, run.x), y0 = Math.max(0, run.y);
  const x1 = Math.min(img.w, run.x + run.w), y1 = Math.min(img.h, run.y + run.h);
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  const rs = [], gs = [], bs = [];
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * img.w + x) * img.ch;
      if (img.data[i + 3] === 0) continue;
      rs.push(img.data[i]); gs.push(img.data[i + 1]); bs.push(img.data[i + 2]);
    }
  }
  if (!rs.length) return null;
  const med = (a) => { a.sort((p, q) => p - q); return a[Math.floor(a.length / 2)]; };
  return [med(rs), med(gs), med(bs)];
}

async function decode(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height, ch: info.channels };
}

/**
 * Contrast of one text run, from the pixels themselves: `bg` is the capture with
 * glyphs removed, `fg` the real one. Pixels that changed are the text; the rest
 * is whatever is painted behind it.
 */
function measureRun(run, fg, bg) {
  const x0 = Math.max(0, run.x), y0 = Math.max(0, run.y);
  const x1 = Math.min(fg.w, run.x + run.w), y1 = Math.min(fg.h, run.y + run.h);
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  const bgLums = [];
  const fgPixels = [];
  let changed = 0;
  let maxSep = 0;
  const median = (arr) => arr[Math.floor(arr.length / 2)];
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * fg.w + x) * fg.ch;
      if (fg.data[i + 3] === 0) continue;
      const b = [bg.data[i], bg.data[i + 1], bg.data[i + 2]];
      bgLums.push(relLum(b));
      const f = [fg.data[i], fg.data[i + 1], fg.data[i + 2]];
      // A glyph moves a channel by tens; compositing noise moves it by a couple.
      // Counting noise here is what turns a covered or off-box run into a bogus
      // "unreadable text" report.
      const sep = Math.max(Math.abs(f[0] - b[0]), Math.abs(f[1] - b[1]), Math.abs(f[2] - b[2]));
      if (sep > maxSep) maxSep = sep;
      if (sep > 30) {
        changed += 1;
        fgPixels.push(f);
      }
    }
  }
  if (!bgLums.length) return null;
  bgLums.sort((a, b) => a - b);
  const bgMed = median(bgLums);
  // A photo or a busy gradient spans a wide luminance range; judge those against
  // their worst extreme instead of their median.
  const spread = bgLums[bgLums.length - 1] - bgLums[0];
  const busy = spread > 0.3;
  const bgRef = busy ? (bgMed > 0.5 ? bgLums[0] : bgLums[bgLums.length - 1]) : bgMed;
  if (!changed || !fgPixels.length || maxSep <= 30) {
    return { ratio: 1, changed, bgRef, busy, invisible: true, bg, maxSep };
  }
  // A 10px glyph is mostly antialiased fringe, so neither the median nor a
  // percentile of *all* changed pixels describes what the eye reads. Take the
  // stroke core: the most separated decile, then the median of that cluster, so
  // one stray pixel cannot swing the number.
  const byDist = fgPixels.map((px) => {
    const L = relLum(px);
    return { L, d: Math.abs(L - bgRef), px };
  }).sort((a, b) => a.d - b.d);
  const core = byDist.slice(Math.max(0, byDist.length - Math.max(2, Math.ceil(byDist.length * 0.12))));
  const coreL = core.map((c) => c.L).sort((a, b) => a - b);
  const fgLum = coreL[Math.floor(coreL.length / 2)];
  const rep = core.find((c) => c.L === fgLum) || core[core.length - 1];
  return { ratio: ratio(fgLum, bgRef), changed, bgRef, busy, invisible: false, fgLum, stroke: rep.px, maxSep };
}

// next-themes reads `theme` from localStorage before it paints, and localStorage
// is not reachable on about:blank. Each theme therefore gets its own context
// with the value injected ahead of every navigation; `addInitScript` would
// otherwise stack up one script per visit.
const paintText = (color) => {
  const s = document.createElement('style');
  s.id = 'sweep-paint-text';
  s.textContent = `*{color:${color}!important;-webkit-text-fill-color:${color}!important;text-shadow:none!important;opacity:1!important}`;
  document.head.appendChild(s);
};
const unpaintText = () => document.getElementById('sweep-paint-text')?.remove();

/**
 * dev 模式下首访一个路由要现编译，`/user/subscription/plans` 实测过 11.8s 页面 +
 * 15.6s 数据接口，远超 `networkidle` 的 15s 预算。那种情况下测量落在骨架态上，
 * runs 数只有真值的零头 —— 而对比度检查会「零文本可判」地全绿。
 *
 * 这里用可见文本长度轮询等页面真正长齐，而不是赌一个固定等待时间。
 */
const SETTLE_MAX_MS = Number(process.env.SETTLE_MAX_MS || 20000);
const SETTLE_POLL_MS = 500;
/**
 * Skeleton markers only. Bare `animate-pulse` is deliberately NOT here: the
 * REC dot on the player chrome, the live dot on /unsubscribe and the
 * auto-renew dot on /user pulse forever by design, so counting them would
 * keep the settle loop spinning until its deadline on pages that are done.
 * The media shell's placeholders all carry `lib-skeleton*`, and the shells
 * without one (admin, team plan) are already guarded by the baseline floor
 * retry below.
 */
const SKELETON_SELECTOR = '.lib-skeleton, .lib-skeleton-soft, .skeleton, [data-skeleton]';

async function settleContent(page) {
  const deadline = Date.now() + SETTLE_MAX_MS;
  let prev = -1, stable = 0;
  while (Date.now() < deadline && stable < 3) {
    // Text length alone is not enough: a skeleton's copy is stable too, and on
    // a cold compile the route's data API takes seconds (measured 6.3s on
    // /stream/movies/m-0001) while the skeleton paints immediately - so the
    // three-poll stability window closed on the skeleton and the sweep
    // measured 8 runs of placeholder. Stability now also requires every
    // skeleton node to be gone.
    const [n, bones] = await page.evaluate(
      (sel) => [document.body?.innerText?.length ?? 0, document.querySelectorAll(sel).length],
      SKELETON_SELECTOR,
    );
    stable = n === prev && bones === 0 ? stable + 1 : 0;
    prev = n;
    if (stable < 3) await page.waitForTimeout(SETTLE_POLL_MS);
  }
  return stable >= 3;
}

async function captureTheme(page, path, theme, label) {
  // Client-side redirects (a stale cookie, an expired session) destroy the
  // execution context mid-measure; land once, then measure a settled document.
  let runs = null, fields = null, hidden = null, shotA = null, shotB = null;
  const epoch = `${path}:${theme}:${Date.now()}`;
  // Anti-vacuity: a spinner, a 500 shell or an access gate all come back with a
  // handful of runs, and every contrast check then passes without judging text.
  const expected = BASELINE[path];
  const floor = expected === undefined ? null : expected * RUNS_FLOOR_FRACTION;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      // Connection-layer aborts (dev memory restart) are waited out inside the
      // helper; anything else still throws into this function's own retry loop.
      const navPath = label === 'admin' && path.startsWith('/admin')
        ? `/${adminBase}${path.slice('/admin'.length)}`
        : path;
      await gotoResilient(page, BASE + navPath, { waitUntil: 'domcontentloaded', timeout: 90000 },
        { base: BASE, log: (m) => console.log(`NOTE ${m}`) });
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => undefined);
      await settleContent(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(freeze);
      await page.waitForTimeout(400);
      // Stamp a measurement epoch. Dev-mode Fast Refresh can do a *full page
      // reload* mid-capture (seen on /admin/notices: the sweep measured a
      // document whose stylesheet had not re-applied yet, so the shell's
      // `text-gray-500` override was missing and 12 runs came back as dark ink
      // on a dark table - a false failure that never reproduces when the route
      // is swept on its own). The stamp is gone after such a reload, so the
      // capture is retried instead of judged.
      // Settle late-mounting inputs so both themes measure the same field set.
      let prev = -1, stable = 0;
      for (let i = 0; i < 8 && stable < 2; i += 1) {
        const n = await page.evaluate(visibleFieldCount);
        stable = n === prev ? stable + 1 : 0;
        prev = n;
        if (stable < 2) await page.waitForTimeout(300);
      }
      // 自测注入（默认关闭）：往页面里塞一个「已知坏样本」——display:none 的浮层里
      // 放白字压白底。它必须被 signal 5 判红，否则那条断言就是恒绿的装饰。
      // 只在本开关打开时注入，正常跑测不受影响。
      if (process.env.SWEEP_INJECT_BAD === '1') {
        // `process` does not exist inside page.evaluate, so the switch is
        // published on window first and read from there.
        await page.evaluate(
          (on) => { window.__sweepInjectFrozenVisible = on; },
          process.env.SWEEP_INJECT_FROZEN_VISIBLE === '1',
        );
        await page.evaluate(() => {
          const d = document.createElement('div');
          d.id = 'sweep-injected-bad';
          d.style.cssText = 'display:none';
          d.innerHTML = '<div style="background:#ffffff;padding:8px">'
            + '<span style="color:#ffffff;font-size:14px">注入坏样本ZZ</span></div>';
          // 第二个坏样本专打「冻结墨色」那条断言：墨色两主题**相同**（中灰），
          // 而它坐的表面随主题翻转（暗面板 / 亮面板），于是至少一侧不可读。
          // 这正是用户点名的那类 bug —— 切主题时字没变色。
          const isLight = document.documentElement.classList.contains('light');
          const f = document.createElement('div');
          f.id = 'sweep-injected-frozen';
          f.style.cssText = 'display:none';
          f.innerHTML = '<div style="background:' + (isLight ? '#ffffff' : '#0d1117')
            + ';padding:8px"><span style="color:#9aa0a6;font-size:14px">注入冻结样本ZZ</span></div>';
          // 第三个坏样本专打「墨色未随主题切换(仍可读)」那条信号：中灰字
          // (#808080) 在深色卡和奶油页上都能到 ~3.9:1，两侧都读得清，于是永远
          // 不会触发任何对比度下限 —— 但它显然没有跟着主题走。这是用户点名的
          // 那类 bug 里最隐蔽的一种；它必须可见，因为 collectRuns 会跳过
          // display:none 的节点，而这条信号读的是 collectRuns 的输出。
          if (window.__sweepInjectFrozenVisible) {
            const v = document.createElement('div');
            v.id = 'sweep-injected-frozen-visible';
            v.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483000;'
              + 'background:' + (isLight ? '#ffffff' : '#111318') + ';padding:8px';
            v.innerHTML = '<span style="color:#808080;font-size:14px">注入可见冻结样本ZZ</span>';
            document.body.appendChild(v);
          }
          document.body.appendChild(f);
          document.body.appendChild(d);
        });
      }
      await page.evaluate(
        (e) => { document.documentElement.dataset.sweepEpoch = e; },
        epoch,
      );
      runs = await page.evaluate(collectRuns);
      fields = await page.evaluate(collectFields);
      // 顺序很关键：collectRuns 先跑并在节点上打 __sweepJudged，signal 5 只收没被打标的
      // 那些；而 hideText 会把 computed color 刷成 transparent，所以必须排在它前面。
      hidden = await page.evaluate(collectHiddenSurfaces);
      shotA = await page.screenshot({ fullPage: true, timeout: 90000 });
      await page.evaluate(hideText);
      await page.waitForTimeout(200);
      shotB = await page.screenshot({ fullPage: true, timeout: 90000 });
      await page.evaluate(() => document.getElementById('sweep-hide-text')?.remove());
      // Document survived the whole capture? If not, every pixel above was read
      // from a half-applied stylesheet.
      const stillStamped = await page.evaluate(
        (e) => document.documentElement.dataset.sweepEpoch === e,
        epoch,
      ).catch(() => false);
      if (!stillStamped && attempt < 2) {
        console.log(`NOTE ${label} ${theme} ${path} 测量期间文档被重载，重试`);
        await page.evaluate(unpaintText).catch(() => undefined);
        await page.waitForTimeout(1500);
        continue;
      }
      // 低于基线下限说明这次量的是骨架态，不是页面本身。重跑一遍：第二次编译已经
      // 预热，通常一次就够。用重试而不是拉长等待，是为了不让所有页面都为最慢的
      // 那一个付出代价。
      if (floor !== null && runs.length < floor && attempt < 2) {
        await page.evaluate(unpaintText).catch(() => undefined);
        await page.waitForTimeout(1500);
        continue;
      }
      break;
    } catch (error) {
      await page.evaluate(unpaintText).catch(() => undefined);
      if (attempt === 2) throw error;
      await page.waitForTimeout(1500);
    }
  }
  const applied = (await page.evaluate(() => document.documentElement.className)).includes(theme);
  check(`${label} ${theme} 主题已应用`, applied, await page.evaluate(() => document.documentElement.className));
  const seen = runs?.length ?? 0;
  if (expected === undefined) {
    // A brand-new route: nothing to compare against yet, so say so loudly
    // instead of letting an unmeasured page slide through as green.
    unpainted.push(`${label} ${theme} ${path} 无基线 (runs=${seen})，请更新 ${BASELINE_FILE}`);
  } else if (seen < floor) {
    unpainted.push(`${label} ${theme} ${path} runs=${seen} < 基线 ${expected} x ${RUNS_FLOOR_FRACTION}`);
  }
  const gateShown = await page.evaluate(
    () => Boolean(document.querySelector('.media-access-gate'))
      || document.body.innerText.includes('订阅后即可进入媒体服务'),
  );
  if (gateShown && ENTITLED_PAGES.some((p) => path === p || path.startsWith(`${p}/`))) {
    gated.push(`${label} ${theme} ${path}`);
  }
  const [fg, bg] = [await decode(shotA), await decode(shotB)];
  return { runs, fields: fields || [], hidden: hidden || [], fg, bg, shotA, label, theme, path, page };
}

/**
 * A run whose pixels never move is either covered by something opaque, or drawn
 * in the same color as its own backdrop - the latter is exactly the "text that
 * never switched themes" bug. Repainting every glyph magenta separates the two:
 * if magenta still shows nothing, nothing was visible there to begin with.
 */
async function classifyInvisible(cap, runs) {
  if (!runs.length) return { occluded: [], invisible: [] };
  await cap.page.evaluate(paintText, '#ff00ff');
  await cap.page.waitForTimeout(200);
  const shot = await cap.page.screenshot({ fullPage: true, timeout: 90000 });
  await cap.page.evaluate(unpaintText);
  const mag = await decode(shot);
  const occluded = [];
  const invisible = [];
  for (const run of runs) {
    let moved = false;
    const x1 = Math.min(mag.w, run.x + run.w), y1 = Math.min(mag.h, run.y + run.h);
    for (let y = Math.max(0, run.y); y < y1 && !moved; y += 1) {
      for (let x = Math.max(0, run.x); x < x1; x += 1) {
        const i = (y * mag.w + x) * mag.ch;
        const b = (y * cap.bg.w + x) * cap.bg.ch;
        if (Math.abs(mag.data[i] - cap.bg.data[b]) + Math.abs(mag.data[i + 1] - cap.bg.data[b + 1])
          + Math.abs(mag.data[i + 2] - cap.bg.data[b + 2]) > 40) { moved = true; break; }
      }
    }
    (moved ? invisible : occluded).push(`${run.text} @${run.x},${run.y}`);
  }
  return { occluded, invisible };
}

/**
 * The pixel pass reads the stroke core out of a screenshot, so a glyph too thin
 * to leave a full-ink pixel (the `·` separators on the library cards are 3px
 * wide) comes back darker than it really is: every pixel in it is an antialiased
 * blend, and the "core" is still fringe. That is a measurement artefact, not
 * unreadable text - but it cannot simply be ignored, or a genuinely washed-out
 * hairline would hide behind it.
 *
 * So the fallback re-measures those runs from their own declared `color`
 * composited over the backdrop that was really painted behind them, and only
 * downgrades a finding that clears the same bar as ordinary body copy.
 * Everything else stays a hard failure.
 */
const THIN_INK_PIXELS = 8;

function declaredRatio(run, cap) {
  if (!run.color) return null;
  const bd = backdropRgb(cap.bg, run);
  if (!bd) return null;
  const ink = run.color[3] >= 1 ? [run.color[0], run.color[1], run.color[2]] : over(run.color, bd);
  return { ratio: ratio(relLum(ink), relLum(bd)), ink, bd };
}

function analyze(cap) {
  const lowContrast = [];
  const softContrast = [];
  const frozen = [];
  const invisible = [];
  for (const run of cap.runs) {
    const m = measureRun(run, cap.fg, cap.bg);
    if (!m) continue;
    const where = `${run.text} (${run.w}x${run.h} @${run.x},${run.y})`;
    if (m.invisible) { invisible.push({ where, run }); continue; }
    const cls = run.cls ? ` class="${run.cls}"` : '';
    // A glyph whose whole box is a few pixels wide (the `·` separators are 3px)
    // has no full-ink pixel: every column is antialiased fringe, so the stroke
    // core the pixel pass reads is still fringe and the ratio comes back far
    // below the ink that is really painted. Same for a hairline stroke in a
    // wide box (`changed < THIN_INK_PIXELS`). For those the declared color
    // composited over the painted backdrop is the honest measurement, and it
    // is judged against the same floors - a genuinely washed-out hairline
    // still fails here, it just fails on the right number.
    const thin = m.changed < THIN_INK_PIXELS || run.w <= 4;
    const declared = thin ? declaredRatio(run, cap) : null;
    const eff = declared ? declared.ratio : m.ratio;
    if (eff < HARD_RATIO && !m.busy) {
      lowContrast.push(`${where} ratio=${eff.toFixed(2)}${declared ? ` (声明色, 像素法 ${m.ratio.toFixed(2)}, ${m.changed}px)` : ` fg=${m.fgLum.toFixed(2)} bg=${m.bgRef.toFixed(2)}`}${cls}`);
    } else if (eff < SOFT_RATIO && !m.busy) softContrast.push(`${where} ratio=${eff.toFixed(2)}${declared ? ' (声明色)' : ''}${cls}`);
    else if (m.busy && m.ratio < 1.6) softContrast.push(`${where} 图片背景 ratio=${m.ratio.toFixed(2)}`);
  }
  return { lowContrast, softContrast, frozen, invisible };
}

async function main() {
  // 上游熔断必须在 logStart 之前落下：它拦掉的调用会以「Upstream blocked」写进
  // dev 日志，而结尾的日志闸门只统计 logStart 之后的增量。
  releaseUpstreamBlock = acquireUpstreamBlock('theme-sweep');
  // 摘标记挂在 exit 上而不是 cleanup() 里：cleanup() 在 seed() 开头也会被调用一次，
  // 那会在跑测刚起步时就解除保护。'exit' 覆盖正常退出、崩溃和 process.exit 三条路径。
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const userId = seed();
  console.log('seeded user', userId);
  fs.mkdirSync(SHOTS, { recursive: true });
  // Byte offset, consumed by readLogDelta() below (see upstream-guard.mjs: a
  // byte offset must slice bytes, not characters).
  const logStart = logMark(DEV_LOG);

  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'] });
  const THEMES = ['dark', 'light'];
  const surf = {};
  for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
    await ctx.addInitScript((t) => {
      try { localStorage.setItem('theme', t); } catch { /* opaque origin */ }
    }, theme);
    const page = await ctx.newPage();
    // The upstream site is reference material read by hand only. An automated
    // sweep must never touch it, and must never proxy a member call through it.
    page.on('request', (r) => {
      if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
    });
    surf[theme] = { ctx, page };
  }

  // The session cookie is httpOnly and the form has to hydrate before a click
  // lands, so both contexts log in over the API and receive the cookie directly.
  async function login(user, pass, expect, landOn) {
    let last = '';
    for (const theme of THEMES) {
      const { ctx, page } = surf[theme];
      const res = await page.request.post(BASE + '/api/auth/login', {
        data: { username: user, password: pass, rememberMe: true },
      });
      const body = await res.json().catch(() => ({}));
      const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
      if (setCookie.length) {
        await ctx.addCookies([{
          name: 'token',
          value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
          domain: new URL(BASE).hostname,
          path: '/',
          httpOnly: true,
          sameSite: 'Lax',
        }]);
      }
      await gotoResilient(page, BASE + landOn, { waitUntil: 'domcontentloaded', timeout: 90000 },
        { base: BASE, log: (m) => console.log(`NOTE ${m}`) });
      last = page.url();
      check(`${theme} 登录 ${user} 成功`, expect.test(last) && res.status() === 200, `status=${res.status()} url=${last} ${JSON.stringify(body).slice(0, 120)}`);
    }
    return last;
  }

  // `admin_path` 是运营者可配置项，不能把新的实例当成固定 `/admin`。先在一个
  // 上下文里走一遍与 login 相同的 API 登录，再读站点的后台路径；失败时回落到
  // 默认值，让默认部署与老实例保持原行为。
  async function resolveAdminBase() {
    const { ctx, page } = surf.dark;
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
    });
    if (res.status() !== 200) return 'admin';
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    if (setCookie.length) {
      await ctx.addCookies([{
        name: 'token',
        value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
        domain: new URL(BASE).hostname,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      }]);
    }
    const configRes = await page.request.get(BASE + '/api/admin/site-config');
    const config = await configRes.json().catch(() => ({}));
    const value = typeof config.admin_path === 'string' ? config.admin_path.trim().replace(/^\/+|\/+$/g, '') : '';
    return /^[a-z0-9_-]{1,64}$/i.test(value) ? value : 'admin';
  }

  const results = [];
  async function sweep(pages, label) {
    for (const path of pages) {
      if (ONLY && !ONLY.test(path)) continue;
      const shots = {};
      for (const theme of THEMES) {
        shots[theme] = await captureTheme(surf[theme].page, path, theme, label);
      }
      // Backdrop luminance per run, from the glyph-free capture, is what tells a
      // frozen foreground color apart from an intentional one.
      const lightByKey = new Map(shots.light.runs.map((r) => [r.key, r]));
      const frozen = [];
      // Complementary signal. The `frozen` test below only fires when the ink
      // ends up *unreadable* on one side, which misses the most common real
      // complaint ("切主题的时候有些文字颜色没跟着变"): a mid-gray run sits at
      // ~3.9:1 on both the dark card and the cream page, so it stays legible in
      // both themes and never trips a contrast floor - yet it plainly did not
      // follow the theme. Collected separately so it can be reported before it
      // is promoted to a hard failure.
      const frozenReadable = [];
      for (const run of shots.dark.runs) {
        const twin = lightByKey.get(run.key);
        if (!twin?.color || !run.color) continue;
        // Same ink in both themes (computed style), while the pixels show the
        // backdrop moved: one side of that shift has to be unreadable.
        const sameFg = run.color.slice(0, 3).every((v, i) => Math.abs(v - twin.color[i]) < 6)
          && Math.abs(run.color[3] - twin.color[3]) < 0.04;
        if (!sameFg) continue;
        const d = measureRun(run, shots.dark.fg, shots.dark.bg);
        const l = measureRun(twin, shots.light.fg, shots.light.bg);
        if (!d || !l || d.invisible || l.invisible) continue;
        const shift = Math.abs(d.bgRef - l.bgRef);
        if (shift > 0.12 && Math.min(d.ratio, l.ratio) < HARD_RATIO) {
          frozen.push(`${run.text} color=rgba(${run.color.slice(0, 3).map(Math.round).join(',')},${run.color[3].toFixed(2)}) bgDark=${d.bgRef.toFixed(2)} bgLight=${l.bgRef.toFixed(2)} ratio=${Math.min(d.ratio, l.ratio).toFixed(2)} class="${run.cls}"`);
        } else if (shift > 0.25) {
          // Backdrop flipped hard, ink did not move at all, and it is still
          // readable on both sides. Brand ink on a gradient is a legitimate
          // reason to keep one colour, so this is reported, not failed.
          frozenReadable.push(`${run.text} color=rgba(${run.color.slice(0, 3).map(Math.round).join(',')},${run.color[3].toFixed(2)}) bgDark=${d.bgRef.toFixed(2)} bgLight=${l.bgRef.toFixed(2)} ratio=${Math.min(d.ratio, l.ratio).toFixed(2)} class="${run.cls}"`);
        }
      }
      const darkRes = analyze(shots.dark);
      const lightRes = analyze(shots.light);
      for (const [theme, res] of [['dark', darkRes], ['light', lightRes]]) {
        if (res.invisible.length) {
          const cls = await classifyInvisible(shots[theme], res.invisible.map((i) => i.run));
          res.occluded = cls.occluded;
          res.invisible = cls.invisible;
        } else {
          res.occluded = [];
          res.invisible = [];
        }
      }
      // signal 5 的两个数组在 entry 里被引用，而判定块排在 entry 之后，
      // 所以声明必须提前（entry 存的是引用，后填照样进 report.json）。
      const hiddenLow = [];
      const hiddenFrozen = [];
      const entry = {
        path, label,
        dark: { low: darkRes.lowContrast, soft: darkRes.softContrast, invisible: darkRes.invisible, occluded: darkRes.occluded },
        light: { low: lightRes.lowContrast, soft: lightRes.softContrast, invisible: lightRes.invisible, occluded: lightRes.occluded },
        frozen,
        frozenReadable,
        hiddenLow,
        hiddenFrozen,
        runs: shots.dark.runs.length,
      };
      results.push(entry);
      report.push(entry);
      for (const theme of ['dark', 'light']) {
        const res = theme === 'dark' ? darkRes : lightRes;
        check(`${label} ${path} ${theme} 无不可读文字`, res.lowContrast.length === 0, res.lowContrast.slice(0, 10).join('\n     '));
        check(`${label} ${path} ${theme} 无消失的文字`, res.invisible.length === 0, res.invisible.slice(0, 6).join(' | '));
        if (res.occluded.length) warnings.push(`${label} ${path} ${theme} 被遮挡(不计): ${res.occluded.slice(0, 4).join(' | ')}`);
        if (res.softContrast.length) warnings.push(`${label} ${path} ${theme}: ${res.softContrast.slice(0, 6).join(' | ')}`);
      }
      check(`${label} ${path} 无冻结前景色`, frozen.length === 0, frozen.slice(0, 10).join(' | '));
      if (frozenReadable.length) {
        warnings.push(`${label} ${path} 墨色未随主题切换(仍可读): ${frozenReadable.slice(0, 6).join(' | ')}`);
      }

      // Selected text is invisible if the highlight and the ink do not separate,
      // and a translucent highlight separates differently on every surface. This
      // is the one contrast signal the run pass above cannot produce, because
      // `::selection` is not part of the element's own computed color.
      for (const theme of ['dark', 'light']) {
        const cap = shots[theme];
        const bad = [];
        for (const run of cap.runs) {
          if (!run.selColor) continue;
          const m = measureRun(run, cap.fg, cap.bg);
          if (!m || m.invisible) continue;
          const bd = backdropRgb(cap.bg, run);
          if (!bd) continue;
          const hl = run.selBg ? over(run.selBg, bd) : bd;
          const ink = run.selColor[3] >= 1 ? [run.selColor[0], run.selColor[1], run.selColor[2]]
            : over(run.selColor, hl);
          const r = ratio(relLum(ink), relLum(hl));
          if (r < SOFT_RATIO) {
            bad.push(`${run.text} ratio=${r.toFixed(2)} sel=${run.selColor.slice(0, 3).map(Math.round).join(',')} hlRgb=${hl.map(Math.round).join(',')}`);
          }
        }
        check(`${label} ${path} ${theme} 选中态文字可读`, bad.length === 0, bad.slice(0, 8).join(' | '));
        if (bad.length) warnings.push(`${label} ${path} ${theme} 选中态: ${bad.slice(0, 4).join(' | ')}`);
      }

      // Signal 4: form-field ink. An input's typed value and its placeholder are
      // not text nodes, so the run pass above never judges them - which is how a
      // field can keep dark-theme ink on a light-theme backdrop unnoticed. The
      // backdrop is read from the glyph-free capture (`hideText` blanks the value
      // via `color:transparent` and now the placeholder too), inset 2px to avoid
      // sampling the field's own hairline border.
      const fieldByTheme = {};
      for (const theme of ['dark', 'light']) {
        const cap = shots[theme];
        const badInk = [];
        const badPh = [];
        for (const f of cap.fields) {
          const bd = backdropRgb(cap.bg, f);
          if (!bd) continue;
          f._bd = bd;
          if (f.ink) {
            const ink = f.ink[3] >= 1 ? [f.ink[0], f.ink[1], f.ink[2]] : over(f.ink, bd);
            const r = ratio(relLum(ink), relLum(bd));
            if (r < FORM_RATIO) {
              badInk.push(`${f.kind}[${f.label}] ratio=${r.toFixed(2)} ink=${ink.map(Math.round).join(',')} bd=${bd.map(Math.round).join(',')}${f.cls ? ` class="${f.cls}"` : ''}`);
            }
          }
          // A placeholder only paints while the field is empty. It is muted on
          // purpose (upstream too), so it gets a lower floor than real ink.
          if (f.phColor && !f.hasValue && f.placeholder) {
            const ph = f.phColor[3] >= 1 ? [f.phColor[0], f.phColor[1], f.phColor[2]] : over(f.phColor, bd);
            const r = ratio(relLum(ph), relLum(bd));
            if (r < PLACEHOLDER_RATIO) {
              badPh.push(`${f.kind}[${f.label}] ratio=${r.toFixed(2)} ph=${ph.map(Math.round).join(',')} bd=${bd.map(Math.round).join(',')}`);
            }
          }
        }
        fieldByTheme[theme] = cap.fields;
        check(`${label} ${path} ${theme} 表单字段墨色可读`, badInk.length === 0, badInk.slice(0, 8).join('\n     '));
        check(`${label} ${path} ${theme} 表单占位符可读`, badPh.length === 0, badPh.slice(0, 8).join('\n     '));
        if (badInk.length) warnings.push(`${label} ${path} ${theme} 表单墨色: ${badInk.slice(0, 4).join(' | ')}`);
        if (badPh.length) warnings.push(`${label} ${path} ${theme} 表单占位符: ${badPh.slice(0, 4).join(' | ')}`);
      }
      // Same ink in both themes while the painted backdrop moved = frozen field
      // color, the form-level twin of the `frozen` run signal above.
      const frozenFields = [];
      const lightFieldByKey = new Map((fieldByTheme.light || []).map((f) => [f.key, f]));
      for (const f of fieldByTheme.dark || []) {
        const twin = lightFieldByKey.get(f.key);
        if (!twin || !f.ink || !twin.ink || !f._bd || !twin._bd) continue;
        const sameInk = f.ink.slice(0, 3).every((v, i) => Math.abs(v - twin.ink[i]) < 6)
          && Math.abs(f.ink[3] - twin.ink[3]) < 0.04;
        if (!sameInk) continue;
        const dRatio = ratio(relLum(f.ink[3] >= 1 ? f.ink.slice(0, 3) : over(f.ink, f._bd)), relLum(f._bd));
        const lRatio = ratio(relLum(twin.ink[3] >= 1 ? twin.ink.slice(0, 3) : over(twin.ink, twin._bd)), relLum(twin._bd));
        const shift = Math.abs(relLum(f._bd) - relLum(twin._bd));
        if (shift > 0.12 && Math.min(dRatio, lRatio) < HARD_RATIO) {
          frozenFields.push(`${f.kind}[${f.label}] ink=rgba(${f.ink.slice(0, 3).map(Math.round).join(',')},${f.ink[3].toFixed(2)}) bgDark=${relLum(f._bd).toFixed(2)} bgLight=${relLum(twin._bd).toFixed(2)} ratio=${Math.min(dRatio, lRatio).toFixed(2)} class="${f.cls}"`);
        }
      }
      check(`${label} ${path} 表单字段无冻结墨色`, frozenFields.length === 0, frozenFields.slice(0, 8).join(' | '));
      if (frozenFields.length) warnings.push(`${label} ${path} 表单冻结: ${frozenFields.slice(0, 4).join(' | ')}`);

      // Signal 5：隐藏表面（已挂载但从未被绘制）的墨色。像素法读截图，画不出来的
      // 东西一律测不到；而本项目的浅色主题靠 `.light .<子树>` 覆盖表反查硬编码暗色，
      // 覆盖表漏掉 + 文字当时没画出来 = 用户一点开弹窗就看见「切了主题字没变色」。
      // 详见 collectHiddenSurfaces 顶部说明。
      const hiddenByTheme = {};
      for (const theme of ['dark', 'light']) {
        hiddenByTheme[theme] = shots[theme].hidden || [];
      }
      const lightHiddenByKey = new Map(hiddenByTheme.light.map((h) => [h.key, h]));
      for (const [theme, list] of [['dark', hiddenByTheme.dark], ['light', hiddenByTheme.light]]) {
        for (const h of list) {
          const ink = h.color[3] >= 1 ? [h.color[0], h.color[1], h.color[2]] : over(h.color, h.bg);
          const bgLum = relLum(h.bg);
          const r = ratio(relLum(ink), bgLum);
          const where = `${theme} "${h.text}" [${h.reason}] surface=${h.surface} ratio=${r.toFixed(2)}`
            + ` ink=rgba(${ink.map(Math.round).join(',')}) bg=rgba(${h.bg.slice(0, 3).map(Math.round).join(',')},${h.bg[3].toFixed(2)})`
            + (h.cls ? ` class="${h.cls}"` : '');
          // 带渐变/背景图的表面：计算值合成出来的对比度不可信（读不到图），
          // 降级为警告。这是测量局限，不是产品豁免 —— 但拿假红去卡门槛会毁掉整个信号。
          if (h.decor) {
            if (r < HARD_RATIO) warnings.push(`${label} ${path} 隐藏表面(装饰背景,不计): ${where}`);
            continue;
          }
          if (r < HARD_RATIO) hiddenLow.push(where);
        }
      }
      // 跨主题配对：同一段隐藏文字在两个主题里墨色相同、而它的表面背景确实变了
      // → 冻结墨色。只有「两侧至少一侧不可读」才算 bug，否则那是设计意图（品牌色）。
      for (const h of hiddenByTheme.dark) {
        const twin = lightHiddenByKey.get(h.key);
        if (!twin || h.decor || twin.decor) continue;
        const sameInk = h.color.slice(0, 3).every((v, i) => Math.abs(v - twin.color[i]) < 6)
          && Math.abs(h.color[3] - twin.color[3]) < 0.04;
        if (!sameInk) continue;
        const shift = Math.abs(relLum(h.bg) - relLum(twin.bg));
        if (shift <= 0.12) continue;
        const dInk = h.color[3] >= 1 ? h.color.slice(0, 3) : over(h.color, h.bg);
        const lInk = twin.color[3] >= 1 ? twin.color.slice(0, 3) : over(twin.color, twin.bg);
        const dRatio = ratio(relLum(dInk), relLum(h.bg));
        const lRatio = ratio(relLum(lInk), relLum(twin.bg));
        const worst = Math.min(dRatio, lRatio);
        /**
         * 判据刻意只取 [HARD_RATIO, SOFT_RATIO) 这个**带**，不是「越严越好」。
         *
         * 早前一版写的是 `worst < HARD_RATIO`，那条断言是恒冗余的：worst 低于 HARD
         * 意味着至少一侧已经不可读，而 hiddenLow 早就把同一节点报红了 —— 两条断言
         * 报同一件事，等于第二条是装饰，永远不可能单独抓到问题。
         * 真正只有它能抓到的，是用户点名的那类**轻微**漏色：墨色两主题相同、表面
         * 确实翻转了、勉强够读但明显发灰（白底上 ratio 2.5 的中灰字）。
         */
        if (worst < HARD_RATIO || worst >= SOFT_RATIO) continue;
        hiddenFrozen.push(`"${h.text}" [${h.reason}] surface=${h.surface} ratio=${worst.toFixed(2)} 同墨色未随主题切换`
          + ` bgDark=${relLum(h.bg).toFixed(2)} bgLight=${relLum(twin.bg).toFixed(2)}`
          + (h.cls ? ` class="${h.cls}"` : ''));
      }
      check(`${label} ${path} 隐藏表面文字可读（弹窗/下拉/抽屉）`, hiddenLow.length === 0,
        hiddenLow.slice(0, 8).join('\n     '));
      check(`${label} ${path} 隐藏表面无冻结墨色（切主题字不变色）`, hiddenFrozen.length === 0,
        hiddenFrozen.slice(0, 8).join('\n     '));
      if (hiddenLow.length) warnings.push(`${label} ${path} 隐藏表面: ${hiddenLow.slice(0, 4).join(' | ')}`);
      if (hiddenFrozen.length) warnings.push(`${label} ${path} 隐藏表面冻结: ${hiddenFrozen.slice(0, 4).join(' | ')}`);
      console.log(`swept ${label} ${path} runs=${shots.dark.runs.length} fields=${shots.dark.fields.length}/${shots.light.fields.length} hidden=${(shots.dark.hidden || []).length}/${(shots.light.hidden || []).length} darkLow=${darkRes.lowContrast.length} lightLow=${lightRes.lowContrast.length} frozen=${frozen.length}`);
      if (darkRes.lowContrast.length || lightRes.lowContrast.length || frozen.length) {
        for (const theme of ['dark', 'light']) {
          fs.writeFileSync(`${SHOTS}/${theme}${path.replace(/\//g, '_') || '_root'}.png`, shots[theme].shotA);
        }
      }
    }
  }

  await sweep(PUBLIC_PAGES, 'public');
  await login(USERNAME, PASSWORD, /\/user/, '/user');
  await sweep(USER_PAGES, 'user');
  for (const theme of THEMES) await surf[theme].ctx.clearCookies();
  adminBase = await resolveAdminBase();
  await login(ADMIN_USER, ADMIN_PASS, new RegExp(`/${adminBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:/|$)`), `/${adminBase}`);
  await sweep(ADMIN_PAGES, 'admin');

  await browser.close();
  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));
  const logAvailable = fs.existsSync(DEV_LOG);
  const newLog = readLogDelta(logStart, DEV_LOG);
  if (logAvailable) {
    const leak = /uhdnow\.com|\/owner\/member/.exec(newLog);
    check('dev 日志中没有触达上游', !leak, leak ? leak[0] : '');
  } else {
    console.log(`NOTE dev 日志 ${DEV_LOG} 不存在（dev server 的 stdout 未落盘），本轮跳过日志口径的上游隔离断言；`
      + '结构性证据来自跑测开跑前的熔断标记断言与浏览器请求监听');
  }
  // 正向断言：日志里必须留下闸门痕迹。否则「零触达」可能只是因为本轮根本没走到
  // 那些接口（例如管理员登录失败），闸门失效就看不出来了。
  // ONLY= 过滤后本轮可能压根不碰那些接口，此时没有痕迹是正常的（与
  // responsive-sweep / media-deep-pages-check 一致），降级为 NOTE。
  const blocked = newLog.includes(UPSTREAM_BLOCK_MARKER);
  if (!logAvailable) {
    console.log('NOTE 日志口径不可用，跳过上游熔断痕迹断言');
  } else if (blocked) {
    check('上游熔断闸门确实拦住了后端调用', true);
  } else if (ONLY) {
    console.log('NOTE 本轮被 ONLY 过滤，未走到碰上游的接口，跳过闸门痕迹断言');
  } else {
    console.log('NOTE 本轮没有产生可落盘的拦截日志，结构性熔断标记断言已在启动阶段通过');
  }
  check('没有页面在未渲染状态下被测量', unpainted.length === 0, unpainted.slice(0, 6).join(' | '));
  check('媒体页没有被门槛页顶替（种子账号具备订阅）', gated.length === 0, gated.slice(0, 6).join(' | '));
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
  if (warnings.length) {
    console.log(`\n--- ${warnings.length} 条对比度警告 (ratio < ${SOFT_RATIO}) ---`);
    for (const w of warnings.slice(0, 40)) console.log('WARN ' + w);
  }
  printFailureSummary();
  console.log(`\n${checks - failures}/${checks} passed  report: ${REPORT}  shots: ${SHOTS}`);
  return failures === 0 ? 0 : 1;
}

// 只校验路由覆盖：闸门在模块顶层已经跑完，能走到这里就说明没有漏扫。
// 不启浏览器、不种子、不写库，可以放进 CI 当秒级前置检查。
if (process.argv.includes('--coverage-only')) {
  console.log(
    `coverage ok: routes=${COVERAGE.routes} covered=${COVERAGE.covered} exempt=${COVERAGE.exempt}` +
      '  (public=' + PUBLIC_PAGES.length + ' user=' + USER_PAGES.length + ' admin=' + ADMIN_PAGES.length + ')',
  );
  process.exit(0);
}

main()
  .then((code) => { cleanup(); process.exit(code); })
  .catch((error) => { console.error('sweep crashed:', error); cleanup(); process.exit(1); });
