# UHD 前端复刻与业务闭环验收

目标状态：进行中。现有代码覆盖了主要模块，但历史记录中的「Done」不能代替当前版本的逐页视觉比对和浏览器验收；尚未宣布全站完成。

## 2026-09-27 自定义后台登录切换修复与原生 Chrome 验收

发现已有普通用户会话访问自定义后台登录页时被错误带回后台根路径，随后又因非管理员身份回到会员中心；同时本地种子管理员 `Tannel` 的 SQLite ID 为 `0`，后台代理层原先把它视为无效会话。`proxy.ts` 现允许非负用户 ID，并允许自定义后台登录页在已有普通用户会话下正常渲染，管理员登录后可进入 `/studio-console`。原生 Chrome 已实页确认：登录页显示站点 Logo 与白标名称，提交管理员账号后进入仪表盘并显示 `Tannel`；后台订单、订阅、兑换记录、代理权限模板、站点/Telegram 配置和白标流媒体门槛页均可打开。

本轮同输入状态回归：基线登录后访问登录页为 `307 → /studio-console`，修改后为 `200` 并返回管理员登录 HTML；`pnpm run verify` `97/97`、媒体代理单测 `4/4`、媒体 URL 安全检查 `18/18`、TypeScript、定向 ESLint、`git diff --check` 和 `pnpm run build` 均通过。四角色证据位于 `artifacts/admin-login-proxy-transaction/`，未触达真实上游。

## 2026-09-27 Telegram、代理权限与媒体线路白标收口

Telegram 本地 loopback 全流程 **14/14**：分步注册并自动绑定、账户/套餐查询、余额购买、本站播放入口、白标联系方式和求片提交均通过，临时数据与 Bot API 替身已清理。新增代理祖先权限实时校验：父代理被回收后，子代理的数据接口、权限接口和继续下发接口在下一次请求全部返回 `403`；专项目录回归 **6/6**。代理后台新增下级代理权限裁剪和层级配置，管理员权限模板改为可勾选权限与最大下发层级。

媒体代理将 HLS URI、DASH `BaseURL` 及常见媒体属性统一重写为加密资源令牌；新增 loopback HLS/DASH 回归与能力令牌回归 **4/4**。TypeScript、定向 ESLint、`pnpm run verify` **97/97**、`pnpm run build` 均通过。当前原生 Chrome 电脑控制已实页确认站点设置里的 Logo 自动裁剪说明/预览、播放线路仅服务端解析提示、Telegram Bot/群组/频道/微信/邮箱/其他联系方式/播报群组/命令开关，以及代理后台的余额、流量池、下级树和权限裁剪界面；流媒体入口显示本站白标域名和站点名，未触达真实上游。

本轮新增的 `/admin/agent-permissions` 已接入主题、响应式和多语言覆盖；`/agent` 因需要代理专属会话而由原生 Chrome 代理验收覆盖。浏览器验收使用用户现有 Chrome，未使用 Playwright、CDP 或 CAPTCHA 绕过。页面上的 `API 连接异常` 是本地未配置真实上游的预期状态，不影响上述本地闭环。全站逐页视觉与真实部署环境的 HTTPS、反代、Bot webhook、支付渠道和上游写入仍需在部署配置完成后继续验收。

## 2026-09-25 后台兑换记录浏览器复验与筛选稳定性

后台兑换记录专项补齐了临时账号的有效期/流量配额夹具，使流量、余额、时长三种兑换都能走真实本地 activation 流水；侧边栏读取等待可见导航，筛选改为等待成功 API 响应与 DOM 终态，匿名 API 按统一权限契约断言 `401`。同一脚本基线 **49/64（exit 1）**，修改态 **69/69（exit 0）**，回滚恢复基线；补丁重建、重新应用、语法和 `git diff --check` 均通过。修改态覆盖兑换流水/分页/兑换码、用户 ID、流水 ID 筛选与清空、复制、用户深链、明暗主题、390/834/1440 视口、匿名页面/API、控制台和服务端响应；临时账号、订单、兑换码和会话均清理。证据四角色位于 `artifacts/admin-redeem-records-transaction/`。本轮使用本机 Chromium fallback，不能替代设备恢复后的原生 Chrome CUA 页面验收。

## 2026-09-25 提现驳回并发退款原子性

新增后台提现处理接口，并修复并发驳回同一待处理提现单时的竞态：事务先以 `status='pending'` 条件抢占单据，再仅由抢占成功者退回佣金余额；竞争请求返回 `409` 且不重复退款。基线替身并发回归 8 轮均出现余额 `20` 的重复退款，修改态 8 轮均为余额 `10`，两态均保持 `200/409` 与 `rejected`；本地 Chromium 浏览器专项 **6/6**，页面错误为 0、无上游请求。TypeScript、定向 ESLint、语法、补丁重建、回滚和重新应用均通过，证据四角色位于 `artifacts/admin-withdrawal-reject-race-transaction/`。未触达真实上游。

## 2026-09-25 公共内容历史品牌白标

发现自定义 `site_name` 后，文档、教程详情和公告自由文本仍可能显示数据库中遗留的「视屿影业/視嶼影業」。新增 `replaceKnownBrand()` 与 Markdown 版本，在服务端输出前统一替换为当前白标名称；公开 API 与页面同步生效。专项基线 **6/16（exit 1）**，修改态 **16/16（exit 0）**，回滚恢复基线；重复浏览器复验仍 **16/16**，三轮均无上游请求，临时 Document/Notice 与站点名已恢复。证据四角色位于 `artifacts/public-content-brand-transaction/`。本轮使用本机 Chromium fallback，不能替代设备恢复后的原生 Chrome CUA 页面验收。

## 2026-09-25 后台支付配置专项验收稳定性

修正支付配置浏览器专项的三个真实验收问题：页面壳层和正文同名 `h1` 导致严格定位崩溃，状态持久化轮询在开发进程重启时将连接错误误判为业务失败，横向滚动表格和 `pointer-events:none` 装饰被越界断言误报。现在标题限定 `main`，状态切换等待真实 PUT 后用带重试的 API 读取，响应式检查保留页面 `scrollWidth` 并忽略滚动容器/纯装饰子节点。基线 **0/1（exit 1）**、修改态 **20/20（exit 0）**、回滚恢复基线、补丁重建和重应用均通过；临时支付方式清理，无上游请求。证据四角色位于 `artifacts/admin-payments-ui-selector-transaction/`。本轮使用本机 Chromium fallback，不能替代设备恢复后的原生 Chrome CUA 页面验收。

## 2026-09-25 后台重置密码的上游失败补偿

修复后台用户紧急操作 `reset_password` 的写入顺序：此前先改本地 `password/plainPassword` 再写上游，上游失败会留下两边不同密码；现在先写上游，成功后才提交本地哈希/密文。若本地提交在远端成功后失败，会使用旧的可恢复凭据尝试恢复上游，恢复失败或缺少旧凭据返回中性 `502` 待人工核对。浏览器本机替身基线 **4/6（exit 1）**、修改态 **6/6（exit 0）**、回滚恢复基线，补丁重建/重应用、TypeScript 和上游零直连均通过。补偿脚本的 Chromium 启动参数同时补上 `--no-proxy-server`，全局覆盖恢复 **97/97**。证据四角色位于 `artifacts/admin-password-upstream-compensation-transaction/`，启动参数补丁位于 `artifacts/admin-password-compensation-args-transaction/`。本轮使用本机 Chromium fallback，不能替代设备恢复后的原生 Chrome CUA 页面验收。

## 当前浏览器操作约束

按用户 2026-09-24 最新要求，后续所有浏览器动作均通过电脑控制操作用户现有 Chrome，包括上游页面、账号切换、文档读取和本地功能验收。当前不依赖 Chrome 扩展连接，也不运行另起浏览器的 Playwright 脚本。下文旧脚本结果保留为历史证据；新的组件/服务端测试不代替真实页面验收。

## 2026-09-25 流量充值与兑换的上游交付任务

流量充值、流量兑换码和时长兑换码现在在本地订单/权益事务内写入持久化 `UpstreamDeliveryTask`。任务保存有界的绝对快照和成员身份：余额购买只发送 `trafficUsed`，时间换流量发送 `trafficUsed` 与 `expireAt`，流量兑换只发送 `trafficLimit`，时长兑换只发送 `expireAt`。没有成员身份时只有同时具备合法的 1–4096 GB 流量上限和有效期才允许提交任务；创建成员后先保存返回的上游 ID，避免后续更新失败导致重复创建。未知网络结果进入 `needs_reconcile`，禁止盲目重试；已知业务失败仍可显式重试。

同输入探针为基线 `tasks=0`、修改后 `tasks=2`；串行 Node-only stub E2E **19/19**，既有订阅/团队交付兼容回归 **11/11**。没有使用浏览器、Playwright、CDP 或真实上游写入，临时用户、订单、兑换码、任务和熔断标记均清理。事务四角色位于 `artifacts/entitlement-outbox-transaction/`，其中 `ROLLBACK.sh` 与重新应用均已按字节复验。该切片的后台订单/兑换页面尚未用原生 Chrome CUA 实页验收，不能把服务端结果当页面验收。

## 2026-09-25 上游未知结果核对与客户状态展示

为 `needs_reconcile` 任务增加后台人工核对动作：服务端只查询上游成员的绝对有效期、流量上限/用量和团队并发字段，不会重放未知请求；完整匹配才确认 `succeeded`，字段不一致、缺少成员或查询失败继续保留人工核对状态，返回差异供运营判断。即使使用绝对快照，后续订单或真实播放产生的流量变化也可能使旧任务重放不安全，因此不自动解锁重试。团队主账号创建后即使成员扇出超时，本地仍保存已创建的上游成员 ID，后续核对不会重复创建。

客户资金明细和订阅记录现在显示持久化交付状态（待交付、交付中、已交付、业务失败、待人工核对），五语言文案与浅色主题颜色均已接线。串行本机替身回归 `scripts/upstream-delivery-stub-e2e.mjs` **18/18**、`scripts/entitlement-delivery-stub-e2e.mjs` **21/21**；五语言静态检查 **114/114**，TypeScript、定向 ESLint 与 `git diff --check` 均通过。未使用浏览器或真实上游写入，临时数据已清理。原生 Chrome CUA 当前不可用（无浏览器窗口且认证方式不受支持），因此客户/后台订单页面的实页显示仍待设备恢复后验收。

## 2026-09-25 上游交付非法快照边界

持久化订阅/团队交付任务现在在解析阶段校验 `expireDate` 可被 `Date.parse` 解析。损坏或被篡改的有效期属于确定性业务参数错误，直接标记 `failed` 并保留「上游交付任务参数无效」，不会误停在只用于未知远端结果的 `needs_reconcile`，也不会触发成员查询或写入。`scripts/upstream-delivery-invalid-date-e2e.mjs` 同一 HTTP 管理员入口和本机替身下由基线 **4 项 / 2 失败** 修复为 **4/4**，并确认上游请求计数为 `0`；订阅/团队 outbox 回归 **18/18**、权益回归 **21/21**。TypeScript、定向 ESLint、语法和 diff 检查均通过；事务证据位于 `artifacts/upstream-delivery-invalid-date-transaction/`。本轮没有真实上游写入；该后端切片没有替代原生 Chrome 页面验收。

## 2026-09-25 媒体库导入与真实资产绑定

新增 provider-neutral 的媒体库 JSON 导入边界，支持 `snapshot`、`filesystem`、Emby 和 Jellyfin 导出适配；统一归一化电影、剧集、季、集、播放版本、字幕和公开播放/下载地址。导入通过 `MediaIngestBinding` 固定来源键、远端类型和远端 ID，使用来源拥有的资产 ID 做幂等 upsert；只有请求显式 `complete:true` 才按本次已见资产做来源内 reconcile，其他来源资产和手工资产保留。导入不会猜测或调用 UHD 片库 API，Emby/Jellyfin 仍需由部署方提供导出数据。

后台 `/admin/media-assets` 增加 JSON 文件导入入口和 `/api/admin/media-ingest`，保留手动播放版本、字幕和线路管理。导入边界回归 **14/14**，`npx prisma migrate status` 已是 up to date，TypeScript、定向 ESLint 和 `git diff --check` 均 exit 0。事务四角色位于 `artifacts/media-ingest-20260925/`，可上传夹具为 `artifacts/media-ingest-20260925/upload-fixture.json`。

电脑解锁后已用用户原生 Chrome 的新标签完成后台实页验收：进入自定义后台 `/studio-console/media-assets`，点击“导入媒体库 JSON”，通过原生文件选择器上传夹具并输入一次性来源键；搜索结果显示 `CUA Media Import Fixture`、`2026 · 电影`、`1` 个播放版本，点开后显示 `Fixture 720p`、启用状态、`/assets/demo/bbb-720-10s.mp4`、720p、H264、10 秒和 1280×720。数据库同时确认来源绑定、媒体资产和播放地址写入；验收用户、会话、夹具内容和来源绑定随后已清理。页面顶部的“API 连接异常”来自健康检查发现本地未配置可用上游，媒体导入接口本身返回成功，不代表导入失败。此前长驻 Next 进程对新 Prisma migration 返回一次 500，重启开发进程后同一接口请求实测 HTTP 200，已复验。

## 2026-09-24 后台订单结算与撤销完整性

后台订单状态接口现只允许 `recharge` 订单走通用撤销到账路径。套餐、套餐切换、团队结算、流量、激活和兑换订单在已结算后返回 `409 ORDER_COMPENSATION_REQUIRED`，订单与余额保持不变，并写入失败审计日志；充值订单按实际入账本金扣回，余额不足时原子返回 `409 WALLET_CLAWBACK_INSUFFICIENT`，订单和余额仍保持已结算。未支付消费订单仍可做失败/取消状态修正。后台订单页同时把“人工确认到账”和“撤销结算”提示、今日收入、待处理及失败/取消统计同步到新状态。

服务端专项 `scripts/order-cancel-integrity-e2e.mjs` 最新复跑 **18/18**，`scripts/api-error-leak-check.mjs` **65/65**，`npx tsc --noEmit --pretty false` 与 `git diff --check` 均 exit 0。原生 Chrome 电脑控制实页使用一次性充值订单：人工确认后页面显示“已完成”、今日收入 `¥ 10.00`；撤销后显示“失败”、今日收入回到 `¥ 0.00`、失败/取消为 `1`，并出现“已撤销结算并扣回入账金额”。数据库观察到余额 `10 → 0`、订单 `completed → failed`，支付日志保留 `manual_settle` 与 `manual_status`；夹具已清理。

事务四角色已重新打开确认，位于 `artifacts/order-cancel-integrity-transaction/`：`MODIFIED_FILE` 是包含三份修改源与专项脚本的 gzip 归档，`DIFF_FILE` 为统一补丁，`VERIFICATION.txt` 记录命令/输入/逐字输出/状态/哈希，`ROLLBACK.sh` 可执行且已将独立副本恢复为原始哈希，之后重新应用修改副本保持修改哈希。具体源分支为 `app/api/admin/orders/[id]/route.ts` 的已付款撤销分支与 `WalletClawbackError` 原子余额条件更新，以及订单页的人工处理状态文案/操作入口。

## 2026-09-24 流量包非法输入边界

`app/api/shop/recharge/route.ts` 对 `traffic_gb` 的 `NaN`、`Infinity`、非法字符串统一做 `Number.isFinite` 校验，非法值返回业务 `400`「请选择有效的流量包」，有限值的取整和计价保持不变。`scripts/api-error-leak-check.mjs` 的非有限流量断言已在上述 65 项中通过，证据位于 `artifacts/traffic-recharge-input-transaction/`。

## 2026-09-24 家庭/团队套餐身份与权限（代码通过，实页验收未完成）

通过电脑控制现有 Chrome，已分别查看真实无套餐和团队账号。团队页显示「团队版」「升级或续费」、下载开关及团队/成员同时播放设置；无套餐账号的服务工具未显示测速入口，团队账号显示。仅登录与只读查看弹窗，没有修改真实套餐、成员或设置。没有家庭上游账号，因此本轮不声称获得了真实上游家庭页截图。

本地家庭夹具实际复现 `isFamily:true`、`memberQuota:2` 被误判为团队，套餐标题被团队名称覆盖，并暴露团队专属开关。现由 `getPlanType()` 按显式 `cycle:'team'`、家庭标记、旧非家庭正成员名额、个人的顺序统一分类；`/api/team/members` GET 返回正确 `plan_type` 和家庭套餐名。下载、全局同时播放、成员创建/编辑的并发覆盖字段在任何本地/上游写入前校验权限，显式零、字符串零、null、空串均不能绕过；家庭普通成员管理、旧月付团队及超级管理员权限保留。

真实 TS 路由隔离检查：**BASELINE 69/151（exit 1）→ MODIFIED 151/151（exit 0）→ ROLLBACK 69/151（exit 1）**。认证、Prisma 与上游使用内存替身，不能代替真实交付。原两组件重新验证仍为 **11/53 → 53/53 → 11/53**。六份源文件回滚哈希及字面输出一致，补丁重建成功，TypeScript/ESLint 通过。沿用 `artifacts/team-page-state-transaction/` 四角色，新增复跑入口 `finalize-identity.py`；原两文件证据和四角色原版本完整保留。

电脑验收已确认家庭标签、「更改为团队」、套餐统一下载说明、家庭创建/编辑表单不再显示并发输入；现有家庭成员流量从100改为125 GB，显示「更新成员成功」，数据库及刷新后页面一致。390×844手机五语言、深/浅色截图已查看，1440×844曾确认分支控件。设置834×844后 Mac 锁屏，工具明确报告不能自动解锁，用户已被请求手动解锁。**平板和桌面最终截图、生成/旧版团队设置交互、个人/无套餐本轮实页回归尚待完成，不能计为通过。**

本轮6个一次性用户、4个隐藏套餐已按 manifest 精确清理，持有进程已释放上游隔离。浏览器简中/深色已恢复，但锁屏使设备栏关闭、合成会话退出和本地测试窗口关闭尚未执行；账号已从本地数据库删除。解锁后先恢复窗口状态，再用同一夹具脚本新建一次性数据补做剩余检查，保留所有已有通过结果。详细实页证据：`artifacts/team-page-state-transaction/native-identity-check.json`；夹具：`output/native-plan-identity/fixture.mjs`。总目标仍进行中。

最新电脑控制补充（2026-09-24）：Mac 解锁后在同一 Chrome 新标签重建一次性夹具，完成 834×844 平板与 1440×844 桌面截图；生成团队和旧月付团队的下载开关、同时播放数保存后均恢复原值。个人账号登录成功，但跳转团队页时 Mac 再次锁屏，因此个人/无套餐空态未计通过。夹具随后已精确清理，隔离已释放。


## 2026-09-24 团队加载状态、请求乱序与删除后分页

修复 `UserTeamPage` 的未开通分支：首次接口失败不再被渲染为没有套餐；`TeamMemberList` 在桌面和手机上均先处理加载中/失败，再处理已确认的无套餐。已有套餐刷新失败时保留套餐卡和本地化重试入口。列表切片、分页器和存储页码使用同一有效页码，移除末页最后一个成员会回到仍有数据的第一页，之后新增成员不会又跳回旧末页。复审进一步复现旧请求覆盖新结果，现为 `load()` 加请求序号和卸载失效保护，旧成功、旧错误及旧 finally 均不能覆盖最新状态。

原 TSX 的真实 React 状态/事件测试覆盖五语言、失败重试、无套餐、删除/新增、StrictMode 与并发：**BASELINE 11/53（exit 1）→ MODIFIED 53/53（exit 0）→ ROLLBACK 11/53（exit 1）**。旧成功从10人覆盖回11人、旧错误污染新成功和卸载后迟到状态写入均已实际复现并修复；原件哈希与回滚输出逐字一致，补丁可重建修改文件。它是组件行为验证，不是 DOM 布局或上游保真度证明。

真实页面使用电脑控制现有 Chrome 的独立工作窗口，未使用浏览器扩展/Playwright：合成团队账号登录→11人第2页仅1人→页面确认移除→数据库剩余10人→页面显示第1至10条和剩余成员；增加本地夹具成员后原地刷新仍在第一页。通过 DevTools 界面仅拦截本地 `/api/team/members`，整页重载实际显示「成员列表加载失败 / 请检查网络连接后重试 / 重新加载」，无未开通卡；解除拦截后点击页面重试恢复套餐与成员。手机390×844五语言错误文案、浅/深色切换、平板834×844已知套餐刷新失败及重试、桌面1440×844布局与真正无套餐账号空态均实页检查。没有把本轮检查扩大为全站或真实上游视觉完成。

过程中 Chrome 同时操作导致多次动作被工具中止，均重新观察后继续；合成登录输入和设备宽度输入也曾需要纠正，未把这些尝试计作通过。初次 TypeScript 复跑发现 Next 生成目录的两份重复声明，确认与原生成文件字节相同后移到临时隔离目录保留，未改产品或 tsconfig；之后独立捕获的 TypeScript、定向 ESLint 均 exit 0。

本轮一次性账号、成员及套餐已清理，上游熔断持有进程正常释放；Chrome 请求拦截规则已移除、设备模拟关闭、语言/主题恢复为原来的简中/深色，并退出合成账号、关闭本轮本地测试窗口。四角色及补充实页记录位于 `artifacts/team-page-state-transaction/`；下一步继续上游会员中心与流媒体实页对照，当前真实片库/资产同步、上游权益交付和资金撤销问题仍未闭环。

## 2026-09-24 默认 Logo 与浏览器图标白标收尾

`generateMetadata` 的 `icons.icon/apple` 已跟随后台 `site_logo`，固定 `app/favicon.ico` 已移除，失效/空/远程/缺失配置回退本地 `/logo.png`。截图复核进一步发现默认 `/logo.png` 实际仍是包含上游字样的 WebP，因此将其替换为项目现有通用播放 SVG 的真正 PNG 渲染。新图 200×200，与通用 SVG 的全部40,000像素一致；客户页头截图已人工查看确认没有上游字样。

替换后重新运行真实后台保存→数据库→首页图标链路，`scripts/white-label-favicon-check.mjs` **48/48**；配置、上游配置文件和管理员原会话全部恢复，`site_logo=/logo.png`。原/改/回滚的 metadata 实际函数、资产类型/像素/哈希、二进制补丁重建和重新应用均已验证；证据复用 `artifacts/white-label-favicon-transaction/`。截图 `output/playwright/white-label-logo/header.png`。

## 2026-09-24 账号媒体状态隔离

实际复现：目录中的 `seedPlayed/seedProgressPct` 被当作每个新账号的观看历史；清空历史后的剧集也会进入「下一集」。客户端还会复用上一个账号的模块缓存、无账号归属的清除标记和播放器本地位置，旧请求的迟到响应可覆盖新会话。

现将共享目录的 `user_state` 初始化为零；继续观看/下一集仅来自当前账号的实际状态。客户端在身份切换与退出时清理媒体/目录缓存，以会话代次丢弃旧响应；服务端清除标记为权威值，播放器本地位置按账号区分且明确的零进度不回落旧值。真实 Chromium 双账号专项 `scripts/media-account-isolation-e2e.mjs` **67/67**，包括不整页刷新时切账号、A/B 独立观看与清除、刷新持久化。既有 `scripts/media-state-e2e.mjs` 复跑 **129/129**。该回归首轮曾在最终路由读取时因导航销毁 execution context 中断（exit 1），保留失败记录，没有把未完成轮次计作通过。

同输入实际模块验证：服务端基线为两个新账号出现相同预置历史，修改后均为空、A 的电影25%和下一集只属于A、清除后为空；客户端隔离与业务响应完整性基线 **1/11**，修改 **11/11**。媒体目录持久化检查 **1974/1974** 仅代表本地数据库与本地目录生成器字段相符，**不代表真实上游片库/海报内容已对齐**。详细可执行与回滚证据位于 `artifacts/media-account-isolation-transaction/`。

播放器专项 `scripts/media-player-account-isolation-e2e.mjs` **69/69**：真实原生视频起播不继承旧账号或旧本地缓存；服务端零进度优先；暂停、退出上报只归属当前账号；自然播放到 ended 后退出仍保持已观看，且不回到继续观看。逐轮发现并修复跨文档退出的终态上报时序：先暂停并停止重复 heartbeat，正常等待在途请求与完整业务响应后再导航；2秒超时启动 keepalive 终态上报后退出；卸载后的旧播放器不导航。HTTP 200 的业务失败不再当成功，写请求会读完响应体再返回。真实 `requestExit/savePosition/sendReport/pagehide` 回调夹具基线 **1/9**、修改 **9/9**。前3轮失败（24/1、50/7、69/5）与原始输出均归档，未计为通过。超时路径仍为尽力保存，服务器没有报告序号，极慢旧请求晚到的排序保护仍待补齐。 完整播放器五语言、明暗主题、390/834/1440与触屏/无套餐门禁回归 **137/137**；原脚本两处读取旧无账号前缀缓存键的断言已改为当前账号键，首轮137/2记录保留。TypeScript、定向ESLint（0 errors，既有图片等warnings）和diff检查通过。

## 当前尚未闭环的关键差距

- 购买、续费、切换、自动续费、团队结算、流量充值和兑换已经有订单关联的持久化上游交付任务；仍需用原生 Chrome 验证客户/后台页面的交付状态，并继续补齐真实上游开通/延期失败的核对、补偿和成员扇出语义。
- 上游团队成员接口文档已通过用户现有 Chrome 阅读：仅成员 CRUD，延期应使用冻结的绝对 `expireAt`；`trafficUsed:0` 的未知结果不能盲目重试。需要显式上游时区、成员身份和提供方身份隔离。
- 后台充值订单的通用撤销和余额不足原子保护已完成；套餐、流量、团队和兑换订单仍需要独立的上游交付核对/补偿流程，不能把本地状态改动当作退款或上游权益回收。
- 当前片库仍保留本地生成内容（254 条、12 种海报路径）作为回退；新增导入管线能接收 Emby/Jellyfin/快照导出并绑定真实 `MediaAsset`，后台导入页已经用原生 Chrome 验收，但详情页线路选择和实际播放验收仍待完成，也没有 UHD 片库 API 可直接同步。
- 前端仍需以上游实际账号页面继续逐页比较。最新一次 broad `verify.mjs` 曾因开发服务资源占用与请求挂起而中断；下方历史 205/205 不是这次工作树的完整回归结果。

## 2026-09-24 播放上报乱序与片库错误态

播放器上报现在带有单调 `report_seq`，`MediaPlaybackState.reportSeq` 以事务内条件更新保护终态：迟到的旧 `stopped`/`progress` 会返回成功但不能覆盖较新的 `finished`，更大的新序号仍可重新开始观看。`scripts/media-report-sequence-e2e.mjs` 使用临时账号实际调用三个 playback API，覆盖旧序号、并发新旧终态、非法序号和清理，**9/9** 通过；`npx tsc --noEmit --pretty false` 通过。

片库 hot、collections 和 collection-items 路由的数据库异常统一返回 HTTP 503 的 `{ok:false,msg}`，不再伪装成 HTTP 200 空列表；`useCatalogQuery` 暴露失败与重试并保留上一次成功数据，`/stream`、`/stream/hot`、`/stream/movies`、`/stream/series` 显示本地化加载失败/重试状态。源代码回归 `scripts/media-load-failure-check.mjs` **19/19** 通过。该切片尚未计入原生 Chrome 页面验收，因为当前 Mac 仍锁屏；解锁后需用电脑控制 Chrome 通过 DevTools 界面阻断本地片库请求，复验四个路由的错误态、恢复态、五语言、明暗主题和 390/834/1440 视口。

## 2026-09-24 上游权益交付 outbox

套餐购买与自动续费现在在本地余额/订单事务内同时写入 `UpstreamDeliveryTask`，保存脱敏参数快照、幂等键、尝试次数和交付状态。后台任务接口只处理到期的 `pending` 任务；成功标记 `succeeded`，已知业务拒绝标记 `failed`，网络未知结果进入 `needs_reconcile` 并禁止盲目重试。`/api/shop/orders`、后台订单列表/详情会返回任务状态，超级管理员可通过 `/api/admin/upstream-deliveries` 查看或执行队列；worker 由 `UPSTREAM_DELIVERY_WORKER_ENABLED=true` 显式启用，避免本地旧任务意外触达真实上游。`scripts/upstream-delivery-stub-e2e.mjs` 使用本机 stub 覆盖本地扣款先提交、成功幂等、`ok:false` 业务失败显式重试、超时未知状态和清理，**10/10** 通过。该切片同样等待解锁后用原生 Chrome 验证订单页显示交付状态。

## 2026-09-23 公开配置 API 白标边界复验

公开配置接口此前会把数据库中误配置的上游文档、媒体/下载地址、Telegram 地址和媒体线路原样返回；即使页面组件后续隐藏这些值，网络响应仍可泄漏上游品牌与域名。现已在 `app/api/public/config/route.ts` 统一复用 `safeHref`、`safeMediaHref` 与 `safeSiteUrl`，同时覆盖 JSON/text 两种媒体线路响应和历史 Telegram 别名，非法协议、上游主机及已知上游入口回退为本地安全值或直接过滤。`scripts/white-label-links-e2e.mjs` 新增 API 响应断言，真实 Chromium **54/54** 通过；`npx tsc --noEmit`、定向 ESLint、`git diff --check` 均通过。事务证据位于 `artifacts/public-config-whitelabel-transaction/`，回滚副本复验通过，窗口内无上游请求。

## 2026-09-23 公共自由文本白标边界复验

管理员可编辑的教程、文档、公告、媒体线路标签和客户端下载提示不再把误粘的上游域名、Telegram 入口或品牌变体原样显示给客户；共享过滤器同时处理普通文本、Markdown 链接和任意上游子域，公开配置/线路接口与根布局 metadata 也经过同一边界，客户自有帮助链接保持可见。`scripts/public-content-whitelabel-e2e.mjs` 真实 Chromium **19/19** 通过，覆盖公开 API、独立线路接口、文档 SSR、根布局标题、教程页、公告页、下载提示、临时数据清理与上游零触达。事务证据位于 `artifacts/public-content-whitelabel-transaction/`。

## 2026-09-23 工单 alias 路由浏览器复验

`/user/help/tickets` 是用户中心导航可达的独立入口，虽然与 `/user/help/support` 共享 `UserSupportPage`，此前专项工单脚本只访问后者，主题/响应式扫描也不能证明 alias 的真实读写闭环。本轮新增 `scripts/tickets-alias-ui-check.mjs`：以临时本地账号在 alias 路由完成建单、详情、追问、关单、重开，并逐项检查数据库状态；随后覆盖 zh / zh-TW / en / ko / ja 的正文与顶部路由标题、明暗主题、390 / 834 / 1440 三档弹窗边界、横向溢出、浏览器控制台和上游零触达。真实 Chromium **42/42** 通过；既有 `/user/help/support` 专项回归 **45/45** 通过。事务证据位于 `artifacts/tickets-alias-ui-transaction/`。

## 2026-09-23 媒体播放白标边界复验

播放器线路和字幕地址现在先保留绝对 URL，再统一经过 `safeMediaHref`；线路域名不会把上游绝对地址拼成看似本站的路径。播放源弹层与原生 `<track>` 同时隐藏上游域名和危险协议字幕，仅保留合法站内/公网 HTTP(S) 字幕。`scripts/media-assets-e2e.mjs` 以浏览器响应注入夹具验证这一消费边界，真实 Chromium **43/43**；既有 `scripts/play-ui-check.mjs` 回归 **137/137**，覆盖播放、续播、字幕菜单、统计、五语言、明暗主题和 390/834/1440 响应式。事务证据位于 `artifacts/player-subtitle-whitelabel-transaction/`。

## 2026-09-23 后台登录白标复验

后台登录页改为从公开配置读取 `site_name` 与本地 `site_logo`，自定义品牌更新后标题、Logo `alt` 和图片路径同步变化，默认品牌不再写死在该入口。`scripts/admin-login-brand-e2e.mjs` 真实 Chromium **8/8**，覆盖桌面/移动视口、默认品牌排除和上游零触达；事务证据位于 `artifacts/admin-login-brand-transaction/`。

## 2026-09-23 公开认证壳白标复验

登录、注册、找回密码共享的 `PublicAccountShell` 改为按公开 `site_name` 替换五语言中的固定品牌文本。`scripts/public-account-brand-e2e.mjs` 在 390x844 真实 Chromium 下覆盖 `/login`、`/signup`、`/forgot-password`，实测 **14/14**；三页均显示自定义品牌、无默认品牌、无横向溢出且无上游请求。事务证据位于 `artifacts/public-account-brand-transaction/`。

## 2026-09-23 404、退订与后台壳白标复验

404 页、邮件退订页和已登录后台壳层改为读取可配置 `site_name`；退订页的服务端 metadata 同步读取站点名，五语言客户端文案随配置更新。新增 `scripts/whitelabel-surface-e2e.mjs`，真实 Chromium 覆盖 404、退订正文与标题、临时超级管理员后台顶部和账户菜单，实测 **14/14**；默认品牌、上游请求和开发日志触达均为零。事务证据位于 `artifacts/whitelabel-surface-transaction/`。

## 工作顺序

1. 以上游实际页面及当前 manifest 为依据，检查公开页、认证页、会员中心、流媒体页面的结构、文案、资源、状态和交互。
2. 每项前端改动验证桌面 / 平板 / 手机、明暗主题、五种语言、悬停与页面切换；缺陷修复后复验。
3. 在已对齐的页面上逐项完成并验证业务闭环：账号登录、订阅套餐、团队子账号、流量、订单资金、兑换、工单求片、公告、教程、测速。
4. 本地自动化使用临时数据；涉及成员管理的验证启用上游熔断或本地替身，避免测试修改真实上游客户。浏览器单实例串行运行。

## 2026-09-23 本轮验收

上游实时版本：`manifest-2c4436a5.js`，42 条路由记录；首页 `landing-ByBitcye.js`，订阅状态谓词来自 `user-yeT8Hnxc.js`。与 9 月 21 日记录相比路由集合未增加，本轮没有把历史 63 条口径误当现值。

本轮追加了测速与播放页的浏览器复验。测速专项发现无产品回归，播放专项发现并修正两类验收缺陷：原脚本删除了首片进度却没有自建“继续观看”夹具，导致续播分体胶囊分支依赖其他脚本的历史状态；分体胶囊的 0px 收缩半区被 Playwright `:visible` 错判为不存在；字幕菜单退出动画节点与切换语言后的文案筛选也会造成严格定位误报。现改为自包含临时 `MediaPlaybackState`、稳定 `data-preplay-action`/结构类定位与 SQLite busy timeout，并在播放诊断轨道中把实际源编码 `H264` 统一为上游显示 `H.264`（预播放版本标签仍保持 `H264`）。

| 项目 | 发现与修复 | 当前验收 |
| --- | --- | --- |
| 线路测速页 | 匿名登录门禁、内嵌登录、线路鼠标/键盘切换、32MiB 原生测速、取消与服务端报告、IP 掩码/复制、主题、无套餐拒绝和三档响应式均通过；账号夹具流量保持可追溯，未纳入总回归以避免共享测试账号的流量累积 | `scripts/speed-ui-check.mjs`，`73/73` |
| 流媒体播放页 | 单按钮与续播分体胶囊悬停展开、原生视频解码、播放/暂停/快进快退/音量/全屏/截图、字幕轨道/延迟/字号五语提示、统计面板轨道格式、进度保存与从头播放、明暗主题、390/834/1440、触屏锁定、无套餐门禁 | `scripts/play-ui-check.mjs`，`137/137` |
| 动效与页面切换 | 复验 Tailwind 动画时长、入场位移/缩放、会员中心按 pathname 重挂载、玻璃按钮聚光层、教程 prose 排版和细滚动条；首次冷编译重跑后确认页面切换动画无回归 | `scripts/motion-parity-check.mjs`，`39/39` |
| 会员中心导航与旧链接 | 对齐新版侧栏分组与入口，确认工单/公告/客服/教程不再出现在导航但历史深链仍可打开；兼容 Next 开发态懒编译与自动重启 | `scripts/sidebar-parity-check.mjs`，`23/23` |
| 窄屏关键页面 | 320px / 430px 视口复验登录、定价、后台登录、会员首页、订阅页、播放页和后台刷新操作；套餐游客 CTA 已按当前登录回跳链接断言，弹窗控件、明暗主题和无横向溢出均通过 | `scripts/narrow-viewport-check.mjs`，`140/140` |
| 后台交互弹窗主题 | 工单详情、订单详情/人工处理/撤销结算、代理折扣与取消、备份删除/设置/恢复、用户导入、新增用户、到期通知等高风险弹窗在浅色/深色主题下逐一打开；验证 Provider 实际应用主题、面板亮度、可见文本量和最低对比度，并确认本轮没有触达上游 | `scripts/interaction-theme-check.mjs`，`98/98` |
| 全站 HTTP 与权限回归 | 预热 105 条公共路由和 17 条自定义后台路由后，串行检查公共页面/API、未授权边界、管理员页面/API、套餐/健康/流程用途、E2E 与上游熔断日志 | `scripts/verify.mjs`，`205/205` |
| 后台用户管理抽屉 | 四页签、390/834/1440 响应式、明暗主题、余额调整与审计、七项紧急操作、会话撤销但保留 Platform API Key、Passkey/TOTP/邮箱变更、级联删除与留存快照均通过；专项脚本改为等待安全视图终态并按当前匿名 `401` 权限模型断言 | `scripts/admin-user-drawer-check.mjs`，`134/134` |
| 全站明暗主题扫描 | 修正扫描器对 Recharts SVG `fill` 坐标轴文字的隐藏注入，避免把可见坐标轴误报为消失文字；全量公开页、会员中心、流媒体、测速和后台路由重新扫描，结构性上游熔断保持有效 | `scripts/theme-sweep.mjs`，`904/904`（13 条软对比度/装饰性警告，无硬失败） |
| 全站五语言浏览器扫描 | 运行时切换与刷新持久化、五语言外壳、会员中心、流媒体、测速、求片和认证页均通过；`57` 个页面覆盖，跨语言冻结中文检查无失败 | `scripts/locale-sweep.mjs`，`1100/1100`；静态键集 `114/114` |
| 全站响应式扫描 | `168` 个页面/视口组合覆盖公开页、会员中心、流媒体、测速和后台；横向溢出、超宽内容、侧栏断点、文本下限、门槛页替换和未渲染页面均通过 | `scripts/responsive-sweep.mjs`，`739/739` |

| 项目 | 发现与修复 | 当前验收 |
| --- | --- | --- |
| 首页账号入口 | 游客原先固定显示「进入后台」。现按上游显示「免费注册」，链接到带套餐回跳参数的登录页；登录用户显示后台入口；有效且未退订的订阅另显示流媒体入口。导航与首页共用账号查询 | `scripts/landing-account-e2e.mjs`，54 项 |
| 首页视觉 | 修正主标题 -0.06em 字距与第二行颜色，移除重复压暗棱镜背景的渐变，向下箭头放在文案前。已登录双按钮可换行，并补齐浅色主题 | 同上；390 / 834 / 1440 截图及五语交互 |
| 动画中断 | 浏览器首跑捕获 `Viewport size changed` 未处理异常。主题与路由过渡分别处理 ready 的取消和 finished 的真正更新失败；快速切换时只清理最新主题过渡标记 | 首页 54/54 复验通过；`scripts/view-transition-interruption-check.mjs` 8/8 |
| 改密后的会话恢复 | 接口原有改密、加密留存与会话撤销已接通；浏览器发现失效提示缺少登录入口。补齐五语「重新登录」链接并保留 `/user` 回跳 | `scripts/agent-users-security-e2e.mjs` 41/41，含真实旧 Cookie、旧密码拒绝、新密码登录、页面渲染 |
| 定价页 | 主色按上游改为蓝色；四个套餐 CTA 不再跳到旧注册页，游客进入带套餐页回跳的登录页，登录用户直达订阅套餐；修复手机导航底部偏好菜单越出抽屉、可见但无法点击的问题 | `scripts/pricing-parity-check.mjs` 117/117；五语、明暗主题、390 / 834 / 1440、卡片/按钮/FAQ 悬停、游客与登录 CTA、横向溢出、console、请求失败、5xx、上游触达 |
| 公开认证页 | 邮箱验证关闭时注册表单隐藏邮箱/验证码并允许 `email=null` 注册；开启时保留邮箱格式、唯一性、后缀策略和验证码校验。实时对照找回密码页后，修正输入框边框、恢复方式几何、语义底色、悬停位移、移动 TOTP 与浅色选中态；继续实时对照注册页后，统一五语账户标题/卖点，并修正邀请码六格的圆角、间距、字号、前景底色、聚焦环及页脚对齐。实时对照登录页后，把卡片内注册入口改为左对齐、14px/21px、72% muted，并补齐浅色主题 | `scripts/auth-public-parity-check.mjs` 330/330；五语、明暗主题、390 / 834 / 1440、登录/注册/找回密码、默认/悬停/聚焦计算样式、移动 TOTP 单列、邀请码键盘输入、双状态注册、真实无邮箱注册、横向溢出、5xx、上游隔离；事务证据 `artifacts/forgot-account-style-transaction/`、`artifacts/signup-live-style-transaction/`、`artifacts/login-live-style-transaction/` |
| 订阅结算与充值复验 | 结算预览检查由固定等待改为等待终态，避免 Next 开发态冷编译时在加载骨架阶段误报操作类型、应付金额和充值入口缺失；产品逻辑确认预览不扣余额、余额不足显示前往充值，法币/数字货币充值两步流程均正常 | `scripts/subscription-ui-check.mjs` 83/83；五语、套餐卡悬停、预览 `commit:false`、余额保护、充值配置、支付订单、明暗主题、390 / 834 / 1440、上游隔离 |
| 订阅记录与变更策略 | 订阅购买/续费/切换记录按时间、套餐明细、折抵/退回和五语主题响应式渲染；变更开关、折抵开关、团队豁免、订单快照与后台持久化策略复验 | `scripts/subscription-records-ui-check.mjs` 45/45；`scripts/subscription-switch-policy-e2e.mjs` 96/96 |
| 自定义后台路径与资金设置 | 修复 `admin_path=studio-console` 时内部 `/admin/*` rewrite 再次被旧路径重定向导致的循环；内部 rewrite 使用私有标记，旧 `/admin/*` 仍正确 308 到自定义路径 | `scripts/currency-e2e.mjs` 126/126；自定义后台站点设置、货币符号/单位、订阅/充值/兑换/订单、明暗主题、响应式、上游隔离 |
| 注册安全后台复验 | 自定义后台路径修复后，邮箱后缀白名单、Gmail 别名限制、空名单警示、后台双向保存和关闭邮箱验证无邮箱注册全部恢复通过 | `scripts/email-policy-e2e.mjs` 64/64；上游隔离和设置/账号/验证码清理均通过 |
| 兑换码批量管理 | 批量禁用/启用/删除、已使用码保护、状态筛选、CSV 导出、兑换拒绝和权限矩阵复验；更新过时的普通用户权限断言为统一模型的 403 | `scripts/redeem-batch-e2e.mjs` 38/38；测试兑换码、用户、订单和浏览器状态均清理 |
| 兑换码并发资金边界 | 同码并发仅一次入账、生成卡密余额条件扣款、激活订单与快照一致、无 500 错误和清理闭环 | `scripts/redeem-concurrency-e2e.mjs` 20/20 |
| 工单与客服回复 | 完整复验用户建单/追问、限流、越权隔离、后台搜索与未读、客服回复、关单/重开、旧 `reply` 兼容和历史裸种子自愈时间线 | `scripts/ticket-e2e.mjs` 101/101；匿名/普通用户权限、数据库线程、状态和上游隔离均通过 |
| 公告弹窗与公告中心 | 发布/编辑/停用公告、弹窗互斥、已读墓碑、本地图片安全、公告中心、接口失败态、匿名/普通用户权限、五语主题响应式复验 | `scripts/popup-notices-e2e.mjs` 98/98；公告与测试账号清理、上游隔离均通过 |
| 教程与 Markdown 详情 | 后台图标/分类/排序/基准浏览量、发布编辑停用、公开列表、详情浏览量、Markdown 渲染、错误恢复、主题响应式和分类管理复验 | `scripts/tutorials-e2e.mjs` 83/83；教程、分类、测试账号清理均通过 |
| 团队/子账号管理 | 团队套餐卡、成员搜索/状态筛选、创建/编辑/删除、流量与重置日、下载权限、同时播放同步、移动卡片、无套餐空态和明暗主题复验 | `scripts/team-ui-check.mjs` 91/91；上游隔离和测试数据清理均通过 |
| 求片多语言与浏览器回归 | 求片提交、个人请求、请求广场、限制管理、议题详情五语切换与页面结构回归 | `ONLY='media-requests' scripts/locale-sweep.mjs` 250/250；`routes=63 covered=57`，无上游直连 |
| 团队套餐结算向导 | Global/Premium 团队方案新购、续费、升级、降级、席位/流量/并发同步、余额保护、服务端参数校验、目录隔离和三档响应式复验 | `scripts/team-wizard-check.mjs` 140/140；上游隔离、订单/套餐/成员清理均通过 |
| 会员概览与套餐状态 | 五语言、明暗主题、手机/平板/桌面、已购/未购/已取消套餐、流量余额购买、设备播放统计、线路选择与本地化错误闭环 | `scripts/user-overview-i18n-check.mjs` 491/491；测试订单、会话、账号和设置均清理 |
| 流媒体深层页面 | 热播、合辑、人物、教程详情、求片议题详情；收藏写入、排序参数持久化、教程浏览量、主题对比度和三档响应式 | `scripts/media-deep-pages-check.mjs` 150/150；排序检查改为等待真实 URL 状态，避免冷编译竞态 |
| 活跃会话与 API Key | 会话筛选/锁定/重命名/撤销、API Key 三步身份验证与一次性明文展示、失败态、主题和响应式 | `scripts/sessions-ui-check.mjs` 100/100；安全页冷 webpack 编译等待提升至 120 秒 |
| Passkey | 虚拟认证器注册、登录、改名、普通移除、恢复移除、会话撤销、5 枚上限、邮箱门槛、主题和响应式 | `scripts/passkey-ui-check.mjs` 145/145；浏览器控制台、服务端失败响应和上游隔离均通过 |
| 应用下载与教程联动 | 六平台顺序/版本/图标、外链安全、非法 URL 隔离、空态、默认与自定义提示、后台自动保存、主题和响应式 | `scripts/app-downloads-e2e.mjs` 134/134；设置 value/isPublic、账号和自愈快照均恢复 |
| Telegram 恢复渠道 | 邮箱证明、Bot 深链、Webhook 绑定、解绑、无邮箱阻塞、危险确认、主题与响应式；修复解绑成功后卡片依赖异步 profile 回读导致的旧状态窗口，先清空本地 `telegramId` 再回读确认 | `scripts/telegram-ui-check.mjs` 99/99；本地 Bot 替身、账号、令牌和设置均清理 |
| 代理商统计与导出 | 全局统计、分页/搜索不影响排行榜、零消费代理、折扣/角色校验、转化/消费 CSV 和移动后台卡片 | `scripts/agents-stats-e2e.mjs` 全部通过；夹具订单、佣金和代理账号已清理 |
| 团队成员上游写路径 | 替身登录凭据隔离、401 重登、创建/更新/删除、全失败与部分失败扇出、浏览器创建、熔断降级 | `scripts/team-write-stub-e2e.mjs` 81/81；日志陈旧时改用替身请求结构证据，指针和熔断均按顺序清理 |
| 支付回调通知 | EPay/MGate/Coinbase 签名、金额/商户/币种校验、幂等结算、重复通知、后台异常订单详情与人工重试入口；后台订单 API 读取加入 dev 编译 HTML 响应重试，避免冷编译竞态误报 | `scripts/payment-notify-e2e.mjs` 26/26；通知夹具和余额恢复 |
| 支付回调重试 | 正确签名结算、重复重试保护、错误签名/金额/Coinbase 不可重放、MGate 绑定校验、匿名 401 与参数错误 | `scripts/payment-retry-e2e.mjs` 全部通过；权限断言更新为匿名 401 |
| 数字货币充值 | 后台配置、公开链/代币列表脱敏、充值弹窗二维码与倒计时、订单快照、人工到账单次入账、重复结算保护、通道开关、浅色主题与权限边界均通过；专项不再把“本轮路径在上游调用前短路”误报为缺少熔断痕迹 | `scripts/crypto-recharge-e2e.mjs`，57/57；启动熔断、日志零泄漏与测试数据清理均通过 |
| 后台角色权限矩阵 | 超级管理员/媒体管理员/普通用户/匿名对后台 API、菜单、页面跳转、媒体资产、工单、求片限制和会话失效的边界复验 | `scripts/admin-role-access-e2e.mjs` 318/318；自定义后台路径与上游熔断均通过 |
| 媒体状态与播放进度 | 收藏/取消收藏、电影/剧集/人物类型过滤、已看与季/剧集联动、播放进度夹断与墓碑、继续观看首页和详情页按钮 | `scripts/media-state-e2e.mjs` 129/129；测试状态、收藏、浏览器会话和控制台错误均清理 |
| 媒体资产与线路选择 | 后台版本/字幕 CRUD、真实资产优先与演示回退、详情版本弹层、线路参数、原生解码、播放进度资产 ID、移动端无溢出和后台资产页 | `scripts/media-assets-e2e.mjs` 37/37；临时资产与账号已清理 |
| Telegram 通知任务 | 注册/订单/提现/异地登录通知、到期/流量扫描、模板变量、静默去重、命令菜单、公开配置脱敏、Webhook 鉴权 | `scripts/telegram-notify-e2e.mjs` 140/140；脚本显式快照并关闭邮箱验证以隔离注册夹具 |
| 邮件提醒任务 | 开关、到期/流量人群、无邮箱计数、SMTP spool、模板主题、静默/强制重发、发送记录筛选和后台立即扫描 | `scripts/email-alerts-e2e.mjs` 93/93；匿名权限按 401、普通用户按 403 验证 |

| 邀请返利中心 | 邀请统计、永久返利比例、成员状态、佣金与提现记录、门槛校验、复制链接、错误降级、主题和移动/平板布局；页面改用专用邀请接口，不再请求团队成员端点 | `scripts/invite-ui-check.mjs` 88/88；熔断启动断言、无上游请求、提现夹具与账号清理均通过 |
| 后台邀请返利中心 | `/admin/referrals`（含自定义后台路径）概览明细、佣金流水搜索/状态筛选、提现待审核/驳回退款/核销状态流转、明暗主题与 390/834/1440 视口 | `scripts/referrals-ui-check.mjs` `43/43`；真实浏览器请求、数据库状态、无控制台错误、无上游请求，夹具已清理 |
| 代理统计与导出 | 全局统计、排行榜、零消费代理、搜索/分页隔离、折扣/角色校验、转化与消费 CSV、移动后台卡片 | `scripts/agents-stats-e2e.mjs` ALL GREEN；夹具代理、订单、佣金和账号已清理 |
| 并发资金边界 | 商城购买、套餐切换、流量包、团队结算和优惠码并发只允许正确次数扣款；钱包不为负、审计与订单数量一致 | `scripts/shop-concurrency-e2e.mjs` ALL GREEN (11 checks)；`scripts/team-settlement-concurrency-e2e.mjs` ALL GREEN (8 checks)；`scripts/coupon-concurrency-e2e.mjs` ALL GREEN (8 checks) |
| 支持中心独立 UI | 五语言标题/关闭控件、工单详情弹窗、主题对比度、390/834/1440 视口、建单/追问/关单/重开交互和错误边界 | `scripts/support-ui-check.mjs` `45/45`；无控制台错误、无上游请求 |
| 会员中心语言复验 | 当前工作树下重新覆盖 19 个会员路径 × zh / zh-TW / en / ko / ja，含教程详情、求片子页和动态议题页 | `ONLY='^/user' scripts/locale-sweep.mjs` `548/548`；未触达上游，测试账号已清理 |
| 后台流量统计与风险面板 | 修复风险面板继承用户接口前 100 行分页边界而漏报账号的问题；低流量与 7 日到期预警改用 dashboard 全局集合，dashboard 失败时仍降级为可见列表本地计算；覆盖刷新、上游团队流量未返回和测试数据清理 | `scripts/traffic-ui-check.mjs` `12/12`；专项主题 `40/40`、响应式 `40/40`；无非预期控制台错误、无上游请求 |
| 后台概览仪表盘失败与竞态 | 修复首次数据请求失败后静默显示全零卡片、把故障伪装成真实零业务的问题；首次失败改为显式错误与原地重试，已有数据刷新失败保留最近成功快照并提示。请求增加单调序列号，较旧并发响应不再覆盖新结果 | `scripts/admin-dashboard-ui-check.mjs` `18/18`；覆盖首次 500、重试恢复、双请求乱序、刷新失败保留、390/834/1440、明暗主题、控制台错误和上游隔离；事务证据 `artifacts/admin-dashboard-transaction/` |
| 白标外链与上游泄漏 | 页头桌面/移动帮助中心和播放器文档入口统一经过 `safeHref`；公开配置接口同时脱敏文档/帮助、媒体/浏览器、应用下载和 Telegram/社交链接，拒绝 `uhdnow.com` 主机及已知上游 Telegram 入口，非法/空配置回退本地 `/docs`，正常运营方外链保留 `_blank` 与 `noopener noreferrer` | `scripts/white-label-links-e2e.mjs` `54/54`；覆盖自有外链、空值、`javascript:`、上游域名/Telegram 误配及公开配置脱敏；TypeScript/ESLint/diff 检查通过；事务证据 `artifacts/white-label-links-transaction/` |
| 上游凭据配置卫生 | 清除被 Git 忽略的本地 `config/uhd.json` 中遗留的运行时配置；上游凭据仅允许由部署环境或后台配置注入，站点公开配置接口不返回这些字段。当前本地配置为空，因此真实上游同步尚未联通，不能据此宣称同步可用 | `scripts/upstream-credential-hygiene-e2e.mjs` `8/8`；覆盖配置文件、管理员配置 API、站点配置 API、后台五个输入框和开发日志，并确认测试熔断标记已清理 |
| 团队成员 API 业务失败 | 使用用户现有 Chrome 中的合作伙伴文档逐项核对认证、分页、筛选、字段范围、流量单位和时间格式；修复查询成员在 HTTP 200 + `ok:false` 时未抛错、可能被调用层误当成空列表的问题。成员 CRUD 现统一判断业务状态，团队页仍可在查询故障时降级显示本地镜像 | `scripts/team-write-stub-e2e.mjs` `84/84`；本机替身覆盖业务失败，真实浏览器刷新验证本地成员保留，无真实上游写入 |

截图：`output/playwright/upstream-home-desktop.png`、`output/playwright/local-home-desktop.png` 为修复前对照；`output/playwright/landing-account/` 保存修复后的明暗主题三档视口截图。

动画专项不是把错误从测试白名单中排除：先在真实浏览器发现失败，再修复产品；专项另外调用原生 `skipTransition()` 主动中断，验证主题和导航依然完成，并覆盖减少动态效果及缺少 API 的降级。

账号测试自建随机用户，结束清理会话、邀请码、安全事件、用户和账号限流记录；不会修改现有客户。真实网关、邮件、Telegram 等外部集成的历史替身验收不等同生产凭据联调。

## 后续验收入口

- 前端：继续使用最新上游对照登录态会员页面和流媒体页面；首页、定价页和认证页发现的遗漏说明仅凭路由数和文案扫描不足以宣布完全复刻。
- 主题、语言、响应式：已有 `theme-sweep.mjs`、`locale-sweep.mjs`、`responsive-sweep.mjs`、`narrow-viewport-check.mjs`，按改动范围串行运行，记录当前结果。
- 账号：`security-flow-e2e.mjs`、`sessions-ui-check.mjs`、`passkey-ui-check.mjs`、`telegram-ui-check.mjs`。
- 订阅、团队、流量：`subscription-ui-check.mjs`、`subscription-records-ui-check.mjs`、`team-ui-check.mjs`、`team-wizard-check.mjs`、`team-write-stub-e2e.mjs`。
- 资金、兑换：`currency-e2e.mjs`、`payment-notify-e2e.mjs`、`payment-retry-e2e.mjs`、`crypto-recharge-e2e.mjs`、`redeem-batch-e2e.mjs`。
- 工单、求片、公告、教程、测速：`ticket-e2e.mjs`、`media-requests-e2e.mjs`、`popup-notices-e2e.mjs`、`tutorials-e2e.mjs`、`speed-ui-check.mjs`。

上表以外模块的实现与历史证据见 `admin-backlog.md`、`upstream-frontend-spec.md`；本轮未把它们重新计作实测通过。

### 2026-09-25 原生 Chrome 播放线路复验

继续复验时发现播放源弹窗显示 `No route available`，原因是一次性导入夹具没有配置 `media_lines`，并非媒体资产或播放器故障。临时写入本地白标线路 `本地演示线路`（`http://127.0.0.1:5001`）后，原生 Chrome 中观察到：源弹窗显示 `本地演示线路 · Ready`；选择 `Fixture 720p` 后地址只携带本地 `line=cua-local-line`；播放器阶段依次显示 `Opening source`、`Analyzing container`、`Ready(1280×720)`，视频画面正常渲染。播放进度写入观看账号 `3852` 的 `MediaPlaybackState`，代理账号 `3851` 无对应记录；静态检查 `npx tsc --noEmit` 退出码为 0，媒体文件请求为 HTTP 200 / `video/mp4` / 969201 bytes。可见页面、链接和地址栏均为本地白标身份，未出现上游域名或品牌。

复验结束后删除一次性管理员/观看账号、会话、播放状态、导入媒体、资产、来源绑定、导入合辑和 `/tmp/cua-media-stream.json`，并删除临时 `media_lines` 设置；原有 `site_media_url=''` 保持不变。关闭临时本地 Chrome 标签，保留原始 `uhdnow.com/stream` 标签。

### 2026-09-25 媒体字幕上游白标边界

修复媒体资产读取时无条件把字幕 URL 包装为本站播放代理的问题。现在字幕投影先经过 `safeMediaHref()`，被拒绝的上游域名或危险协议在生成代理 token 前直接丢弃；合法本地字幕仍保留，播放器 `<track>` 与版本弹层不会暴露上游字幕身份。`scripts/media-assets-e2e.mjs` 同一临时夹具由基线 **40/42（exit 1）** 修复为 **42/42（exit 0）**，真实视频仍为 `readyState=4`、`1280x720`、`10s`，并保留所选资产上报；回滚后恢复 **40/42（exit 1）**。TypeScript、定向 ESLint、回滚语法、补丁重建与 `git diff --check` 均 exit 0。四角色证据位于 `artifacts/media-subtitle-white-label-transaction/`。本轮使用本机 Chromium fallback，原生 Chrome CUA 当前仍不可用，因此该脚本结果不替代设备恢复后的原生 Chrome 实页验收；未触达真实上游，临时夹具和媒体线路设置均已清理。

### 2026-09-25 播放源编解码与白标操作入口

播放源弹层补齐 Dolby Vision 元数据归一化与网页兼容性门禁：支持嵌套 ffprobe 字段及直接 `dv_profile` / `dv_bl_signal_compatibility_id` / 增强层标记，Profile 5/7 和不满足 HDR10 基础层条件的 Profile 8 会显示明确原因并禁止网页播放；合法版本保持可播放。每个版本的复制/下载入口都经过本站 URL 安全边界，下载使用同源代理，剪贴板失败时弹出五语言本地化手动复制提示。`scripts/media-play-source-parity-check.mjs` 基线 **7/15（exit 1）**、修改后 **15/15（exit 0）**、回滚 **7/15（exit 1）**；TypeScript、定向 ESLint、补丁重建、回滚语法和 diff 检查均通过。四角色证据位于 `artifacts/media-play-source-parity-transaction/`。本轮为本机 Chromium fallback，不替代原生 Chrome CUA 实页验收，未触达真实上游。

### 2026-09-25 团队成员远端创建补偿

团队成员创建遵循“先上游、后本地镜像”时，如果本地唯一约束失败，现在会尝试删除刚创建的远端成员；删除返回 404 视为已清理，网络未知或其他删除失败返回中性 **502** 并保留本地可核对状态，不再静默留下上游孤儿账号。`scripts/team-member-create-compensation-e2e.mjs` 基线观察到 `creates=2 / deletes=0 / localRows=1 / statuses=[200,500]`，修改后成功清理分支 `creates=2 / deletes=1 / statuses=[500,200]` **6/6**，未知清理分支返回中性 502 **5/5**；既有团队写回归 **85/85**。事务证据位于 `artifacts/team-member-create-compensation-transaction/`，未触达真实上游。另修正 `scripts/media-assets-e2e.mjs` 的线路夹具，使公开线路响应与代理服务端 `media_lines` 快照一致；同一媒体回归最终 **42/42**，结束时临时线路、资产、账号和熔断标记均清理。

### 2026-09-25 后台成员本地留存补偿

后台成员创建在上游成功、本地哈希/邀请码/数据库留存失败时，现调用删除补偿；删除返回 404 视为已清理，未知删除结果返回中性 **502** 并保留 `upstreamMemberId` 供人工核对，避免重试产生无主上游账号。`scripts/admin-member-create-compensation-e2e.mjs` 基线为创建 1、删除 0、HTTP 500 孤儿兜底；修改态清理成功/404 均创建 1、删除 1、HTTP 500 中性失败，未知清理为 HTTP 502；四角色证据位于 `artifacts/admin-member-create-compensation-transaction/`，未触达真实上游。

### 2026-09-25 旧版播放上报顺序保护

旧版播放器缺少 `report_seq` 时不再使用到达时间作为新序号。无序报告只能初始化或更新 `reportSeq=0` 的旧记录；在有序 `finished` 或清除历史墓碑之后，迟到的无序 `stopped/progress` 仍返回确认但不会覆盖最新状态。`scripts/media-report-legacy-sequence-e2e.mjs` 基线 **9 checks, 5 failures**，修改态 **9 checks, 0 failures**，独立副本回滚恢复基线行为；TypeScript、ESLint、语法、补丁重建和 `git diff --check` 均 exit 0。四角色证据位于 `artifacts/media-report-legacy-sequence-transaction/`，未触达真实上游。

### 2026-09-25 上游权益创建后的身份持久化失败兜底

上游创建成员成功后，如果本地写入 `User.uhdMemberId` 与 `UpstreamDeliveryTask.upstreamMemberId` 的事务失败，worker 现在把远端成员 ID 安全保留到任务并进入 `needs_reconcile`；人工核对匹配后再补齐本地用户身份，重放不会重复创建。共享逻辑覆盖订阅、团队结算和流量/兑换权益创建分支。`scripts/entitlement-delivery-identity-check.mjs` 基线保持任务身份为空并永久 `unresolved`，修改态为一次创建 → `needs_reconcile`（任务保留远端 ID）→ `matched/succeeded`，随后重放创建次数仍为 1；两态均 exit 0。定向 HTTP `scripts/entitlement-delivery-stub-e2e.mjs` **21/21**，订阅身份兼容回归 exit 0，TypeScript、ESLint、语法、补丁重建、回滚与重新应用均 exit 0。四角色证据位于 `artifacts/entitlement-identity-fallback-transaction/`，仅使用本地内存/loopback 替身，未触达真实上游。

### 2026-09-25 公开联系邮箱白标边界

公开配置与文档页现在把 `site_contact_email`/`contact_email` 作为邮箱身份单独处理：白标过滤后若上游地址变成不完整或非法邮箱则返回空值，由页面使用运营方默认地址 `support@shiyu.media`；自有邮箱保持原样。纯函数同输入基线会留下错误的非空 `support.com`，修改后变为 `support@shiyu.media`；独立回滚副本恢复基线，补丁重建与修改候选字节一致。`contact-email-browser-check.mjs` 覆盖 1440/834/390 三档、公开配置、定价页、文档页、上游误配/自有地址和零上游请求，**57/57**；本轮合入后 `npm run verify` **97/97**，TypeScript、目标 ESLint、语法和 diff 检查均 exit 0。四角色证据位于 `artifacts/contact-email-whitelabel-transaction/`，未触达真实上游。

### 2026-09-27 原生 Chrome 关键闭环验收

使用用户现有原生 Google Chrome 在 `http://127.0.0.1:5001` 完成实页复验。播放器从暂停恢复后，控件显示 `暂停`；暂停并调整进度后显示 `0:09 / 0:10` 与 `播放`；点击退出播放返回媒体详情页。数据库在清理前观察到本地播放账号的 `MediaPlaybackState` 已写入 `positionTicks=95950000`、所选 `assetId` 与单调 `reportSeq`，证明进度上报落库；随后删除一次性账号、会话、播放状态、导入媒体、资产、绑定和导入合辑，残留断言通过，`site_media_url=''` 保持不变。

在后台站点设置页通过原生文件选择器上传工作区 `LOGO.png`。页面显示“上传成功”，设置值持久化为本地 `/uploads/...-LOGO.png`，服务端输出尺寸为 **512×512 PNG**；公开首页实页同步显示本站 Logo 与“视屿影业”品牌。Telegram 设置页实页核对 Bot Token、用户名、API Base、Webhook 密钥、管理员 ID、群组/频道/客服/微信/其他联系方式、群组播报 Chat ID/模板、注册/购买/播放/求片/联系方式等指令开关，以及管理员和用户通知开关。代理权限中心实页显示模板权限勾选、层级下发和“平级代理、平台配置和风控规则由服务端永久隔离”提示；代理管理页显示折扣、余额、佣金、邀请统计和 CSV 导出入口；支付配置实页显示支付方式增改表单与通知域名/接口密钥字段。以上页面只显示本站品牌和本地地址，没有出现上游站点或上游 Telegram 入口。

本轮观察结果：`pnpm run verify` **97/97**；媒体 URL 安全 **18/18**；API 错误边界 **65 checks ALL GREEN**；JWT/TOTP 密钥检查 **7/7**；`pnpm exec tsc --noEmit` exit 0；`pnpm run build` exit 0。仓库级 `pnpm run lint` 仍被既有全仓规则拦截（**612 errors / 265 warnings**，主要为历史 `no-explicit-any` 与 `react-hooks/set-state-in-effect`），不影响上述构建和专项结果。当前本地配置仍启用上游熔断，真实上游同步、生产反代、Telegram Webhook、支付网关和真实 Bot Token 需在部署环境注入后再做联调；本轮未向真实上游发送请求。
