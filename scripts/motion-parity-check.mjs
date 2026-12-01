/**
 * Motion / interaction parity check against upstream uhdnow.com.
 *
 * Everything here measures what the browser actually computes, not what the CSS
 * text says. That distinction is the whole reason this script exists: a batch of
 * utilities looked correct in `globals.css` yet emitted *nothing*, because
 * Tailwind v4 resolves `duration-*` through the `--transition-duration-*`
 * namespace while the ramp had been declared as bare `--duration-*`. The
 * classes were silently absent, so every transition that referenced them
 * collapsed to 0s and the site simply had no motion on those surfaces.
 *
 * Signals:
 *  1. duration ramp - `duration-micro/base/layout` resolve to a non-zero
 *     `transition-duration` equal to upstream's 0.15s / 0.2s / 0.3s.
 *  2. enter animation - `.animate-in` carries `up-enter` with upstream's
 *     variable chain, and each slide step starts at the right offset and sign
 *     (`slide-in-from-bottom-2` is +0.5rem; it was authored as -0.5rem, i.e.
 *     sliding in from the top).
 *  3. page transition - the user center remounts its content wrapper on
 *     pathname and animates a fade plus a 0.75rem rise over 0.3s, matching
 *     upstream's `animate-in fade-in slide-in-from-bottom-3 duration-layout`.
 *  4. glass spotlight - `.btn-glass::before` tracks `--mx`/`--my` and its core
 *     alpha equals upstream's `#ffffff38` (0.2196), not the 0.14 it shipped at.
 *  5. prose - tutorial markdown is actually typeset (the typography plugin was
 *     never registered, so `prose prose-invert` was a dead class name).
 *  6. scrollbars - the user shell opts into upstream's thin `app-scrollbars`
 *     treatment instead of the global unscoped rules.
 *
 * Seeds its own throwaway account. One headless browser, everything serial.
 * Run: nice -n 19 node scripts/motion-parity-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, logMark, readLogDelta,
} from './lib/upstream-guard.mjs';
import { gotoResilient } from './lib/dev-nav.mjs';

const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';

const USERNAME = process.env.MOTION_USER || 'zz-motion-ui';
const PASSWORD = process.env.MOTION_PASS || 'MotionPass2026!';
const EMAIL = `${USERNAME}@t.local`;

let checks = 0;
let failures = 0;
const failedChecks = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    failedChecks.push(`${name}${detail ? ' :: ' + detail : ''}`);
    console.log(`FAIL ${name}${detail ? '\n     ' + detail : ''}`);
  }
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

function seed() {
  cleanup();
  const now = Date.now();
  // Entitled account, so media surfaces render for real instead of the gate.
  const plan = db.prepare('select id from Plan order by id limit 1').get();
  const planId = plan ? Number(plan.id) : 2;
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       planId, trafficUsed, trafficLimit, expireDate,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, ?, 'user', 0, 0, ?, 0, 700, ?, 0, ?, ?)`,
  ).run(USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD, planId,
    now + 365 * 24 * 3600 * 1000, now, now);
  return Number(db.prepare('select id from User where username = ?').get(USERNAME).id);
}

/** Seconds from a computed `<time>` value, e.g. "0.3s" -> 0.3, "300ms" -> 0.3. */
function seconds(value) {
  if (!value || value === 'none') return null;
  const n = Number.parseFloat(String(value));
  if (Number.isNaN(n)) return null;
  return String(value).includes('ms') ? n / 1000 : n;
}

async function main() {
  const release = acquireUpstreamBlock('motion-parity-check');
  const logStart = logMark();
  let exitCode = 0;
  try {
    seed();
    const browser = await chromium.launch({
      executablePath: EXE,
      args: ['--no-proxy-server', '--disable-gpu', '--no-sandbox', '--force-device-scale-factor=1'],
    });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const upstreamHits = [];
    page.on('request', (r) => {
      if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
    });

    async function go(path, opts = {}) {
      await gotoResilient(page, BASE + path,
        { waitUntil: 'domcontentloaded', timeout: 90000, ...opts },
        { base: BASE, log: (m) => console.log(`NOTE ${m}`) });
    }

    async function login(user, pass, landOn) {
      const res = await page.request.post(BASE + '/api/auth/login', {
        data: { username: user, password: pass, rememberMe: true },
      });
      const setCookie = (await res.headersArray())
        .filter((h) => h.name.toLowerCase() === 'set-cookie');
      if (setCookie.length) {
        await ctx.addCookies([{
          name: 'token',
          value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
          domain: new URL(BASE).hostname,
          path: '/', httpOnly: true, sameSite: 'Lax',
        }]);
      }
      await go(landOn);
      const ok = res.status() === 200 && /\/user/.test(page.url());
      check('登录种子账号并落到成员中心', ok, `status=${res.status()} url=${page.url()}`);
      return ok;
    }

    /** Build a throwaway probe element inside the real page so it inherits
        every root custom property exactly as a production element would. */
    async function probe(html, read) {
      return page.evaluate(([h, fn]) => {
        const host = document.createElement('div');
        host.id = '__motion_probe__';
        host.style.cssText = 'position:fixed;left:-9999px;top:0;width:200px;';
        host.innerHTML = h;
        document.body.appendChild(host);
        let out;
        try {
          out = new Function('host', 'window', `return (${fn})(host, window);`)(host, window);
        } finally {
          host.remove();
        }
        return out;
      }, [html, read.toString()]);
    }

    // ---------------------------------------------------------------- 1. ramp
    await go('/');
    const RAMP = [
      ['duration-micro', 0.15],
      ['duration-base', 0.2],
      ['duration-layout', 0.3],
    ];
    for (const [cls, expect] of RAMP) {
      const got = await probe(
        `<div class="transition-colors ${cls}"></div>`,
        (host) => getComputedStyle(host.firstElementChild).transitionDuration,
      );
      const secs = seconds(got);
      check(
        `${cls} 解析为 ${expect}s`,
        secs !== null && Math.abs(secs - expect) < 0.001,
        `transition-duration=${got}`,
      );
    }

    // Ramp must also feed `.animate-in`, which reads `--tw-duration`.
    const animDur = await probe(
      '<div class="animate-in fade-in duration-layout"></div>',
      (host) => {
        const cs = getComputedStyle(host.firstElementChild);
        return { d: cs.animationDuration, n: cs.animationName, t: cs.animationTimingFunction };
      },
    );
    check('duration-layout 同时驱动 .animate-in 的动画时长',
      Math.abs((seconds(animDur.d) ?? 0) - 0.3) < 0.001, JSON.stringify(animDur));
    check('.animate-in 播放 up-enter', animDur.n === 'up-enter', `animation-name=${animDur.n}`);

    // --------------------------------------------- 2. enter offsets and signs
    const SLIDES = [
      ['slide-in-from-bottom-1', 0.25],
      ['slide-in-from-bottom-2', 0.5],
      ['slide-in-from-bottom-3', 0.75],
      ['slide-in-from-bottom-4', 1],
      ['slide-in-from-bottom-6', 1.5],
      ['slide-in-from-bottom-8', 2],
      ['slide-in-from-top-2', -0.5],
    ];
    for (const [cls, expect] of SLIDES) {
      const v = await probe(
        `<div class="animate-in fade-in ${cls}"></div>`,
        (host) => getComputedStyle(host.firstElementChild).getPropertyValue('--enter-translate-y').trim(),
      );
      // Resolve the calc() against the live --spacing (0.25rem = 4px). A width
      // can never go negative, so the offset is added to a 64px baseline and
      // the baseline is subtracted again - otherwise `slide-in-from-top-*`
      // measures as 0px no matter what the CSS says.
      const px = await probe(
        `<div class="animate-in fade-in ${cls}"></div><i id="__ruler__" style="display:block"></i>`,
        (host) => {
          const el = host.firstElementChild;
          const target = document.getElementById('__ruler__');
          const offset = getComputedStyle(el).getPropertyValue('--enter-translate-y');
          target.style.width = `calc(64px + (${offset}))`;
          return target.getBoundingClientRect().width - 64;
        },
      );
      const rem = px / 16;
      check(`${cls} 位移 ${expect}rem`, Math.abs(rem - expect) < 0.001,
        `var=${v} resolved=${px}px (${rem}rem)`);
    }

    const zoom = await probe(
      '<div class="animate-in zoom-in"></div>',
      (host) => getComputedStyle(host.firstElementChild).getPropertyValue('--enter-scale').trim(),
    );
    check('zoom-in 从 scale(0) 进入', zoom === '0', `--enter-scale=${zoom}`);
    const zoom95 = await probe(
      '<div class="animate-in zoom-in-95"></div>',
      (host) => getComputedStyle(host.firstElementChild).getPropertyValue('--enter-scale').trim(),
    );
    // CSSOM is allowed to serialize a unitless custom-property number as `.95`
    // rather than `0.95`; compare its numeric value, not a formatting detail.
    check('zoom-in-95 从 scale(0.95) 进入',
      Number.isFinite(Number(zoom95)) && Math.abs(Number(zoom95) - 0.95) < 0.0001,
      `--enter-scale=${zoom95}`);

    const fill = await probe(
      '<div class="animate-in fade-in fill-mode-both"></div>',
      (host) => getComputedStyle(host.firstElementChild).animationFillMode,
    );
    check('fill-mode-both 生效', fill === 'both', `animation-fill-mode=${fill}`);

    // ---------------------------------------------- 3. user-center transition
    const loggedIn = await login(USERNAME, PASSWORD, '/user');
    if (loggedIn) {
      // Let `up-enter` run out first. Its 0% keyframe carries
      // `filter: blur(var(--enter-blur, 0))` (upstream's keyframe does too), so
      // sampling mid-animation always reports `blur(0px)` and tells us nothing
      // about whether a *residual* filter survives on the wrapper.
      await page.evaluate(async () => {
        const el = document.querySelector('.user-content');
        if (!el) return;
        await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {})));
      });
      const wrap = await page.evaluate(() => {
        const el = document.querySelector('.user-content');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          cls: el.className,
          name: cs.animationName,
          duration: cs.animationDuration,
          y: cs.getPropertyValue('--enter-translate-y').trim(),
          opacity: cs.getPropertyValue('--enter-opacity').trim(),
          maxWidth: cs.maxWidth,
          filter: cs.filter,
        };
      });
      check('成员中心存在 .user-content 过渡包装', !!wrap, JSON.stringify(wrap));
      if (wrap) {
        check('包装使用 .animate-in', /\banimate-in\b/.test(wrap.cls), wrap.cls);
        check('包装使用 slide-in-from-bottom-3', /slide-in-from-bottom-3/.test(wrap.cls), wrap.cls);
        check('包装使用 duration-layout', /duration-layout/.test(wrap.cls), wrap.cls);
        check('包装播放 up-enter', wrap.name === 'up-enter', `animation-name=${wrap.name}`);
        check('包装时长 0.3s', Math.abs((seconds(wrap.duration) ?? 0) - 0.3) < 0.001,
          `animation-duration=${wrap.duration}`);
        check('包装淡入起始 opacity 0', wrap.opacity === '0', `--enter-opacity=${wrap.opacity}`);
        check('包装宽度为 72rem (1152px)，与上游 max-w-6xl 一致',
          Math.abs(parseFloat(wrap.maxWidth) - 1152) < 0.6, `max-width=${wrap.maxWidth}`);
        // A residual blur here would become the containing block for every
        // fixed-position dialog rendered inside the user center.
        check('包装没有残留 filter（否则会成为 fixed 弹窗的包含块）',
          wrap.filter === 'none' || wrap.filter === '', `filter=${wrap.filter}`);
      }

      // Navigating must remount the wrapper so the enter animation replays.
      const beforeKey = await page.evaluate(() => {
        const el = document.querySelector('.user-content');
        el.dataset.probe = 'a';
        return el.dataset.probe;
      });
      await page.evaluate(() => {
        const link = document.querySelector('a[href="/user/security"]');
        if (link) link.click();
      });
      await page.waitForFunction(
        () => /\/user\/security$/.test(location.pathname), null, { timeout: 30000 },
      ).catch(() => {});
      const afterKey = await page.evaluate(() => {
        const el = document.querySelector('.user-content');
        return el ? (el.dataset.probe || null) : null;
      });
      check('路由切换后过渡包装被重新挂载（data-probe 丢失）',
        beforeKey === 'a' && afterKey === null,
        `before=${beforeKey} after=${afterKey} url=${page.url()}`);

      // ------------------------------------------- 4. shell scrollbars opt-in
      const shell = await page.evaluate(() => {
        const el = document.querySelector('.user-shell');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          cls: el.className,
          has: !!document.querySelector(':root:has(.app-scrollbars)')
            || document.documentElement.matches(':has(.app-scrollbars)'),
          scrollbarWidth: cs.scrollbarWidth,
          position: cs.position,
          isolation: cs.isolation,
        };
      });
      check('成员中心外壳存在', !!shell, JSON.stringify(shell));
      if (shell) {
        check('外壳挂 app-scrollbars（上游 user-layout 根节点同款）',
          /\bapp-scrollbars\b/.test(shell.cls), shell.cls);
        check('外壳为 relative + isolate（上游同款层叠隔离）',
          shell.position === 'relative' && shell.isolation === 'isolate',
          `position=${shell.position} isolation=${shell.isolation}`);
        check('细滚动条按 :root:has(.app-scrollbars) 生效',
          shell.scrollbarWidth === 'thin', `scrollbar-width=${shell.scrollbarWidth}`);
      }

      // ----------------------------------------- 6. prose typesetting is live
      // Tutorials are Documents (`/api/public/tutorials` -> prisma.document).
      const tutId = db.prepare(
        'select id from Document where isVisible = 1 order by sortOrder, id limit 1',
      ).get();
      if (tutId) {
        await go(`/user/help/tutorial/${tutId.id}`);
        // The tutorial body is fetched client-side, so sampling immediately
        // only ever sees the "loading" placeholder.
        await page.waitForSelector('.prose', { timeout: 30000 }).catch(() => {});
        const prose = await page.evaluate(() => {
          const el = document.querySelector('.prose');
          if (!el) return null;
          const cs = getComputedStyle(el);
          const h = el.querySelector('h1,h2,h3');
          const p = el.querySelector('p');
          return {
            fontSize: cs.fontSize,
            lineHeight: cs.lineHeight,
            color: cs.color,
            invertVar: cs.getPropertyValue('--tw-prose-body').trim(),
            hWeight: h ? getComputedStyle(h).fontWeight : null,
            pColor: p ? getComputedStyle(p).color : null,
            childCount: el.children.length,
          };
        });
        check('教程详情渲染 .prose 容器', !!prose, JSON.stringify(prose));
        if (prose) {
          check('prose 排版生效（line-height 非 normal 的数值化结果）',
            prose.lineHeight !== 'normal' && parseFloat(prose.lineHeight) > 0,
            JSON.stringify(prose));
          check('prose 设置了 --tw-prose-* 变量（typography 插件已注册）',
            prose.invertVar.length > 0, `--tw-prose-body=${prose.invertVar || '(empty)'}`);
        }
      } else {
        console.log('NOTE 无可见的 Document 种子数据，跳过 prose 实测');
      }
    }

    // ------------------------------------------- 5. glass spotlight (public)
    await go('/');
    // The upstream parity value is the dark-shell token. Our app also has an
    // intentional light-theme extension (`.light .media-service-shell` uses a
    // brighter 0.85 core), so make this narrow probe deterministic instead of
    // letting the host OS preference decide which branch it measures.
    const rootClassName = await page.evaluate(() => document.documentElement.className);
    await page.evaluate(() => {
      document.documentElement.classList.remove('light');
      document.documentElement.classList.add('dark');
    });
    const spot = await probe(
      '<button class="btn-glass"><span>x</span></button>',
      (host) => {
        const el = host.firstElementChild;
        const cs = getComputedStyle(el);
        const before = getComputedStyle(el, '::before');
        const csRoot = getComputedStyle(document.querySelector('.media-service-shell') || el);
        return {
          token: csRoot.getPropertyValue('--lib-spotlight').trim(),
          bg: before.backgroundImage,
          transition: cs.transition,
          activeScale: cs.transitionDuration,
        };
      },
    );
    // The token lives on .media-service-shell; on a public page read the button's
    // own ::before gradient instead, which is the value that actually paints.
    const spotOnShell = await probe(
      '<div class="media-service-shell"><button class="btn-glass"></button></div>',
      (host) => {
        const shell = host.firstElementChild;
        const btn = shell.querySelector('.btn-glass');
        const before = getComputedStyle(btn, '::before');
        return {
          token: getComputedStyle(shell).getPropertyValue('--lib-spotlight').trim(),
          bg: before.backgroundImage,
        };
      },
    );
    const alphaMatch = (bg) => {
      const m = /rgba?\(\s*255,\s*255,\s*255,\s*([\d.]+)\s*\)/.exec(bg || '');
      return m ? Number.parseFloat(m[1]) : null;
    };
    const shellAlpha = alphaMatch(spotOnShell.bg);
    check('.btn-glass::before 聚光高光 alpha = 0.2196（上游 #ffffff38）',
      shellAlpha !== null && Math.abs(shellAlpha - 0.2196) < 0.01,
      `token=${spotOnShell.token} bg=${(spotOnShell.bg || '').slice(0, 160)}`);
    check('--lib-spotlight token 解析为上游值',
      /0?\.2196/.test(spotOnShell.token) || /#ffffff38/i.test(spotOnShell.token),
      `--lib-spotlight=${spotOnShell.token}`);
    await page.evaluate((className) => {
      document.documentElement.className = className;
    }, rootClassName);

    // The spotlight must follow the pointer: --mx/--my feed the gradient origin.
    // `/stream` renders its hero only when catalogue rows exist, so an empty
    // development catalogue can legitimately hide every glass button there.
    // The library sort trigger is unconditional for entitled accounts and
    // exercises the same `.btn-glass` handler.
    await go('/stream/movies');
    await page.waitForSelector('.btn-glass, .btn-glass-icon', { timeout: 30000 }).catch(() => undefined);
    const tracked = await page.evaluate(async () => {
      const btn = document.querySelector('.btn-glass, .btn-glass-icon');
      if (!btn) return { skipped: true };
      const rect = btn.getBoundingClientRect();
      if (rect.width < 4) return { skipped: true };
      btn.dispatchEvent(new MouseEvent('mousemove', {
        clientX: rect.left + rect.width * 0.25,
        clientY: rect.top + rect.height * 0.75,
        bubbles: true,
      }));
      await new Promise((r) => requestAnimationFrame(() => r()));
      return {
        skipped: false,
        mx: btn.style.getPropertyValue('--mx'),
        my: btn.style.getPropertyValue('--my'),
      };
    });
    if (tracked.skipped) {
      check('鼠标移动写入 --mx/--my（涟漪聚光跟随指针）', false,
        '/stream/movies 未找到可见的 .btn-glass/.btn-glass-icon');
    } else {
      check('鼠标移动写入 --mx/--my（涟漪聚光跟随指针）',
        /px$/.test(tracked.mx) && /px$/.test(tracked.my), JSON.stringify(tracked));
    }

    // --------------------------------------------------- reduced motion honour
    const rmCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce',
    });
    const rmPage = await rmCtx.newPage();
    await gotoResilient(rmPage, BASE + '/', { waitUntil: 'domcontentloaded', timeout: 90000 },
      { base: BASE, log: (m) => console.log(`NOTE ${m}`) });
    const rm = await rmPage.evaluate(() => {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-9999px';
      host.innerHTML = '<div class="animate-in fade-in slide-in-from-bottom-2"></div>';
      document.body.appendChild(host);
      const cs = getComputedStyle(host.firstElementChild);
      const out = { duration: cs.animationDuration };
      host.remove();
      return out;
    });
    check('prefers-reduced-motion 下入场动画被压到 1ms',
      Math.abs((seconds(rm.duration) ?? 99) - 0.001) < 0.0005, JSON.stringify(rm));
    await rmCtx.close();

    await browser.close();
    check('浏览器侧未触达上游', upstreamHits.length === 0, upstreamHits.join(' '));
    assertUpstreamBlocked();
    const delta = readLogDelta(logStart, DEV_LOG);
    check('服务端日志无上游泄漏', !/uhdnow\.com|\/owner\/member/.test(delta),
      delta.split('\n').filter((l) => /uhdnow|owner\/member/.test(l)).slice(0, 3).join(' | '));
  } catch (error) {
    console.error('ERROR', error);
    exitCode = 1;
  } finally {
    cleanup();
    db.close();
    release();
  }

  console.log('');
  if (failedChecks.length) {
    console.log(`--- ${failedChecks.length} 条失败 ---`);
    for (const f of failedChecks) console.log(`FAIL ${f}`);
    console.log('');
  }
  console.log(`${checks - failures}/${checks} checks passed`);
  if (failures || exitCode) process.exit(1);
}

await main();
