# 上游前端复刻规格（逆向提取）

## 提取方法

上游 `www.uhdnow.com` 是 Vite + React Router v7 构建的 SPA，直接 `curl` 首页只能拿到 3.8KB 外壳，没有可见文本。但客户端 bundle 里保留了完整的路由表、文案与组件结构，因此无需浏览器即可做保真度比对：

1. `curl https://www.uhdnow.com/` 拿到外壳，解析 `window.__reactRouterManifest`（在 `/assets/manifest-*.js`）。
2. manifest 的 `routes[*].module` 给出每个路由的 chunk 路径。**口径会随上游改版变化**：早期快照是 63 条路由；2026-09-21 复查时上游已经缩到 `/assets/manifest-efe57d85.js` 的 42 条 route entries / 37 个 path。任何「缺口 0」结论都必须写明自己量的是哪一版 manifest，不能把旧数字当现值。
3. 下载 chunk 后用正则提取含中文的字符串字面量，与本仓库 `locales/ app/ components/ lib/` 语料比对，得出缺失文案清单。

脚本化产物：`/tmp/fidelity-report.txt`（每轮重新生成，非仓库文件）。

### 验证方式的边界

公开页与后台页大多能在 SSR HTML 中直接看到文案，可用 `curl` + `scripts/verify.mjs` 验证。但 **`/stream/*` 不能用 curl 验证**：`components/media-service/StreamLibrary.tsx` 在 `useMediaService()` 的 `loading` 为真时提前 return，而该状态只在客户端解析，因此 SSR 仅输出 `MediaServiceShell` 外壳（导航与语言菜单），搜索框、卡片网格、空态文案全部要等 hydration 之后才出现。同理，任何依赖客户端数据的用户中心页面也只能在浏览器中验证。

注意：`routes/system/*` 是上游自己的管理后台（挂在混淆路径 `/xm7p32ttv` 下），不属于复刻范围；本项目的后台是 `/admin`，由我们自行设计。品牌名（`UHD`、`UHD Service`）与联系邮箱按约定替换为我们自己的，不算差异。

## 路由对照

### 2026-09-21 上游改版（最新口径）

上游本轮把公开侧路由收敛到 42 条 route entries（含 layout/not-found 这类非页面项），用户中心只剩 10 条页面路径：

`/user`、`/user/subscription/plans`、`/user/subscription/records`、`/user/fund-orders`、
`/user/redeem`、`/user/security`、`/user/invite`、`/user/team`、
`/user/help/media-requests`（含 `plaza`、`mine`、`title-blocks`、`user-restrictions`、`topics/:topicID`）。

**本轮从上游消失、但旧链接仍被历史书签引用的四条帮助页**：

- `/user/help/announcements`
- `/user/help/tutorial`（含 `/user/help/tutorial/[id]`）
- `/user/help/support`
- `/user/help/tickets`

处理口径（本轮已实施）：上游新版侧边栏已只保留「概览 / 财务中心 / 用户中心 / 团体管理 / 求片反馈 / 服务工具」六组，其中「服务工具」是「线路测速 + 文档教程」；本项目同步移除导航里的工单入口，把「文档教程」从已下线的站内教程页改为指向本站 `/docs`（后台配置了 `site_docs_url` 绝对地址时按外链打开）。四条旧路由**不删除页面**，继续可直连，避免老书签 404；它们不再出现在任何主导航中。新增回归 `scripts/sidebar-parity-check.mjs`（23 条断言，单浏览器一次性账号）守住这一改动。

注意：上游 SPA 对任意未匹配路径都会返回 200 外壳，所以「HTTP 200」**不能**证明页面仍存在；判断页面是否还在必须以 manifest 或导航 chunk 为准。

上游 63 条路由中，公开页与用户中心共 35 条在复刻范围内。与本项目 `app/` 的对照结果：

- 完全一致：`/`、`/pricing`、`/login`、`/signup`、`/forgot-password`、`/speed`、`/stream` 及其全部子路由（`movies`、`movies/:movieID`、`series`、`tv/:tvID`、`hot`、`favorites`、`play`、`collections/:collectionID`、`persons/:personID`）、`/user` 及 `fund-orders`、`invite`、`redeem`、`security`、`subscription/plans`、`subscription/records`、`team`、`help/media-requests`（含 `mine`、`plaza`）、`/pub` 及其 5 条重定向。
- 上游有、本项目缺失：**已 0 缺口**（2026-09-16 复核）。原先记录的 4 条均已落地：
  - `/unsubscribe` → `app/unsubscribe/page.tsx`（`邮件退订 — 视屿影业`，品牌名换成我们自己的，其余文案与上游逐字一致）
  - `/user/help/media-requests/title-blocks` → `MediaRequestRestrictionPage kind="title"`
  - `/user/help/media-requests/user-restrictions` → `MediaRequestRestrictionPage kind="user"`
  - `/user/help/media-requests/topics/:topicID` → `app/user/help/media-requests/topics/[topicID]/page.tsx`
  三条 media-requests 路由未登录时返回 307 跳 `/login`（`/unsubscribe` 是公开页返回 200），属预期的鉴权行为而非缺页。
- 本项目有、上游没有：`/docs`（对标 docs 站点）、`/register`（重定向到 `/signup`）。原先的 `/browser` 演示页已于 2026-09-21 删除，现与其他未映射路径一样返回 404。
- ~~`/dashboard/*`（旧版遗留，应考虑下线或重定向到 `/user/*`）~~ → **已下线（2026-09-17）**：`app/dashboard/` 18 个文件（72K）已删除。它们早就是**不可达的死代码**——`next.config.ts` 的 15 条 `redirects()` 在 Next.js 中先于 middleware 执行，实测每条 `/dashboard/*` 都 307 跳到对应 `/user/*`，所以 `proxy.ts` 的 `/dashboard` 分支与 `UserShellLayout` 的 13 条标题别名从未有机会运行，两者已一并清除（`matcher` 去掉 `/dashboard/:path*`）。**15 条 redirects 故意保留**，让外部旧链接与书签继续可用；未被覆盖的旧路径现在正确返回 404。这些文件是纯转发壳（中文字符串数为 0，文案全在 `components/user-center/`），删除未丢失任何上游文案。验证：`scripts/legacy-dashboard-redirect-check.mjs` **26/26**（登录态逐条验证 13 个旧链接落到正确页面并渲染、`/dashboard/about` → `/pub`、2 条未映射路径 404、清 cookie 后 `/user`、`/user/invite`、`/user/team`、`/stream` 跳 `/login`、`/admin` 跳 `/admin/login`、`/speed` 仍公开）、`verify.mjs` **167/167**。

## 定价页 `/pricing`（上游 chunk：`pricing-DFObgCB8.js`）

### meta

- title：`定价 - <品牌名>`
- description：`选择适合你的 <品牌名> 订阅方案，享受海量资源与超高清画质。`

### 套餐数据（4 款，硬编码在上游 chunk 内）

| id | 名称 | 图标 | 月付 | 年付 | 流量 | 推荐 | 大陆优化 | 家庭 | 子账号 | 简介 |
|---|---|---|---|---|---|---|---|---|---|---|
| `global` | Global 国际版 | `Zap` | $1.2 | $13.2 | 500 GB | 否 | 否 | 否 | 0 | 轻量入门，随时灵活订阅 |
| `china` | China 优化版 | `Globe` | $4 | $44 | 700 GB | **是** | 是 | 否 | 0 | 国内优化 + 国际双线路，大陆直连更稳定 |
| `global-family` | Global 家庭版 | `Shield` | $3.6 | $39.6 | 1500 GB | 否 | 否 | 是 | 2 | 家庭共享，可开 2 个成员账号，共 3 个车位 |
| `china-family` | China 家庭版 | `Star` | $9.9 | $108.9 | 1750 GB | 否 | 是 | 是 | 2 | 国内优化 + 国际双线路，家庭共享 2 个子账号 |

非家庭套餐 features（5 条，顺序固定）：`全平台无广告访问`、`4K / HDR / Dolby 画质`、`播放记录云端同步`、`多设备同时在线`、`Telegram 社区支持`

家庭套餐 features（6 条）：在上述 5 条前增加 `可开 2 个成员账号，共 3 个车位`

### 派生公式

```js
// 价格：整数不带小数，否则保留 1 位（不是 2 位）
const P = (t) => (t % 1 === 0 ? t.toFixed(0) : t.toFixed(1));
// 可播量：由月流量推算
const m = (traffic) => ({ episodes: Math.round(traffic / 4), movies: Math.round(traffic / 18) });
// 流量标签：>=1000 GB 换算为 TB 并去掉多余小数
traffic >= 1000 ? `${Number((traffic / 1000).toFixed(2))} TB` : `${traffic} GB`
```

### 区块结构与关键样式

1. **Hero**：`max-w-4xl` 居中，`pt-12 sm:pt-16 md:pt-20 pb-12`。
   - eyebrow：`Pricing`，`text-[0.72rem] sm:text-[0.8rem] uppercase tracking-[0.38em] sm:tracking-[0.44em] text-white/65 font-medium`
   - h1：`选择适合你的方案`，`mt-5 text-[clamp(2rem,4.4vw,4rem)] font-semibold leading-[1.05] tracking-[-0.05em] text-white`
   - 副标题：`四款套餐功能完全一致，按需选择流量与线路`，`mt-5 text-[0.96rem] sm:text-[1.05rem] leading-[1.9] text-white/65`
2. **套餐网格**：`max-w-7xl`，`grid gap-4 sm:grid-cols-2 sm:gap-5 xl:grid-cols-4`，`pb-8`。
   - 卡片：`rounded-3xl border p-6 sm:p-7 backdrop-blur-sm transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-1`
     - 推荐卡：`border-primary/40 bg-primary/[0.045] shadow-lg shadow-primary/10`
     - 普通卡：`border-white/10 bg-white/[0.025] hover:border-primary/25`
   - 推荐角标：`absolute right-5 top-5 rounded-full bg-primary px-3 py-0.5 text-[0.7rem] font-semibold text-primary-foreground`，文案 `推荐`
   - 图标容器：`h-9 w-9 rounded-xl border border-primary/20 bg-primary/12 text-primary`，图标 `h-4.5 w-4.5`
   - 套餐名：`mt-4 text-[0.7rem] font-medium uppercase tracking-[0.28em] text-white/60`
   - 价格行：`mt-2 flex items-end gap-1`；金额 `$P(monthlyPrice)` 为 `text-[2.6rem] font-semibold leading-none tracking-[-0.04em] text-white`；单位 `/ 月` 为 `mb-1 text-sm text-white/55`
   - 年付行：`mt-1.5 text-[0.72rem] text-white/55`，格式 `年付 $<yearlyPrice> / 年`
   - 简介：`mt-3 min-h-10 text-[0.78rem] leading-5 text-white/65`
   - 标签区：`mt-4 flex flex-wrap gap-1.5`，每个标签 `rounded-lg px-2.5 py-1 text-[0.7rem] font-medium`
     - 流量标签（强调）：`border-primary/25 bg-primary/8 text-primary`，内容 `<流量><家庭时加 " 共享"> / 月`
     - 线路标签：大陆优化时用强调样式，文案 `国内优化 + 国际线路`；否则 `border-white/10 bg-white/[0.04] text-white/60`，文案 `国际线路`
     - 子账号标签（仅家庭）：`border-white/10 bg-white/[0.04] text-white/65`，文案 `+<memberQuota> 子账号`
   - 大陆优化警示（仅 `cnOptimized`）：`mt-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-2.5 py-1.5 text-[0.68rem] leading-5 text-white/72`，文案 `福建和江苏,部分地市可能无法访问，谨慎购买`
   - 可播量：`mt-2.5 text-[0.7rem] text-white/55`，文案 `可播约 <episodes> 集剧集，或 <movies> 部电影`
   - 分隔线：`my-5 h-px bg-gradient-to-r from-primary/35 via-primary/15 to-transparent`
   - features 列表：`flex-1 space-y-2.5`；每项 `flex items-start gap-2.5`，`Check` 图标 `mt-0.5 h-3.5 w-3.5 shrink-0 text-primary`，文字 `text-[0.85rem] leading-[1.6] text-white/72`
   - CTA：`mt-6`，`Button`，推荐卡用 `variant="default"`，其余 `variant="outline"`；统一 `w-full rounded-full active:scale-[0.98]`；outline 额外 `border-white/15 bg-white/[0.06] text-white shadow-none hover:border-primary/30 hover:bg-primary/10 hover:text-white`；推荐卡额外 `shadow-lg shadow-primary/20`。文案 `选择方案`
   - 跳转：已登录 → `/user/subscription/plans`；未登录 → `/login?redirect=...`
   - 网格下方说明：`mt-5 text-center text-[0.72rem] text-white/55`，文案 `以上价格以美元计。所有套餐功能一致，仅流量与线路不同。`
3. **企业合作区**：`max-w-7xl px-4 pb-14 pt-6 sm:px-6 md:px-10`。
   - 容器：`relative overflow-hidden rounded-3xl border border-white/10 bg-white/[0.025] p-7 sm:p-10 backdrop-blur-sm`
   - 装饰层：`absolute inset-0 bg-gradient-to-br from-primary/8 via-transparent to-primary/3`；`absolute -right-24 -top-24 h-64 w-64 rounded-full bg-primary/8 blur-3xl`（均 `pointer-events-none`）
   - 内层：`relative flex flex-col gap-8 lg:flex-row lg:items-center lg:gap-12`
   - 左：图标容器 `h-10 w-10 rounded-xl border border-primary/20 bg-primary/10 text-primary` + `Building2 h-5 w-5`；h2 `定制企业合作方案`（`mt-5 text-[clamp(1.6rem,2.4vw,2.2rem)] font-semibold leading-[1.15] tracking-[-0.04em] text-white`）；p `标准套餐无法覆盖团队需求时，可按账户规模、流量配额与网络线路定制合作方案。`（`mt-4 max-w-xl text-[0.95rem] leading-[1.85] text-white/68`）；三个圆角标签 `子账户创建与管理`、`自定义流量配额`、`专属网络线路定制`（`mt-5 flex flex-wrap gap-2`，标签 `rounded-full border border-primary/20 bg-primary/8 px-3 py-1.5 text-[0.72rem] font-medium text-primary`）
   - 右：`flex-shrink-0 lg:w-68`，内卡 `rounded-2xl border border-white/10 bg-white/[0.04] p-5 backdrop-blur-sm`；标题 `有合作需求？`（`text-sm font-semibold text-white`）；说明 `联系官方渠道，沟通需求后我们为你定制专属方案并报价。`（`mt-1.5 text-[0.78rem] leading-[1.6] text-white/65`）；两个按钮 `mt-4 space-y-2`，样式 `group flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.04] px-4 py-2.5 text-sm transition-colors hover:border-primary/30 hover:bg-primary/10`
     - 邮件：`Mail h-4 w-4` + `发送邮件`，文字 `text-white/70 group-hover:text-white`
     - Telegram：`Send h-4 w-4` + `Telegram 联系`，`target="_blank" rel="noopener noreferrer"`
     - 两者右侧均为 `ChevronRight h-3.5 w-3.5 text-white/45 transition-transform group-hover:translate-x-0.5 group-hover:text-primary`
4. **FAQ**：`max-w-3xl px-4 pb-24 sm:px-6 md:px-10`；h2 `常见问题`（`mb-10 text-center text-[clamp(1.6rem,2.4vw,2.2rem)] font-semibold tracking-[-0.04em] text-white`）；列表 `space-y-3`；每项 `rounded-2xl border border-white/10 bg-white/[0.025] px-5 py-5 sm:px-6 backdrop-blur-sm transition-colors hover:border-primary/20`；问题 `font-semibold text-white`；答案 `mt-2.5 text-[0.88rem] leading-[1.85] text-white/68`。FAQ 为纯静态展开，无折叠交互。
5. **页脚**：`border-t border-white/10 bg-[#04060a]/80 px-5 py-6 sm:px-10 sm:py-7 backdrop-blur-md`；内层 `mx-auto flex max-w-7xl flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between`；版权 `text-[0.75rem] leading-relaxed text-white/55`，文案 `© 2026 <品牌名>。本站所有视频素材均来源于互联网，仅供学习交流使用。如有侵犯您的权益，请联系我们，核实后及时处理。`；邮箱链接 `shrink-0 text-[0.75rem] font-medium text-white/60 transition-colors hover:text-primary`

### FAQ 文案（5 条，顺序固定）

1. `为什么要限制观影流量？` — `4K 剧集和电影会消耗较多服务器带宽。合理的月度流量上限可以避免少数用户过度占用资源，保障整体播放体验。正常观影通常不会触及上限，流量用完后也可以在用户后台购买补充包。`
2. `支持哪些支付方式？` — `目前支持支付宝、微信支付，以及 USDT、USDC。`
3. `什么是中国大陆直连访问优化？` — `China 优化版使用面向中国大陆网络环境优化的线路，无需额外代理工具，连接更稳定、延迟更低。`
4. `订阅后如何观看内容？` — `订阅激活后，登录账号即可在用户后台、流媒体页面或客户端中访问全部内容。`
5. `到期后内容会消失吗？` — `订阅到期后账号无法播放视频，历史播放记录和片单会保留，重新订阅后即可恢复访问权限。`

## 已识别的上游功能缺口（本项目尚未实现）

### 全站文案覆盖率（2026-09-17 收口：缺 0 条）

复现命令（脚本只扫 `app/ components/ lib/ locales/`，子串匹配，>120 字符与非文案的 console 日志被过滤）：

```bash
nice -n 15 env UP_ASSETS=/tmp/up-now SHOW_MISSING=1 node scripts/copy-coverage.mjs
```

上游快照 `/tmp/up-now/`（27 个 `.js`）合计 **缺 0 条**。本轮相关的上游文件：`theme-toggle-KxIOM8BY.js`（主题切换 label）、`auth-chunk.js`（`Ls()` 与注册 zod schema）、`user-layout.js`（manifest 中 `routes/user/layout` → `/assets/layout-QqLAKp6q.js`，它 import 了 theme-toggle）、`layout-Cx-Ss4kr.js`（搜索面板的 `清空` / `关闭搜索`）、`ScrollRow-DBbY7tvy.js`、`favorites.js`。上一轮记的 9 条缺口逐条处置如下：

| 上游文案 | 处置 |
| --- | --- |
| `上一组` / `下一组` | `media-copy.ts` 新增 `rowPrev` / `rowNext`（五语言）；`ScrollRow.tsx` 的 `RowArrow` 从 `heroPrev/heroNext` 改用它们。上游在 `ScrollRow-DBbY7tvy.js` 里把这两个 label 硬编码成中文（切语言也显示中文），我们保留五语言版本，简体字面与上游一致。 |
| `清空` / `关闭搜索`（`layout-Cx-Ss4kr.js`） | `StreamSearch.tsx` 原来两个按钮都用 `copy.close`。按上游拆成：清输入按钮 `copy.clear`（`w-7 h-7`）、关面板按钮 `copy.closeSearch`（`w-9 h-9 rounded-full`）。 |
| `切换到亮色主题` / `切换到暗色主题` | 上游是单按钮日/月切换（`theme-toggle-KxIOM8BY.js`，被 `routes/user/layout` 使用），label 描述**要切过去的那个主题**。用户要求保留我们自研的白天/黑夜+语言切换，所以 `HeaderControls.tsx` 维持三档分段选择器（浅/系统/深），另按 `resolvedTheme` 计算 `switchLabel()`：暗色下亮色按钮标注「切换到亮色主题」，亮色下暗色按钮标注「切换到暗色主题」，系统档与未挂载（防 hydration）时回落原 label。浏览器实测切换往返标签正确翻转，无空 `aria-label`。 |
| `服务端返回的 Passkey 参数格式不正确` / `服务端返回的 Passkey challenge 无效` | `lib/passkey-client.ts` 的 `splitCeremony()` 补上游 `Ls()` 的形状守卫。**适配点**：上游载荷是 `{ options: { publicKey } }` 双层包裹，我们的路由返回扁平 WebAuthn JSON + `ceremony_id`（如 `app/api/user/security/reauthentication/passkey/options/route.ts:23`），所以守卫检查「载荷是对象」+「`challenge` 是字符串」这两条等价条件，而不是 `data.options.publicKey`；代码注释已写明原因。全部 5 个调用点（`LoginForm`、`SpeedTestPage`、`UserSecurityPage`、`Passkeys.tsx`、`ActiveSessions.tsx`）都在 try/catch 内，抛错经 `passkeyError()`/toast 呈现。`scripts/passkey-ui-check.mjs` 145/145 全绿。 |
| `邀请码必须是 6 位` | 上游注册 schema 为 `invite_code: z.string().length(6, '邀请码必须是 6 位').optional().or(literal(''))`。我们前端是 6 个分格输入框（`inviteDigits`），与上游单输入框不同，属有意分歧，未重构；但补齐了同一条校验：`app/pub/signup/RegisterForm.tsx` 提交前拦截（文案键 `copy.signup.inviteLengthError`，五语言），`app/api/auth/register/route.ts` 服务端同步返回 `邀请码必须是 6 位`（`apiErrorTranslations` 已加四语映射）。`lib/invite.ts` 生成的码固定 6 位，不会误伤正常注册。 |
| `" 收藏"`（带前导空格） | 上游压缩产物把 `<Icon/> 收藏` 拆成带前导空格的独立文本节点，我们渲染成 `<Film/> {copy.fav.personFav}`，视觉等价。这类空白填充字面量按「去首尾空格后比较」处理：`scripts/copy-coverage.mjs` 新增 `covered()`，只对 `needle !== needle.trim()` 的串启用 trim 兜底，并在注释里说明原因（不是放宽匹配标准，而是承认 JSX 与压缩文本节点的表达差异）。同一批还有 `" 人物"`、`" 位演职人员"`、`"共 "`、`" 部"`、`"已看 "` 等，均已按此闭合。 |

`users-D0uzbXYV.js` 本轮只剩一个 lucide 图标定义（318 字节），无用户可见文案，无需处理。

回归验证（2026-09-17，全部串行、单 headless 浏览器）：

- `nice -n 15 env UP_ASSETS=/tmp/up-now SHOW_MISSING=1 node scripts/copy-coverage.mjs` → **合计仍缺 0 条**（13 个 chunk：`play` 183/183、`speed` 59/59、`user-layout` 26/26、`layout-Cx-Ss4kr` 17/17、`favorites` 14/14、`index` 13/13、`auth-chunk` 11/11 等）。
- `node scripts/play-ui-check.mjs` → **111/111**（滚动行箭头、搜索面板按钮都在其断言路径上）。
- `node scripts/passkey-ui-check.mjs` → **145/145**（覆盖 `splitCeremony()` 的全部真实调用路径：添加/重命名/移除 Passkey、恢复删除、三档视口与明暗主题）。
- `ONLY='^/signup$' node scripts/theme-sweep.mjs` → **11/11**；`ONLY='^/stream$'` → **11/11**（darkLow/lightLow/frozen 均为 0）。
- 临时验证脚本（未落库到仓库）：主题按钮标签在暗→亮→暗往返切换中正确翻转且无空 `aria-label`（10/10）；邀请码长度校验服务端 4/4（5 位拒、7 位拒、6 位未知码仍报 `无效的邀请码`、空码正常注册 200）+ 前端 3/3（`?invite=ABCDEFGH` 自动填充后提交，页面显示 `邀请码必须是 6 位` 且**未发出** `/api/auth/register` 请求）；`/stream` 滚动行出现 `上一组`/`下一组`（左箭头按上游 `visible` 守卫只在可回滚时挂载）、首页轮播仍是 `上一个推荐`/`下一个推荐`、搜索面板 `清空` 与 `关闭搜索` 两个 label 各就各位。
- `nice -n 15 npx tsc --noEmit` → 0 错；`npx eslint` 改动文件无新增问题（既有基线 28 条 `react-hooks/set-state-in-effect`、330+ 条 `@typescript-eslint/no-explicit-any`，本轮未触碰，其中 `StreamSearch.tsx:168` 那条 error 属基线）。

来自 `routes/user/security`（`security-CR0V9N5l.js`）：**已 0 缺口**。2026-09-15 用 `/tmp/copy-coverage.mjs` 实测上游该 chunk 共 226 条中文文案，本项目 `app/ components/ lib/ locales/` 覆盖 226/226（扫描 365 个源文件）。此前的「缺约 38 条」口径基于 213 条的旧快照，且把 Passkey 与恢复删除记为未实现，均已过期：`components/user-center/upstream/Passkeys.tsx`（含「恢复删除并退出」「Passkey 已移除，所有会话已撤销，请重新登录」）与 `app/api/user/passkeys/*` 已上线，登录页也不再有「尚未连接到后端」的占位提示。

来自 `routes/users-B2kpAR28.js`（**上游后台**的用户管理页，不是用户安全页）：**已关闭，不再是缺口**（2026-09-17 复核）。旧记录说该 chunk 共 90 条中文文案、本项目覆盖 42 条、**仍缺 48 条**，集中在后台「紧急操作」面板；这一口径基于早期上游快照，现已过期，三方面证据：

- **上游该 chunk 已不存在**：`routes/users-B2kpAR28.js` 现在返回 404（本地留档 `/tmp/up-users/users-B2kpAR28.js` 只有 153 字节，内容是 nginx 404 页，不是 JS）。
- **上游公开站已无任何 admin 路由**：当前 manifest（`/tmp/up-now/manifest-ce51c823.js`）只有 35 条路由，命名空间仅 `routes/pub`、`routes/user`、`routes/stream`、`routes/speed`、`routes/unsubscribe`、`routes/not-found`；访问 `/admin` 只返回同一个 SPA 外壳；上游 root chunk（`/tmp/up-root.js`，13579 字节）里 `admin` 出现 0 次。上游后台要么迁到别处要么下线，公开侧已不可考，无法再作逐字比对基线。
- **旧记录的 48 条其实已在本项目源码里**：把当年列出的 48 条逐条在 `app/ components/ lib/ locales/ scripts/` 全量检索（精确匹配 + 空白填充串 trim 兜底），**缺 0 条**。落点包括 `lib/admin-security.ts`、`app/api/admin/users/[id]/security/actions/route.ts`、`app/api/admin/security-events/route.ts`、`components/admin/UserDrawer.tsx`（编辑信息 / 余额 / 安全 / 删除 四个页签）等；`SecurityEvent` 表与 `recordSecurityEvent()` 的 `actorKind:'admin'` 入口、`GET /api/admin/security-events?userId=` 也都已接通——当年记的「后台侧还没有入口」同样过期。

唯一一条真缺的文案本轮已对齐：`app/admin/users/page.tsx` 的 `fetchUsers` catch 兜底从 `获取用户列表失败` 改为上游口径的 **`加载失败，请刷新重试`**（服务端返回的 `err.response?.data?.error`，如 403 消息，仍然优先；代码注释写明出处）。验证：`nice -n 15 npx tsc --noEmit` 0 错；临时脚本（`/tmp/users-load-error-check.mjs`，未落库）**6/6 全绿**——正常加载无错误横幅 → 用 `route.abort` 中断请求后错误横幅与 toast 均显示新文案 → 点「重新加载」恢复正常、表格 10 行。后台抽屉回归 `nice -n 15 node scripts/admin-user-drawer-check.mjs` **117/117**（四个页签、紧急操作每次只执行一项、会话撤销而 Platform API Key 保留、级联删除、审计行保留、未登录 403）。

历史出处保留说明：本节文案清单来自 2026-09 早期的上游快照口径，仅作变更记录，**不代表当前仍有缺口**。上游后台若日后重新可访问，应重新抓 chunk 再逐字比对，而不是沿用这份清单。

原 48 条按面板归类（供追溯，均已实现）：

- **敏感操作必填原因 + 安全事件审计**：`操作原因`、`操作原因（可选）`、`必填，将写入安全事件`、`请填写操作原因`、`说明为什么需要管理员介入`、`安全操作失败，请重试`、`安全操作失败`、`每次只执行一项紧急操作，并撤销该用户全部网页和媒体客户端会话；Platform API Key 保持有效。`、`紧急操作`。
- **后台代客移除 Passkey / TOTP**：`没有可移除的 Passkey`、`请选择要移除的 Passkey`、`选择 Passkey`、`移除 TOTP`（`重置密码`、`新密码`、`移除 Passkey` 属同面板其余部分）。
- **后台改联系方式**：`修改邮箱`、`清除邮箱`、`修改 Telegram`、`解除 Telegram`、`新 Telegram ID`、`请输入有效的 Telegram ID`、`用户信息已更新`、`编辑信息`、`更新失败，请重试`。
- **后台余额调整**：`调整金额`、`例如: 10 或 -5`、`正数增加，负数扣除`、`调整后：$ `、`请输入有效金额`、`确认调整`、`余额已调整`、`调整失败，请重试`、`调整失败`；`重置密码` 分支的新密码校验提示 `8–64 字节`。
- **角色与删除守卫**：`管理员角色`、`超级管理员`、`媒体管理员`、`授予媒体管理员权限`、`删除用户将永久移除其账户、订阅及所有相关数据。`、`输入用户名确认`、`删除失败，请重试`。
- **列表与杂项态**：`管理后台所有用户账户`、`刷新用户列表`、`加载中…`、`执行中…`、`提交中…`、`加载失败，请刷新重试`（本轮对齐）、`用户 ID 已复制`、`查看兑换码`、`查看兑换记录`。

已补齐（不再是缺口）：

- **Telegram 恢复渠道绑定/解绑**：与邮箱并列的第二个恢复渠道。**两侧形态不同，均按上游对齐**：绑定是上游 `et` 的**单屏弹窗**（`components/user-center/upstream/TelegramBind.tsx` + `useStandaloneProof`，无步骤条、无 `flow_id`），当前密码（或 Passkey 断言）与邮箱验证码在同一屏内收集，一次 POST 到 `bind-link`；解绑是上游 `at` 的**三步向导**（确认身份 → 恢复验证 → 完成操作），复用 `SecurityFlow`。绑定侧 `POST /api/user/telegram/bind-link` 服务端重校验两段证明后签发一次性深链（`https://t.me/<bot>?start=bind<token>`，库内只存 SHA-256 摘要，`TelegramBindToken` 表随迁移 `20260915030000_add_telegram_bind_token` 建立，TTL 10 分钟）；公开的 `POST /api/telegram/webhook` 用 `x-telegram-bot-api-secret-token` 做 timing-safe 校验并始终回 200，兑换后写入 `telegramId`，卡片在关闭弹窗时经 `closeTelegramDialog → loadUser` 重新拉取（上游也没有「刷新状态」按钮）。解绑侧 `POST /api/user/telegram/unbind` 要求 flow 到 `action` 步，且被解绑渠道不能为自己的移除作证（`flowChannelsFor` 只给邮箱）。未绑邮箱的账号点「添加」直接进入阻塞态提示 `请先绑定邮箱，再添加 Telegram。`，不发流程请求；该弹窗与上游一致 `dismissible={false}`，Esc 与遮罩都不关闭，只能点 X。覆盖用例见 `scripts/telegram-e2e.mjs`（79 项，接口层）与 `scripts/telegram-ui-check.mjs`（99 项，浏览器层，含单屏弹窗的本地拦截计数、错密码不烧验证码、明暗主题对比度与 390/834/1440 视口）。
- **活跃会话与平台 API Key 管理**：`components/user-center/upstream/ActiveSessions.tsx` 复刻上游安全页第三张卡，列出账号全部在线凭证（`platform`/`stream`/`platform_api_key`），支持类型分段筛选、锁定/解锁（锁定行不被新登录淘汰）、重命名、撤销；撤销当前会话即跳登录页。API Key 走 `SecurityFlow` 三步向导（确认身份 → 邮箱恢复验证 → 完成操作），`POST /api/user/api-keys` 只在 flow 到达 `action` 步时放行，返回一次性明文 `sy_*`，库内只存 SHA-256 摘要，固定一年到期，具备平台接口权限（`getSessionOrApiKey` 支持原值/`Bearer`/`x-api-key` 三种鉴权）。覆盖用例见 `scripts/sessions-apikey-e2e.mjs`（90 项，接口层）与 `scripts/sessions-ui-check.mjs`（99 项，浏览器层）。
- **TOTP 动态验证码**：`lib/totp.ts` 签发密钥、`/api/user/totp/{initiate,verify,unbind}` 支持启用/登录门禁/解绑，解绑走 `SecurityFlow` 多步向导（`POST /api/user/security/flows`），完成后按秒级水位线撤销会话并重签当前令牌。找回页两种子模式（`current` 仅移除、`reset` 重设并移除）均已接通 `POST /api/auth/totp-recovery`。覆盖用例见 `scripts/security-flow-e2e.mjs`（97 项）。

以上覆盖率均由 `/tmp/chunk-coverage.mjs <上游 chunk 路径>` 现场实测（扫描 `app/ components/ lib/ locales/` 下的 `.ts/.tsx/.js/.jsx/.json`，命中方式是对每条上游中文串做子串匹配），不是估算。口径说明：① 上游快照目录不统一——安全页取自 `/tmp/up-assets-1789422361/`（2026-09-15），后台与播放器/测速取自 `/tmp/up-assets-1789071375/`（2026-09-12），重测时若快照过期需先重新拉取；② 「缺失」计数包含少量非 UI 串（如 `[libmediaEngine]`/`[player]` 开头的控制台日志、以及 ` · 实时 `、` 头,` 这类模板碎片），做播放器/测速页时按用户可见文案排优先级即可。

来自 `routes/stream/play`（2026-09-16 上游已重新部署，当前 chunk `play-C-uuvTQC.js`，旧快照 `play-E3mCub2w.js` 已 404；2026-09-16 复测 `scripts/copy-coverage.mjs /tmp/up-now/play-C-uuvTQC.js`：**183/183 全部覆盖，缺口 0**）：播放器内核文案已整页落地。此前记录的「覆盖 31 条 / 缺 152 条」基于未接线前的旧状态，已过期。

本轮补齐的部分（均可在源码里定位）：

- **`components/media-service/player-codec.ts`（新建）**：把上游故意留在语言表之外的标签表照抄过来——`CODEC_LABELS`（上游 `$o`，`EAC3(杜比数字+)`、`AC3(杜比数字)`、`DTS-HD 无损`、`TrueHD` 等，上游无论 UI 语言为何都打这张中文表，我们也一致）、`CODEC_IDS`（上游 `Ke`，libmedia 的数字编码 id）、`PIPELINE_LABELS`（`mse(原生 video,HDR 直通)` / `wasm(软解,canvas/SDR 输出)` / `webcodecs(硬解,canvas/SDR 输出)` 等）、`SUBTITLE_RENDERER_LABELS`（`dom` / `dom(libass 加载中)` / `dom(libass 起不来)` / `libass`）、`hdrTagFromTransfer`（上游 `Bo`：16→`HDR10(PQ)`、18→`HLG`）、`UNPLAYABLE_DV_PROFILES`（上游 `Ua` 的杜比视界 Profile 5/7 直接拒播）、`externalSubtitleCodec`，以及上游 `ir` 的轨道行 `trackLine()`（`视频 H.264 · 1280×720 · 2 声道 · 48.0kHz · zh`，不可解码轨道追加 ` · 无法解码`，零值字段按上游真值判断丢弃）。
- **统计面板（上游 `Vo`）接线**：`PlayerMediaInfo` 新增 `streams`（上游同名的轨道数组：`kind` / `index` / `selected` / `codecName` / `width` / `height` / `language` / `supported`），解封装段标题改为上游口径 `正在播放 视频#0 + 音频#1`（此前误用编码标签拼），轨道行由 `trackLine()` 生成；解码段的「音频」行同样走 `ir`；有 `supported === false` 轨道时显示 `部分轨道的编码网页端无法解码,已从菜单隐藏`（上游 `L.some(i=>i.supported===!1)`）。
- **不支持卡片（上游 `Xo`）**：标题按上游优先级取——`AUDIO_CODEC_UNSUPPORTED:` 前缀 → `网页播放器无法解码此音轨`，`BITMAP_SUBTITLE_UNSUPPORTED` → `网页播放器不支持此字幕`，`CORS_BLOCKED` → `源站未允许跨域访问`，其余 → `网页播放器无法播放此源`。正文按上游的碎片式渲染（内联 `<code className="text-brand-light">`、硬换行 `<br/>`、文档链接），去前缀后的裸引擎消息只进 `技术细节` details，`reason` 不存在时该 details 不渲染。文档链接上游硬编码自家 docs 域名，我们改读站点配置 `site_docs_url`（回退 `site_help_url` → `/docs`），经 `PlayerSource.docsHref` 穿透。
- **诊断面板 SDR 回落建议**：上游 `advice: I ? `原因:${I}。` : "这是网页端这条路径的边界,不是片源的问题。"`——`pipelineReason` 为空串时回落到 `sdrFallbackBoundary`，不再输出空的 `原因:。`。
- **五语言文案**：`player-copy.ts` 的 zh / en / ko / ja / zh-TW 全部补齐上述新键（`diag.undecodableSuffix`、`diag.routeNative`、`diag.dvUnplayableReason`、`diag.dvContainerBlocked`、`diag.sdrFallbackBoundary`、`errors.corsBodyPrefix/corsHead/corsBodyMid/corsBodyTail`、`errors.audioUnsupportedTitle`、`errors.audioOnlyPrefix/Mid/NoDecoder/See/End`、`errors.docsHref`），旧的整串 `corsBody` 与函数键 `audioOnlyCodec()` 已删除。

**合理不适用清单**（文案已按上游收编进 `player-codec.ts`，但运行时不会出现，因为我们走浏览器原生 `<video>` 通道而非上游的 WASM/WebCodecs 解码农场）：`wasm(软解,canvas/SDR 输出)` 与 `webcodecs(硬解,canvas/SDR 输出)` 两条链路、`dom(libass 加载中)` / `dom(libass 起不来)` / `libass` 三种字幕渲染态、`硬解失败,切换软解` toast、音频解码开销百分比、多线程开关（`crossOriginIsolated` 之外的 WASM 线程池）。诊断面板对这条通道只报能真实拿到的数字，拿不到的（带宽、抖动、关键帧间隔）显示 `—` 而不是编造。

验证：`nice -n 15 node scripts/play-ui-check.mjs` **111/111 全绿**（其中 6 项是本轮新增的解封装段断言：`正在播放 视频#0 + 音频#1` 标题口径、明细展开后 `视频 H.264 · 1280×720` / `音频 AAC` / `字幕 webvtt · zh` 三种 `ir` 轨道行、`▶ #0` 选中态前缀）（含双稳态胶囊两半 56px、悬停展开 >140px、分隔线 1px→0px、指针聚光层、触屏锁定/解锁、390/834/1440 三档无横向溢出、无套餐门禁），`npx tsc --noEmit` 0 错，`ONLY="^/stream/play$" scripts/theme-sweep.mjs` 4/4。

补充修复（2026-09-22）：首页“继续观看 / 下一集”数据映射不再把简体 `'下一集'` 存进 `NextUpEntry`，徽标只在渲染时读取当前语言的 `library.rowNextEpisode`；字幕菜单的提前 / 延后 / 默认字号三条 `title` 全部走 `player-copy.ts`。专项 `nice -n 15 node scripts/media-i18n-focused-check.mjs` 使用单个 headless Chromium 验证 **25/25**：五语首页徽标、五语三条字幕提示、延迟 `+100 / 0 / −100 ms` 与 Escape 关闭。`scripts/play-ui-check.mjs` 同步修正续播行的异步等待和当前演示码率 `0.8 Mbps` 夹具；负延迟断言接受产品使用的 U+2212 负号。

来自 `routes/speed`（2026-09-16 上游已重新部署，当前 chunk `speed-BPp3LUkf.js`，旧快照 `speed-Df0g-vNj.js` 已 404；2026-09-16 复测 `scripts/copy-coverage.mjs /tmp/up-now/speed-BPp3LUkf.js`：**59/59 全部覆盖**）：测速页已整页复刻为 `components/media-service/SpeedTestPage.tsx`，含代理规则输出（`代理规则（Surge / Clash.Meta）`、点击显示并复制）、地区/运营商识别、32/64/100M 档位、CDP 限速可复现的完整测速会话与落库计费、中途取消按已传字节计费、无套餐红条与 403 文案。浏览器自动化 `scripts/speed-ui-check.mjs` 73/73 全绿；主题对比度 `ONLY='^/speed$' scripts/theme-sweep.mjs` 11/11 通过（规则文本的磨砂遮罩为上游同款有意设计，sweep 已按「磨砂遮罩内文本不计对比度」豁免）。

## 找回密码页 `/forgot-password`（已对齐上游）

上游 chunk：`forgot-password-CUEHXGcU.js`（8514 字节）。本项目对应 `app/pub/forgot-password/ForgotPasswordPanel.tsx` + `app/pub/form-copy.ts` 的 `forgot` 文案块。

方式选择（`passwordMethodTitle` 忘记密码 / `totpMethodTitle` 动态验证码丢失）、邮箱验证码流程、`challenge_id` 式两步提交、确认新密码字段均已实现。原先记录的 5 项差距现已逐条闭合：

1. **密码约束**：`lib/password-policy.ts` 与页面内 `passwordBytes()` 都按 UTF-8 **字节**计，范围 8-64；占位符 `8 至 64 字节`，超限回退 `密码格式不正确`。转发到上游成员接口的密码仍单独走 8-32 字符（`validateUpstreamMemberPassword`），两套口径不混用。
2. **TOTP 移除**：`current` 子模式（输入当前密码，按钮 `移除丢失的动态验证码`）与 `reset` 子模式（按钮 `重设密码并移除动态验证码`）都接通 `POST /api/auth/totp-recovery`，成功提示 `动态验证码已移除` / `密码已重设，动态验证码已移除`；后端 `lib/totp-account.ts` 的 `recoverTotp` 会撤销此前签发的全部会话。
3. **校验/提示文案**：`两次输入的密码不一致`、`密码格式不正确`、`验证码必须为 6 位字母或数字`、`请输入当前密码`、`网络错误，请稍后重试`、`发送邮箱验证码并继续` / `正在发送...` / `确认恢复账户` / `正在恢复...` 全部落在 `app/pub/form-copy.ts` 的 `forgot` 块，并有繁中/英/韩/日四语映射。
4. **不泄露账号是否存在**：页面标题 `恢复账户`、副标题 `使用用户名和已绑定邮箱恢复密码，或解除丢失的唯一动态验证码。`（`components/PublicAccountShell.tsx`）；发送成功提示 `如果账号信息匹配，验证码将发送到绑定邮箱`，失败 `无法开始账户恢复`。后端 `RecoveryChallenge.userId` 在无匹配账号时保持 null，但响应形态一致。
5. **字段级错误**：手写校验（未引入 zod），但错误对象按字段渲染为 `public-account-field-error text-xs text-destructive`，位置与上游一致，并带 `aria-describedby` 关联。

验证入口：`scripts/security-flow-e2e.mjs`（97 项，含 TOTP 启用/登录门禁/解绑重签、5 次错误码锁定、跨账号 flow 隔离）与 `scripts/verify.mjs`（120 项写保护回归）。

## 求片模块三个路由（已实现）

上游这三个路由都是薄封装，真实逻辑在共享 chunk 中（参考 `/tmp/upchunks/restriction-pretty.js`、`media-request-detail-BY1MheNF.js`、`detail-pretty.js`）。现已全部落地：

- `user/help/media-requests/title-blocks` → `<MediaRequestRestrictionPage kind="title" />`（`components/user-center/upstream/MediaRequestRestrictions.tsx`）
- `user/help/media-requests/user-restrictions` → `<MediaRequestRestrictionPage kind="user" />`（同一组件）
- `user/help/media-requests/topics/:topicID` → `<MediaRequestDetail topicID adminRole onBack />`（`MediaRequestTopicDetail.tsx`），返回地址取 `location.state.from`，否则回退 `/user/help/media-requests/plaza`；无 `topicID` 时渲染占位组件，订阅状态 pending 时渲染 loading

**关键：限制管理是管理员功能**。虽然路由挂在用户中心的 `help/media-requests` 下，但组件内含 `无权查看限制管理` 文案，且读取 `admin_role`。已做服务端角色校验（非管理员请求 API 返回 403，前端亦渲染门禁文案），不能只靠前端隐藏。

管理员入口：议题详情页的 `议题管理` 菜单 → `限制求片`；请求项菜单（`更多请求操作`）→ `限制用户`。

### 限制管理页（`media-request-restriction-page`，10982 字节）

两种 `kind`，共用同一组件：

- `title` 求片限制：说明文案 `管理暂不接受求片的影片，可按 TMDB ID 精确查询。`，查询字段为 `tmdb_id`
- `user` 用户限制：说明文案 `管理暂时不能提交请求的用户，可按用户名查询。`，查询字段为 `user_name`

字段与状态：`限制原因`、`限制天数`、`天数`、`永久限制`、`不设置到期时间`、`已过期`。

操作与反馈：`查询`、`清除搜索`、`保存修改`、`修改限制` / `修改求片限制` / `修改用户限制`、`删除限制`、`确认删除`、`删除这条求片限制？` / `删除这条用户限制？`、`取消`、`求片限制已更新` / `用户限制已更新`、`求片限制已删除` / `用户限制已删除`、`保存失败`、`删除失败`、`加载失败，请稍后重试`、`没有找到限制记录`。

媒体类型枚举：`电影`、`剧集`。分页组件用 `UpPagination`。请求参数名确认为 `page`、`tmdb_id`、`user_name`。

后端路由（均为 `{ok,data}` / `{ok:false,msg}` 契约；`/list` 路由为 POST-only，管理端路由对非管理员返回 403）：

- 求片限制：`POST /api/admin/media-requests/title-blocks/list` 查询；`PUT /api/admin/media-requests/title-blocks` 新增或修改（upsert，新建与编辑共用）；`DELETE` 同路径删除
- 用户限制：`POST /api/admin/media-requests/user-restrictions/list` 查询；`PUT|DELETE /api/admin/media-requests/user-restrictions/:userID` 修改或删除
- 议题详情：`GET /api/media-requests/topics/:topicID`（需登录）
- 议题管理：`POST /api/admin/media-requests/items/:id/status` 状态流转；`DELETE /api/admin/media-requests/items/:id` 删请求项；`DELETE /api/admin/media-requests/topics/:id` 删整个议题

两处编辑弹窗都套用上游的 `className="gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-md"`，`UpDialogShell` 与 `UpSheet` 的 `AnimatePresence` 子节点均带显式 key（避免 React 重复 key 警告）。

浏览器自动化验证：`/tmp/mr-restrict.mjs`（两页明暗主题 + 非管理员门禁）与 `/tmp/mr-restrict-crud.mjs`（18 项断言：新建、行内徽章 `限时`→`永久`、`tmdb_id` URL 查询、空态、清除搜索、编辑、删除，以及用户限制的模糊用户名搜索/编辑/删除）均全绿。

### 媒体议题详情页（`media-request-detail`，28563 字节）

议题（topic）聚合多个请求项（request item），带状态流转与处理回复：

- 状态：`处理中`、`已完成`、`已拒绝`、`已下载，等待入库`、`已入库，可在库内搜索观看`、`字幕已添加，等待入库扫描`、`已更新到最新一集`、`入库后保留当前状态`
- 操作：`处理请求`、`处理这条请求`、`处理回复`、`回复方式`、`删除请求项`、`删除这条请求项？`、`删除议题`、`删除整个媒体议题？`、`媒体议题已删除`、`保存限制`
- 说明文案：`写给用户看的处理说明。输入 / 可用键盘挑选下方的常用回复。`、`可补充版本、字幕等偏好`、`字幕、音轨、画面或播放存在问题`、`到期后用户可以重新提交该影片的求片。`、`不会设置到期时间。`、`媒体库中还没有这部作品`
- 键盘交互：`↑↓ 选择 · 回车填入 · Esc 退出`、`回车填入`、`填写天数`、`· 当前`、`· 目标状态`
- 跳转：`/stream/movies/${library_media_id}`、`/stream/tv/${library_media_id}`

### 数据模型（已建模）

`prisma/schema.prisma` 已按上游语义建模，不再借用扁平 `Ticket`：

- `MediaRequestTopic`：议题，`@@unique([mediaType, tmdbId])`，含 `libraryMediaId` 以便直达播放页
- `MediaRequestItem`：单条请求项，`requestType` 为 `missing|refresh|feedback`，`status` 为 `pending|processing|succeeded|rejected`（注意是 `succeeded` 而非 `completed`），`autoComplete` 控制入库后是否自动关闭
- `MediaRequestHandlingRecord`：处理回复时间线
- `MediaRequestRestriction`：限制记录，`kind` 为 `title|user`，`expiresAt` 为空表示永久限制

## 套餐切换（后端已实现）

上游订阅页（`subscription-plans`，44KB chunk）包含完整的套餐生命周期：全新订阅、续费、以及**带按比例抵扣的套餐切换**。相关文案：`切换类型`、`升级套餐`、`降级套餐`、`同级切换`、`新套餐金额`、`旧套餐已抵扣`、`本次需支付`、`退款至余额`、`确认切换（将退款）`、`操作类型`、`购买后结余`、`续费后结余`、`预览结算`。

原先 `POST /api/shop/purchase` 虽然能识别 `isChange`，但**换套餐时照收全款、不退未使用部分**，会多收费。现已新增 `POST /api/shop/switch` 实现上游语义，沿用 `recharge` 的 preview/commit 约定：

- 请求：`{ planId, commit?: boolean }`；`commit` 省略或为 false 时只返回试算，不写库。
- 抵扣：`credit = round2(currentPlan.price × min(1, daysLeft / currentPlan.duration))`，上限为原价，避免切换反而套现。
- 应付：`due = max(0, round2(targetPlan.price) − credit)`；差额为负时 `refund_to_balance = −netDue` 退回余额（降级场景）。
- 到期：切换后 `expireDate = now + targetPlan.duration`，即按新套餐重新计期。
- 流量：是否清零取决于既有系统设置 `event_change_subscription === 'reset_traffic'`（后台可配）。
- 订单：事务内写 `Order{ type:'plan_switch', status:'success', amount: due }`，`details` 含 `action:'switch'`、`switchType`、双方套餐、`daysLeft`、`credit`、`due`、`refundToBalance`、切换前后余额。
- 守卫：无生效订阅 → 400「当前没有生效中的订阅，请直接购买套餐」；目标套餐与当前相同 → 400「已经在使用该套餐，请选择续费」；余额不足 → 400「余额不足，请先充值后再切换」（且不写库）；套餐不存在/下架 → 404；未登录 → 401；`planId` 非正整数 → 400。

响应 `data` 字段（供前端直接渲染结算面板）：`switch_type`、`from_plan{id,name,price,days_left}`、`to_plan{id,name,price,duration,traffic}`、`new_plan_amount`、`credit`、`due`、`refund_to_balance`、`balance_before`、`balance_after`、`expire_after`。

已用 26 条断言验证（升级试算与落库、降级退款、以及全部 6 条守卫），测试用户与订单均已清理。

上游该页的其余部分现已全部实现：优惠码（`优惠码已应用`、`输入优惠码`、`应用`，见 `PlanCard.tsx` 与后台优惠码模块）、法币支付（`微信 / 支付宝`、易支付）与数字货币支付（见下一节）、10 分钟付款倒计时（`请在 10 分钟之内完成付款`、`请在倒计时结束前付款`）、充值弹窗（`充值金额 (USD)`、`其他金额`、`单笔充值金额不能超过 $`、`充值前请确认金额，充值后不支持退款`、`请先绑定邮箱后再充值`）、以及团体方案引导（`需要更多流量或子账户？` → `/user/team`）与 premium 套餐卡警示（`福建和江苏,部分地市可能无法访问，谨慎购买`）。上游支付端点为 `POST /api/v1/pay/info`、`/api/v1/pay/epay`、`/api/v1/pay/crypto`，本项目对应 `GET /api/shop/pay-info`、`POST /api/recharge`、`POST /api/shop/crypto`。

## 充值弹窗与数字货币通道（已实现，自研后端）

上游 chunk：`subscription-plans-D6J5-0Py.js`（`or()` 充值弹窗）。复刻在 `components/user-center/subscription/RechargeDialog.tsx`，二维码底板抽成共用组件 `components/user-center/upstream/UpQrPlate.tsx`。

**金额与通道（第 1 步）**：预设 `$10 / $30 / $50 / $70` 网格 + `其他金额` 自定义输入；两张通道卡 `法币支付`（`微信 / 支付宝`）与 `数字货币`（`USDT / USDC`）。`pay-info` 返回后自动播种第一条通道与第一个代币（与上游一致）。`$70` 上限**只限 epay**（`EPAY_MAX_USD`），数字货币走 1–100000。确认按钮在 `canSubmit` 时右侧追加金额徽标（epay `¥xx.xx` / crypto `$xx.xx`），并各自显示提示行（epay `包含 x% 手续费 · 实时汇率 y`、crypto `请注意在后续步骤中支付对应的矿工费用`）。某通道未配置时卡片仍可点，面板内显示 `暂未开通数字货币通道，请使用法币支付`。

**数字货币第 2 步**（`CryptoStep`，emerald 主题）：`{amount} {token}` mono 标题 → `{chain} Network` 胶囊（capitalize）→ `UpQrPlate`（220px、SVG、`margin:4`、rounded 点 / extra-rounded 角 / dot 角点、`#059669`）+ 悬停滑出幕布 `请在 10 分钟内` / `扫描充值` → `充值地址` 行（`已复制到剪贴板` ↔ `点击区域可快速复制`）→ 整块可点复制 + toast `充值地址已复制` / `复制失败，请手动选择复制`（2 秒复位）→ `请在倒计时结束前付款` 红色 pulse 倒计时 → `我已支付，返回`。

**倒计时是纯客户端的**：上游不下发 `expiresAt`，前端自己取 `Date.now() + 600_000`（`CRYPTO_WINDOW_MS`），每秒 tick、到 0 停。初值必须从 deadline 播种（`useState(() => max(0, expiresAt - now))`），否则首帧渲染 `00:00`。关窗 300ms 后重置 step/result，重开从第 1 步开始。epay 第 2 步（`EpayStep`）同样改用 `UpQrPlate`（`#ea580c`），并保留上游的 `请在 10 分钟之内完成付款` 静态胶囊与 `前往支付` 外链。

### 我们和上游的差别（重要）

上游把数字货币交给托管网关，网关自己检测到账；**我们没有网关**，所以：收款地址由运营在后台「充值页面配置」里填，`POST /api/shop/crypto` 只是把它连同订单一起吐给前端，订单停在 `pending`，由管理员在「订单管理」点 **确认到账** 走既有 `settleOrder` 结算。资金流完全在我们自己手里，也不依赖上游留存客户数据。

**不加手续费**：用户按 `amount` 美元等值的代币转账，矿工费由用户自付（即弹窗那句提示），入账金额等于本金 `details.baseAmount`。

### 配置存放

`SystemSetting` 键 `recharge_crypto_chains`，`isPublic: false`，JSON 形如 `[{ chain, tokens: [{ token, address }] }]`。读写都经 `lib/payment/crypto.ts` 归一：`parseCryptoChains`（宽容解析：坏 JSON 只丢条目不抛错，token 去空转大写、无地址的 token 与空链整条丢弃、最多 16 链 × 32 代币）、`toPayInfoChains`（剥掉地址转成上游形状）、`findWalletAddress`、`serializeCryptoChains`（写库前归一，保证前端永远看不到没有可用地址的链）。

后台编辑区在 `/admin/payments` → `页面设置` 弹窗（`数字货币收款配置`，可增删主链与代币）。「加密货币支付」开关仍写 `payment_types_config.enableCrypto`。

### 接口契约

- `GET /api/shop/pay-info`（需登录）→ `{ ok, data: { usd2cny, fee_rate, epay: [{ pay_types }], chains: [{ chain, supported_tokens }] } }`。`enableRmb` 关 → `epay: []`；`enableCrypto` 关 → `chains: []`。**任何情况下都不返回收款地址**（`toPayInfoChains` 剥掉）。`fee_rate` 是比率（0.03 = 3%），本地列存百分比故除以 100。
- `POST /api/shop/crypto`（需登录）体 `{ chain, token, amount }`（USD）→ `{ ok, data: { amount, token, chain, wallet_address }, order_id }`。
- 守卫：未登录 401 `Unauthorized`；坏 JSON 400 `请求体格式错误`；缺链/币 400 `请选择主链和代币`；金额非有限数或越界 400 `单笔充值金额不能低于 $1`；通道关闭 400 `数字货币通道暂未开通`；链币组合不在配置内 400 `所选主链或代币暂不支持`；异常 500 `发起支付失败，请重试`。
- 订单落库：`Order{ type:'recharge', status:'pending', amount: usd }`，`details` = `{ gateway:'crypto', chain, token, wallet_address, baseAmount: usd, currency:'USD', amountCny: 0 }`。
- `GET /api/admin/config/recharge` 现在**必须** admin 校验（响应含收款地址，普通用户 403）；`POST` 经 `serializeCryptoChains` 归一后 upsert 四个键。
- `PUT /api/admin/orders/:id` 的确认到账提示按订单 `details.currency` 选 `$`/`¥`（`creditSymbol()`），旧 CNY 行不受影响。

**验证**：`scripts/crypto-recharge-e2e.mjs` 56/56 全绿（单 headless 会话，自建自删 `zz-crypto-ui` 用户、订单与设置行）。覆盖：未配置时 `chains` 为空且弹窗给出说明文案、普通用户读配置 403、后台保存/读回并保留地址、`pay-info` 广播链与代币但不泄露地址、链/币默认选中、美元徽标与矿工费提示、第 2 步金额+代币/`TRC20 Network`/二维码/地址/倒计时/返回按钮、点击复制反馈、订单落库与详情字段、金额等于本金（不加手续费）、后台确认到账并写支付日志、重复确认 409 且不二次入账、四类非法下单被拒且不留 pending、未登录 401、后台弹窗配置区回显、开关关闭后不广播链且下单被拒、重开后恢复、浅色模式下地址仍可读、无控制台错误与意外 5xx。

脚本三处踩坑记录（别再踩）：① 弹窗一律选 `[data-slot="dialog-content"]`，`[role="dialog"]` 会命中页面上的偏好设置浮层；② 等第 2 步不能用 `svg`（第 1 步的 lucide 图标已是 `svg`，会秒命中），要等文案 `请在倒计时结束前付款` + `[role="img"][aria-label="支付二维码"] svg`；③ 断言代币 pill 要用 `/^USDT$/` 精确匹配，裸 `USDT` 会命中 `数字货币 USDT / USDC` 卡片；④ Tailwind v4 把主题色解析成 `oklch()` 而非 `rgb()`，可读性断言要两种格式都认。

## 后台优惠码模块 `/admin/coupons`（已实现）

上游 chunk：`finance-coupons-pretty.js`（1335 行，`se()` 套餐范围选择器 / `Pe()` 状态徽章 / `Te()` 创建 / `Oe()` 编辑 / `Fe()` 删除 / `yr()` 列表页）与 `coupon-usages-pretty.js`（521 行，记录页 + `O()` 复制菜单）。两个 tab：优惠码、优惠码记录。

**优惠码 tab（7 列，顺序固定）**：优惠码 / 折扣 (%) / 已用 / 总量 / 剩余 / 可用套餐 / 状态 / 操作。上游**没有创建时间列**，行内折扣显示为 `25.5%`（不带负号，`r.discount_percent + "%"`）；`已用 / 总量` 是两个 span 加 `mx-1` 分隔，所以 textContent 里没有空格（`0/60`）。剩余为 0 时红色、否则绿色。可用套餐为空数组显示「全部套餐」，否则显示「N 个套餐」并用 `title` 承载套餐名列表（顿号分隔）。状态徽章为 outline + 图标（`circle-check` / `circle-x`）+ 启用/禁用。

**筛选栏（顺序固定）**：字段选择器 popover（上游 `I = [{ label: "优惠码", value: "code" }]`，只有一项）→ 搜索框（`placeholder` = `搜索 ${字段 label}…`，`onChange` 即筛，不是回车/失焦）→ 「启用状态」popover（全部 / 启用 / 禁用；选中后按钮文案变成 `启用状态: 启用`，冒号前无空格，且按钮变主色）→ 有筛选时才出现「清空」（`X` 图标）。

**优惠码记录 tab（7 列）**：用户 / 优惠码 / 原价 / 折扣 / 实付 / 关联套餐 / 流水 / 操作。上游**没有使用时间列**。折扣列是两行：`-{percent}%` 与 `-${amount}`（这里才带负号）；实付为绿色 `$X.XX`；原价为 `$X.XX`；关联套餐 / 流水 各自 `套餐: {plan_id}` / `流水: {fund_transaction_id}`，两者皆空显示「—」。用户列为头像首字母方块 + 用户名（上游可点跳转用户页），用户为空显示「—」。优惠码列右侧复制按钮默认 `opacity-0`，`group-hover` 才显示。

**记录筛选**：字段 popover 四项（优惠码 ID / 用户 ID / 套餐 ID / 流水 ID，默认 `coupon_id`），一次只筛一个字段，请求参数即字段名；搜索框同样实时筛选；`placeholder` 跟随字段。行操作菜单为「复制记录 ID / 复制优惠码 / 复制优惠码 ID」，有 `fund_transaction_id` 时追加「复制流水 ID」，复制后 toast `${label}已复制`。

**创建弹窗**：优惠码（自动转大写）、折扣（`step 0.01`，提示 `例如填写 25.5 代表打 74.5 折。`）、发行数量（1–50000，`O = 5e4`）、启用状态开关（副文案 `禁用后优惠码不可被使用`）、可用套餐范围（`全部套餐 / 指定套餐` 分段 + 套餐复选框网格；全部套餐时提示 `适用于当前及未来新增的全部个人、家庭套餐。`）。上游只把 `is_active && (personal | family)` 的套餐列为可选范围。校验文案：`请填写优惠码` / `折扣比例须在 0–100 之间` / `发行数量须在 1–50,000 之间` / `请至少选择一个可用套餐`。

**编辑弹窗**：回显优惠码、`{percent}% off`、`已使用 / 剩余`（`{used} / {remaining}`）；可改发行总数（下限为已使用次数）、启用状态、套餐范围。

**删除弹窗**：标题下方红色警示块 `此操作不可撤销` + `删除后该优惠码将无法再被使用，且无法恢复。`；回显优惠码、`{percent}% off`、`已使用次数`。

**小数折扣（重要）**：`discountPercent` 必须是 `Float`，上游支持 `step 0.01`。曾用 `Int` 导致 25.5 被静默截断为 25，已由迁移 `20260914170000_coupon_decimal_discount` 把 `Coupon` 与 `CouponUsage` 两表的该列改为 `REAL`（SQLite 无 `ALTER COLUMN`，按 Prisma 标准 rebuild 模式重建表并复原索引与外键）。实付计算为 `amount * (1 - percent / 100)`。

**分页**：默认 `page_size = 15`（上游 `useState(15)`），排序 `sort_by: "id"`、`sort_direction: "desc"`。表格容器 `min-h-[400px]`，加载中文案 `加载数据中...`，空态文案分别为 `暂无优惠码数据` / `暂无优惠码使用记录`。

**验证**：`/tmp/cpn-verify.mjs` 53 项全通过（登录、侧边栏入口、标题、两个 tab、逐字表头、字段选择器、实时搜索、空态、启用状态下拉与按钮文案、完整创建/编辑/删除 CRUD 与校验拦截、套餐范围守卫、记录页四字段筛选与复制菜单、明暗主题、390px/834px 无横向溢出、移动端抽屉、无控制台错误；脚本自建自删测试优惠码）。全站回归 `scripts/verify.mjs` 129/129，`npx tsc --noEmit` 干净。

**本地 API**：`GET /api/admin/coupons?page&pageSize&code&is_active` → `{ok,data:{page,page_size,total,list}}`（行字段 snake_case：`discount_percent`、`total_count`、`used_count`、`remaining_count`、`is_active`、`applicable_plan_ids`）；`POST /api/admin/coupons` 体 `{code,discount_percent,total_count,is_active,applicable_plan_ids}`；`PUT/DELETE /api/admin/coupons/:id`；`GET /api/admin/coupons/usages?page&page_size&coupon_id|user_id|plan_id|fund_transaction_id|code`。上游 `CouponUsage` 不由上游留存客户数据，所以本地必须自己记录每一次核销。

## 媒体用户状态 API `/api/stream/*`（已实现，自研后端）

上游不为代理商留存客户数据，收藏 / 已观看 / 播放进度必须由我们自己落库。数据落在 `MediaPlaybackState`、`MediaFavorite` 两张表（迁移 `20260916150000_add_media_user_state`），随 `lib/database-backup.ts` 的备份机制一起快照，加上后来的 `MediaPlaybackState.cleared` 墓碑列（迁移 `20260917030000_add_media_state_cleared`）。

**信封与状态码**（`app/api/stream/_shared.ts`）：与上游一致，成功 `{ ok: true, data }`；业务失败仍是 **HTTP 200** + `{ ok: false, msg }`，避免播放器把校验错误当成会话掉线；**只有登录过期返回 401**，msg 固定为 `登录已过期，请重新登录`，客户端收到后清状态并跳 `/login`。分页参数 `?page=&page_size=`（`page_size` 上限 100）。

**端点**：
- `GET /api/stream/me/state` —— 一次往返返回 `{ favorites, states, hidden, cleared }` 引导包，库页面首帧同步读取；`states` 只含活跃行，墓碑展开进 `cleared`。
- `POST /api/stream/me/favorites` `{ item_type, item_id }`，`DELETE /api/stream/me/favorites/:itemType/:itemId`；`item_type` 仅 `movie|tv|person`（人物没有观看态）。
- `POST /api/stream/me/played` / `DELETE /api/stream/me/played/:itemType/:itemId`，`item_type` 仅 `movie|tv|season|episode`。
- `GET /api/stream/me/playback-states`、`POST /api/stream/me/hidden`。
- `POST /api/stream/playback/progress|stopped|finished`，三个端点**同一份载荷** `{ item_type, item_id, asset_id, position_ticks }`。

**单位**：`position_ticks` 是 Emby 的 100ns 刻度，`ticks = ms * 1e4 = 秒 * 1e7`（`TICKS_PER_MS` / `TICKS_PER_SECOND`）。进度百分比 >100 夹取；id 超过 160 字符或不符合 `^[A-Za-z0-9:_.\-]+$` 直接拒绝；所有 `item_id` 都对着片库校验，不信任前端。

**`positionTicks` 必须是 BIGINT**：32 位有符号整数只能表到 2147483647 ticks ≈ **214 秒**，任何超过 3 分半的播放都会触发 Prisma `P2023`（inconsistent column data）。schema 里 `MediaPlaybackState.positionTicks BigInt @default(0)`，迁移 `20260916200000_media_position_ticks_bigint` 按 SQLite 无 `ALTER COLUMN` 的标准做法重建表并复原 3 个索引（`userId_itemType_itemId_key` 唯一、`userId_mediaId_idx`、`userId_updatedAt_idx`）。**Prisma 把 BIGINT 读成 JS `bigint`**，直接 `JSON.stringify` 会抛 `Do not know how to serialize a BigInt`，所以 `lib/media-state.ts` 的 `toRow()` 统一 `position_ticks: Number(row.positionTicks)`（值远小于 `MAX_SAFE_INTEGER`，转换无损）。

**墓碑是服务端状态，不再只活在浏览器**：片库自带 seeded demo `user_state`，单纯删掉账号的行会让种子状态透出来，成员刚点过「移除观看记录」的标题刷新后又变回已看。所以清除动作本身落库成墓碑行（`MediaPlaybackState.cleared = true`，迁移 `20260917030000_add_media_state_cleared`；SQLite 的 `ADD COLUMN` 安全，无需重建表）：
- `lib/media/state-overlay.ts` 是唯一一处墓碑键定义，`tombstoneKeys(itemType, itemId, mediaId?)`（剧 → `[T, T:*]`，季 → `[S, tvID:S*]`）与 `isClearedId(cleared, id)` 同时被服务端 `overlayUserState()` 和客户端 `lib/media-state-client.ts` 使用，两侧不会再各写一遍而漂移。
- `clearPlayed()` 删掉被覆盖的活跃行后写墓碑；`markPlayed()` / `reportPlayback()` 写 `cleared: false` 并 `dropTombstones()` 撤销祖先墓碑（tv 级写入还清掉该 `mediaId` 下的全部墓碑）；`hidePlayback()` 与 `playback-states` 列表都排除墓碑行。
- 客户端 localStorage 里那份 `cleared` 只剩首屏桥接的作用：`applyBootstrap()` 把服务端 `cleared` 与本地并集后再渲染，所以换设备、清缓存、隐私窗口都不会让已清除的标题复活。`dropTombstone()` 现在按「覆盖关系」判断而不是全等，修掉了季墓碑键 `tvID:seasonID*` 删不掉导致心跳反复写 localStorage 的缺口。
- 离页上报仍走 `pagehide` + keepalive；测试脚本因此必须先 `goto('/stream')` 再等 ~1.8s 才能重置，否则上报会在 DELETE 之后把行复活。

**权限口径**：这里**故意不校验订阅有效期**。订阅过期只该隐藏片库，绝不能销毁账号已经拥有的历史记录。

**验证**：`scripts/media-state-e2e.mjs` **129/129**、`scripts/play-ui-check.mjs` **111/111**、`scripts/theme-sweep.mjs` **312/312**、`scripts/verify.mjs` **162/162**、`scripts/media-catalogue-parity.mjs` **1974/1974**，`npx tsc --noEmit` 干净。两个播放脚本都做了测试隔离：状态已持久化到服务端，跨轮次残留会污染 `FRESH_ID='m-0001'`（前屏单按钮 vs 分体胶囊由 `target.positionTicks > 0` 决定），重置方式见上面墓碑段的最后一条。

**媒体目录也已入库**：`lib/mock-media.ts`（970 行 mock）已删除，片库改为 `MediaCollection` / `MediaItem` / `MediaPerson` / `MediaCredit` / `MediaSeason` / `MediaEpisode` 等表（迁移 `20260917000000_add_media_catalogue`）。职责分三层：`lib/media/generator.ts` 是纯函数种子源（id、标题、集数跨运行稳定，E2E 才能一直指着 `m-0001` / `m-0039` / `p-001`），`lib/media/catalog.ts` 是唯一把 Prisma 行翻译成上游 payload 形状（`release_date`、`poster_path`、`user_state` …）的地方，`scripts/seed-media.mjs`（`npm run seed:media`，`instrumentation.ts` 启动时也会跑）负责写入。分页与排序刻意不用 SQL `ORDER BY`，仍走 `lib/media/sort.ts` 的 `localeCompare`，因为上游比较器对 zh-Hans-CN 标题的排序没有任何数据库 collation 能复现。

## 团队管理 `/user/team`（已实现，自研后端）

上游 `assets/team-*.js` 的团队控制台（主组件 `Ei`，约 6007 行起）已整页移植。`components/user-center/UserTeamPage.tsx` 是约 155 行的薄壳，只管 `mySub` 拉取与四个弹窗开关；渲染全部交给 `components/user-center/team/` 下的 11 个组件（`TeamPlanCard`、`TeamPlanEmpty`、`TeamPlanSkeleton`、`TeamMemberList`、`CreateMemberDialog`(`Ma`)、`EditMemberDialog`、`RemoveMemberDialog`、`TeamStreamLimitDialog`、`MemberValidityField`、`UpDatePicker`、`team-shared.ts`）。旧的 874 行橙色风格实现已整体替换。

**订阅形状的派生**：上游 `mySub` 用 `plan.plan_type` 决定家庭版/团队版外壳、`plan.order_type` 决定 Global/Premium 徽章、`member_usage` 喂配额格。本地 `Plan` 只存 `isFamily` / `cnOptimized` / `memberQuota`，所以 `app/api/team/members/route.ts` 的 `toUpstreamSubscription()` 在服务端派生这些键（`memberQuota > 0` → `team`，否则 `isFamily` → `family`，再否则 `personal`；`cnOptimized` → `premium`），不重复存储。前端据此得出 `isTeamPlan`（`team` 或 `family`）与 `canCustomizeStreamLimit`（仅 `team`）。

**团队结算向导（上游 `fs` / `cs` / `us`）**：`/user/team` 空态的 `创建团队套餐` 与套餐卡的 `升级或续费` 打开同一个两步弹窗 `components/user-center/team/TeamPlanWizard.tsx`。配置步（`cs`）是 方案类型 / 同时播放 / 团队总流量 / 订购时长 四块，预览步（`us`）按 `switch_type` 渲染三态结算卡（`还需补差价` / `预计退款` / `无需补差价`）。常量与上游逐字一致，集中在 `lib/payment/team.ts`：起订量 Global 10,000 GB、Premium 5,000 GB（`TEAM_MIN_TRAFFIC_GB`），上限 1,000,000 GB、步长 1,000 GB，同时播放 0–64 路（0 表示不限），时长 1–12 个月（12 整月按 365 天，其余按 30×月）。切线路会按新起订量重钳流量，任何字段变化都会清掉已有预览。

**结算端点**：`POST /api/team/settlement`，preview 与 commit 同入口（缺 `commit: true` 即只试算），信封与状态码对齐 `/api/shop/switch`（失败用 HTTP 400 + `{ok:false,msg}`，不用上游的「HTTP 200 带 ok:false」，因为前端 `axios` 拦截器按状态码报错）。预览返回上游全部键：`switch_type`、`new_total_amount`、`refund_amount`、`fee_rate`、`net_amount`、`member_quota`、`member_usage`、`payable_amount`、`refundable_amount`、`days`、`balance_before/after`、`expire_after`、`from_plan`、`is_renew`，所以移植过来的 JSX 不需要任何字段翻译。

**定价口径**：单价 = `trafficGB × pricePerGbPerMonth[线路] × 月数`，默认 Global `$0.006/GB/月`、Premium `$0.012/GB/月`，可由 `SystemSetting.team_pricing_config`（JSON）覆盖，含 `pricePerGbPerMonth` / `feeRate`（默认 0.1）/ `quota`（默认 2000 GB/席、1–100 席），解析见 `parseTeamPricingConfig`，逐字段兜底合并。`switch_type` 用**毛抵扣**判方向（抵扣 > 新总价即 `downgrade`），手续费只在降级时从抵扣额里扣（`抵扣 × (1 - feeRate)`），与上游 `旧套餐可抵扣（已扣手续费）` 和 `降级含 10% 手续费，已从抵扣金额中扣除` 的文案一一对应。续费（同一 `cycle:'team'` 行、流量与线路都不变）不抵扣、到期日顺延；其余情况从当前时刻起算。子账号上限 = `clamp(floor(GB / 2000), 1, 100)`。

**落库形状**：一次结算在事务里生成或复用一条 `Plan`（`cycle: 'team'`、`isActive: false`），复用条件是名称/流量/月价/配额/线路/同时播放全等，避免每次购买都新增一行。`isActive:false` 让团队套餐**不进任何前台目录**（`GET /api/public/plans` 不返回），但后台产品管理仍可见可改。同时更新 owner 的 `balance` / `planId` / `expireDate` / `trafficLimit` / `teamName` / `activeVideoDeliveryLimit`，并把同时播放数扇出到全部成员，建一条 `type: 'team_settlement'` 的 `Order`（`details` 存全量结算快照），随后走 `settleCommissionForOrder` 结算佣金；纯退款结算金额为 0，佣金账本内部跳过。余额不足返回 `余额不足，请先充值后再结算`。

**团队名称即套餐名**：上游把团队订阅的 `plan.name` 就存成用户填的团队名，它的向导也正是从 `plan.name` 回填 团队名称 字段。本地生成的 `Plan` 行保留内部标签 `团队方案 Global 10,000 GB`（供后台识别流量与线路），但 `toUpstreamSubscription()` 在 `plan_type === 'team'` 时用 `owner.teamName` 覆盖对外暴露的 `plan.name`，所以套餐卡标题与向导回填都是团队名。

**单位**：`trafficLimit` 是 GB，`trafficUsed` 是 MB，两者合并渲染成 `12.5 GB / 500 GB`（`team-shared.ts` 的 `formatTraffic`，2 位小数）。`activeVideoDeliveryLimit` 为 0 时显示 `不限`，否则 `N 路`。到期时间在请求里是 `YYYY-MM-DD HH:mm:ss`，在响应里是 RFC3339。

**筛选是「草稿对」**：上游的搜索框与状态下拉维护一对草稿值（`d`/`f`），只在点 `搜索` 或按 Enter 后才落到生效值。所以「输入关键字后行数不变」是正确行为，不是 bug；`team-ui-check.mjs` 专门断言了这一点。

**已用流量的单独保存守卫**：编辑弹窗里 `trafficUsed` 与其他字段（密码、有效期、流量上限）不能同存，混填会 toast `已用流量需要单独保存；请先提交密码或订阅修改`；`一键清零` 后单独提交才走 PUT 成功。密码校验按 UTF-8 字节（`密码至少 8 字节` / `最多 64 字节`），与上游 zod schema `_e` 同口径。

**成员 ID 的双轨**：`PUT/DELETE /api/members/[id]` 同时接受上游 ULID（`uhdMemberId`）和本地自增 id。`uhdMemberId` 为 null 的成员完全走本地路径，不触发任何上游调用——这是自动化测试的安全边界（见下）。

**验证**：`nice -n 15 node scripts/team-ui-check.mjs` **90/90**；`nice -n 15 node scripts/team-wizard-check.mjs` **140/140**（结算向导专测：配置步默认值与滑杆参数、两次前端拦截零请求、切线路重钳流量、新购/续费/升级/降级四条结算路径的预览与落库、余额不足拒付、API 层 8 项服务端校验、目录隔离（`/api/public/plans` 无 `cycle:'team'`、`/api/admin/plans` 有）、双主题文字可读、390/834/1440 弹窗与主按钮入视口、上游零调用）。单 headless 浏览器串行，种子两个一次性账号（团队主账号挂 `memberQuota=4` 的测试套餐、一个无套餐账号）加 3 个本地成员（其一已过期），cleanup 全部删除。覆盖：套餐卡四格与双徽章、剩余名额、下载开关入库、成员表格六列、草稿筛选不即时生效、状态过滤、创建弹窗前端校验、编辑弹窗字节校验与流量守卫、移除弹窗入库确认、同时播放数扇出到全部成员、黑白主题冻结色与浅色近白色正文检测、390 移动卡片与无横向溢出、834 无溢出、无套餐空态（含表格 `请先开通团队套餐` 与添加按钮禁用）。**脚本全程断言对 `uhdnow.com` 与 `/owner/member` 的请求数为 0**，所以即使 `config/uhd.json` 指向真实上游也不会误建上游成员。

**同时播放数的服务端语义另有一层**（`team-ui-check` 只走 `uhdMemberId = null` 的纯本地路径，碰不到上游）：`PUT /api/team/settings` 现在**先串行写完所有上游成员、再用一个事务提交本地镜像**，任一失败返回 502 且本地整体不提交；部分成功时已写入上游的成员保留新值，响应文案明说「本地镜像未提交」，重试同一值会向全部上游成员重发（PUT 幂等）。

**成员创建的真实全链路另有覆盖**：`scripts/team-write-stub-e2e.mjs` 段 B3 在同一替身窗口里启动**单个** headless Chromium，从 `/user/team` 真正填写并提交“添加新成员”表单，断言成功 toast、弹窗自动关闭、列表无需手动刷新即出现新成员，以及流量上限 / 重置日 / 同时播放 / 有效期 / bcrypt 散列 / `plainPassword` / 上游 ULID 全部正确落库；随后还检查“多一次 POST”与页面零渲染错误。整轮 **79/79**，同时保留段 A2 的全失败 / 部分成功 / 重试收敛与 A/B/C/D/E/F 的鉴权、失败透传、撤指针降级覆盖，且全程未连接真实上游。详细口径见 `docs/upstream-team-member-api.md`「团队设置扇出的同时播放数」。

## 自动化脚本的 HTTP 重试助手（`requestJsonResilient`）

长跑脚本会在 dev server 的内存看门狗重启窗口被打断，表现为 `net::ERR_EMPTY_RESPONSE`、`ERR_CONNECTION_REFUSED`、`ECONNRESET` 或 `page.goto: net::ERR_ABORTED`；Next dev 的惰性编译还可能在同一窗口返回 HTML 500 错误页。脚本自己写 `res.json()` 时，这两种情况都会抛异常并丢掉**已经跑过的全部断言**。

`scripts/lib/dev-nav.mjs` 现在同时提供两个包装，用途必须分清：

- `fetchJsonResilient()`：给 Node 侧 `fetch` 用，**不携带**浏览器登录 cookie。
- `requestJsonResilient()`：给 Playwright 的 `page.request` / `context.request` 用，**保留**当前浏览器上下文 cookie，后台、团队、会话这类需要登录态的接口绝不能改用前者。

两者的鉴别口径一致：只有连接层错误和 HTML 编译错误页才重试；非 2xx 的 JSON 响应是接口自己的业务错误，原样返回、绝不重试。写请求只在 `ERR_CONNECTION_REFUSED` / `ERR_SOCKET_NOT_CONNECTED` 时重试，因为这两种错误下 TCP 尚未建立、服务端不可能收到请求体，重试不会造成重复写入。返回值是 `{ status, ok, text, response, body }`，调用方可以分别检查 HTTP 状态与业务 envelope。

`scripts/dev-nav-selftest.mjs` 是不开浏览器、不碰数据库的纯 Node 台架，覆盖重试与不重试边界，**9/9** 通过，并已接入 `verify.mjs` 的离线 coverage preflight。本轮把仓内全部裸 `.json()` 调用点迁到该助手，逐个串行复跑：`invite-ui-check` 87/87、`admin-redeem-records-check` 68/68、`crypto-recharge-e2e` 56/56、`backup-retention-check` 39/39、`team-wizard-check` 140/140、`sessions-apikey-e2e` 90/90、`admin-path-e2e` 13/13、`safe-mode-e2e` 9/9。按用户的低负载约束，未运行全量 `verify.mjs`、theme sweep、responsive sweep 或 locale sweep，也未重启 5001。

顺带修掉一个真实的低层 UI 竞态：`/admin/payments` 的「页面设置」按钮原先在配置请求返回前就能打开，第一次会渲染出空的主链与收款地址；现在配置加载完成前按钮禁用并显示加载图标。

**自动化选择器的两个坑**（改脚本时容易再踩）：① 页头语言菜单常驻 DOM 且带 `role="dialog"`（0×0、`aria-hidden`），所以弹窗定位必须走 `#user-dialog-root [role=dialog]`（`UserDialogPortal` 的宿主）而不是裸 `[role=dialog]`；② 每个成员渲染两次——桌面表格 `.hidden.divide-y.md\:block` 与移动卡片列表 `.md:hidden`——行数断言必须作用域到桌面表格，否则 3 条成员会数出 6。③ 流量与同时播放的数字输入框（`type=number`）和滑杆（`type=range`）**共用同一个 `aria-label`**（上游就是这样），选择器必须带 `input[type=number]` / `input[type=range]` 限定，否则 Playwright strict mode 直接报双命中；④ `<input>` 的 value 不进 `innerText`，断言回填值要用 `inputValue()` 而不是 `dialog().innerText()`。

## 邀请返利 `/user/invite`（已实现，自研后端）

**端点按页面拆分**：这一页的数据来自 `GET /api/user/invites`，只返回页面真正消费的字段——`inviteCode`、`inviteLinkPath`（`/signup?invite=<code>`）、`settings{siteUrl, commissionRate}`、`stats{totalMembers, activeMembers}`、`members[{id, username, createdAt, status}]`。邀请码是懒创建的：首次访问若无码则生成并落库（`InviteCode.ownerId`）。佣金率口径与结算引擎一致——用户级 `User.commissionRate` 覆盖全局 `SystemSetting.invite_commission_rate`，两者都夹到 0-100。**这些字段原先挂在 `GET /api/team/members` 上**，导致每次打开邀请页都要白跑团队控制台的上游成员分页拉取（最多 20 页）和一次 100 条订单扫描；拆分后 `GET /api/team/members` 只剩 `{ subscription, settings, members }` 三键，服务 `/user/team` 一个页面。邀请页**完全不再请求**团队端点，`scripts/invite-ui-check.mjs` 对此有断言（监听 `/api/team/members` 命中数为 0）。

**三块数据必须互相独立加载**：页面同时消费 `/api/user/invites`（邀请统计与链接）、`/api/user/commissions`（返利明细 tab + 提现记录 tab + `累计返利收入`/`可提现佣金` 两张卡）、`/api/user/withdraw`（提现门槛与方式）。这三者用 `Promise.allSettled` 而非 `Promise.all` 加载：任一接口失败时其余面板照常渲染，并给出 `部分数据加载失败，其余内容已显示，可点击刷新重试。`。改成 `allSettled` 之前是 `Promise.all` + 一个 `.catch(console.error)`，账本接口一 500，邀请统计、邀请链接、可提现佣金会**静默全部归零**，用户看不出是接口挂了还是自己真没数据。同理 `submitWithdraw` 成功后的列表刷新也走 `allSettled`，避免账本抖动让一笔已经落库成功的提现看起来像失败。

**提现门槛要前端拦**：弹窗内展示 `最低提现金额 ¥<threshold>`（来自 `GET /api/user/withdraw` 的 `threshold`，默认 ¥100），提交前必须本地校验 `amount < threshold` 并报错，不能直接把注定失败的请求发给后端。金额为空、账号为空同理，三条都是纯前端拦截、零请求。申请提现按钮在 `commissionBalance <= 0` 或提现功能关闭时保持 disabled。

**五语接线（2026-09-21）**：正文、Toast、提现弹窗和 `aria-label` 已全部迁到 `locales/invite.ts`（65 个叶子 × zh / en / zh-TW / ko / ja），页面通过 `context/useInviteCopy.ts` 取当前语言。模块级 `WITHDRAW_STATUS` 不再保存中文 label，只保存 `iv_status_*` key，渲染时才翻译；`formatDateTime` 与邀请成员的注册日期改用 `localeDateTag(locale)`，五种语言的日期格式不再固定为 `zh-CN`。后端 `/api/user/withdraw` 的错误先经 `translateInviteError()` 显式映射：关闭提现、金额无效、方式不支持、低于门槛、佣金不足共 5 类翻成当前语言，未知错误仅在中文界面透传原始消息，其余语言回退到已翻译的通用错误，避免英文/韩文/日文界面弹中文。默认中文文案逐字节保留，`scripts/invite-ui-check.mjs` 的中文选择器无需改动；`locale-sweep` 已把 invite 纳入键集一致性、同值白名单、en/ko CJK 残留、ja 照抄 zh、zh-TW 简体字与同形比例检查，并登记 `/user/invite` 的 `WIRED_BODY`。

**验证**：`nice -n 15 node scripts/invite-ui-check.mjs` **87/87**；`ONLY='^/user/invite$' nice -n 15 node scripts/locale-sweep.mjs` **89/89**；`nice -n 15 node scripts/locale-sweep.mjs --static-only` **62/62**；`npx tsc --noEmit` 与相关 ESLint 通过。单 headless 浏览器串行，种子两个一次性账号（一个有 2 名被邀请人 + 2 条已结算佣金 + 1 条种子提现单，一个全新账号走空态）；脚本会把 `site_url`/`invite_commission_rate`/`withdraw_threshold`/`disable_withdraw` 先存后还原。覆盖：未登录 401 文案、端点响应形状与字段白名单（成员只暴露 4 个字段、响应无 `rewards`/`owner` 死字段）、用户级比例覆盖全局并被夹到 100、团队端点三键契约、四张统计卡数值、邀请链接回退到当前 origin、三个 tab 各自的数据与空态、提现弹窗四道校验与落库扣减、复制邀请链接读剪贴板、黑白主题「冻结色」检测、390/834 无横向溢出、**用 `page.route` 把 `/api/user/commissions` 桩成 500 验证降级**（统计与链接仍渲染 + 部分失败提示 + `unroute` 后刷新可恢复）、上游零调用。

**脚本坑（本轮新踩）**：① `CommissionLog.orderId` 是 32 位 `Int`，种子若用 13 位 epoch 会触发 Prisma `P2023`（`does not fit in an INT column`），整个 `/api/user/commissions` 500——种子 id 必须留在 2^31 以内。② 页面的成功提示是**绿色横幅**（`message` state 渲染的 div），不是 react-hot-toast，不能用 `[role=status]` 断言。③ 提现成功后 `activeTab` 自动切到 `提现记录`，此时验证账本恢复要读**常驻**的 `累计返利收入` 卡，别去断言当前 tab 的行内容。

## 用户中心通用规约：接口失败不得伪装成空态

**问题**：用户中心 6 个页面共 8 处 `.catch(() => ({ data: [] }))` 把接口 500 悄悄变成空数组，页面于是渲染「暂无…」空态，唯一线索是控制台一行错误。成员无法区分「我确实没有数据」和「服务挂了」——这正是用户报告的那类「低级问题」。邀请页是同一根因的另一种表现（`Promise.all` 一个失败拖垮全部），已单列在上面一节。

**统一口径**：`components/user-center/LoadFailure.tsx` 提供三件套，所有用户中心页面加载多个独立数据源时必须走它：

1. `settleLoads({ key: loader, ... })` —— `Promise.allSettled` 封装，返回失败的 key 数组，并对每个失败源 `console.error`。**禁止**再用 `Promise.all` 并列加载互相独立的面板，也**禁止**用 `.catch(() => ({ data: [] }))` 兜底。
2. `LoadFailureNotice({ labels, onRetry, busy })` —— 页面级琥珀横幅（`role=alert`），文案 `<失败源名>加载失败，其余内容已正常显示。` + 刷新按钮。`labels` 必须逐源映射成中文（`FAILURE_LABELS`），不能笼统写「数据」。
3. `PanelLoadFailure({ onRetry, busy, compact })` —— 面板级占位「加载失败，无法确认这里是否为空。」+ 重新加载按钮。**必须替换掉对应面板的「暂无…」空态**，且判断顺序是 `failed.includes(key) ? 失败占位 : rows.length === 0 ? 空态 : null`。

**两个额外的语义要求**：

- 刷新按钮要如实报告。`/user/redeem` 的 `refresh()` 原先无论成败都提示「卡密列表已刷新」，现按 `settleLoads` 的返回结果分流为成功/`刷新失败，请稍后重试。`。`/user/fund-orders` 的重试成功时提示「数据已重新加载。」
- 仪表盘 `/user` 的档案加载失败要按状态码区分：`/api/auth/me` 返回 401/403 才提示「请重新登录后重试。」；500 提示「服务暂时不可用，请稍后重试，无需重新登录。」并给出原地重试按钮（重试无意义时不显示）。`/api/shop/orders` 失败会让 `hadSubscription` 退化，过期用户会看到「暂无生效的订阅套餐 + 前往选购方案」而非「服务已过期 + 立即续费」，因此新增 `ordersUnknown` 分支：订阅历史不可用时直接显示 `PanelLoadFailure`，不猜。`/api/public/media-lines` 失败降级到 `fallbackLineOptions`（显示「暂未分配流媒体线路」）。

**已接入页面（7 个，9 处伪空态清零）**：`UserInvitePage`（三源 `allSettled`）、`UserFundOrdersPage`（`orders` / `methods`）、`UserTutorialPage`（`tutorials` / `config`）、`UserSupportPage`（`tickets` / `config`）、`UserRedeemPage`（`codes`）、`UserOverviewPage`（`profile` / `orders` / `lines`）、`UserAnnouncementsPage`（`notices`，横幅标签「公告列表」）。

**浅色主题**：横幅与占位用 `text-amber-100` / `text-amber-300/70`，`.light .user-shell` 的语义覆盖原先只映射到 amber-300/400，`amber-100` 在米色底上实测 1.3:1 完全不可读——已在 `globals.css` 的 amber 语义块补 `text-amber-100`/`text-amber-200`/`text-amber-300\/70`/`border-amber-400\/25`/`border-amber-400\/35`/`hover:bg-amber-400\/15`，现浅色 4.67:1、深色 14.3:1。

**验证**：`nice -n 15 node scripts/load-failure-check.mjs` **74/74**（含公告页「500 时不谎称暂无公告 / 恢复后如实渲染 / 真空态仍显示暂无公告」三条，以及刷新后恢复态的轮询读取）。单 headless 浏览器串行，两个一次性账号（一个有生效订阅 + 订单 + 卡密 + 工单，一个全新账号走真实空态）。逐源用 `page.route` 桩 500 → 断言出现失败占位与点名横幅、**且不出现**对应「暂无…」文案 → `unroute` 后点重试/刷新 → 断言恢复渲染真实数据。另外覆盖：单源失败时其余面板照常、仪表盘「订阅记录失败 ≠ 从未订阅」、401 与 500 两种档案失败的文案与按钮分流、双主题下横幅墨色随主题变化且对比度 ≥4.5、390px 横幅与占位不溢出、上游零命中、无未预期 5xx 与控制台错误。

**脚本坑（本轮新踩）**：① 颜色解析必须同时支持 `rgb()` / `oklch()` / `oklab()`——Tailwind v4 的 amber 走 oklch、`foreground/5` 走 oklab，按 RGB 正则硬读会把亮度当红通道，测出 1.07:1 的假阳性。② oklab/oklch 的 alpha 是 `/ 0.05)` 带括号后缀，`raw.split('/')[1]` 会得 `NaN` 并被当成完全不透明的近黑层，必须用 `/\/\s*([\d.]+)\s*\)/` 提取。③ `page.route` 是**按页面**注册的，新开的移动端 page 必须自己再 `route` 一次，否则桩不生效、断言假红。④ 背景合成要逐层按 alpha 叠加所有非透明祖先，不能只取第一个 `alpha > 0.6` 的层（半透明面板下会读错底色）。

## 弹窗公告：后台的下拉选项曾是彻底的死开关

**问题**：后台公告表单一直有「弹窗公告 (首页弹出)」这个类型选项，服务端也一直做「同时只留一条 active 弹窗」的互斥（`app/api/admin/notices/route.ts` 与 `[id]/route.ts` 各一份 `updateMany`），但**前台没有任何渲染点**。运营者选了它、开关也开着、后台列表显示正常，会员却什么都看不到——比报错更难发现，因为每个界面都在说「一切正常」。

**修法**：新增 `components/user-center/PopupNoticeDialog.tsx`，挂在 `UserShellLayout.tsx:279`，条件是 `pathname === '/user'`。四条不能让步的语义：

1. **「首页」= 会员中心首页**，不是 `/`。上游落地页没有公告模块，在公开首页弹 modal 是肉眼可见的复刻偏差。
2. **自己拉自己的数据**，不读仪表盘的 state。仪表盘的 loader 失败既不能压制弹窗，也不该被弹窗拖累。
3. **墓碑**：点「我知道了」或右上角关闭后写 `localStorage['shiyu_notice_dismissed']`（数组，`slice(-50)` 封顶），刷新不再弹同一条。
4. **失败静默**：`/api/public/notices` 挂了就 `console.error('Failed to load popup notices', error)` 后不弹、**也不挂仪表盘失败横幅**。这一条与列表页口径**相反且都对**：「没弹」不是关于内容的陈述（不能伪装成「暂无公告」），而列表页的「空」是有内容的陈述（必须如实报失败）。仪表盘 `OVERVIEW_FAILURE_LABELS` 只有 `orders`/`lines`，压根不读公告。

正文用 `<p className="whitespace-pre-wrap">` **纯文本**渲染（不走 Markdown），与公告列表页同口径，运营者敲的换行原样保留。图片 `img_url` 仍受 `lib/local-assets.ts` 白名单约束（只放行 `/assets/`、`/uploads/`、`/icons/`、`/logo.png|svg` + 图片扩展名），POST 与 PUT 都拦远程图与 `javascript:` 伪协议。

**验证**：`nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' node --no-warnings scripts/popup-notices-e2e.mjs` **99/99**（手动跑，不进 `verify.mjs`，与 `load-failure-check` 同定位）。单 headless 浏览器、`nice -n 15`。走**真实后台表单**发布（标题 input → `react-markdown-editor-lite` textarea → 类型 Select → Switch → 保存 → toast「发布成功」），不是脚本直接写库；然后断言：库与 `GET /api/admin/notices` 两个口径一致、会员端弹窗逐字/逐行比对、墓碑写入与刷新不重弹、第二条 popup 把第一条置 inactive（库与后台列表都对得上）、停用后不弹且仪表盘照常、图片白名单四类拒绝 + 本地放行、匿名/普通会员对写接口 403 且零落库、DELETE 硬删、双主题无「前景色冻结」且对比度 ≥2.0、390/834/1440 三档不溢出视口、接口 500 时不弹不挂横幅而公告中心如实报失败、上游零触达、收尾把种子账号与 `ZZPOP` 公告清零。

**脚本坑（本轮新踩）**：① 响应式段每档要清墓碑，但 `ctx.newPage()` 出来的页面还停在 `about:blank`（opaque origin），此时 `page.evaluate(() => localStorage.removeItem(...))` 直接抛 `SecurityError: Failed to read the 'localStorage' property`——首跑就死在这。**清 localStorage 必须走 context 级 `addInitScript`**（每个新 document、页面脚本之前执行，且包 try/catch），而不是页面级 evaluate。② `/admin/notices` 页面挂载会触发后台 layout 的 `SystemStatus` 轮询 `/api/admin/uhd-status`，那是**服务端**直调上游，浏览器侧 `page.route` 根本看不见，所以 `acquireUpstreamBlock('popup-notices-e2e')` 必须先于一切装上；`requireTrace: false` 下日志有 `Upstream blocked` 痕迹照判绿。③ 弹窗内的 `button.ui-select-trigger` 与页底 Pagination 的那个同名，一切定位必须作用域到 `.ui-modal-dialog` 内。④ MdEditor 是 `next/dynamic ssr:false`，打开弹窗后必须先 `waitFor` textarea 再 `fill`；它的 textarea class 实测是 `"section-container input "`，只能靠外层 `.rc-md-editor` 认。⑤ 直接 SQL 种子时 `Notice.updatedAt` 没有 SQL 默认值，必须显式给 `createdAt` + `updatedAt`（毫秒）；且 SQL 插入**不走**服务端互斥，双主题段要手动把另一条置 inactive。

## 脚本假红：固定 sleep 撞重渲染窗口

`load-failure-check.mjs` 的「点刷新/重新加载 → 断言恢复」这类断言，**不能用 `waitForTimeout(1400)` + `body()`**。面板重渲染会把整块 DOM 换掉，撞上那个窗口时 `body()` 只读到页眉品牌名（失败详情就是「视屿影业」四个字），于是红在**读取时机**上而不是产品行为上——这类假红最容易被当成真 bug 追查半天。货币那轮只补了公告页一处，本轮发现资金流水、工单、兑换码三处「恢复后」以及公告页「仍失败刷新」、移动端段落全都还是固定 sleep，已统一改成 `bodyWith(needle, timeoutMs, target)` 轮询（needle 传该段真正要等的内容，如 `'余额充值'` / `TICKET_TITLE` / `REDEEM_CODE` / `PANEL_FAILURE`）。该脚本现 **74/74**。**新增同类断言时直接复用 `bodyWith`，不要再写固定 sleep。**

## 主题对比度：伪元素是扫描盲区

**用户报告的那类「切主题文字颜色没跟过来」的 bug，根因往往在全局伪元素上**——它们不是任何组件的 className，`.light` 语义覆盖扫不到，theme-sweep 按 `getComputedStyle(el)` 读文本节点也读不到，所以能在两个主题里长期带病运行。本轮抓到的就是 `::selection`：

原实现是 `::selection { background: rgba(249,167,96,.32); color: #fff }`，**没有浅色孪生**。两处后果：① 浅色主题下选中文字实测 **1.23–1.48:1**，几乎不可见；② 半透明橙色高亮在亮面上会合成接近白色，而深色模式的品牌橙 CTA 上白字选中后只剩 **2.39:1**。

**修法**：两个主题都改用**不透明高亮**，让墨色-高亮对比与底面无关（这是关键，半透明色在任何底面上都会被稀释）：

```css
::selection { background: #573e2c; color: #fff; }        /* 深色 9.86:1 */
.light ::selection { background: #fbd9b8; color: #5b3212; } /* 浅色 8.23:1 */
```

验证不能只看 computed style（伪元素的背景是半透明合成，读不到真实像素）：用**真实选中渲染截图 + 颜色聚类**，取第 2/3 簇（背景、高亮、墨色）反推对比度。

**theme-sweep 的第 3 信号**：`scripts/theme-sweep.mjs` 原先只有「浅色近白正文」「冻结深色墨类」两个信号，都是文本节点级的。本轮给 `collectRuns` 增加了 `selColor` / `selBg`（`getComputedStyle(el, '::selection')`），配套 `over()`（按 alpha 合成前景与底面）与 `backdropRgb()`（从无字形截图取中位绘制底色，即真实底面），每页每主题新增断言「选中态文字可读」（阈值 ≥3.0）。全量 **312 → 400/400 全绿**，警告回落基线 9 条。**改任何全局伪元素（`::selection` / `::placeholder` / `::marker` / `scrollbar`）后必须跑它。**

**四类主题盲区已全面审计（本轮全绿）**：① 组件浅色墨类的 `.light` 覆盖 0 缺失；② 内联样式无硬编码浅色墨（SVG `fill="white"` 均在深色设备插画内，属于「永远深色」的插画，正确）；③ 4 条 `::placeholder` 全有浅色孪生；④ 输入框内文字与 placeholder **不是文本节点**，是 theme-sweep 的另一个盲区——当轮先用像素法实测 22/22（11 页 × 2 主题）通过，**次日已固化为常驻信号 4，见下一节**。`.public-account-code-input` 看似漏覆盖，实际被父级 `.light .public-account-form-content input { color: #18202b !important }` 兜住。

**已知假阳性，勿再追**：`/admin/users` 的 `text-gray-400` 与 `/user/team` 的 UpButton 禁用态同属已知豁免。

**顺带清理**：`globals.css` 删掉 20 条零引用死规则——11 条 `.landing-screen-*`，以及 9 条 `.landing-device-screen` / `.landing-device-tablet` / `.landing-device-phone`（落地页设备插画早已改成 `.landing-device-item` + SVG 方案，这批绝对定位 div 版只剩 CSS 内的自引用）。删除前逐条 `grep -rn` 确认 tsx/ts 零命中，删除后落地页视觉复验通过（4 个设备项正常绘制、文字色随主题切换）。

## 主题对比度：表单字段是第 4 个扫描盲区（已固化为常驻断言）

上一节修的是 `::selection`。同一类问题的另一半是**表单字段**：`<input>` 的已输入值和 `::placeholder` 都**不是 DOM 文本节点**，所以 theme-sweep 的 run 通道（`TreeWalker` 遍历文本节点）从头到尾看不见它们。字段墨色可以一直停在深色主题的近白色上、铺在浅色主题的米白底上，而 400 项断言全绿。本轮把它补成**信号 4**并固化为常驻门槛，不再依赖 `/tmp` 里的一次性脚本。

**实现**：`collectFields()` 在 `collectRuns` 旁边并行采集 `input/textarea/select`，跳过本身不画字的类型（`hidden/checkbox/radio/range/file/color/submit/button/reset/image`），按 run 通道同样的口径做「祖先 opacity 连乘 + 尺寸下限 + 屏幕内」过滤，坐标内缩 2px（避开字段自己的 hairline 边框，否则底面会采到边框色）。每条断言的底面来自**无字形截图**的 `backdropRgb()` 中位值，墨色取 `getComputedStyle(el).color`，placeholder 取 `getComputedStyle(el, '::placeholder').color`。

**顺带修的一个真 bug（在脚本里）**：`hideText()` 原先只注入 `*{color:transparent!important;…}`，而**通配符 `*` 不匹配伪元素**，所以 placeholder 的字形会活着进入那张「无字形底面截图」，被当成字段背景采样——这会让底面偏暗/偏亮、算出错误的对比度。已补 `*::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important}`。

**三个子断言，阈值分开**（每页每主题）：`表单字段墨色可读`（`FORM_RATIO=3.0`，输入值属于内容，按正文同等要求）、`表单占位符可读`（`PLACEHOLDER_RATIO=2.0`，placeholder 上游也是有意弱化的，只要求可辨识）、`表单字段无冻结墨色`（两主题 computed 墨色相同 <6 且底面亮度位移 >0.12 而最低对比 <2.0，即 run 通道 `frozen` 信号的字段版）。`swept` 日志新增 `fields=dark/light` 计数，用来确认断言不是空转。

**负向验证（关键，且踩了三个坑）**：一个从不报红的断言必须证明它「能报红」，否则等于没有。做法是往 `globals.css` 注入假 bug，但**注入方式决定了测试是否有效**：

| 注入 | 结果 | 原因 |
| --- | --- | --- |
| `.light input{color:#fff!important}` | 静默无效 | 特异性 (0,1,1) 输给真正的赢家 (0,3,0) |
| `.light html body input{…!important}` | 静默无效 | `.light` 就挂在 `<html>` 上，`html.light` 之后再接 `html` 永不相配 |
| 改坏 `.light .public-account-form-content input` | 静默无效 | 同特异性层级下仍有更高者胜出（见下） |
| **改坏 `.light .public-account-form-content .text-white`** | **computed 真的变白** | 这才是胜出的那条 |

**真正的赢家不是 `input` 规则，而是 `.text-white` 类覆盖**（`globals.css:4586`）：登录页输入框自带 `text-white` 类（深色主题设计），`.light .public-account-form-content .text-white` 特异性 (0,3,0) 高于 `.light .public-account-form-content input` 的 (0,2,1)，两者都带 `!important` 且都在 layer 之外，所以**按特异性决胜**。（我中途一度以为是 CSS cascade layers 对 `!important` 的反转顺序在作怪，用 CDP `CSS.getMatchedStylesForNode` 打印全部命中规则后否掉了这个推断——赢家规则的 `layers` 是空数组。别把这个错误结论抄走。）

改坏胜出规则后，三个子断言逐一验证通过：墨色近白 → `FAIL 表单字段墨色可读`（3 字段 ratio **1.14–1.16**）；墨色改成与深色主题同色但底面翻转 → 同时 `FAIL 表单字段墨色可读`（**1.05–1.08**）与 `FAIL 表单字段无冻结墨色`（bgDark 0.01 / bgLight 0.87）；placeholder 改近白 → `FAIL 表单占位符可读`（**1.13–1.15**）。验证完 `cp /tmp/globals.css.neg3.bak app/globals.css` 还原，并用 curl 拉取下发 CSS 确认 `.text-white` 回到 `#18202b`、placeholder 回到 `rgba(24,32,43,0.50)`。**注意校验用的正则别写成 `color:\s*#fff`** —— 它会误伤同一条规则里的 `background-color:#fff`。

**字段挂载时序竞态（真问题，已修）**：字段不是首屏立刻全有的——`/admin/backup` 在 1.5s 时字段数为 0、约 5s 才挂载，于是深色主题采到 0 个、浅色主题采到 1 个（日志里的 `fields=0/1` 不对称），冻结墨色断言因为缺配对样本而**静默失效**。修法是加 `visibleFieldCount()` 并在 `captureTheme` 里做最多 8 轮 × 300ms 的稳定等待（连续两轮计数相同才算落定），复跑后 `/admin/backup` 稳定 `fields=1/1`。同时核实两处不是漏采：`/admin/users` 的 0×0 隐藏原生控件被尺寸下限正确跳过，`/user/security` 确实没有表单字段。**推论：`fields=0/N` 这类不对称计数一律当 bug 看，先查时序再查采集逻辑。**

**注入后必须等 dev server 重编译**（`sleep 5–6`），否则 sweep 读到旧 CSS，假 bug 不存在，断言自然全绿——这正是负向验证最容易得出的假结论「信号坏了」。判断方法：`curl /_next/static/css/app/layout.css` 里 grep 注入的颜色值。

## 主题对比度：oklch 序列化是第 5 个扫描盲区（已抽成 `scripts/lib/color.mjs`）

上面第 4 节的坑还有一个更隐蔽的版本，而且它让**多个脚本同时假绿**。

**根因**：Chrome 把任何经过 `color-mix()` 的 computed color 序列化成 `oklch(...)` 或 `oklab(...)`，而 Tailwind 的每一个透明度修饰符都走 color-mix（`bg-popover/92`、`border-foreground/5`、`text-foreground/35`）。脚本里用 `/[\d.]+/g` 抽数字时，`oklch(0.96 0.01 88)`（近白）被读成 `[0.96, 0.01, 88]`，于是「浅色模式没有近白正文」这条断言拿到的是一组亮度近 0 的假通道——**它永远通过，因为它测的是错的东西**。

**修法：归一化到 sRGB，只信 canvas**。共享库 `scripts/lib/color.mjs`：

- `COLOR_PROBE_INIT` 是一段 init script，装 `window.__px.rgba(css)`：1×1 canvas 的 `fillStyle` 接受引擎接受的任何 CSS 颜色，`getImageData` 交回真实 sRGB 字节，oklch / oklab / `color()` / hex / rgba 全部塌缩到同一尺度。必须走 `context.addInitScript`，否则页面导航后探针丢失。
- `collectRuns(rootArg)` 是页面侧采集器，**rootArg 可以是 CSS 选择器字符串，也可以是元素**（`locator.evaluate(collectRuns)`）。这条区分很关键：Playwright 的 `:text-is()` 不是合法 CSS，喂给 `querySelector` 会直接崩。
- `backdrop()` **逐层按 alpha 叠加**所有非透明祖先，而不是「第一个 alpha > 0.6 就返回」：浅色下 0.88 白的弹窗面板压在米色底上、暗色下压在近黑底上，是两个真实不同的底面。
- Node 侧 `composite()` / `contrastRatio()` / `luminance()` / `parseRgba()`；`parseRgba` **故意只认 rgb/hex，遇 oklch 返回 null**，好让调用方能区分「未知」和「暗」。

每条 run 还带 `cls`（最近的非空 className，SVG 为空），豁免必须锚定它而不是文案：上游把「最低 5,000 GB」渲染成三个文本节点（`"最低 "`、数字、`" GB"`），没有任何单个 run 持有整串。

**接入范围**：`team-ui-check` / `team-wizard-check` / `passkey-ui-check` 已接入。`theme-sweep`、`load-failure`、`admin-redeem`、`admin-user-drawer`、`speed-ui`、`sessions-ui`、`telegram-ui` 早已自带 canvas 或手写 oklch→sRGB 转换，无盲区。`invite-ui-check` 的本地 `collectRuns` 仍是弱正则，但它只做「两主题 computed 字符串相等」的冻结检测（字符串比较对 oklch 安全）；**若要给它加对比度断言，必须先换成共享库**。

**有牙验证**：每个改过的脚本都植入过真 bug 复跑——近白样本（`oklch(96% 0.01 88)`，白底实测 **1.11:1**）被点名、冻结 `text-white` 被点名、还原后全绿。一个从不报红的断言等于没有断言。

**对比度阈值为什么是 3.0 而不是 4.5**：上游设计基线的最低值实测 **3.64:1**（侧边栏弱化标签 4.07:1），把门槛设成 WCAG AA 的 4.5 会把上游**有意的**视觉层次全部误报成缺陷，而本项目的第一约束是 1:1 复刻。3.0 是「能读出这是有意弱化」与「不至于把上游设计当 bug 改坏」之间的折中。

**唯一豁免：上游逐字弱化，且必须带下限与非空转计数**。团队向导滑块下方「最低/最高 …GB」是 `text-label text-foreground/35`，与 `assets/team-*.js` 压缩 chunk 第 561 行**逐字一致**。它在暗色实测 **2.98:1**——这是上游本来的样子，改它就是偏离 1:1，所以暗色给一条 `UPSTREAM_FAINT_FLOOR = 2.9` 的窄豁免。浅色**不给豁免**：上游只有暗色主题，白天模式是我们自研的扩展，原始 token 在米色底上合成到 **2.20:1** 属于映射缺口，已在 `globals.css` 补 `.light .user-shell .text-foreground\/35 { color: rgba(24,32,43,0.52) }`（**3.43:1**，刻意低于 `/55` 正文层的 3.95:1，好让提示仍明显比正文弱）。豁免的三道保险：① 只对 `dark` 生效；② 必须精确命中 `cls` 里的 `text-foreground/35`；③ 断言 `upstreamFaintHits > 0`——匹配不到东西的豁免就是被关掉的断言。

**同类先例**：`load-failure-check` 那轮的 amber 弱化（浅色 1.3:1 → 4.67:1，见上文「浅色主题」段）走的是同一条判断路径：**先查上游原始值，再决定「改组件」还是「补浅色映射」，绝不为过阈值而偏离复刻。**

## 全站主题扫描的两个测量前提（缺一个就会得出假结论）

`scripts/theme-sweep.mjs` 是全站唯一「每页 × 每主题」逐像素测量的门槛（当前 **695/695**，覆盖 49 条路由），它的结论只有在两个前提都成立时才可信。

**前提一：跑测期间后端绝不真连上游。** 上游零触达是本项目铁律，但触达不只来自浏览器——`/api/admin/dashboard`（团队流量）、`/api/admin/members`（GET 合并上游行）、`/api/admin/uhd-status`、`/api/admin/sync-users`、`/api/admin/health`、`/api/team/members`（GET 合并）都是 **Node 服务端直发**，`page.route` 在浏览器侧根本看不见；后台三个调度器（`lib/backup-scheduler.ts` 的备份前同步与「Missed schedule」补跑、`lib/auto-renew.ts`、`lib/commission-scheduler.ts`）也与跑测无关就会自己触发。实测一轮整跑打出 **897 次**真调上游。因此闸门做成了**结构性熔断**而不是拦截：

1. `lib/uhd.ts` 的三条出站路径（`getToken` / `request` / `checkUserExists`）在发出任何请求前先 `assertUpstreamAllowed()`，检查标记文件 `config/.upstream-blocked`（相对 `process.cwd()`）。存在即**本地抛错、不发网络请求**，调用方走既有降级路径（本地镜像、`degraded: true`、offline 徽标）。`request()` 的断言必须放在 `Upstream Request:` 那行日志**之前**。
2. 错误消息里把路径斜杠换成连字符（`GET -owner-member`），否则日志闸门 `/uhdnow\.com|\/owner\/member/` 会被自己的降级日志误报成触达。
3. 标记文件有 **4 小时 TTL 自愈**（`UPSTREAM_BLOCK_MAX_AGE_MS`，按 mtime 判断）：跑测被硬杀留下残留标记时，真实同步能自己恢复，不会把系统永久锁死在离线态。
4. `scripts/lib/upstream-guard.mjs` 的 `acquireUpstreamBlock(label)` 返回释放函数，只释放自己创建的标记（别人的标记只 `fs.utimesSync` 刷新 TTL，避免并发跑测互相摘掉保护）；释放挂在 `process.on('exit', ...)`，**不能挂 `cleanup()`** —— `seed()` 开头也会调一次 `cleanup()`，那会在跑测刚起步时就解除保护。`config/.upstream-blocked` 已进 `.gitignore`。
5. **正向断言比零触达更重要**：`theme-sweep` 除了「日志零触达」，还断言日志里**必须**出现 `Upstream blocked by config/.upstream-blocked`。否则「零触达」可能只是本轮压根没走到那些接口（例如管理员登录失败），闸门失效反而看不出来。本轮实测：0 次真请求、**53 次被拦**、跑完标记自动释放。

`scripts/media-deep-pages-check.mjs` 同样接线（它的页面不碰上游，闸门只防调度器偶发；无触发时打 note 而不强制留痕）。

**前提二：测的是页面本身，不是骨架态。** dev 模式下首访一个路由要现编译，`/user/subscription/plans` 实测过 **11.8s 页面 + 15.6s 数据接口**，远超 `networkidle` 的 15s 预算——超时被 `.catch(() => undefined)` 吞掉后，测量落在骨架态上，`runs` 只有真值的零头（**33 vs 基线 161**），而对比度检查会「零文本可判」地**全绿**。这是最危险的一类假绿：断言越多越显得可信。修法两层：

- `settleContent(page)`：轮询 `document.body.innerText.length`，连续 3 × 500ms 稳定才算落定，上限 `SETTLE_MAX_MS`（默认 20s，env 可覆盖），替代原来「`waitForTimeout(1000)` 后就测」。
- **基线下限重试**：`runs.length < 基线 × RUNS_FLOOR_FRACTION`（默认 0.5）且不是最后一次尝试时重跑该页（第二次编译已预热，通常一次就够）。用重试而不是拉长固定等待，是为了不让所有页面都为最慢的那一个付出代价。

**推论：`runs` 数远低于基线一律当测量失败看，不是「页面变简单了」。**

**闸门同样接进了 `scripts/verify.mjs`（无浏览器回归门槛，现 **169/169**）**：它的 `admin:api` 组会打 `/api/admin/dashboard`、`/api/admin/health`、`/api/admin/sync-users`，而 `checkHealth` 的三个探针天生断言「上游可达」——与零触达铁律正面冲突（熔断态下必然红 4 项）。解法不是关掉探针断言（那等于放弃体检），而是让它**熔断感知**：默认 `acquireUpstreamBlock('verify')` 取闸门，`UPSTREAM_ALLOW=1` 才放行真连；熔断态下 `overall` 只允许 `upstream`/`teamTraffic`/`customerMirror` 三个探针失败（`database`/`backups` 一旦失败就是真故障，不能被「反正上游探针会红」掩盖），且每个上游探针必须**如实报 fail 且 detail 里带闸门痕迹**——真连上游、或把不可达吞成 ok（撒谎），都会被抓出来。另新增 `upstream:gate` 组 2 项：日志切片零真请求 + 正向痕迹断言（跑过 admin 组时日志必须出现 marker）。

**四条负向验证（新增断言必须证明自己能报红）**：① 把探针判定改成 `check.status === 'ok'`（要求撒谎）→ `health 3/6` 报红三条，detail 如实打出闸门痕迹；② `overall` 去掉上游白名单过滤 → `health 5/6` 报红；③ 正向痕迹断言取反 → `upstream:gate 1/2` 报红；④ 把泄漏正则改成必然命中的无害字面量（`Upstream blocked`）→ `日志中没有真调上游` 报红，同时证明**日志切片偏移算对了**（读到的确实是本轮新增段，不是空串）。四组注入均已 `diff` 确认还原，还原后复跑 **169/169**。 基线在 `scripts/theme-sweep-baseline.json`；只有页面结构真的变了才更新它，冷编译波动不要写进去（本轮 `/admin/backup` 实测 102 vs 基线 38，属预热差异，基线保持不动）。

## 响应式门槛全站覆盖（`scripts/responsive-sweep.mjs`，650/650）

主题扫描管「每页 × 每主题」的墨色，响应式扫描管「每页 × 每视口」的**几何**：49 条路由 × 3 个视口（390 / 834 / 1440）= **147 对**，每对断言外壳存在、列宽贴合视口、没有被裁掉的超宽内容、文档无横向溢出、后台侧栏断点（`md:ml-72` → ≥768px 时 `marginLeft==288`，否则 0）。它与主题扫描共用同一套路由清单和种子账号，因此两个门槛从不同角度覆盖同一个路由集合。

原脚本只跑 17 条 `/user/*`、没有熔断闸门、也没有冷编译落定检查——而 `/user/team` 的 GET 会由服务端直调上游（`uhdClient.getMembers`），是**真实泄漏**。重写后的三个要点：

**1. 外壳按路由选，不能一律套 `.user-shell`。** `/stream*` 与 `/speed` 渲染的是 `.media-service-shell`（`MediaServiceShell.tsx` / `SpeedShell`），`/admin/login` 渲染的是 `.admin-login`（`app/admin/layout.tsx` 对该路径直接返回裸 children）。第一轮整跑有 23 个「找不到 .user-shell」FAIL，根因就是这里。

**2. 「被裁掉」要判到外壳本身，否则装饰层全是误报。** 判据是：只有**最近的裁切祖先就是外壳**时，超宽才算 bug。跑马灯 `landing-platform-track`（6462px）、`user-traffic-shimmer`（`w-[200%]`）都被中间层的有意 `overflow-hidden` 裁掉，不算；文档级横向滚动条另由 `docOverflow` 兜底，所以放过中间层裁切不会漏掉真溢出。

此外 `.glow-orb` 光斑需要单独豁免：后台外壳与后台登录页各有两个 `left-[-160px]` / `right-[-140px]` 的模糊圆盘，390px 上实测宽 448px / 480px，被外壳自己的 `overflow-hidden` 裁掉。它们是纯装饰（`pointer-events: none`、无文本、无子元素），没有任何可读或可点内容被切掉。豁免判据就是这三条同时成立——而这个检查真正要抓的失败（内容列缺 `min-w-0`、被 `.user-shell` 的 `overflow-x-hidden` 切掉）**必然带文本或子元素**，不会被放过。已做负向验证：给 `.glow-orb` 注入文字后立刻报红。

**3. 双下限防「骨架假绿」。** 相对下限（基线 × `TEXT_FLOOR_FRACTION`，默认 0.6）之外必须有**绝对下限** `MIN_TEXT_CHARS`（默认 100）：`WRITE_BASELINE` 模式下没有基线，若只有相对下限，重试就永不触发，骨架会被**固化进基线**。实际发生过——`tablet|/stream` 曾被记成 54 字符（真值 5512），因为一次 17.6s 的编译超过了 `networkidle` 预算、超时被吞、而骨架的文本量本身是「稳定」的，于是 settle 轮询认定它已落定。100 这个数取自实测两端：骨架 54，最小合法页 `/login` 125。

低于下限的测量**不得写入基线**（`if (m.textLen >= floor) recorded[key] = ...`），否则一次失败的记录会把基线降到坏值，此后每轮都对着坏值「通过」。已做负向验证：`MIN_TEXT_CHARS=200` 强制 mobile `/login`（125）报红，基线文件哈希前后完全未变。

基线写入是**合并**而非覆盖（`{...BASELINE, ...recorded}` 后排序写盘）：`ONLY=` 过滤 + `WRITE_BASELINE` 若整体覆盖，会把其他所有路由的基线清空，下次全量跑变成一片「无基线」。这个 bug 在烟测时被当场抓出（147 条被写成 12 条）。

**已知薄页用逐路由下限，不要为了它降低全局下限。** `/admin/login` 未登录时只有 80 字符 `innerText`（标题、两个字段标签、复选框、两个按钮、品牌名、语言行——已对着服务端返回的 HTML 核过），表单页天然文本少。用 `MIN_TEXT_OVERRIDES` 给它单独设 60，全局下限保持 100。

## 日志闸门必须按字节切片（5 个脚本同一处 bug）

`logMark()` 返回的是 `statSync().size`，即**字节**偏移；而 `fs.readFileSync(p, 'utf8').slice(logStart)` 是按**字符**索引切。dev 日志里满是中文（`✓ Ready`、路由名、错误消息），两者持续漂移：实测一份 **1684550 字节**的日志只有 **1675560 个字符**，差 **8990**。

后果有两层，第二层是安全问题：

1. 每轮末尾约 9KB 日志**从来没被闸门看过**。
2. 一旦字节偏移超过字符总数，`slice()` 直接返回**空串**，「日志中没有触达上游」就在空串上**恒真**。此时一次真调上游若恰好写在那段里，完全查不出来。

这个 bug 是 `verify.mjs` 的**正向痕迹断言**报红时暴露的——那条断言存在的唯一理由就是「零触达可能只是本轮没走到那些接口」。也就是说：正向断言抓住了反向断言的假绿，这正是当初坚持要写它的回报。

修法在 `scripts/lib/upstream-guard.mjs` 里收敛成一处：`readLogDelta()` 用 `Buffer.toString('utf8', logStart)` 按字节解码。若正好切在多字节字符中间，边界会出现一个 U+FFFD，只影响该行首字符，而闸门要匹配的指纹全是 ASCII（`uhdnow.com` / `/owner/member` / `Upstream Request:`），不受影响。`verify` / `theme-sweep` / `responsive-sweep` / `media-deep-pages-check` / `backup-retention-check` 五处重复实现已全部改为调用该 helper，仓库内不再有按字符切日志的代码。

负向验证：构造「中文前置 + 追加一行真实上游 URL」的日志，旧实现切片长度 **0**、抓不到泄漏；新实现切片长度 51、`/uhdnow\.com/` 命中。

## `/admin/login` 属于未登录表面（两个扫描共有的覆盖盲点）

`proxy.ts` 对 `/admin/login` 的处理是：**只要有 token 就重定向到 `/admin`**。而两个扫描都在「已登录为管理员」之后才遍历后台路由清单，于是这一路实际测的是后台首页，登录页从未被测过。

铁证在 `scripts/theme-sweep-baseline.json` 里：`/admin` 和 `/admin/login` 两个 key 记录着**完全相同的 136**。登录页真实的文本块数只有 **7**（`runs=7`），差距是 19 倍。

修法：把 `/admin/login` 从 `ADMIN_PAGES` 移到 `PUBLIC_PAGES`（未登录表面），并给它自己的外壳选择器 `.admin-login`；theme-sweep 基线里该 key 更新为 7，`/admin` 保持原值。修完后两个扫描都真正覆盖了后台登录页的明暗主题与三视口几何——这正是用户最在意的「切主题时有文字颜色没跟着变」那类问题的检查面之一。

## 后台 layout 会轮询上游：任何进 `/admin/*` 的脚本都必须装闸门

`app/admin/layout.tsx` 里的 `SystemStatus` 组件在 **挂载即轮询**：

```ts
useEffect(() => {
  const initialCheck = window.setTimeout(() => { void checkStatus(); }, 0);   // 立刻
  const timer = window.setInterval(() => { void checkStatus(); }, 60000);     // 每 60s
  ...
}, []);
```

`checkStatus()` 打 `GET /api/admin/uhd-status`，而这个 route 从 **Node 服务端**依次做
`uhdClient.warmUpToken()` → 成员列表探针 → 流量探针，全是真出网。两个后果必须记住：

1. **浏览器侧监听看不见它。** `page.on('request')` 只记录浏览器发出的请求；`upstreamHits`
   为 0 完全不代表零触达。判据只能是 dev 日志切片。
2. **不需要脚本主动访问 uhd-status。** 只要 `page.goto('/admin/任何页')`，layout 就会挂上
   `SystemStatus` 并立刻触发一次真连。所以「脚本里 grep 不到 uhd-status」不是安全证据。

铁证：`backup-retention-check.mjs` 是最后一个漏装闸门的脚本，它把 `/api/admin/health`
用 `page.route()` mock 掉了，自以为离线；实际 `/tmp/panel-dev.log` 里明明白白记着

```
Upstream Request: GET https://www.uhdnow.com/api/v1/owner/member {"page":1,"pageSize":1}
Upstream Request: GET https://www.uhdnow.com/api/v1/owner/member {"page":1,"pageSize":100}
 POST /api/admin/backup 200 in 51ms
 GET /api/admin/uhd-status 200 in 1671ms     <-- 1.7s = 真实往返
```

它自己的日志闸门（`/uhdnow\.com|\/owner\/member/`）当场报红 38/39。装上
`acquireUpstreamBlock()` 后 **39/39**，且新增的「拦截痕迹」断言通过——证明闸门真的在拦，
而不是后端恰好短路。**这就是正向断言的价值**：一个坏掉的闸门和一个好用的闸门，在
「零泄漏」这一条上表现完全一样。

### 全量排查结论（31 个脚本）

判定风险不能靠 `grep /admin`——那会把 `/api/admin/xxx` 也算进去。真正的两个条件是：

- **任何**非 `/api/admin` 的 `/admin/页面` 路径字面量：挂载 layout → 触发轮询；
- 直调那些**服务端**直连上游的端点，且判定必须落到「路由 × HTTP 方法」上（见下一节）。

排查后已装闸门：`verify`、`theme-sweep`、`responsive-sweep`、`media-deep-pages-check`、
`backup-retention-check`、`team-ui-check`、`team-wizard-check`、`passkey-ui-check`、
`legacy-dashboard-redirect-check`、`admin-redeem-records-check`、`admin-user-drawer-check`、
**`invite-ui-check`（2026-09-19 补）**、**`crypto-recharge-e2e`（2026-09-19 补）**。

> ⚠️ **本节旧结论已更正（2026-09-19）**：原先这里写「其余 6 个无闸门脚本
> （`agents-stats-e2e`、`commission-e2e`、`crypto-recharge-e2e`、`payment-retry-e2e`、
> `redeem-batch-e2e`、`user-lifecycle-e2e`）**没有 `goto`**，是纯 API 脚本，不挂载 layout」。
> **`crypto-recharge-e2e` 不是纯 API 脚本**——它 `login(..., '/admin/orders')` 再
> `goto('/admin/payments')`，layout 一挂上就轮询 `uhd-status`。漏网的两个原因：
> ① 旧普查只统计 `page.goto('/admin/...')` 的**字面写法**，而它经 helper 拼接导航
> （`goto(BASE + landOn)`），grep 不到；② 它也没有 `page.on('request')` 监听，
> 所以浏览器侧「看不见」的那条铁律正好把它藏住了。已装闸门，`requireTrace: true`
> 下 **58/58** 通过（= 闸门真在拦，不是后端恰好短路）。
>
> `user-lifecycle-e2e` 调 `/api/admin/users` 但只用 GET，**这一条结论仍然成立**——
> 该 route 的 GET 体内零处 `uhdClient`（上游调用全在 PUT/POST/DELETE，424 行之后）。
> 实证：手动立起闸门跑一轮，日志增量 4268 字节里 **0 次 `Upstream Request:`、0 次
> `Upstream blocked`**。但它的**成立理由是「方法切片」而不是「路由名」**：同一端点用
> PUT 就会出网。这也意味着**不能把 `/api/admin/users` 写进「必须装闸门」的端点清单**
> ——那样会让只用 GET 的脚本长期假红。

### 判定风险面要按「路由 × 方法」切片 + `(?<!api)/admin/` 字面量

上面那个漏网脚本暴露的是口径问题，不是粗心问题。可复现的做法（已固化成
`scripts/verify.mjs` 的静态闸门 `checkUpstreamGateCoverage()`，coverage 组 186 → 187）：

- **页面导航侧**：用 `(?<!api)\/admin\/[a-z0-9-]+` 匹配源码里**任何**后台页面路径字面量。
  负向前瞻排掉 `/api/admin/xxx`（它含 `/admin/xxx` 子串，纯 API 脚本会被误判）；
  不能只认 `.goto('/admin/…')` 的字面写法，因为大量脚本是
  `goto(BASE + landOn)` / `gotoResilient(page, BASE + path)` / `sweep(ADMIN_PAGES)`
  拼接的，路径只以数组元素形式存在。窄正则抓到 8 个，放宽后抓到 **14** 个。
- **API 侧**：对 `app/api/**/route.ts` 按 `export async function (GET|POST|PUT|DELETE)`
  切片，统计每个方法体里 `uhdClient.` 的出现数，得到「哪条路径的哪个方法真的出网」。
  只有「脚本实际用到的那个方法体非零」才算风险面。
- **「装了闸门」的判据是带 label 的调用**：`` /acquireUpstreamBlock\(\s*['"`]/ ``，
  **不是**裸 `` /acquireUpstreamBlock/ ``。裸匹配会被 import 行满足，甚至被**注释里提到函数名**
  满足（`invite-ui-check.mjs` 的头注正好写着 `acquireUpstreamBlock()`），
  两者都会让漏装闸门的脚本自我豁免——而这条断言存在的唯一意义就是报红。

静态闸门自测 5/5（正向 14/14 全绿；负向 A 摘调用、B 只 import、C 只注释均能点名；
还原后复跑全绿）。**自测的注入必须用 `withInjection()` 包裹**（`finally` 里还原 +
字节级核对），且**绝不可在 `finally` 之前 `process.exit`**——第一版这么干了，
把 `invite-ui-check.mjs` 留在了注入态（闸门调用被删掉），发现后手工还原并全仓扫
`removed for selftest` 确认无残留。**规约：任何「注入-验证」自测，还原必须无条件执行，
退出只能在还原之后。**

### 降级原因要日志脱敏后才可打印，否则日志闸门会误伤自己

`app/api/team/members/route.ts` 的空 `catch {}` 已补成 `console.error(...)`——
「上游挂了」与「压根没调上游」在 dev 日志里本来表现完全一样，静默吞掉让排查无从下手。
但**不能直接打 axios 的原始 message**：真连失败时它常带主机名
（`getaddrinfo ENOTFOUND www.uhdnow.com`），而跑测的日志闸门正是靠
`/uhdnow\.com|\/owner\/member/` 判泄漏，于是自己的降级日志会被判成「触达了上游」。
`toSafeUpstreamReason()` 做三件事：`http(s)://…`→`<upstream-url>`、
`*uhdnow.com`→`<upstream-host>`、`/owner/member`→`-owner-member`，再截 300 字符。
这与 `lib/uhd.ts` 抛闸门错时把路径斜杠换成连字符是同一个道理。

修好之后 `invite-ui-check` 的 `requireTrace` 才从 `false` 升级成 `true`：
既然降级必然留下脱敏日志，就可以正向断言「`Upstream blocked` 痕迹存在」，
把「闸门真在拦」与「这轮压根没走到上游」区分开——两者在「零泄漏」这一条上表现完全一样。
有牙验证：注释掉真调用后「零泄漏」仍绿、唯独痕迹断言报红（83/84），还原后 84/84。

## 后台深链断言不能用固定 sleep（dev 冷编译会让它假红）

`admin-redeem-records-check.mjs` 曾出现一次 **68/70**，红的两条都是深链断言：

```
FAIL 深链筛选出该用户的 3 条 :: rows=0
FAIL 深链页清空后回到全量且 URL 去掉参数 :: http://127.0.0.1:5001/admin/redeem-records?user_id=1124
```

根因在 dev 日志里，与闸门无关：脚本在测试中途 `goto('/admin/users?user_id=...')`，而
`/admin/users` 此前没被预热，**冷编译 5.4s**，随后 manifest 重写让相邻请求各自再编译一次：

```
○ Compiling /admin/users ...
 GET /admin/users?user_id=1124 200 in 5.5s (compile: 5.4s)
 GET /api/public/config         200 in 1784ms (compile: 992ms)
 GET /api/admin/uhd-status      200 in 1727ms (compile: 1711ms)
 GET /api/admin/redeem-records?page=1&pageSize=15&user_id=1124 200 in 1740ms (compile: 1704ms)
```

四个请求串行各 ~1.7s，累计约 7 秒才拿到筛选结果，而断言前面写的是
`await page.waitForTimeout(1800)`。第 2 条更隐蔽：页面还在编译时点击「清空」，点击被吞、
`router.replace()` 没执行，URL 自然还带着 `?user_id=`。

**热态必绿、冷态必红**，所以它会随机出现——这类断言是既有的脆弱点，不是本轮闸门带来的。
修法是把三处固定 sleep 换成条件等待：`waitForFunction` 等搜索框的值、
`locator('[data-record-row]').nth(2).waitFor()` 等第 3 行出现、`waitForURL(/\/admin\/redeem-records$/)`
等 URL 真的去掉参数。改完 `touch` 两个 page.tsx 制造冷编译条件复跑，**70/70**（本轮
`/admin/users` 仍 compile 1007ms，证明是冷态通过）。

### 同一根因的第二例（2026-09-19）：`team-ui-check` 的 toast 断言

`team-ui-check.mjs` 的「单独保存已用流量成功」红过一次（82/83）。dev 日志给出了与上面
完全同类的证据，但这次是**写接口**：

```
 PUT /api/members/1691 200 in 1940ms (compile: 1928ms, render: 12ms)
```

服务端 **200**、库里 `trafficUsed` 已归零（紧随其后的 DB 断言是绿的），
只有 toast 还没渲染出来 —— 而调用点写的是 `waitForTimeout(1500)`。
**判据：DB 断言绿 + HTTP 200 + 只有 UI 观测红 = 观测太早，不是产品错。**
该轮共 5 处断言依赖真实网络往返后数 toast（编辑/删除成员、两个下载开关、同时播放数），
全部换成 `toastShown(text, 60000)` = `toast.waitFor()` 之后 **85/85**。

**删掉 sleep 会暴露一个原本被它掩盖的竞态，必须一起补断言。**
下载开关的 `aria-checked` 由 props 驱动（`onDownloadChanged` → `reload`），
而 toast 是 `await axios.put` 之后**立刻**弹的 —— 那一刻 `reload` 往往还在飞行中。
不等它翻转就点第二次，`toggleDownload(!allowDownload)` 会拿**旧值**再算一遍，
提交的仍是 `true`（开关根本没关），却报红在文案断言上，查不出原因。
所以补了 `switchIs('true')` / `switchIs('false')` 两条正向断言，
它同时覆盖了一条真实产品行为：**写入成功后 UI 必须自己刷新**。

有牙验证（注入-还原，`/tmp/team-toast-selftest.mjs`）：把期望文案改成不存在的字符串 →
点名报红 84/85；把 `switchIs('true')` 改成 `switchIs('false')` → 点名报红 84/85；
还原后复跑 85/85。两个负向都证明断言不是空过。

**⚠️ 自测脚本自己的判定式也会骗人。** 该自测第一版把「全绿」写成
`ratio.split('/')[0] === ratio.split('/')[1]`，而 `ratio` 是 `'85/85 passed'`，
`split('/')[1]` 拿到的是 `'85 passed'` 而非 `'85'`，于是**恒为 false** ——
一次真·85/85 被报成 `SELFTEST FAIL`。规约：**判定式要用锚定正则解析**
（`/^(\d+)\/(\d+) passed$/`），并且改完判定式要用纯逻辑自证三个用例
（全绿 → true、少一项 → false、解析不出 → false），不要靠再跑一轮浏览器来验证。

### 一个被推翻的假设（别再查一遍）

第一反应是「新建 `config/.upstream-blocked` 触发了 HMR 重编译」，因为
`next.config.ts` 的 `watchOptions.ignored` 里没有 `config/**`，而它正是被闸门反复创建/删除的。
为此改过 `next.config.ts` 加 `**/config/*.json` 与 `**/config/.upstream-blocked`。

**这个假设是错的**，两组实验推翻：

1. 新建标记文件后等 8 秒，日志增量 **0 字节**——没有即时重编译；
2. 再请求同一路由，`compile: 1759µs`，与热态 `5ms` 同量级——没有惰性失效。

考虑到 webpack 失效是**惰性**的（标脏要等下次请求才编译），第 1 条本身不足以定案，
所以才有第 2 条。结论：`config/` 不在 watch 范围内，标记文件与 HMR 无关。
`next.config.ts` 已 `cp` 还原（`diff` 确认与改动前一致），**不要重新加那两行**。

## 跑测污染会自我传播：SystemSetting 的「备份-还原」必须带自愈

`telegram-e2e.mjs` / `telegram-ui-check.mjs` 会把 4 个 `tg_*` 键指向本地 Bot API stub，
跑完再还原成「跑之前读到的值」。这个模式有个致命缺口：**一旦还原没执行**
（SIGKILL、OOM、dev server 重启把跑测打断），残留就留在库里；而下一次跑测会把
**残留值当成"原值"备份下来**，再原样还原回去 —— 污染永久驻留，且每轮跑测都
"确认"它是合法配置。

真实后果：dev 库里长期躺着
`tg_bot_token=1:2e9782a2ebca4ca2073e646a`、`tg_bot_username=zz_e2e_bot`、
`tg_api_base=http://127.0.0.1:64899`、`tg_webhook_secret=...`（全是 stub 夹具值），
于是 `/api/admin/notify` 的 `channelReady.telegram` 变成 `true`，
`user-lifecycle-e2e` 的「Telegram 未配置」断言连锁失败。
备份库的时间线也对得上：`backups/emby-2026-09-14T11-56-*` **没有**这 4 个键，
从 `20-37` 那份起**每份都有** —— 正是某次崩溃后开始传播。

**判据（真实生产配置绝不可能满足，所以误伤面为零）**：

- `tg_api_base` 指向 `127.0.0.1` / `localhost` / `[::1]`；
- `tg_bot_username` 是夹具机器人名（`zz_e2e_bot` / `zz_ui_bot`）。

命中即认定 4 个键都是残留。修法固化在共享工具 `scripts/lib/telegram-settings.mjs`：

- `captureTelegramSettings({ readValue, deleteKey })`：捕获时**先自愈** ——
  当场 `delete` 掉残留并把 `saved` 记为 `null`，这样「还原」等价于「删除」，
  且脏窗口被压到最小（不是等跑完才清）；
- `installTelegramSettingsGuards(restore, { asyncTeardown })`：`exit` +
  `SIGINT/SIGTERM/SIGHUP` 三处兜底，`once` 标记保证幂等（`process.exit()` 不跑
  `.finally()`，信号更是直接终止，所以三处都得挂）。`asyncTeardown` 用于关
  浏览器/stub —— `process.on('exit')` 跑不了异步，它只在信号路径上等待。

**写新跑测脚本时的规约**：任何「改 SystemSetting → 跑 → 还原」的脚本，
都不要自己实现备份/还原，接这个 helper（或照它写：捕获时判残留、还原挂信号兜底）。
另外注意：**别的脚本也可能把你依赖的键备份成原值** —— `user-lifecycle-e2e`
断言「Telegram 未配置」，所以它必须自己把 `tg_*` 显式置空并接管还原，
否则库里残留会让它假红（这条已修）。

负向验证做过 3 例（植入假残留看是否被清、植入"像真实生产"的配置后 SIGTERM 看是否
完整还原、单测信号路径看 teardown/restore 是否各调一次），全部通过。

**第二个失效模式（2026-09-19）：`once` 幂等闸门不能装在还原函数身上。**
`auth-throttle-e2e.mjs` 的 `restoreSettings()` 里带了 `if (settingsRestored) return;`
（本意是让信号路径与正常路径只还原一次），而脚本**中途**也调了一次它做"先清场"
—— 闸门当场落下，结尾那次真正的还原**整个变成空操作**。后果很隐蔽：
`cleanup()` 照常删账号、清计数器，看起来收尾跑完了，但 3 个开关键
（`enable_login_attempt_limit=true` / `count=3` / `lockout_duration=30`）留在库里，
下一轮 verify 就可能因为莫名的 429 而红。

规约：**幂等闸门只保护"清理"，不保护"还原"**。需要中途清场就单独拆一个无上闩的
`applySnapshot()`，`restoreSettings()` 只是它 + 闸门。判断有没有中招的办法：
收尾断言要直接查库里的键集，而不是相信函数被调过 —— 该脚本的
「设置行已还原成跑之前的状态」正是这条，它当场把 bug 暴露成 `[]` 之外的残留。

同理，**中途清场绝不能占用收尾还原的语义**：脚本开头那次清场如果上了闩，
就等于宣布"库已经是干净的了"，而实际上后面每个阶段还会自己写开关。

## 客服工单（自研模块，上游不提供）

上游 63 条路由的 manifest 里没有 `tickets`，chunk 快照里也搜不到「工单」二字——**工单是我们自己加的业务**，复刻清单里没有对应物。所以这一节记录的不是「和上游的差异」，而是我们自己定的**线程语义与不变量**；视觉语言沿用已复刻的上游/后台风格，改这块之前先读完本节。

**页面与组件归属**：成员侧 `components/user-center/UserSupportPage.tsx` 同时服务 `/user/help/support` 与 `/user/help/tickets`（两条路由是同一个组件，别只改一条）；客服侧 `app/admin/requests/page.tsx`。服务端逻辑集中在 `lib/tickets.ts`，前端类型口径在 `lib/ticket-types.ts`。**用户中心组件不能 import `lib/tickets.ts`**（Prisma 会被拖进浏览器 bundle），两边通过 `lib/ticket-types.ts` 对齐字段。

**数据模型**：`Ticket`（权威首帖 `content` + 兼容用的 `reply` 镜像 + `status` + `lastMessageAt` + `userUnread`/`adminUnread` + `closedAt`）与 `TicketMessage`（`ticketId`/`authorRole`/`authorName`/`content`/`createdAt`）。状态只有三值 `open`/`replied`/`closed`。

### 六条不变量（改这里之前先读）

1. **工单行与首帖同生同灭**。`createTicket` 在**同一个事务**里写 `Ticket` 与第一条 `TicketMessage`（`createdAt` 取工单的 `createdAt`）。分开写会出现「列表里有标题、点开是空的」——正是本项目反复清理的那类伪空态。
2. **裸 INSERT 的种子/历史行由 `threadOf` 合成时间线**。迁移之后仍可能有直接写库的工单（`load-failure-check.mjs` 就是用裸 INSERT 造数据的）。`threadOf` 在发言表为空时从 `content`（+ 旧 `reply`）合成两条：首帖 `id: 0`、客服回复 `id: -1`，都带 `synthetic: true`。**合成分支不是清理不干净的历史包袱，而是必要兜底**，删掉它这些工单就会「点开是空的」。同时 `appendMessage` 有**首帖自愈**：发言表为空时先把 `content` 落一行（有 `reply` 也一起落，放在首帖之后 1ms 保证正序），再写本次发言，否则追加一条会让建单首帖从时间线里永久消失。
3. **未读按观看者侧走**。`userUnread` = 「客服回复了成员还没看」，`adminUnread` = 「成员发言了客服还没看」。只在**对方**发言时置位、在**自己**发言时清掉自己那侧，读详情时 `markRead` 只清**本侧**（成员读清 `userUnread`、客服读清 `adminUnread`），否则两侧红点会互相清或者自己长出来。关单时两侧未读一起清（单子都不看了，留红点只会误导）；重开时按发起人把未读交给对方。
4. **后台 stats 与列表筛选解耦**。`GET /api/admin/tickets` 的 `stats`（total/open/replied/closed/unread）**始终按全站工单算**，不跟随 `status`/`unread`/`query` 筛选，只有 `list`/`total` 跟随。否则「未读 3 条」这类数字会随当前筛选漂移，客服看到的待处理量就不可信了。列表排序固定 `[{ adminUnread: 'desc' }, { lastMessageAt: 'desc' }, { id: 'desc' }]`（未读优先）。未知 `status` 值按 `all` 处理而不是报错——筛选器不该让页面 500。
5. **发言限流 1s、关单后禁言、状态只能 closed/open 互转**。`MIN_MESSAGE_INTERVAL_MS = 1000`（挡连点与脚本空转）、`MESSAGES_PER_TICKET_LIMIT = 200`（防刷接口把线程撑成无限长）、关单状态下发言抛 `TicketClosedError`、`status` 已是目标值时返回 409「工单已处于该状态」。三个异常类（`TicketClosedError`/`TicketThrottledError`/`TicketFullError`）映射到 **409 / 429 / 409**，工单不存在映射 **404**——分开抛是为了让路由给出不同状态码，而不是都变成一句「更新失败」，客服需要知道到底是单子没了还是被关了。重开必须回到 `open`（重新等客服处理），**不是**回到上一个状态。
6. **列表预览的 `lastMessage.content` 截断 120 字**（超出补 `…`）。裸种子行没有发言记录时由 `syntheticLastOf` 按同一口径合成预览（有 `reply` 就算两条、预览取回复），保证列表列和详情时间线不打架。

### 契约与验证

响应约定跟本项目其余接口一致：列表 `{ list, total, page, pageSize, stats }`（同 `/api/admin/redeem-codes`），失败 `{ error }` + 4xx（前端用 `errorMessage` 直接取后端原话，不改写、不猜测）。文案限制沿用旧接口口径：标题 2-80、正文 5-2000（`TICKET_TITLE_MIN/MAX`、`TICKET_CONTENT_MIN/MAX`）。

`scripts/ticket-e2e.mjs` **101/101** 覆盖上述全部不变量；`verify.mjs` **176/176** 含 6 条工单保护断言（未登录 GET 两个 `999999` 详情端点 + 未登录 POST/PUT × support/admin × `999999`）与 `/admin/requests` 页面；`load-failure-check.mjs` **64/64** 的工单段专门盯第 1、2 条（500 时必须给失败占位与点名横幅，**不得**谎称「暂无工单」）。

### 两处已修的对比度坑（属同一类问题，别回潮）

- `UserSupportPage.tsx` 的提示文案原本写成 JSX `{TICKET_TITLE_MIN}-{TICKET_TITLE_MAX}`，`-` 会被切成**独立文本 run**，亮色下实测 ratio 2.84。改成单个模板串（`` {`标题 ${TICKET_TITLE_MIN}-${TICKET_TITLE_MAX} 字，描述至少 ${TICKET_CONTENT_MIN} 字。`} ``）。**教训**：JSX 里用表达式拼出的短连接符是 theme-sweep 的独立采样对象，写文案时优先用模板串。
- `app/admin/requests/page.tsx` 的空态原本在外层包裹挂 `opacity-60`，亮色下「暂无工单」ratio 2.27。改为图标 `opacity-70` + 文字 `text-gray-600 dark:text-gray-300`（**不要靠整块降透明度来"柔化"空态文字**）。

## 备份留存 `/admin/backup`（自研后端，上游不提供）

上游明确**不留存代理商的客户数据**，所以本地 SQLite（`prisma/dev.db`）就是唯一权威副本。这不是上游页面，复刻清单里没有对应物，但它决定了其余所有功能的数据安全，因此单独立节。

**端点与错误码契约**（本轮修正）：`GET/POST/DELETE /api/admin/backup`、`GET/POST /api/admin/backup/config`、`POST /api/admin/backup/restore`。原先所有失败都被三个 route 的 `catch` 统一吞成 **500**，包括「文件名非法」这种纯客户端错误。现在 `lib/database-backup.ts` 导出 `BackupError(message, status)`，语义按 HTTP 分层：

| 状态 | 触发 |
| --- | --- |
| 400 | 文件名不符合白名单正则（含 `../../etc/passwd` 一类穿越尝试） |
| 404 | 文件名合法但该备份不存在（删除 / 恢复） |
| 409 | 备份的 SHA256 与自身元数据不符（恢复时拒绝换库） |
| 500 | 真正的机器故障（磁盘、sqlite3 不可用、integrity_check 失败） |

`restore` route 现在在 `prisma.$disconnect()` **之前**调用 `assertValidBackupFilename()`：非法文件名不该先把共享连接拆掉再重建。

**WAL 边车（潜在静默损坏，已修 + 已证伪）**：`restoreDatabaseBackup` 用 `fs.renameSync(stagedPath, DB_PATH)` 换库，但换库前没有清理 `dev.db-wal` / `dev.db-shm`。当前 `journal_mode = delete`，所以两个边车文件不存在，侥幸安全；一旦将来切到 WAL，残留的边车会让 SQLite 把**旧库的日志重放到新库上**，恢复表面成功、数据实际错乱，且不会报错。修法：换库前 `checkpointLiveDatabase()`（仅当 `-wal` 存在时跑 `PRAGMA wal_checkpoint(TRUNCATE)`，best-effort，第二个连接占用时失败也不致命——pre-restore 安全快照本来就走 SQLite 在线备份 API，已包含未落盘的已提交事务）+ `removeJournalSidecars(DB_PATH)`；`finally` 里也清理 staged 文件的边车。

这条修复在生产配置下**永远不会执行**，所以浏览器检查覆盖不到它，`scripts/backup-wal-restore-check.mjs`（**14/14**，约 1s，无浏览器、无网络）用一次性 scratch 目录重建了这个危害：建 WAL 库 → 写 V1 → 备份（只含 V1）→ 写 V2（只在 journal 里）→ 趁连接打开时快照三个文件并重建成「非正常关机留下的陈旧边车」状态 → **再开第二个句柄**（关键：否则 pre-restore 的 `.backup` 会自行 checkpoint 掉 WAL，危害就被掩盖了，这正是它手工测试从没暴露的原因）→ 恢复。

脚本在**同一次运行里跑两个变体**，这才是断言可信的原因：对照组（真实源文件减去那两行清理）必须复现损坏，真实代码必须不复现。实测结果：

| | 对照组（修复前） | 修复版 |
| --- | --- | --- |
| 恢复后 `Marker` 表 | **`["V1","V2"]`** ← 应为 `["V1"]`，旧库 journal 被重放到新库上 | `["V1"]` ✓ |
| `-wal`/`-shm` 是否被清理 | 否 | 是 ✓ |
| `PRAGMA integrity_check` | **`ok`** ← 损坏是完全静默的 | `ok` |
| pre-restore 安全快照 | `["V1","V2"]` | `["V1","V2"]` ✓（V2 仍可追回） |

对照组里 `integrity_check` 依然报 `ok` 是这条 bug 最危险的地方：换库后的文件本身结构完好，错的是**内容**，任何完整性校验都发现不了。两个变体都保留了安全快照，说明差异只在边车处理上。harness 把被测源码复制进 scratch 并把 `cwd` 指到那里，模块内所有 `process.cwd()` 派生路径（`prisma/dev.db`、`backups/`）因此都落在沙箱内，**真实库完全没被触碰**（跑后复核：User 203 / SystemSetting 29 / MediaItem 254、`journal_mode=delete`、integrity ok、备份仍 9 个、`config/backup.json` 原值）。

**恢复语义**：`restore` 先校验 SHA256 与 `PRAGMA integrity_check`，再生成 `pre-restore-*` 安全快照（可用，可回滚），然后经 SQLite 重新导出成自包含的 staged 文件、二次 integrity_check，最后 rename。`backups/audit.jsonl` 逐条记录 `created/deleted/restored/restore_failed`（含 `actorId`）。恢复后管理员会话仍有效（token 在 JWT 里，不在被替换的库里）。

**⚠️ 自动化测试的两条硬规则**（`scripts/backup-retention-check.mjs`，**39/39**）：

1. **`/api/admin/health` 会真连上游**。页面挂载时并发拉 list + config + health，而 health 的三个探针（`checkUpstream` 走 `uhdClient.warmUpToken()` + `getMembers`、`checkTeamTraffic`、`checkCustomerMirror`）是服务端真实请求。脚本必须 `page.route('**/api/admin/health')` 用 mock fulfill 掉（顺带断言 5 个健康瓦片标题都渲染），否则每次跑备份检查都会用真实账号登录上游。
2. **`POST /api/admin/backup/config` 会触发调度器重载**，而 `reloadBackupService()` 的补跑分支（`now - lastBackup > intervalHours`）调用的是 `performBackup({ syncFirst: true })` —— 它会 `syncUpstreamMembers()`，**又是真连上游**。所以配置往返只 POST `enabled:false`（关闭时 `initBackupService` 只清 timer，不排程）；恢复原配置由 `restoreConfig()` 守卫，当排程余量不足 20 分钟时先把 `lastBackup` 前移再写回，避免补跑触发。

因为第 2 条的泄漏发生在 **Node 服务端**，浏览器层的 `upstreamHits` 监听根本看不见它，所以脚本用**双重闸门**：浏览器请求断言 + 扫描 `/tmp/panel-dev.log` 新增段里的 `Pre-backup sync|Missed schedule|uhdnow\.com|/owner/member`。

**SQLite 句柄的坑**：恢复按 inode 替换 `dev.db`，测试脚本若在模块顶层持有一个长命 `DatabaseSync` 句柄，恢复后它会**继续读那个已被 unlink 的旧文件**（断言恒真、假绿），而且持有句柄可能阻塞 rename。脚本因此一律 `withDb(fn)` 短开短关，既保证读到最新 inode，也保证触发恢复时没有锁被持有。

**核心断言是真实往返**，不是「文件出现了就算备份成功」：插入 `SystemSetting` 标记行 → UI 立即备份 → 删掉标记行（模拟数据丢失）→ UI 恢复 → 标记行必须回来。另覆盖删除流程（文件 + 元数据 `.json` 都消失、audit 有 `deleted`、列表不再出现）、设置落盘与读回、弹窗重开回显持久值，以及未登录 4 端点全 403。

## `/stream/play` 亮色「无消失的文字」：`--scrim` 不翻转 + `@theme inline` 烘值

theme-sweep 的像素法在 `/stream/play?media=m-0001` 亮色下报「涂洋红也不动」——不是文字没画，是**深色墨压在没翻转的黑渐层上**，字与底同暗，像素差为零。根因两层：① `--scrim` 在 `.light` 下**故意不翻转**（播放器舞台双主题必须黑，`globals.css` 只定义 `--scrim: #000`）；② Tailwind v4 的 `@theme inline` 把色值**烘进 utility**，祖先上重定义变量到不了 `from-scrim/90` 这类渐层工具类。于是 `PreplayScreen` 里字面写的 `from-scrim/90 via-scrim/35`、`bg-scrim/30`（chip）、硬编码黑 text-shadow 在亮色下全保持黑，而文字 token 翻成了深色 `#151821`。

修法沿用库页 hero 的 `--lib-hero-shade-*` 配方（**深色逐值保持上游一致，只给亮色另开一套**）：`globals.css` 在 `.media-service-shell` / `.light .media-service-shell` 下新增 `--lib-preplay-floor-strong/mid`、`--lib-preplay-ceiling`、`--lib-preplay-chip(-border)` 变量与 `.lib-preplay-floor/ceiling/chip/title/version` 类；深色 = `rgba(0,0,0,.9)/.35/.6/.3` + 白边 + 黑阴影，亮色 = `rgba(241,243,246,.94)/.5/.6` + 白 chip 底 `rgba(255,255,255,.62)` + 深边 + 白 halo 阴影。`components/media-service/StreamPlay.tsx` 的 5 处字面色（两层渐层、h1 与 version 的 text-shadow、chip、`PreplaySkeleton`）全部换成这些类。**`StreamPlay.tsx:240` 的 `bg-scrim` 播放器舞台保留不动**——双主题黑舞台是设计，不是 bug。诊断实测：light wash 翻浅色、chip 白底、阴影白色；dark 值与改前逐值相同（无回归）。

**同类排查口诀**：任何「舞台必须黑、文字要跟主题」的组件都不能直接写字面 scrim 渐层；先问「这块黑是舞台还是文字底？」，文字底一律走成对变量。

## 窄字形（`·` 分隔符）的对比度判定：像素法会误伤，声明色才是真值

`/stream/movies`、`/stream/series` 亮色下 `·` 分隔符（3px 宽）曾被像素法报 3 处 WARN：字形太窄，抗锯齿把墨摊到不足 `THIN_INK_PIXELS`，量出的 ratio 失真。修法（`scripts/theme-sweep.mjs` 的 `analyze()`）：细字形判定从 `changed < THIN_INK_PIXELS` 扩为 `changed < THIN_INK_PIXELS || run.w <= 4`，且**窄字形一律用声明色**（`getComputedStyle` 的 color 对实际背景合成）进 HARD/SOFT 判定（`eff = declared ? declared.ratio : m.ratio`）。实测 `·` 声明色 4.78:1 达标，WARN 清零；真洗白的细线仍会 FAIL（声明色合成同样过不了）。

## settle 必须带「骨架清零」门（冷编译 6.3s 会骗过文本稳定性）

`settleContent()` 原先只看 `document.body.innerText` 长度连续稳定。实测 dev 冷编译时数据接口 `/api/stream/movies/m-0001` 耗时 **6.3s**，骨架文本在这期间是**稳定**的，旧 settle 在 1.5s 就宣布落定，量到 8 runs 的骨架态。修法：稳定性计数加条件 `stable = (n === prev && bones === 0) ? stable+1 : 0`，骨架选择器 `SKELETON_SELECTOR = '.lib-skeleton, .lib-skeleton-soft, .skeleton, [data-skeleton]'`。**故意不含 `.animate-pulse`**：REC 红点、`/unsubscribe` live 点、`/user` 自动续费点是永久脉冲元素，含了会空转到 deadline。

## 扫描覆盖反逃逸闸门：`scripts/lib/app-routes.mjs` + `--coverage-only`

两个 sweep 的页面清单是手写的，新增路由不会自动进清单——漏扫是静默的。`scripts/lib/app-routes.mjs` 扫 `app/` 目录生成全量路由集，与清单做差集；`--coverage-only` 模式只跑这个差集断言（秒级、无浏览器），清单漏路由即红。负向验证：临时把一条路由从清单注释掉，`--coverage-only` 立即报红。

**`verify.mjs` 已把它收为秒级前置**（`runCoveragePreflight()`，`coverage` 组 2 条断言）：在全部 HTTP 检查之前 `execFileSync` 跑两个 sweep 的 `--coverage-only`，漏扫不再等整轮跑完才暴露。`--coverage-only` 在获取上游闸门**之前**就 `process.exit(0)`，不碰 `config/.upstream-blocked`，与 verify 自己的闸门无冲突。FAIL 的 detail 只取 stderr 里 `Error:` 行与其 `- ` 路由行（栈尾与 `Node.js v22` 行无信息量），负向验证实测直接点名 `- /user/team`。当前口径：routes=63 covered=56 exempt=7。

## 响应式薄页下限：`MIN_TEXT_OVERRIDES` 的第二个用例

继 `/admin/login`（60）之后，`/stream/favorites` 与 `/stream/play?media=m-0001` 各设 **80**：两页天生视觉重、文本轻（mobile 实测 98 / 93 字符：收藏页 = 标题+统计+三 tab+单卡+底栏；播放页 = 海报舞台+返回+播放钮+底部标题块与 chip），已对 390/tablet/desktop 三档目视确认画齐（`/tmp/responsive-sweep/user_stream_favorites-390.png`、`user_stream_play_media_m-0001-390.png`）。80 仍紧到骨架态会触发（壳导航仅 54–60 字符）。**带 query 的 path 要带 query 做 key**（`floorFor` 精确匹配，清单里是 `/stream/play?media=${MOVIE_ID}`）。同时 `WRITE_BASELINE` 的「文本量偏低请人工确认」WARN 对 `MIN_TEXT_OVERRIDES` 里的路由**跳过**：override 本身就是那次人工确认的记录（注释里写明目视结论与实测值），否则每轮录基线都重复报警。

## 跑测脚本的环境变量名是安全边界：`PANEL_ADMIN_*` 属于常驻账号

`responsive-sweep.mjs` 曾把**一次性种子 admin** 的环境变量名写成 `PANEL_ADMIN_USER`（`verify.mjs` 等脚本用它指常驻 admin `zz-admin-ui`）。后果：带 `PANEL_ADMIN_USER=zz-admin-ui` 跑一次 responsive-sweep，`cleanup()` 在退出时 `dropUser(ADMIN_USER)` **把常驻 admin 从库里删掉**，下一轮 `verify.mjs` 登录 401、鉴权检查整段跳过（90/91 假残）。修法两层：① 种子 admin 改用专用名 `SWEEP_ADMIN_USER/SWEEP_ADMIN_PASS`（默认 `zz-resp-admin`）；② 模块顶层与 `cleanup()` 各加一道 `PROTECTED_USERS`（`zz-admin-ui`、`zz-speed-ui`、`zz-speed-noplan`、`Tannel`）护栏，命中即 throw——让「指错名字」在危害发生前致命。**口诀：会删数据的脚本，其种子名绝不能与常驻夹具共用环境变量或字面量。** 丢失的 `zz-admin-ui` 行已从 `backups/emby-2026-09-18T06-43-40-676Z.db` 整行恢复（id 748、role admin、bcrypt 哈希原样），恢复后 `verify.mjs` **176/176**。

## 多语言（自研能力）：范围、口径与残留检测

上游 `uhdnow.com` 是**中文单语站**，全站没有语言切换。五语（`zh` / `zh-TW` / `en` / `ko` / `ja`）是用户点名要保留的自研功能，因此这一节没有"上游真值"可对照，只有我们自己定的口径。

**词表落点**：`locales/dictionary.ts`（全站共享外壳与公共面）、`locales/media-copy.ts`（片库/播放器/测速）、`locales/team.ts`（团队管理 197 键 × 5 语）、`locales/media-requests.ts`（求片模块 242 键 × 5 语）、`locales/invite.ts`（邀请返利）、`locales/security.ts`（安全中心）、`locales/support.ts`（客服工单）与 `locales/subscription.ts`（订阅套餐与记录）。这些表都是 `Record<Locale, …>`，键集必须五语相等——`scripts/locale-sweep.mjs` 的静态阶段把它当硬断言，任何新键漏一种语言会立刻变红，不会等到用户切换语言才发现。

**已接线范围**：公共面外壳（`Header` / `Footer`）、账号页（登录/注册/找回密码，走 `app/pub/form-copy.ts` + `PublicAccountShell` 的私有五语表）、用户中心**外壳**（`#user-sidebar` 侧栏分组与导航、`.user-topbar`）、片库外壳（`header` / `.stream-tabbar`）、`/docs`（`PublicDocs.tsx` 的 `docsCopy`）、`/unsubscribe`（`UnsubscribePanel.tsx` 的 `unsubscribeCopy`，2026-09-18 接线，zh 值与旧硬编码逐字节相同以免动主题/响应式基线）。用户中心正文已完成：`/user/help/announcements`（公告页，五语 50/50）、`/user/subscription/records`（订阅记录页，五语 50/50）、`/user/fund-orders`（资金明细页，五语 50/50）、`/user/redeem`（兑换页）、`/user/help/tutorial`（教程列表页，两页合计五语 72/72），`/user/security` 安全中心全页（五语 `securityDictionary` 250 个叶子，`UserSecurityPage` / `ActiveSessions` / `Passkeys` / `Authenticator` / `TelegramBind` / `TelegramGuideBanner` 均已显式接入），以及 `/user/team` 团队管理全页（五语 `teamDictionary` 197 个叶子，成员表格、套餐卡/空态、创建/编辑/移除成员弹窗、有效期控件、同时播放数弹窗与结算向导均已显式接入）。资金明细页的订单类型与状态使用显式映射表（未知值回退显示原始字符串），不能再用 `t(\`fo_type_${type}\`)` 模板拼接——字典缺失时 `t()` 会返回 `undefined`，页面显示空白。同一坑在兑换页的卡密类型上复现，已改为 `TYPE_LABEL_KEYS` 常量映射；**类型/状态这类来自数据库的枚举值一律用映射表 + 原始值回退，禁止模板拼接字典键**。日期展示统一走 `lib/locale-date.ts`（zh→zh-CN、zh-TW、en-US、ko-KR、ja-JP），不要各处硬编码 `toLocaleString('zh-CN')`。

**未接线范围（已知待办）**：用户中心已登记页面的正文、Toast、弹窗和空态均已接入五语；后台（实际外部路径由 `site-config.admin_path` 决定，内部仍为 `app/admin/*`）**有意保持中文单语**，并且菜单里不渲染语言切换器。教程/公告正文、教程分类等来自数据库的内容属于运营录入数据，不经过界面词表，展示原值是有意行为。残留检测的正文断言仍采用 `WIRED_BODY` opt-in，而未登记的动态内容或新页面不会自动获得正文断言，因此新增页面必须同步登记（见下）。

**`<html lang>` 的竞态（已根治）**：布局里 `lang` 只能硬编码 `zh-CN`（请求里没有 locale 信息），`LanguageContext` 原先在 `useEffect` 里改它，即 hydration **之后**。后果有二：① 读屏软件在首帧就按中文选语音；② 自动化脚本在 `networkidle` 之后采集，可能读到还没被替换的 SSR 中文外壳，报出假"未翻译"。修法是两段：`app/layout.tsx` 的 `<head>` 内联脚本在首帧前把 `localStorage.site_locale` 写进 `lang`（与 `next-themes` 处理主题 class 同一手法），`LanguageContext` 改用 `useLayoutEffect`（SSR 下回落 `useEffect` 以免告警）并在挂载拍跳过第二个 effect——挂载时 `locale` 还是 SSR 占位 `'zh'`，无条件写入会把内联脚本设好的值抹回 `zh-CN`。

**残留检测为什么只扫外壳 + opt-in 正文**：`locale-sweep` 的"冻结中文"断言（跨五语字面相同 + 含 CJK + 不在白名单 = 没走翻译）默认只扫 `SHELL_SELECTORS` 命中的壳，绝不整页扫。原因是用户中心正文仍有部分尚未接线，整页扫会淹掉真信号：已知未接线文案会把新出现的真回归埋没。已接线页面通过 `WIRED_BODY` 显式 opt-in：登记 `selector` 与该页稳定的可见 `keys`，脚本会在五语下逐个断言键值已渲染，未登记的正文保持不扫；`/user/security` 已登记首屏稳定键（操作型弹窗的瞬时态不放入首屏断言），`/user/team` 已登记无套餐空态与成员表格稳定键（套餐卡由有套餐的 `team-ui-check` 覆盖）。**新增页面必须同时登记 `WIRED_BODY`，否则该页正文回归是静默的**。白名单 `SHELL_ALWAYS_SAME` 逐条带理由（品牌名 `视屿影业`/`视屿`/`影业`/`视`，语言自名 `简体中文`/`繁體中文`/`日本語`——后者按惯例写目标语言文字，故 `en` 也有 CJK 白名单 `CJK_ALLOWED.en=['language']`）。

**zh-TW 简体字检测必须冻结基线**：`learnSimplifiedOnly()` 从 zh/zh-TW **等长对位**里学简体专用字，关键是要剔除在 zh-TW 语料中出现过的字（否则 `站`/`在`/`系` 这类两脚本通用字全部误报）。简体专用字基线冻结在 `scripts/locale-sweep-baseline.json`，`WRITE_BASELINE=1` 重新生成。**不能每次重新学**：照抄 zh 的 zh-TW 串会把自己的简体字加进"已见"集合从而自我豁免——检测器恰好在最需要触发的时候变弱。基线里同时记 `zhTwIdenticalRatio`：字典 **53/384**、media-copy **32/176**、security **14/250**、team **28/197**，供人工复核。

**日语不是"照抄汉字"**：`JA_SAME_OK` 白名单只放真正合法的日文词（字典 `month`/`year`，media-copy `人物`/`取消`），其余与 zh 同值的 CJK 串一律红。

**跨语言差异检查是词汇无关的兜底**：外壳的 runs+attrs 排序签名在非 zh 语下不得与 zh 全同。它覆盖了词表私有的壳（`docsCopy`、`controlsCopy`、`unsubscribeCopy`）——那些壳 `expectedFor` 返回空数组，没有可对照的模块级真值，全靠这条。

**正例期望值要区分登录态**：`components/Header.tsx:454-455` 的主 CTA 是 `loggedIn ? t('nav_enter_dashboard') : t('nav_join')`，所以 `expectedFor(path, locale, loggedIn)` 必须带第三参；`loggedOut` 组断言 `nav_join`，成员/管理员组与切换器往返段（那时 admin cookie 还在）断言 `nav_enter_dashboard`。少传这个参数会产生 30 条假红。

**settle 必须带 hydration 门**：等 `lang` 正确不够（内联脚本让它在首帧就对），必须等"非 zh 语的外壳签名 ≠ zh 签名"——SSR 外壳本身就是 zh 外壳，签名仍相同即证明 locale 还没应用。这个门同样是词汇无关的，因此对私有词表的壳也有效。dev 模式下 hydration 可能远晚于 `networkidle`，没有这道门就会周期性假红。后台壳跳过这道门（中文单语，"与 zh 相同"就是它的正确状态），否则每个 locale 白等 10s。

**死键**：字典有 49 个键无消费者（含 `copyright`——`Footer` 用自己的五语表）。留着不影响正确性，但清理时要连五个语言一起删，否则键集相等断言会红。

## 求片模块五语验收（2026-09-21）

求片是成员中心里结构最杂的一串：提交页、个人请求、请求广场、限制管理（求片限制 / 用户限制）和议题详情，共用同一套枚举、Toast 与弹窗。它们原先各自硬编码中文，切换语言只翻译外壳，于是「切到 English 后正文还是中文」在单语审查里根本看不出来。

**词表**：新增 `locales/media-requests.ts`，`mediaRequestsDictionary` 242 个叶子 × 五语，`zh / en / zh-TW / ko / ja` 键集由 TypeScript 的 `MediaRequestsDictionary` 类型强制相等——漏一种语言是编译错误，不是运行时才发现。页面通过 `context/useMediaRequestsCopy.ts` 取当前语言。

**枚举不许模板拼键**：状态（待处理/处理中/已完成/已拒绝）、请求类型（求片/追新/资源反馈）与处理记录的 `to_status` 都来自数据库，键名由运行时字符串拼出来。若写 `copy[\`mr_status_${status}\`]`，遇到未知状态会返回 `undefined` 并渲染空白。这些位置统一改成「常量映射表 + 原始值兜底」，与资金明细、兑换页同一口径。

**快捷回复存 key 不存文案**：管理端的常用回复原先把中文正文写进 `localStorage`，用户切换语言后回复内容仍是中文。现在只存 `mr_reply_*` 键，渲染时才按当前语言取词。

**日期跟着语言走**：限制到期时间与议题时间不再硬编码 `zh-CN`，一律用 `lib/locale-date.ts` 的 `localeDateTag(locale)`；TMDB 搜索请求的 `language` 参数同步传当前 locale，不再固定中文。

**扫描器接线**：`scripts/locale-sweep.mjs` 把 `media-requests` 纳入五项硬检查——五语键集一致、与 zh 同值必须在白名单、`en`/`ko` 不得含 CJK、`ja` 不得照抄 zh 汉字词、`zh-TW` 不得混入简体字；并向 `WIRED_BODY` 登记六条路由（提交页、`mine`、`plaza`、`title-blocks`、`user-restrictions`、`topics/:topicID`），使正文回归不再静默。限制管理两条路由在普通成员账号下渲染的是 `mr_no_access` 权限门禁，断言与真实可见文案一致。

**验证**：`nice -n 15 node scripts/locale-sweep.mjs --static-only` **113/113**；`ONLY='media-requests' nice -n 15 node scripts/locale-sweep.mjs` **250/250**（6 页 × 5 语 + 切换器往返，`routes=63 covered=56`）；`npx tsc --noEmit` 0 错。按发热约束未重启 5001、未跑全量 `verify.mjs`。

## 交互型表单要等「React 已接管」，不是等「节点存在」

`waitFor` / `waitForSelector` 只能证明**服务端 HTML 里有这个节点**，证明不了
hydration 已完成。对纯读页面这只是晚一点读到 SSR 值（上一节的 locale 门管这个）；
对**可交互表单**后果完全不同，2026-09-19 在 `scripts/auth-throttle-e2e.mjs`
的浏览器段一次撞上两种假红：

1. **水合前的 `fill` 会被刷掉**：`/login` 是受控组件（`value={username}`），
   水合时 React 用 state（`''`）覆盖 DOM 里的值。于是提交时字段是空的，
   `app/api/auth/login/route.ts` 按"格式错误"回 **400**（不是 401），
   而 400 走的是**参数校验分支，不计失败次数** —— 锁定阈值永远达不到，
   表现为「第 1 次 400、第 4 次仍是 401 而不是 429」。
2. **水合前的 `click` 会触发原生表单提交**：那时 `onSubmit` 还没挂上，
   浏览器执行默认行为 → **GET /login 整页跳转**。dev 日志里能看到那次
   `GET /login 200`。`waitForResponse` 等的是 POST，永远等不到，60s 超时。

**门用什么信号**：React 在 hydration 提交时才给 DOM 节点挂 `__reactProps$*`，
所以「form 节点的 props 里已经有 `onSubmit` 函数」是**确定性**信号，
比 `networkidle`（dev 下水合可能远晚于它）、`waitForTimeout(1100)`（碰运气）、
「出现一个可点按钮」（证明不了 handler 已绑定）都可靠。实现在
`scripts/auth-throttle-e2e.mjs` 的 `awaitLoginFormHydrated()`：

```js
await page.waitForFunction(() => {
  const form = document.querySelector('form.public-account-form');
  const key = form && Object.keys(form).find((k) => k.startsWith('__reactProps$'));
  return Boolean(key && typeof form[key]?.onSubmit === 'function');
}, undefined, { timeout: 60000 });
```

**同一条门的两个变体**：

- **异步数据页**（后台设置页）：`aria-checked` 来自 `GET /api/admin/site-config`
  的响应，到达前读到的是**未加载的默认值**（`false` / 空串）。门要等
  **那个响应到达**（`gotoAdminSecurity()` 先挂 `waitForResponse` 再 `goto`），
  而不是等值变成期望值 —— 否则门本身就把断言做废了。
- **响应谓词要带方法**：`waitForResponse((r) => r.url().endsWith('/api/auth/login'))`
  会匹配到导航请求本身（`GET /login`）。一律加 `r.request().method() === 'POST'`。

**顺带一条：故意的失败响应要容忍，但不能整类放行**。本段故意提交错误密码，
Chromium 会把每个 401/429 也记成一条 console error
（`Failed to load resource: the server responded with a status of 401`）。
仓库里多数脚本直接 `filter` 掉这类噪声 —— 但那样过滤器就空转了。
`auth-throttle-e2e` 的做法是**记账**：`response` 监听里数出自己造成的
401/429（`expectedAuthFailures`），最后断言 console 噪声 `> 0 且 <= 该值`，
并要求除此以外一条都不许有。噪声为零时它会红（说明门白装了）。

## 定位器：`role="alert"` 不唯一、后台卡片没有稳定标识（4 个同类假红）

2026-09-19 `scripts/email-policy-e2e.mjs` 首轮的 3 个 FAIL + 1 个 60s 超时崩溃
**全部是脚本自身缺陷**，产品代码经核实无错。四条都属"选择器写得太乐观"，
下次照抄这段会再踩一遍，所以记在这里。

**1. `[role="alert"]` 在整页上不唯一 —— Next 自己就有一个空的。**
路由 announcer `#__next-route-announcer__` 是 `role="alert"` 且 `textContent`
恒为 `''`。不限定范围时 `waitFor` 会在表单错误**渲染之前**就命中它并返回空串，
于是"错误文案"读到空，表现成"i18n 没翻译"的假红（本轮两条 FAIL 同一个根因，
一个英文一个中文，看着像两个问题）。修法：限定到表单内部，并且**元素出现
≠ 文本已写入**，再等一手非空。

```js
const alert = page.locator('form.public-account-form [role="alert"]');
await alert.waitFor({ timeout: 60000 });
await page.waitForFunction(
  () => (document.querySelector('form.public-account-form [role="alert"]')?.textContent ?? '')
    .trim().length > 0,
  undefined, { timeout: 30000 },
);
```

（`react-hot-toast` 用的是 `role="status"`，所以 toast 不是嫌疑犯；别把它当
`role="alert"` 的来源去排查。）

**2. 后台设置卡片没有稳定标识，且"外层容器"不是卡片。**
`app/admin/settings/page.tsx` 里同一类区块的容器 class 并不统一：「频率限制」
那组是 `<div class="space-y-4">`，「注册安全」那组是 `<section class="space-y-4">`。
按 `div.space-y-4` 过滤 → 后者根本匹配不到 → 60s 超时崩溃。而且**就算匹配到，
一个 section 里塞着 4 张卡片、4 个 `role="switch"`**，命中外层等于命中一片开关，
`.first()` 拿到的是「邮箱验证」而不是「Gmail多别名限制」。
正确姿势是从标题文本向上找**最近的含开关祖先** —— 拿到的正是那一张卡片行：

```js
const settingsCard = (page, title) => page.locator(
  `xpath=//div[normalize-space()="${title}"]/ancestor::*[.//button[@role="switch"]][1]`,
);
```

**卡片行 ≠ 区块**：「允许的邮箱后缀」那个 textarea 是白名单卡片行的**兄弟**节点，
不在卡片行里，必须退到 section 级取（该 section 内 textarea 恰好唯一）：
`//div[normalize-space()="邮箱后缀白名单"]/ancestor::section[1]`。

**3. `getByText` 会同时命中 span 与它的祖先。**
警示文案写成 `<p><span>文案</span></p>`，`getByText('文案')` 返回 **2** 个节点
（span + p），于是 `waitFor` 报 strict violation、`count() === 1` 恒为假。
要么 `.first()`，要么显式数内层 `span:text(...)` —— 后者才是"有几条警示"的真值。

**4. 「点一下开关，然后等 `true`」在开关本来就是开的时候是反向断言。**
本段前置把两个开关都设成开，原脚本 `click()` 之后 `until(... === 'true')`，
等于把"点关"读成"点开"，双向一致性根本没测到（而且 `until` 会立刻返回 true，
连等待都没发生）。规约：**测双向就必须走完整圈** —— 关 → 等 `false` → 开 →
等 `true`；收尾还原也别硬点，**读当前 `aria-checked` 决定要不要点**（页面刚刷新过，
硬点有可能把已关的开关又打开）。

**顺带：401 也是公开页的既有噪声。** `components/Header.tsx` 在任何页面都会打
`/api/auth/me`，未登录必然 401，与 `legacy-dashboard-redirect-check.mjs` 的
`noiseFloor` 同口径。白名单要按状态码与既有文案精确写（`/400|401|Bad Request|Unauthorized/i`），
**不许**放宽成 `/\d{3}/` 这种能吞掉真错误的正则 —— 那等于把整条 console 断言关掉。

## 薄页基线会因设计变更过期：`/admin/login` 的 80 → 54

`responsive-sweep` 的文本长度基线是**录那一刻页面真实文本量**的快照，设计一变就过期，而且过期方向可能是"基线比真值大"——这时 sweep 会把**画齐的页面**判成骨架态。2026-09-18 的实例：`/admin/login` 基线 80（15:12 录），16:47 给后台加 `hideLanguageSwitcher`（后台中文单语，见「多语言」节）后，偏好弹层里那五个语言自名（简体中文/繁體中文/English/한국어/日本語 ≈ 26 字符）不再计入 `innerText`，真实值变 54。三档视口稳定报 `textLen=54 < 下限 60`，看起来像回归，实际是基线陈旧。

判定方法：直接探针量真实渲染文本（`document.querySelector('.admin-login').innerText`），并与基线做差——差值恰好等于被移除的语言自名长度，即坐实"设计变更"而非"页面少画"。再用三档截图目视确认页面画齐（`MIN_TEXT_OVERRIDES` 的语义就是"override 即人工目视记录"）。

修法：`MIN_TEXT_OVERRIDES['/admin/login']` 60 → 40（灾难态——只剩标题+副标题+返回链接——约 20-25 字符，40 在它之上、真值 54 之下），`WRITE_BASELINE=1` 重录三档为 54。**注意这页没有异步数据也没有 `loading.tsx`，SSR 文本即最终文本，文本下限在这里本来就分不清骨架与成品**；真正扛信号的是结构断言（`布局外壳存在`、裁切/横向溢出），别指望把下限调高来"恢复鉴别力"。

## dev server 的内存看门狗会打断长跑（三个 sweep 共有的坑）

Next dev 在 `start-server.js` 的每个请求结束后检查堆用量：超过 `heap_size_limit` 的 0.8 倍就打印 `⚠ Server is approaching the used memory threshold, restarting...` 并**自我重启**（只在 dev 生效，`next start` 没有）。长跑脚本必然撞上——theme/responsive/locale 三个 sweep 都是 250-500 次页面加载。

表现是在途导航被掐断：`page.goto: net::ERR_EMPTY_RESPONSE` 或 `net::ERR_ABORTED`。这**不是被测页面的 bug**，2026-09-18 的 locale-sweep 全量跑就这样在 `/admin/users` 与 `/admin/products` 两次崩掉，把已经跑出来的 870 条断言结果全丢了。

根治办法是共享助手 `scripts/lib/dev-nav.mjs` 的 `gotoResilient(page, url, options, { base, log })`：捕获**仅连接层**错误（`ERR_EMPTY_RESPONSE|ERR_ABORTED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_SOCKET_NOT_CONNECTED|ERR_NETWORK_CHANGED`），用 `GET /api/ping` 轮询等服务器回来（重启窗口通常 3-5s，冷编译更久），再重试，最多 3 次。**HTTP 500、超时、hydration 失败必须照原样抛**——把真故障洗成"网络抖动"比崩溃更糟。theme/responsive/locale 三个 sweep 的全部导航均已接入（2026-09-18）。

### 无浏览器的 HTTP 检查也会被掐断：`verify.mjs` 的 fetch 版重试

`verify.mjs` 不打浏览器，它的 100+ 条检查全走 Node `fetch`，所以 `gotoResilient` 帮不上——同样的看门狗以另一种形式出现：重启窗口里 `fetch` 抛 `TypeError: fetch failed`，cause 是 `connect ECONNREFUSED 127.0.0.1:5001`。2026-09-18 带管理员凭据的全量跑就这样死在 `checkOrderDetail`（`exit=2`，已测的 90 多条结果全部丢掉，日志尾部只剩一段 Node 错误对象残片，第一眼看不出是服务器重启而非产品 bug）。

修法是给唯一的 fetch 点 `call()` 加同样的连接层重试，复用 `waitForDevServer`，但有两处必须与导航版区别对待：

1. **幂等性分级**。GET 重试 3 次无所谓；写请求（POST/PUT/DELETE）**只在 `ECONNREFUSED` 时重试**——TCP 连接从未建立，请求体必然没送达，不存在重复写入。若是 `ECONNRESET`（连接建过、服务端可能已处理一半），宁可让那一条红，也不冒制造孤儿数据的风险，例如 `checkPlanConfig` 建了套餐却删不掉、留下一行被订阅引用的垃圾数据。判定走 `netErrorCode()`：undici 把真实 errno 挂在 `cause` 链上，要逐层（≤4 层）找可识别的 code，只看最外层拿不到。
2. **全局熔断，否则失败态会拖成几十分钟**。`waitForDevServer` 每轮 ping 死端口是立即 ECONNREFUSED 再 sleep 1s，等满超时才返回 false；100+ 条检查每条都等一遍就是几十分钟空转（实测：死端口跑 3 分钟才走到第 2 条）。所以一旦确认等不到，置 `serverUnreachable = true`，后续检查直接快速失败，让脚本尽快输出一份如实的红名单而不是挂着烧 CPU。等待上限也从导航版的 120s 收紧到 60s。

两个坑点值得记住：一是**硬杀（kill -9）verify 会留下 `config/.upstream-blocked`**，cleanup 来不及跑；该标记有 4 小时自愈（`lib/uhd.ts` 的 `UPSTREAM_BLOCK_MAX_AGE_MS`），但手动跑完要确认它没了，否则 dev server 会静默停止真实同步。二是**会话不会因重启失效**（JWT + Prisma `Session` 行，非进程内存），所以重试后的请求仍带着有效凭据，不需要重新登录——这也是重试方案成立的前提，若会话存在进程内存里就必须整体重登而非单请求重试。

牙齿验证：`PANEL_BASE_URL=http://127.0.0.1:5099`（死端口）跑一次，61s 内结束、`exit=1`、只等待一次随后全部快速失败、闸门标记正常释放；真服务器全量跑 **179/179**（`/tmp/verify-full2.log`），59s，无一条 `!` 重试痕迹。

顺带的减压手段：`NODE_OPTIONS=--max-old-space-size=…` 抬高堆上限能降低重启频率，但这只是缓解，不是替代——重试逻辑仍然必须在。

### 间歇性 500 的真根因：dev 惰性编译非原子重写 manifest（2026-09-20 定位）

前面几轮把一族 `SyntaxError: Unexpected end of JSON input` → 500 记成「dev 惰性编译冲掉在飞的请求体流」（见上文 `subscription-switch-policy-e2e` 那条），那只说对了一半。**完整根因有两个独立触发源**，都不是请求体被截断：

1. **闲置淘汰**：Next 默认 `onDemandEntries.maxInactiveAge: 60s` + `pagesBufferLength: 5`，路由闲置一分钟就被丢弃，下次命中要重编译。`/api/auth/login` 因此在日志里被重编译 **7 次**——每个 e2e 脚本都要先登录，而脚本间隔远超 60s。
2. **首访编译并发**：脚本第一次打某条还没编译的路由时，编译与请求同时在飞。

两者都指向同一处竞态：**重编译会用 `writeFile(path, JSON.stringify(...))` 非原子地重写 `.next/dev/*manifest.json`**（`setup-dev-bundler.js`，写入前先把文件截成 0 字节），而读端 `load-manifest.external.js` / `filesystem.js` 是 `JSON.parse(readFileSync(...))`。两者撞上就抛那个 SyntaxError、路由返回 500。实测证据：18 次该错误，每一次紧随的 500 都满足 `total ≈ compile`（4.7s、5.5s、2.9s）而 render 只有 9-25ms；`app-paths-manifest.json` 的 mtime 正落在跑测窗口内；并发探针还能复现路由**瞬态 404**（同一竞态的另一面）。GET 也会踩（`GET /login 500` 压根没有请求体），所以「只有 POST 会踩」的旧口径是错的。

**修法分两层，缺一不可**：

- **源头层（`next.config.ts`）**：把 `onDemandEntries` 设成 `maxInactiveAge: 30*60*1000` + `pagesBufferLength: 40`，让整轮跑测期间零淘汰。实测闲置 75s（>旧 60s 阈值）后二次命中 `compile: 10ms`、零重编译。不选「完全关闭淘汰」：63 页常驻内存会更容易撞上看门狗（下一节）。
- **断言前预热（`scripts/lib/warm-routes.mjs` + `verify.mjs` 的 `warmRoutesOnce()`）**：把「首访编译并发」这一面消除——断言开始前先串行把要用的路由编译完，于是断言期间不再有编译。

**预热绝不能全量（这是本轮踩的坑）**：`warmAllRoutes()` 会打全部 63 页 + 172 API = **235 条**，实测把 dev server 堆用量推过 Next 看门狗阈值（`Server is approaching the used memory threshold, restarting...`，日志 8996 行），**自杀重启**，重启窗口里在飞的预热请求全部 `ECONNREFUSED`——第二遍重跑 0 错误却要 294s，正是因为第一遍把它重启了。全量预热与「消除竞态」的初衷正好相反。所以 `verify.mjs` 改用 `warmPaths(collectAssertedPaths())`，清单直接从各断言常量（`PUBLIC_PAGES` / `*_APIS` / `PROTECTED_*` / `ADMIN_*`）收集、与真正会打的请求同源，实测 **97 条、2.8s、不触发看门狗**。

验证：预热接线后 `verify.mjs`（无管理员凭据，纯 HTTP 不开浏览器）**97/97 全绿**，该轮日志增量 0 个 SyntaxError、0 个 race-500、0 次看门狗重启、0 次上游触达，`config/.upstream-blocked` 正常释放。带管理员凭据的全量跑（含 e2e 子脚本）尚未在预热接线下复跑（机器发热敏感，按用户约束未擅自运行），但 e2e 子脚本各自的 `warmRoutes()` 已覆盖其风险面路由。


## 系统代理陷阱：Chromium 继承系统代理，Node `fetch` 不继承（偶发定位器超时的真根因）

`email-policy-e2e.mjs` 曾**偶发**在后台页面卡 60s 定位器超时，而同一轮里所有 HTTP 接口断言全绿。这种"接口通、页面卡"的组合最容易把人带偏成产品 bug。真根因是环境层的：用户机器开着系统代理（`scutil --proxy` 实测 `HTTPProxy 127.0.0.1:7897`、`HTTPSEnable 1`、`SOCKSEnable 1`，`ExceptionsList` 只豁免了 `127.0.0.1`/`localhost` 等本机地址），而**Chromium 默认继承系统代理设置**，Node 侧的 `fetch`/`request.get` 则不继承。于是同一脚本里两条链路走的网络路径不同：接口直连（命中豁免名单，永远通），页面渲染时若代理进程忙或短暂不可用，子资源与导航就会挂到超时——**表现随机，复现依赖代理当时的负载**。

修法只有一处但必须全覆盖：所有 `chromium.launch` 的启动参数里带 `--no-proxy-server`（本地被测站点是 `127.0.0.1:5001`，本来就不该走代理）。普查结论：`scripts/` 下 **22 个**启浏览器的脚本里，**唯独 `email-policy-e2e.mjs` 漏了这一项**，而它恰好是唯一偶发红的那个——这条对应关系就是定位的钥匙。

教训固化成静态闸门，避免以后新写的脚本再漏：`verify.mjs` coverage 组的 `checkBrowserScriptArgs()` 扫 `scripts/*.mjs`，凡出现 `chromium.launch` 就要求同文件出现 `--no-proxy-server`，缺则报文件名（coverage 组 5 → 6 项，verify 182 → **183**）。**闸门扫的是源文件字符串而不是运行时行为**——代理问题天生偶发，靠"再跑几遍看看"抓不住，只能靠这条不会漏的结构检查兜底。

## 后台自动保存会静默丢编辑（只有端到端断言能发现的真缺陷）

`app/admin/settings/page.tsx` 的自动保存是 1s 防抖 + 全量 POST，`/tmp/email-policy-e2e.log` 那轮"刷新后名单仍与库一致"类断言之所以值得写，正是因为**界面显示"已保存"、库里却是旧值**这种缺陷在单元层完全看不见。旧实现有两个洞：

1. **保存飞行中做的编辑会被永久丢弃**。编辑排上 1s timer；此时保存结束 `setSaveStatus('saved')` 触发重渲染 → 防抖 effect 重跑 → cleanup 先清掉那个 timer，而新 effect 又撞上 `'saved'` 早退。timer 被清、没人再排，编辑就此蒸发。
2. **闭包快照 + 并发覆盖**。`saveData` 捕获的是排程时刻的快照，两个全量 POST 并发时旧快照后到就把新值盖掉；且 403/500 也一样显示"已保存"。

重写后的结构：`latestRef`（渲染期写、异步读，**不参与渲染**）现取最新值、`savingRef` 串行化（同一时刻只有一个保存在飞）、`pendingRef` 记账"有没有未落盘的编辑"、响应 `.ok` 检查、`saveFailureRef` + `MAX_SAVE_RETRIES = 5` 有界重试（失败 3s 退避，新编辑清零计数）、`error` 态不被盖成"已保存"。

**这条修法本身踩过一个坑，值得单独记住**：第一版是在 `flushSettings` 末尾加一句"若 `pendingRef` 仍为真就再排一次"，结果照样丢。原因是 `flushSettings` 会被 `savingRef` 直接挡在门外返回，而**同值的 `setSaveStatus('unsaved')` 不触发重渲染 → 防抖 effect 不重跑 → 没有任何人负责再排一次**。React 的 bail-out 语义在这里变成了兜底链的断点。正解是把兜底放进**在飞的那个循环里**：`while (pendingRef.current && saveFailureRef.current < MAX_SAVE_RETRIES)` 循环排空，谁在飞谁负责收尾，不依赖"下一次渲染会重来一遍"。

推广开说：凡是"防抖 + 异步落盘 + 状态机早退"的组合，都要检查**早退分支与 bail-out 渲染是否联手把兜底路径掐断**。别把重试责任交给"下一次渲染"，它可能永远不来。

## fire-and-forget 通知的「审计行」必须轮询，不能发完即读

Telegram 通知入口是 `void notifyAdminEvent(...)`：HTTP 响应回来时消息可能还没落地。`lib/telegram-notify.ts` 的 `deliver()` 是**先 `sendTelegramMessage` 后 `logEvent`**——本地 Bot API stub 立刻记下 `sendMessage`（所以 `waitForText` 秒回），而 `NotifyLog` 审计行还要走一次 Prisma 写库。冷启动时第一条通知的 DB 写明显慢于 stub 记录，脚本在 `waitForText` 命中后立刻 `q1('select ... NotifyLog')` 会拿到 `null`，把「审计日志已写」误判成红（注册通知就是这么假红的；同段的订单通知反而 ok，只因注册是全脚本**第一条**通知、Prisma 尚在冷启动）。

教训：**「消息已发出」和「审计行已落库」是两个事件，前者由 stub 记录、后者由 DB 写完成，不能用一个轮询覆盖两个**。修法是新加 `waitForRow(sql, args)` 对 DB 行轮询（≤10s），而不是把读 NotifyLog 的时机往后挪一个固定 `sleep`——固定 sleep 在快机器上白等、在慢机器上仍会偶发红。凡是「同步返回 + 异步落库」的副作用断言，都应轮询**最终状态本身**（DB 行、文件、队列计数），不要轮询「触发信号」然后假定副作用已随附完成。

## Bot 命令别名是「带斜杠」契约，裸中文标签只在键盘回发时成立

`lib/telegram-bot.ts` 的 `CMD_MENU = /^\/(?:menu|help|菜单|帮助)(?:@\w+)?$/i` **刻意要求前导斜杠**。原因：底部 reply keyboard 只有「账户信息 / 获取邀请 / 访问官网」三个按钮，**没有「帮助」按钮**，所以裸「帮助」永远不会被键盘回发；能被回发成裸中文的只有那三个 label （`LABEL_INFO/INVITE/WEBSITE` 因此不带斜杠）。e2e 若断言裸「帮助」打开菜单，会落进 `/start` 兜底分支（已绑定→`已绑定账号 …`、未绑定→`NOT_BOUND_TEXT`），测不到菜单。**判定一个别名是否属于契约，要看它在真实 UI 里有没有入口**：键盘按钮回发的文本才是契约，手敲的裸命令不是。`/invite` 同理——「无邀请码」分支的前提是**该 chat 已绑定但名下无 InviteCode**，种子必须先 `seedUser({ telegramId })`，否则先命中未绑定分支，测不到 `inviteLink` 为空的文案。

## 邮件主题必须在「发信收口」处套壳，后台预览才不可能漂移

`email_template_theme`（modern / classic / dark）曾是典型的**谎言开关**：后台设置页能改、预览弹窗按主题渲染得很漂亮，但 `lib/notify.ts` 把正文塞进裸 `<pre>`、各验证码路由直接发 `<p>` 片段，**没有一条真实发信路径读它**。用户看到的是无样式白邮件，运营以为发的是暗黑主题。

修法是把主题解析与套壳放进 `lib/mail.ts` 的 `sendEmail()` 这一个收口：`readSmtpConfig()` 增查该键并经 `normalizeEmailTheme()` 归一，`renderEmailShell(theme, siteTitle, html)` 负责套壳，**spool 与真实发送共用同一份 themed html**。两条设计约束值得记住：

1. **渲染器必须同构纯函数**（`lib/email-template.ts` 不依赖 prisma / nodemailer / fs）。这样 `app/admin/settings/page.tsx` 的 `getTemplatePreviewHtml()` 可以直接 import 它，删掉自己那份约 2KB 的内联 chrome。预览与发信同源后，「预览好看但发信缺东西」这类漂移在结构上不可能再发生 —— 而不是靠"记得两边同步改"的纪律。
2. **幂等守卫按 `<html>` 判定**：`/<html[\s>]/i.test(html)` 为真就不再包裹。当前 7 个调用点（`lib/notify.ts:339`、`lib/security-flow.ts:347`、`lib/security-challenge.ts:168`、`app/api/admin/test-email/route.ts:24`、`app/api/auth/send-code/route.ts:51`、`app/api/auth/totp-recovery/challenges/route.ts:33`、`app/api/auth/forgot-password/send-code/route.ts:35`）**全部传片段**，所以收口安全；守卫是为后续新增调用方兜底，不是当前必需。接线前必须先把所有调用点的入参形态数一遍 —— 若有人已经传完整文档，无守卫的收口会把它套两层。

**`includes()` 而非全等的既有断言救了这次改动**：`scripts/email-policy-e2e.mjs`、`scripts/security-flow-e2e.mjs` 校验 spool 内容都用 `includes(片段)`，所以套壳后 62/62、97/97 照绿，无需改一行。反过来，若当初写成 `=== 期望全文`，任何一次外壳调整都会引发一片假红。**对"内容会被包装/加壳"的产物，断言应针对不变量（片段、指纹、字段存在性），不要针对完整字节。**

## 示例正文会替模板补上缺失的署名，缺陷因此在预览里隐形

首轮 e2e 26/27，唯一红项是「modern: 站点名出现在外壳」。核实是**产品代码缺陷**：classic/dark 都渲染 `<h1>${siteName}</h1>`，只有 modern 画了渐变方块 + `siteInitial()` 取的首字。而 modern 恰恰是 `normalizeEmailTheme` 的**缺省回落主题**（键未保存、存了脏值都落到它），真实验证码邮件的正文片段又完全不含署名 —— 结果是用默认主题时，收件人看到的是一封无品牌匿名邮件。

它之所以能长期存活：**后台预览的示例正文自带站点名**（`<h2>欢迎使用${siteName}</h2>` 与结尾版权行 `© 2026 ${siteName}`），把外壳缺失的署名补上了，预览看起来完全正常。只有断言「真实片段 + 外壳」的组合才看得见。推广成一条口径：**凡是用"示例数据"驱动预览的功能，都要另测一次"最贫瘠的真实数据"** —— 示例正文往往比生产正文富得多（更多字段、更长的名字、非空的可选段），它会系统性地掩盖外壳与降级路径的缺陷。本例最贫瘠的真实输入就是那句只含 6 位数字的验证码段落。

修法是方块后补 `<h1 style="margin: 12px 0 0; font-size: 22px; color: #333;">${name}</h1>`，三主题署名一致（modern 22px / classic 24px / dark 由 `<h1>` 承接 `color: #f4a259`）。

## 邮件类断言的观测点是 `.mail-spool`，跑前必须守卫 SMTP 未配置

`lib/mail.ts` 在未配置 relay 且 `spoolingAllowed()` 时把邮件落盘到 `.mail-spool/<ts>-<收件人>.json`（含 `to/subject/html/createdAt`）。这让"触发一次真实发信 → 读盘 → 断言 chrome"成为可能，**全程无需浏览器**，也因此不会给已经过热的机器加 headless 负担。三条配套纪律：

1. **跑前守卫断言 SMTP 未配置**（库中无 `smtp_host`、项目无 `.env`）。否则测试会真的往外网发邮件 —— 这是会打扰真实第三方的副作用，必须先证伪再开跑。
2. **每个分支用独立收件邮箱**。`latestSpool(email)` 按收件人后缀筛文件，多个主题共用一个地址时会读到上一主题的那封，把"主题不串"断言变成自欺。
3. **`finally` 还原 + 清种子**：主题键还原成跑测前真值（当前是 `dark`）、删掉本测试产生的 spool 文件、清 `VerificationCode` 种子行。还原必须无条件执行（`savedTheme === null` 就删除该行），不能依赖 try 块跑完。

另有一条口径细节：`site_name` 解析遵循全站惯例 `site_name || site_title || '视屿影业'`（当前库真值就是「视屿影业」），断言站点名时要用这个解析结果，不要硬编码另一个默认值。

## 定时器不能直接复用「为手动批量设计的投递函数」：per-attempt 审计会在小时级循环下自我淹没

`enable_email_alerts`（邮件提醒功能）接线时最容易犯的错，是在定时器里直接调 `runNotification()` 然后收工 —— 它本来就能发信、本来就有静默期。问题出在它的**审计粒度**：`runNotification` 为**每个 attempt 写一行 `NotifyLog`，包括 `status='skipped'`**。那是为「运营者在通知中心手动点一次发送、事后要看清每个人为什么没收到」设计的，一次几百行完全合理。

把它挂上小时级 `setInterval` 后，同一批已通知过的用户**每小时都会各多一行**「N 小时内已发送过，自动跳过」：一天 23 行、一个月近 700 行，审计表被自己的去重记录淹没，真正有用的 `sent`/`failed` 行反而翻不出来。而且这不会报错、不会失败，只有过几周去看 `NotifyLog` 才会发现。

修法是**把去重从"投递时判"提到"投递前判"**：`lib/email-alerts.ts` 的 `notYetSent()` 先按同一张表同一口径（`template` + `channel='email'` + `status='sent'` + `createdAt >= now-hours`）自己过滤，只把**真正要发的人**交给 `runNotification`；被静默期挡掉的、以及命中窗口但没绑邮箱的，只在 sweep 结果里累加计数（`deduped` / `skippedNoEmail`），不写审计行。推广成一条口径：**给一个"每次调用都记一行审计"的函数加循环之前，先算一下循环周期下的行数**。审计表的设计前提是「人来触发」，定时器把它变成了「机器按小时刷」。

## 人群选择必须单一来源，否则「预览所见」与「自动所发」会分叉

`lib/notify.ts` 把两个阈值导出为 `LIFECYCLE_EXPIRING_DAYS = 7` / `LIFECYCLE_TRAFFIC_LOW_RATIO = 0.2`，selector 是 `selectExpiringUsers('expiring', 7)` 与 `selectLowTrafficUsers()`。自动提醒**复用同一组 selector 与阈值常量**，不在 `lib/email-alerts.ts` 里另写一份 SQL。

理由不是"少写几行"：如果两边各写各的，运营者在通知中心用 dryRun 预览到的人群，和半夜自动发出去的人群就会**悄悄不是同一批**（比如一边用 `>=` 一边用 `>`、一边算 UTC 一边算本地时区）。那种偏差比发错文案难查得多 —— 文案错了肉眼可见，人群错了要等用户投诉"我没到期为什么收到提醒"才会暴露，而这时数据库里已经发出去几千封。

注意**不要顺手把它与 Telegram 侧统一**：`lib/telegram-notify.ts` 的 `EXPIRY_REMINDER_DAYS = 3`，因为 Telegram 那边界面自己写的是「提前3天」。这是两条**各自独立的用户可见承诺**，分别匹配各自的界面文案。统一它们等于偷偷改掉一个已经写在界面上的数字。

## 日志标签不能在前端用二元三元式猜，服务端要给完整标签表

发送记录列表原先在前端这样渲染模板名：`row.template === 'expiring' ? '即将到期提醒' : '已到期提醒'`。这个二元三元式把**所有非 expiring 的行**都显示成「已到期」—— 包括 `traffic_low`（流量不足）、Telegram 事件、安全通知。运营者看到一排「已到期」，会以为系统在给没到期的人发提醒。

修法是把标签解析移到服务端：`app/api/admin/notify/logs/route.ts` 每行回传 `templateLabel`（经 `notifyTemplateLabel()`），并附一张 `templateLabels` 全表（`TEMPLATE_LABELS_ALL`，含 TG 事件与安全通知）；前端 `components/admin/UserNotifyDialog.tsx` 渲染顺序是 `row.templateLabel || FALLBACK[row.template] || row.template` —— **未知模板回落原始字符串，不再被猜成某个已知值**。

口径：**枚举 → 文案的映射，凡是有"兜底分支"的三元式都是 bug 温床**。要么服务端给全表 + 客户端按 key 查（查不到就显示 key 本身），要么把兜底写成显式的「未知」。`scripts/email-alerts-e2e.mjs` 对这两点都有断言（`templateLabel === '流量不足提醒'` / `=== '即将到期提醒'`，以及标签表覆盖全部模板键）。

## 开关的默认口径必须逐字对照界面渲染，`=== 'true'` 与 `!== 'false'` 两种都存在且不可统一

同是"关就是关"，这个仓里有两种**相反**的口径，各自匹配自己那组开关在设置页的渲染方式：

1. `enable_email_alerts`：界面是 `settings['enable_email_alerts'] === 'true'` → **键从未保存时显示为关**，所以生效行为也必须是关（`lib/email-alerts.ts` 里 `!== 'true'` 直接返回全 0 且 `enabled=false`）。在这里发明"默认开"等于偷偷改界面语义，还会让没配 SMTP 的站点在升级后突然开始往 `.mail-spool` 里灌邮件。
2. `tg_notify_*` 那组：界面是 `!== 'false'` → 键缺失时显示为**开**，生效行为也就必须是开。

接线任何死开关前，第一件事是**去设置页找到那个 `<Switch>`，读它的 `checked` 表达式**，然后在服务端逐字复刻同一口径。跨组"统一成一种更合理的默认"是错的：界面与生效行为不一致，就是这个仓里反复出现的谎言开关的成因。

配套的两条：

- **计数全 0 要能解释原因**。`/api/admin/email-alerts` 回传 `enabled` 与 `smtpConfigured`，后台 `handleEmailAlertScan()` 的 toast 用 `notes[]` 数组分原因，且顺序不能乱：先看静默期（`deduped`）与未绑邮箱（`skippedNoEmail`）这两个**已知答案**，都没有才退到「SMTP 未配置」或「本次没有符合提醒条件的用户」。只回一个 0，运营者无法区分"开关没开""没配 relay""真的没人合格"这三种完全不同的下一步动作。
- **审计行要能区分操作人**。定时器路径 `runEmailAlertSweep()` 不传 `sentBy`（`null` = 系统自动），后台「立即扫描」传当前管理员 id。否则两条路径写的 `NotifyLog` 长得一模一样，出问题时查不出是谁按的按钮。

## 手动杠杆端点是自动化验证的前提，不是"顺手加的便利功能"

`enable_email_alerts` 本身是小时级定时器。没有 `POST /api/admin/email-alerts` + 后台「立即扫描邮件提醒」按钮，这个开关**在自动化验证里根本覆盖不到** —— 脚本不可能等一个整点，也不该去 mock 系统时钟。这与 `app/api/admin/test-telegram/route.ts?action=sweep` 是完全同一套理由：运营者刚打开开关、或刚配好 SMTP，不该等到下个整点才知道通不通。

所以口径是：**凡是定时器驱动的开关，接线时必须同时提供一个管理员可触发的手动杠杆端点**，让"开关 → 生效 → 可观测"这条链在秒级内可被脚本走完。杠杆要与定时器共用同一个入口函数（`runEmailAlertSweep`），只在 `sentBy` 上有别；不要为杠杆另写一份逻辑，否则会出现"手动扫描正常、自动那条坏了"的分叉。

## 服务端密钥的生产边界

此前 `lib/auth.ts`、`lib/reauth-token.ts`、`lib/totp.ts` 各自回退到源码里的 `super-secret-key-change-me`。知道该值的人可以伪造管理员 JWT，也能推导动态验证码密文密钥。现在三处统一经 `lib/jwt-secret.ts` 惰性解析：开发环境保留历史回退，避免本地已有会话与 `totpSecret` 密文失效；生产环境缺少 `JWT_SECRET` 或密钥不足 32 字节时抛错。`TOTP_ENCRYPTION_KEY` 存在时优先用于动态验证码密文，否则回退到 `JWT_SECRET`。

`instrumentation.ts` 在 Node 运行阶段启动时执行生产预检，但显式跳过 `phase-production-build`，所以无部署密钥的 CI 仍可构建，真正启动服务时则会 fail closed。部署时设置强随机 `JWT_SECRET` 会使旧会话全部失效，需要重新登录；TOTP 密文使用相同密钥时不受影响，只有单独轮换 `TOTP_ENCRYPTION_KEY` 才需要先迁移已有密文。离线回归见 `scripts/jwt-secret-check.mjs`。

## 动效「整体没反应」的真根因：Tailwind v4 的 `duration-*` 走 `--transition-duration-*` 命名空间

症状是"交互动画跟上游不一样"，而源码里 `duration-micro/base/layout` 写得完全正确 —— 因为**编译产物里这三个类根本不存在**。Tailwind v4 解析 `duration-*` 工具类时读的是 `--transition-duration-*` 命名空间，而这条时间轴当时是以裸 `--duration-*` 声明在 `@theme inline` 里的，于是被整棵摇掉。36 处以上的 `transition` 因此静默塌缩成 0s：属性写了、时长是 0，肉眼就是"没有动效"。

修法：时间轴以真实自定义属性落在 `:root`，再由 `@theme inline` 用 `--transition-duration-*: var(--duration-*)` 重新暴露。改完 `.duration-layout` 的产物与上游逐字节一致（`--tw-duration:var(--duration-layout);transition-duration:var(--duration-layout)`）。

**这类 bug 必须靠"实测浏览器计算值"发现，读 CSS 文本永远看不出来。** 这也是 `scripts/motion-parity-check.mjs` 存在的理由：它量的是 `getComputedStyle` 的结果，而不是源文件里写了什么。`duration-slow/hero/cinematic` 未出现在产物中属正常 JIT（源码未用到），不是缺陷。

同批修掉的：

- `.animate-in` 补齐上游 tw-animate-css 的完整变量链（`--tw-animation-duration → --tw-duration → .15s`、`--tw-ease`、默认 `fill-mode: none`，由 `.fill-mode-both` 显式改写），`up-enter` 关键帧补上 scale3d/rotate/blur 钩子。
- `slide-in-from-bottom-2` 的符号是错的（写成 -0.5rem，实际从**顶部**滑入）；`slide-in-from-bottom-3` 干脆缺失，而它正是上游 `user-layout.js` 给每个页面套的入场（`animate-in fade-in slide-in-from-bottom-3 duration-layout`，按 pathname 重挂）。
- 成员中心页面切换从 framer-motion 的 `AnimatePresence mode="wait"`（带 blur 退场）换成上游那套纯 CSS 重挂：`<div key={pathname} className="user-content animate-in fade-in slide-in-from-bottom-3 duration-layout mx-auto max-w-6xl">`。`AnimatePresence` 仍被下拉菜单使用，导入保持有效。
- 删掉 `.user-content{max-width:1150px !important}`：上游是 `max-w-6xl` = 72rem = 1152px，组件自带该 class，硬覆盖是漂移来源。
- `--lib-spotlight` 暗色值 0.14 → `rgba(255,255,255,0.2196)`（上游 `--mat-glass-glow` 的 `#ffffff38`），原值让所有 `.btn-glass*` 的高光暗了约 36%。
- `.prose` 是死类名：typography 插件从未安装。补 `@tailwindcss/typography@0.5.20` + `@plugin "@tailwindcss/typography";`。教程是我们自研面（上游是外链 docs.uhdnow.com），所以这条只有我们会踩。
- 用户外壳根节点补 `app-scrollbars relative isolate`（上游 user-layout 根节点原样），细滚动条来自 `:root:has(.app-scrollbars)`，不加就没份。

**别再追的假阳性**：`custom-scrollbar`、`stream-controls`、`action-menu-container`、`admin-user-drawer`、`landing-nav-action`、`docs-featured-panel` 是 JS 钩子，上游同样 0 处 CSS 定义；上游没有 `.animate-out` 工具类（只有 `@keyframes exit`），我们那块 `.animate-out` 是未使用的死代码，为对称保留；`.light .user-shell` 的 `!important` 覆盖是**有意设计**（亮色模式是我们的扩展，上游没有亮色主题）。

## 动效校验脚本自身的三个测量陷阱（CSS 是对的，量法是错的）

`motion-parity-check.mjs` 首轮报了三条红，逐条查下来**全是脚本的测量方式问题，站点侧无缺陷**。记在这里是因为这三类量法错误会反复出现：

1. **负位移不能用 `width` 量。** 脚本原先把 `--enter-translate-y` 赋给一个尺子元素的 `width` 再读 `getBoundingClientRect()`，而宽度永远不可能为负 —— `slide-in-from-top-2` 无论 CSS 写成什么都量出 0px。改成 `calc(64px + (<offset>))` 再减回基线，符号就保住了。
2. **入场动画播放中读 `filter` 没有意义。** `up-enter` 的 0% 关键帧带 `filter: blur(var(--enter-blur, 0))`（上游关键帧同样带），所以动画期间采样**必然**得到 `blur(0px)`，与"是否存在残留 filter"完全无关。必须先 `await Promise.all(el.getAnimations().map(a => a.finished))` 让动画跑完再读。这条断言的真实意图是防止残留 filter 变成内部 fixed 弹窗的包含块。
3. **表名要与 Prisma 模型对齐。** 教程存在 `Document` 模型（`/api/public/tutorials` → `prisma.document`），脚本查的是不存在的 `Tutorial` 表，直接抛 `ERR_SQLITE_ERROR`。另外教程正文是**客户端**取数的，采样前必须 `waitForSelector('.prose')`，否则只量到"加载中"骨架。

## 教程浏览量：读接口不能写库，计数要单独且可去重

`GET /api/public/tutorials?id=…` 曾经自己 `views: { increment: 1 }`。这在 React 19 开发模式的 Strict Mode 下会翻倍：详情页 effect 会重复执行，而 GET 的写副作用也跟着重复。结果不是"统计偶发偏一"，而是每次本地打开必然多记一次，线上生产模式又会掩盖测试里看到的现象。

契约拆成两层：

- `GET /api/public/tutorials?id=…` **只读**，无论被 Strict Mode、预取、重试重复请求多少次都不能改库。
- `POST /api/public/tutorials/view` 显式记一次浏览；body 是 `{ id }`，仅对 `isVisible: true` 的教程生效，不存在时返回 404。
- 详情组件用同一个 in-flight promise 去重：同一次挂载里的 Strict Mode 双 effect 共享一次 POST，并且两个 effect 都等待它结束。否则第二 effect 会提前清掉 loading，E2E 会在计数落库前就断言，表现成"页面已渲染但 views 没动"。

`scripts/tutorials-e2e.mjs` 同时锁住两侧：先直接 GET 一次并核对 `views` 不变，再从会员列表点进详情并核对只增加 1。这样只改断言或只改前端都过不了。当前回归 **83/83**（比原先多出的就是"详情 GET 只读"）。

## 公开图片：路径合法不等于资源存在

`localImageOrEmpty` 只做本地路径语法白名单，历史库里可能留着已删除的上传文件，例如 `app_icon_ios=/uploads/…-抖音.png`。它通过语法校验后仍下发到浏览器，页面就会稳定打出一个 404。运营者不该因为一条失效配置让全站访客收到 404，所以公开读接口增加第二层 `existingLocalImageOrEmpty()`：先保留原值的语法判定，再检查 `public/` 下对应文件是否真实存在；不存在则公开空串，数据库原值**不自动清除**，后台仍能看见并修复。

当前覆盖 `/api/public/config`、`/api/public/notices`、`/api/shop/payment-methods` 三个无鉴权图片出口；管理员写接口与后台预览仍使用原值，避免"保存一下就把配置静默抹掉"。

## 巡检的「冻结墨色」信号有盲区：可读 ≠ 跟着主题走了

用户点名的那类 bug（"切主题的时候有些文字颜色还没切过来"）在原实现里**只有变得不可读才会被抓到**：

```js
if (shift > 0.12 && Math.min(d.ratio, l.ratio) < HARD_RATIO) frozen.push(...)
```

于是最隐蔽的一档被整体放过：**中灰字**。`#808080` 压在深色卡（bg≈0.01）和奶油页（bg≈1.0）上都是约 3.9:1，两侧都清清爽爽地越过任何对比度下限，但它在两个主题下是**同一个颜色** —— 这就是"没跟着主题走"，而且它同时骗过了低对比度断言和原冻结断言。

补的是互补信号 `frozenReadable`：背景亮度差 `> 0.25`（说明确实翻面了）、墨色两主题逐通道几乎相同、而两侧仍可读。它**先以警告形式输出**而不是直接判红，因为品牌色压在渐变上保持单色是有意为之（`--gradient-foreground` 就是为此与 `--primary-foreground` 分开声明的）。

**新检测器必须自证有效**，否则一条从不报警的断言只是恒绿的装饰。所以配套加了第三个注入样本（`SWEEP_INJECT_FROZEN_VISIBLE=1`）：可见的 `#808080` 文字坐在随主题翻转的表面（暗 `#111318` / 亮 `#ffffff`）。实测被抓到：`墨色未随主题切换(仍可读): … ratio=3.79`。注意它必须**可见**（`position:fixed`），因为这条信号读的是 `collectRuns` 的输出，而后者会跳过 `display:none` 的节点 —— 与另外两个注入样本（藏在 `display:none` 浮层里、由 signal 5 判定）恰好相反。

注入开关的判断也不能写在 `page.evaluate` 里：`process` 在浏览器上下文中不存在，会抛 `ReferenceError: process is not defined`。正确做法是 Node 侧先把布尔值挂到 `window.__sweepInjectFrozenVisible`，再从页面里读。

## dev 热重载会伪造一整页的对比度失败：测量纪元哨兵

完整跑 theme-sweep 时 `/admin/notices` 报了 12 条 `dark 无不可读文字`（`fg=0.07` 深色墨压 `bg=0.01` 深色表格）。但：

- 单独跑该页 `ONLY=^/admin/notices$` → 25/25 全绿，`darkLow=0`；
- 与前后页配对跑 → 57/57 全绿；
- 整个 `^/admin` 子集跑 → 297/297 全绿；
- 直接探针实测该页计算样式 → `rgba(255,255,255,0.58)`，**完全正确**。

`.admin-shell .text-gray-500` 的覆盖规则（`color: rgba(255,255,255,0.58) !important`）确实存在且确实生效。真凶是测量途中的**文档整体重载**：dev 日志里同一时刻正是 `⚠ Fast Refresh had to perform a full reload` 与该页冷编译（`GET /admin/notices 200 in 26.4s`），页面还弹了「获取公告列表失败」。截图与 `collectRuns` 因此读到了样式表尚未重新应用的那一瞬间 —— 于是"shell 背景覆盖已生效、文字覆盖还没生效"这种不对称出现了。

修法是在测量前给文档盖一个纪元戳（`documentElement.dataset.sweepEpoch`），截图流程走完后再核对；戳没了就说明中途被重载过，**重试该次捕获**而不是拿半套样式去判定。用重试而非拉长等待，是因为不能让整个巡检为最慢的那一页付代价。

**教训**：dev 模式下"跑一次判一次红"是不可靠的判据。任何只在长序列中复现、且单独复现不出来的 UI 失败，先怀疑测量时机，再怀疑样式。

## 会员中心弹窗的硬编码深色底：亮色主题下的真实缺陷

上游只有深色一套主题，所以页面里内联弹窗直接写死深色底（`bg-[#121722]/95`）在上游完全没问题。但亮色模式是我们的扩展，写死的深色底不会跟着 `--popover` 翻转，于是**深底配深字**，最低对比度直接掉到不可读。

已修的两处（都是同一个根因，不是各修各的）：

- `components/user-center/UserOverviewPage.tsx`：流量弹窗与线路弹窗。
- `components/user-center/UserInvitePage.tsx`：提现弹窗（`#withdraw-dialog-title`）。

统一改成主题变量而不是再加一条 `.light` 覆盖：

```
border-border/70 bg-popover/95 shadow-2xl backdrop-blur-3xl
```

这么选是因为 `.light .user-shell` 的 `!important` 覆盖只覆盖 `text-*`、`border-white/*`、`bg-white/*` 这类上游原样 token；对这种一次性内联 hex 底它本来就没有（也不该有）对应规则。用 `--popover` 让深浅两套主题各自取色，才不会在下一个页面重犯。仍在 `dark:` 前缀下写 hex 的（例如 `components/ui/Modal.tsx` 的 `dark:bg-[#121722]/95`）是对的，不用动。

**排查线索**：`rg -n 'bg-\[#[0-9a-fA-F]{6}\]' components app --glob '*.tsx'` 之后过滤掉带 `dark:` 前缀的，剩下的才可能是真问题；`components/Header.tsx` 的落地页菜单/移动抽屉虽然有内联 hex，但已有 `.light .site-community-menu` / `.light .site-mobile-sheet` 专门覆盖，属于有意保留。

## `/user` 定向校验脚本的三个测量陷阱

`scripts/user-overview-i18n-check.mjs` 覆盖五语 × 三尺寸 × 双主题，首轮踩了三个坑，记下来避免下次重复：

1. **主题切换中途取色会读出假的低对比度。** 切换 theme 后过渡动画还没跑完，元素的 `backgroundColor`/`color` 正停在两端之间，采样得到的比值不成立。脚本用 `addInitScript` 把 transition/animation 时长压到 0 再测量，等于只测终态；产品代码里的过渡本身是对的，不要因为红了就去删动画。
2. **切换测试账号后必须 `page.reload()`。** 登录接口换的是 cookie，React 里的用户 state 还是上一个人的，不 reload 就会拿"有套餐"的 DOM 去断言"无套餐"的页面，红得莫名其妙。
3. **流量按钮的可访问名含副标题。** `getByRole('button', { name: copy.buyTraffic, exact: true })` 永远匹配不上，必须用 `new RegExp(copy.buyTraffic)` 做子串匹配。任何"按钮文本明明对却定位不到"的情况，先怀疑可访问名是拼接出来的。

另外这个脚本只在 `/user` 单页、单浏览器、单 context、单 page 上串行跑（`nice -n 15`），不并发、不开多浏览器——用户明确要求不要把机器跑满。跑完会还原注入的 `media_lines`，并断言浏览器侧与 dev 日志两侧都没有触达上游。

## 社区入口：上游只有四个 Telegram，本项目不复刻 Twitter/Discord

2026-09-21 直接核对上游首页 bundle `/tmp/uhd-assets/layout-DGzNl_7T.js`：其中**只有四个硬编码社区入口**，分别是 `t.me/UHDNOW`（频道）、`t.me/uhd_chat`（讨论组）、`t.me/uhdhelper_bot`（客服 Bot）与 `t.me/uhdnow_bot`（官方 Bot）。bundle 内**不存在** Twitter/X 或 Discord 的链接、图标或文案。因此本项目也只在 Header、移动抽屉、定价页与客服页渲染这四个 Telegram 槽位，不自行发明第五、第六个社交入口——多一个图标就是肉眼可见的 1:1 复刻偏差。

本项目比上游多一层运营安全：四个槽位分别由 `tg_channel_url`、`tg_group_url`、`tg_support_url`、`tg_official_bot_url` 配置，但**必须同时满足** `social_telegram_enabled === 'true'` 且对应 URL 通过 `safeHref()` 才会渲染。开关关闭、URL 为空、URL 协议不安全时，入口整体消失，**绝不回落到上游的 `t.me/...` 地址**——否则会替上游运营者导流。`/api/public/config` 的 `NEVER_PUBLIC_KEYS` 另外硬阻断历史遗留的 `social_twitter` / `social_twitter_enabled` / `social_discord` / `social_discord_enabled` 四行，防止早期 `isPublic=1` 的脏数据重新出现在无鉴权接口。

回归见 `scripts/social-links-e2e.mjs`：单 Chromium 串行，先验关闭态四处都不泄漏，再验开启态首页桌面菜单、定价页、客服页与 390px 移动抽屉各出现四个正确链接，随后确认后台设置不再出现 Twitter/Discord、且 `Telegram 群组` 输入框与公开配置读同一行，最后精确还原全部设置行。**43/43**。

## dev 模式下的组件注入按钮会污染可访问名定位

Codex 预览环境会往页面注入 `button.open-in-editor-button`，其 `aria-label` 形如 `Open CommunityDropdown in editor`。如果测试用 `getByRole('button', { name: /社区|Community/ })` 这类**包含式**正则，这个编辑器按钮会一起命中；一旦它排在前面的 DOM 位置，Playwright 就会点到它，表现为「社区按钮存在但永远不展开菜单」的假红。定位社区触发器必须用结构特征 `button[aria-haspopup="menu"]`，或者用 `^...$` 锚定的精确名称。dev 注入元素不属于产品 DOM，不能用它判断产品缺失。

## Header 社区链接从 0 到 4 时的 Hooks 崩溃

`CommunityDropdown` 一开始拿到空的 `links`（公开配置尚未返回，社区关闭），若在 `useEffect` **之前**写 `if (!links.length) return null`，第一帧执行的 Hook 数量较少；配置返回后 `links` 变成 4，同一个组件开始执行到后面的 `useEffect`，React 立即抛 `Rendered more hooks than during the previous render` 并中止该子树更新。外部症状极具误导性：`/api/public/config` 明明返回 `social_telegram_enabled='true'` 与四个 URL，首页社区按钮、定价页联系按钮、客服页在线客服、移动抽屉卡片、后台输入框却**全都不更新**，很容易被误判成 API 缓存或 SQLite 可见性问题。

规则：**所有 Hook 必须在任何条件早退之前执行**。修法是把 `if (!links.length) return null` 移到 `useEffect` 之后，并留注释锁定。`social-links-e2e` 因此从 28/36 提升到 43/43。

## 社区与通知类断言一律等待条件，不采样首帧

公开页的 Header 与定价页在 mount 后才 `fetch('/api/public/config')`，后台设置页也是先渲染空字段再异步填充。任何在 `domcontentloaded` 或 `goto` 返回后立刻读取按钮数量、`inputValue()`、正文文本的断言，都会在 dev 冷编译较慢时读到首帧空值并假红。正确写法是 `locator.waitFor({ state: 'visible' })` 或对目标值做有上限的轮询，然后才断言；后台路径同样必须从当前 `admin_path` 推导（本机实测为 `/studio-console`），不能写死 `/admin`。

## 订阅服务五语与专项 UI 验收

订阅家族（`/user/subscription/plans` 的套餐网格、两步结算弹窗与充值弹窗）的文案已全部迁到 `locales/subscription.ts`（123 键 × 5 语），由 `context/useSubscriptionCopy.ts` 注入；`components/user-center/subscription/themes.ts` 只保留稳定 key，不在数据表里存译文。语言切换键仍是 `localStorage['site_locale']`，主题键仍是 `localStorage['theme']`。

验收脚本 `scripts/subscription-ui-check.mjs`（单 Chromium、`nice -n 15`、复用 5001、**82/82**）覆盖：

- 五语首屏：标题、副标题、账户余额、充值按钮、推荐徽章与五个功能点都渲染对应译文。
- 结算：套餐卡悬停态、配置态的时长滑块/当前余额/优惠码、真实 `POST /api/shop/purchase` 预览请求必须带 `"commit":false`、预览前后数据库余额不变、余额为 0 时预览底部出现「前往充值」。
- 充值：金额四档与自定义输入、法币/数字货币双卡、法币的支付宝/微信网络选择与实时费率文案、数字货币的链与代币切换、数字货币第二步的二维码/充值地址/10 分钟倒计时，以及法币第二步（响应经 `page.route` mock，不触发真实网关，也不落订单）。
- 配置门控：`payment_types_config` 关闭 `enableRmb` 后网络选择消失；关闭 `enableCrypto` 后数字货币面板显示「暂未开通数字货币通道」。
- 主题与布局：结算弹窗与充值弹窗在明暗两态下均通过对比度探测，弹窗底色亮度确实随主题翻转；390 / 834 / 1440 三档都无横向溢出。
- 隔离与清理：整轮浏览器请求零直连 `uhdnow.com`，控制台无未预期错误；`recharge_usd2cny`、`recharge_pay_types`、`payment_types_config`、`recharge_crypto_chains` 逐键快照精确还原（缺行仍是缺行），临时账号、Session、Order、PaymentLog 与临时 PaymentMethod 全部清理。

脚本有两条刻意不写死的口径：套餐标题断言按 `sub_dialog_subscribe` 前缀 + 套餐名判断（上游标题实际是「订阅 China 优化版」，不是裸「订阅」）；费率断言从页面读取「包含 N% 手续费」而不是写死 3%，因为本机已有的 ePay 方法 `feePercent` 可能是 0，写死会把正确的产品行为判红。

## 订阅记录页：套餐切换记录被接口整类丢掉

`/user/subscription/records` 有一处比样式偏差严重得多的真实缺陷。页面自身写好了 `plan_switch` 的分支（切换前后套餐、`switchType`、折抵、退回余额），但后端 `GET /api/shop/orders` 的 where 只过滤 `type: 'plan_purchase'`，于是**切换类订单一条都不会返回**，页面那块分支在真实数据面前永远进不去。页面另一头只读 `details.planName`，也不认识 `action: 'new' | 'renew' | 'change' | 'auto_renew'`，续费与套餐变更全部会被渲染成裸的「套餐订单」。

修法分两层，边界都很窄：

- 接口只把 where 扩成 `type: { in: ['plan_purchase', 'plan_switch'] }`，仍按 `createdAt desc` 排序，**不**顺手并入 `recharge` / `traffic` / `redeem` 等钱包流水 —— 订阅记录不是资金明细，混进来就是新的语义越界。
- 页面区分新购、续费、套餐变更、切换、自动续费五种 `action`，并要求 `plan_switch` 覆盖 `upgrade` / `downgrade` / `lateral` 三种 `switchType`；切换行显示 `fromPlanName → toPlanName`，折抵与退回余额各自成行。金额口径沿用 `orderAmountSymbol(order, walletSymbol)`：订阅订单全部由钱包扣减，使用后台货币符号，**不能**按易支付的 `¥` 处理（易支付实收只挂在 `recharge` 上）。
- 日期一律走 `lib/locale-date.ts` 的 `localeDateTag()`，不自己拼格式。
- 失败口径沿用同一套 `settleLoads` / `LoadFailureNotice` / `PanelLoadFailure`：接口 500 必须显示「加载失败，无法确认这里是否为空」，绝不能退化成「暂无订阅记录」的伪空态。

## 订阅记录亮色主题下「退回余额」文字未换色

本轮专项检查新抓到一处真实的主题缺陷：切换行里「退回余额」的金额用了固定的 `text-emerald-300/80`。在暗色底上没问题，切到亮色后仍保留浅绿，实测对比度只有 **1.11:1**，属于用户明确点名「不能出现的低级问题」那一类 —— 文字还在，但几乎读不出来。同一次探测也把它识别为「文字颜色未跟随主题」，因为它的前景色在明暗两态完全相同，而背景色变了。

修法是项目里已经存在的标准写法：`text-emerald-700 dark:text-emerald-300/80`（亮色深绿、暗色浅绿），与 `PlanCard` / `UpMediaPrimitives` 等处的成功色口径一致。修后亮色对比度回到可读区间，主题跟随断言不再有残留项。

## 订阅记录专项验收

新增 `scripts/subscription-records-ui-check.mjs`：单 Chromium、`nice -n 15`、复用 5001、全程串行，跑前先 `acquireUpstreamBlock('subscription-records-ui-check')`，结束时精确清理测试账号、Session、Order 与 `AuthThrottle` 行。种子数据覆盖六种真实形态：`action: new / renew / auto_renew` 的购买单，以及 `switchType: upgrade / downgrade / lateral` 的切换单（含折抵与退回余额），另加一条 `recharge` 用来证明它**不会**出现在订阅记录接口里。

脚本实测 **44/44**，覆盖：

- 接口契约：未登录 401；只返回 `plan_purchase` + `plan_switch`；不泄漏 `recharge`；恰好 6 条；时间倒序正确；切换明细字段完整。
- 页面渲染：六张卡片；新购/续费/自动续费/套餐切换四种标题；升级/降级/同级切换三种标签；前后套餐、折抵 `$12.50`、退回余额 `$8.75` 与 `$1.25`、月份/天数/流量、金额符号，以及 `completed / paid / pending / failed` 四种状态文案（注意 `pending` 的正式译文是「待支付」，不是「待处理」）。
- 五语（zh / zh-TW / en / ko / ja）切换后标题与记录标签正确。
- 明暗两态：所有可见文字不低于 2.0 对比度；页面底色亮度从暗色 0.115 翻到亮色 0.907；无「文字颜色未跟随主题」残留（本轮的绿灯前提是上面那处 `emerald` 修复）。
- 390 / 834 / 1440 三档无横向溢出。
- 把 `/api/shop/orders` 临时置为 500：页面显示「加载失败」而不是「暂无订阅记录」，结构不崩；解除后重试恢复真实记录。
- 全流程浏览器侧零直连 `uhdnow.com`，无预期外控制台报错，跑后无 `.upstream-blocked` / `.upstream-stub` / 残留 Chromium。

配套验证：`npx tsc --noEmit` 0 错；`app/api/shop/orders/route.ts`、`UserSubscriptionRecordsPage.tsx` 与脚本 ESLint 0 错（原 `any` 断言已换成 `SessionClaims`，catch 也补上服务端错误日志，避免 500 时前后端都无线索）；`locale-sweep.mjs --static-only` **89/89**。按发热约束未重启 5001、未跑全量 `verify.mjs`。

## 真实媒体版本与播放链路（2026-09-22）

上游播放页把版本信息随播放会话整包下发；本地改为自有后端持久化，同时保持播放页的版本切换、技术标签、外挂字幕和进度上报语义一致。

### 数据模型

- `MediaAsset`：电影或剧集的单个可播放版本。`itemId` / `episodeId` 二选一定位宿主，保存容器、时长、文件大小、总码率、分辨率、视频编码与 profile、视频码率、像素格式、帧率、色域描述、位深、SDR/HDR、音轨 JSON、播放地址、下载地址、启用状态和排序。
- `MediaSubtitle`：版本级外挂字幕，关联 `MediaAsset`，保存 URL、语言、名称、格式和排序；删除版本时级联删除。
- 迁移：`prisma/migrations/20260922120000_add_media_assets/`。

### 接口契约

- `GET /api/stream/movies/:movieID/assets` 与 `GET /api/stream/episodes/:episodeID/assets`：登录成员读取可播放版本与外挂字幕。只返回启用版本；存在真实版本时严格使用数据库，不再混入演示资产；只有真实资产数为零时才返回演示回退。
- `GET /api/admin/media-assets`：后台读取可配置的电影/剧集宿主与版本，支持 `owner_type`、`owner_id` 定位。
- `POST /api/admin/media-assets`、`PUT /api/admin/media-assets?id=...`、`DELETE /api/admin/media-assets?id=...`：管理员新增、编辑、删除版本；所有写操作均校验管理员会话。创建和编辑会保留调用方提供的 `play_path`、`download_path` 与字幕 URL，不擅自改写路径。

### 播放链路

- `/admin/media-assets` 是版本维护入口，页面从当前 `admin_path` 接入后台导航；支持搜索片名、选择宿主、维护版本和字幕，并适配 390px 移动端。
- 电影与剧集详情页先打开版本选择弹层，列出全部真实版本和线路；弹层支持 Escape、点击遮罩关闭、版本详情展开/收起及 390px 响应式。确认播放后，`/stream/play?media=...&asset=...&line=...` 携带所选版本和线路 ID，剧集额外携带 `ep`。
- `/stream/play` 解析目录条目后读取该影片或当前剧集的真实版本，按 `asset` 精确选择请求版本，按 `line` 解析线路域名，再把 `asset_id`、播放地址、编码、音轨、时长和外挂字幕组装为播放器 source。请求版本不可播放时才按上游规则回退首个可播放版本。
- WebPlayer 请求真实 `play_path`；进度上报继续向 `/api/stream/playback/{progress|stopped|finished}` 提交目录 `item_type` / `item_id`，并携带真实 `asset_id`，不伪装成演示资产。
- 无真实版本时仍保留可演示的本地样片回退；配置真实版本后，接口、播放器请求和播放上报三处都必须落到真实资产。

### 专项验收

`scripts/media-assets-e2e.mjs` 使用单个 headless Chromium、`nice -n 15`、全程串行，自动选择首个无真实资产的电影，创建两个使用不同 `play_path` 的临时版本，并在浏览器上下文中临时覆写 `/api/public/media-lines` 为本地线路，不修改正式站点配置。测试后按 ID/名称硬删除两个临时版本并验证字幕级联清理。实测 **37/37**，覆盖：

- 管理员与成员登录、动态 `admin_path` 读取。
- 后台创建两个版本、外挂字幕和各自自定义播放地址的写回。
- 成员素材接口同时返回两个真实版本，不再混入演示版本。
- 详情弹层同时展示两个版本，Escape 与点击遮罩均可关闭，版本详情可展开/收起，390px 无横向溢出。
- 选择第二个版本后，播放 URL 携带其真实资产 ID 与所选线路 ID。
- 播放器只请求第二个版本的地址，不请求第一个版本；原生解码成功，播放上报携带第二个版本的真实 `asset_id`，不含错误版本或演示资产。
- 正式后台路径下搜索宿主、打开新增/编辑弹窗、无浏览器运行错误、390px 无横向溢出。
- 后台同时列出两个版本；删除后恢复演示回退，dev 日志零上游触达，测试结束无临时资产与 Chromium 残留。

后台路径不能写死 `/admin`：设置 `admin_path=studio-console` 时旧路径会先 308，测试若在重定向壳上点击弹窗会被 DOM 替换打断。测试必须按 `lib/admin-path.ts` 的口径解析当前前缀。

### 后台浅色主题的主按钮语义色（2026-09-22）

后台公共 `Button` 的主变体定义为 `bg-orange-400 text-black`。该组合在暗色画布上是可读的，但浅色后台把周边表面翻成亮色后，黑字压在浅橙底上实测只有 **2.53:1**；`/admin/media-assets` 的「新增版本」首先被主题扫描抓到，同类主按钮也存在相同风险。

修法放在 `.light .admin-shell`，按语义统一映射而不是逐页改类名：`.bg-orange-400` 在浅色主题使用深橙 `#b86521` 与白字（**4.92:1**），显式 `text-black` / `text-white` 子节点也服从同一前景；禁用与 `aria-disabled` 状态改为浅灰底、深灰字并保持 `opacity: 1`，避免继续看起来像可点击的品牌按钮。暗色主题与按钮尺寸、动效、阴影均不变。

该页同时补入两张巡检基线：`theme-sweep-baseline.json` 的文本运行数 63，以及 `responsive-sweep-baseline.json` 的 mobile/tablet/desktop 文本量 1404/1422/1441。定向验收为主题 **24/24**、响应式 **28/28**、五语 **128/128**；五语检查顺带修正日语 `ov_min_100gb` 未翻译残留。

### 播放器网络重试与终态本地化（2026-09-22）

播放器的重试退避必须由真实连续失败次数驱动，不能在每次重新加载或 `loadedmetadata` 时清零。元数据能加载并不代表 `play()` 已恢复；如果每次重试前都重置计数，`1s / 3s / 8s / 15s` 会无限循环，终态 `network-error` 卡永远不可达。当前实现仅在 `onPlaying`（媒体真实开始播放）时清零，load / reload 与 metadata 只负责重新建立媒体状态。

终态错误详情同时只保存机器可读的失败原因，不保存翻译后的中文句子。卡片渲染使用当前语言的 `copy.errors.interruptedBody` 作为缺省原因，因此弹窗停留期间切换语言，标题、正文、技术标题与默认原因都会同步更新。稳定自动化钩子为真正的终态卡根节点 `data-player-network-error`，HTTP 错误卡不使用该标记。

`scripts/media-i18n-focused-check.mjs` 使用受控 `HTMLMediaElement.prototype.play()` 拒绝与 fake clock，让产品完整经过四次退避后落到终态卡，并对 `zh / zh-TW / en / ko / ja` 断言标题、正文、技术标题和默认原因；单 Chromium、单 context、单 page、`nice -n 15` 串行，禁用真实上游访问。实测 **46/46**。

### 窄屏补扫（2026-09-22）

全量响应式矩阵继续保留 `390 / 834 / 1440`，避免为了补两个手机断点而让日常巡检成倍变重；新增独立的 `scripts/narrow-viewport-check.mjs` 覆盖 `320×700` 与 `430×932`，只选择交互最密集、最容易发生横向裁切的页面：

- 公共：`/login`、`/pricing`、后台登录页。
- 会员：`/user`、`/user/subscription/plans`、`/stream/play?media=m-0001`。
- 后台：后台根路径（按数据库 `admin_path` 解析，不写死 `/admin`）。

每页检查外壳是否贴合视口、文档是否有横向滚动、内容是否被外壳不可滚动裁切，以及关键操作是否真实可见、位于视口内且可以 trial click。会员首页和套餐页额外在 `light` 主题下重复布局与裁切检查。脚本全程单 Chromium、单 context、单 page、`nice -n 15` 串行，并在启动时启用上游熔断闸门，结束时校验浏览器零上游请求。

离屏抽屉在收起时仍可能留在可访问性树中，因此交互断言必须遍历候选元素并排除视口外元素，不能直接取一点击类选择器的第一个结果。播放器预播放胶囊是文字只在 hover 展开的纯图标控件，使用 `data-preplay-action="resume|start"` 作为稳定自动化钩子；该属性不参与布局、样式或交互。

弹窗审计覆盖 `/user` 的流量包与线路弹窗、`/user/subscription/plans` 的充值弹窗：等待异步内容真正渲染后再检查弹窗贴边、自身滚动、文档横向溢出、子元素越界与关键控件可点击。充值弹窗必须使用带邮箱的一次性测试会员，不能把产品的邮箱守卫误报成弹窗故障；`sr-only` 屏幕阅读器文本不属于可见裁切问题，必须从视觉越界审计中排除。套餐页团体入口和充值内容均显式等待异步渲染完成，避免把慢查询当作缺失控件。

当前实测 **140/140**。后续新增窄屏关键页面时，只扩充这个小矩阵；只有在布局模型或设计系统发生变化时，才重新评估全量矩阵的断点。

### 外部输入边界检查（2026-09-22）

媒体地址校验集中在 `lib/public-media-url.ts`：允许站点内根路径与公开 HTTP(S) URL，拒绝协议相对 URL、非 HTTP 协议、`localhost` / `.local` / `.internal`、回环与私网 IPv4、运营商级 NAT、链路本地地址以及 IPv6 回环、ULA 与 IPv4 映射私网。`npm run check:media-urls` 是纯静态回归，实测 **18/18**。

这条检查只判断 URL 字面量中的主机名或 IP 是否落在已编码的拒绝集合；它**不解析 DNS，也不跟随重定向**，因此不能单独当作完整 SSRF 保证。任何真正发出网络请求的调用方仍必须在连接层做地址校验，并禁止自动跨到新的未校验地址，不能把通过本静态检查误当成“目标地址已证明安全”。

上游成员 API 的入参契约另有纯离线检查 `scripts/uhd-contract-check.mjs`，实测 **12/12**：覆盖 `days` 条件必填、`days` 1–1096、`trafficLimit` 1–4096、`trafficUsed` 0–4096000、分页 1–100、成员 ID、`expireAt` 格式以及修改接口至少一个字段，并断言校验失败路径零 `Upstream Request:` / `Upstream stubbed:` 出站日志。

### 服务端错误公开边界（2026-09-22）

只有显式继承 `PublicError` 的异常可以把 `message` 返回给客户端或写入运营可见日志；`BusinessError`、`SecurityFlowError`、`BotNotConfiguredError`、`TelegramBindError` 等预期失败均通过这一边界表达。未知异常无论消息内容看起来是否“安全”，都不得用正则判断后透传：客户端固定使用调用方提供的通用文案，服务端控制台可以保留原始对象，支付回调的 `PaymentLog` 则只记录 `支付回调处理失败` 且保留 `orderId` 便于追查。Passkey 等安全审计只写机器可读的固定原因，不写异常对象或堆栈。

`scripts/api-error-leak-check.mjs` 当前 **64/64**。除覆盖账号恢复、TOTP、充值、工单、Telegram 绑定和团队列表外，还断言损坏的支付方式配置不会把 Prisma/SQLite 错误带进响应或 `PaymentLog`，并断言 Passkey 注册失败只产生固定审计原因。通知投递、Telegram 事件投递、自动续费失败和管理员创建上游成员也已纳入同一边界：未知异常只写服务端原始日志，`NotifyLog.message`、自动续费的 `failures[].reason` 与 API 响应只使用固定文案；管理员接口仅在 `upstreamOk === false` 或结构化上游业务响应时透传上游业务提示。

### 后台角色权限边界（2026-09-22）

后台权限不能只靠隐藏菜单实现。浏览器端菜单负责用户体验，`proxy.ts` 与服务端路由守卫负责真正的安全边界，两边必须读取同一份规则；当前唯一事实来源是 `lib/admin-permissions.ts`。

角色口径保持向后兼容：`role='admin'` 且 `adminRole` 为 `super` 或未设置时拥有完整后台权限；`adminRole='media'` 只允许内容管理，不能访问仪表盘、用户、备份、设置、订单、支付、代理、工单、流量、返利、兑换、优惠码、健康检查或上游同步等能力。

媒体管理员允许的后台页面是媒体资产、公告管理、教程管理；允许的 API 前缀是 `/api/admin/media-assets`、`/api/admin/notices`、`/api/admin/docs`、`/api/admin/doc-categories`、`/api/admin/upload`。后台页面按数据库中的动态 `admin_path` 识别，内部权限路径统一归一为 `/admin/...`，重定向也不能写死 `/admin`。

入口语义必须稳定区分：未登录的 `/api/admin/*` 返回 `401`；已登录但角色不符返回 `403`；越权页面重定向到当前后台前缀下的 `/media-assets`。代理层验签后会重新查询数据库中的最新 `role/adminRole`，并继续执行 JTI 与会话撤销水位检查，不能让旧 JWT 绕过角色变更或撤销。

对应专项回归是 `scripts/admin-role-access-e2e.mjs`，当前 **28/28**。验证包含允许接口、越权接口、普通用户、匿名请求、媒体管理员菜单、直接 URL 回跳、上游状态零请求及超级管理员回归。新增或调整后台 API 时必须同步更新权限白名单和该测试，不能让路由默认落入超级管理员权限。

### 自动续费状态语义（2026-09-22）

自动续费不是前端的静态开关，结算时必须在同一个串行写事务内重新读取用户与套餐，不能信任扫描阶段的行快照。`autoRenew=true` 只表示用户允许续费；`cancelledAt` 非空表示订阅在到期前仍可使用但已明确取消，续费 sweep 必须跳过。`planId`、套餐 `isActive`、`price`、`expireDate` 与余额也必须在事务内重验，扣款使用带 `updatedAt` 与新状态条件的 `updateMany`：并发 sweep、管理员改单、套餐下架或用户关开关时，未拿到唯一更新行的一方直接跳过，不得先扣款再补订单。

订单与扣款同事务提交，成功后才触发管理员通知。接口继续按 `scanned`、`renewed`、`insufficientBalance`、`noActivePlan` 返回结算计数；余额不足是正常跳过而不是失败。专项回归 `scripts/auto-renew-e2e.mjs` 使用临时 `zz-are-` 数据并短暂挂起现有自动续费账号，实测 **26/26**，覆盖正常续费、余额不足、套餐下架、取消订阅、关闭自动续费、不在续费窗口、重复 sweep、并发双 POST、未授权、订单详情、流量重置、设置恢复与上游零触达。
