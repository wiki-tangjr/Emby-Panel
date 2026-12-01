import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Keep local visual QA free of the development-tools badge, which otherwise
  // overlaps fixed controls at narrow mobile widths.
  devIndicators: false,
  images: {
    unoptimized: true,
  },

  /**
   * dev 按需编译的淘汰阈值。这一项是下面一整族间歇性 500 的**根因**，不是调优。
   *
   * Next 默认 `maxInactiveAge: 60_000` + `pagesBufferLength: 5`：一条路由闲置
   * 超过 60 秒就被丢弃，下次命中要先重编译再处理请求（日志里表现为
   * `compile: 2.9s`）。而重编译会**非原子地重写** `.next/dev/*manifest.json`
   * （`setup-dev-bundler.js` 用 `writeFile(path, JSON.stringify(...))`，写入前
   * 先把文件截成 0 字节），读取端 `filesystem.js` 则是
   * `JSON.parse(await readFile(...))`。两者撞上就抛
   * `SyntaxError: Unexpected end of JSON input`，路由返回 500。
   *
   * 实测证据（/tmp/panel-dev.log，62 次编译）：
   *   - `/api/auth/login` 被重编译 **7 次**：每个 e2e 脚本都要先登录，而脚本之间
   *     的间隔远超 60s，于是登录 POST 一次次撞进重编译窗口。
   *   - 18 次该 SyntaxError，每一次紧随的 500 都满足 `total ≈ compile`
   *     （5.5s/5.5s、2.9s/2.9s、1521ms/1507ms），render 只有 9-25ms —— 请求确实
   *     等到了编译结束，然后在编译产物上炸掉，不是 handler 逻辑失败。
   *   - 同一窗口里还能观测到路由**瞬态 404**（并发探针复现，/api/auth/me、
   *     /api/public/config 各命中一次），即同一竞态的另一面。
   *
   * 为什么不是「请求体被截断」：`app/api/auth/login/route.ts` 读的是
   * `await req.json().catch(() => ({}))`，畸形/空 body 只会走到 400（已用 curl
   * 验证：空 body、截断 body、数组 body 全部 400），不可能变成 500；而日志里还
   * 有一条 `GET /login 500` —— 页面 GET 压根没有请求体。栈里只有
   * `at JSON.parse (<anonymous>)` 一个匿名帧，说明抛点在 Next 内部。
   *
   * 修法是把淘汰窗口推到远大于任何一轮跑测的时长（本项目全量 e2e 约 10-15 分钟），
   * 于是**整轮期间零淘汰、零重编译**，竞态窗口从结构上消失。不选「完全关闭」：
   * 保留淘汰能力可以避免长期空闲的 dev server 把全部 63 个页面常驻内存
   * （机器发热敏感，当前 RSS 约 220MB）。`pagesBufferLength` 同步调大，因为
   * 5 条的 LRU 保护在 63 页的项目里等于没有保护。
   */
  onDemandEntries: {
    maxInactiveAge: 30 * 60 * 1000,
    pagesBufferLength: 40,
  },
  webpack: (config, { dev }) => {
    if (dev) {
      // Local artifacts that must not trigger an HMR rebuild.
      //
      // Next ships its own `ignored` as a RegExp (excluding `.git`, `.next`
      // and `node_modules`), and assigning `ignored` *replaces* it rather than
      // extending it - losing it makes the dev server watch its own build
      // output. webpack only accepts string globs inside an array, so the
      // RegExp is spelled out here as the globs it matches.
      //
      // The database files matter most. `prisma/dev.db*` is written on
      // every media-state request, and watching it rebuilt the app mid-request;
      // the rebuild rewrites the manifests under `.next` while the server is
      // reading them, which surfaced as intermittent 500s
      // (`SyntaxError: Unexpected end of JSON input`) on `/stream/*` and
      // `/api/stream/me/state`. `backups/` (VACUUM INTO snapshots) and
      // `.mail-spool/` are written by the schedulers for the same reason.
      const current = config.watchOptions?.ignored;
      const inherited = Array.isArray(current)
        ? current.filter((entry): entry is string => typeof entry === 'string')
        : ['**/.git/**', '**/.next/**', '**/node_modules/**'];

      config.watchOptions = {
        ...config.watchOptions,
        ignored: [
          ...inherited,
          '**/.playwright-cli/**',
          '**/output/**',
          '**/.next-stale-*/**',
          '**/prisma/dev.db*',
          '**/backups/**',
          '**/.mail-spool/**',
          '**/artifacts/**',
        ],
      };
    }

    return config;
  },
  async redirects() {
    return [
      {
        source: '/dashboard',
        destination: '/user',
        permanent: false,
      },
      {
        source: '/dashboard/profile',
        destination: '/user/security',
        permanent: false,
      },
      {
        source: '/dashboard/recharge',
        destination: '/user/fund-orders',
        permanent: false,
      },
      {
        source: '/dashboard/service-subscription',
        destination: '/user/subscription/plans',
        permanent: false,
      },
      {
        source: '/dashboard/orders',
        destination: '/user/subscription/records',
        permanent: false,
      },
      {
        source: '/dashboard/redeem',
        destination: '/user/redeem',
        permanent: false,
      },
      {
        source: '/dashboard/invite',
        destination: '/user/invite',
        permanent: false,
      },
      {
        source: '/dashboard/requests',
        destination: '/user/help/support',
        permanent: false,
      },
      {
        source: '/dashboard/payments',
        destination: '/user/help/announcements',
        permanent: false,
      },
      {
        source: '/dashboard/tutorial',
        destination: '/user/help/tutorial',
        permanent: false,
      },
      {
        source: '/dashboard/tutorial/:id',
        destination: '/user/help/tutorial/:id',
        permanent: false,
      },
      {
        source: '/dashboard/agent/data',
        destination: '/user/agent',
        permanent: false,
      },
      {
        source: '/dashboard/agent/traffic',
        destination: '/user/agent',
        permanent: false,
      },
      {
        source: '/dashboard/agent/users',
        destination: '/user/agent',
        permanent: false,
      },
      {
        source: '/dashboard/about',
        destination: '/pub',
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
