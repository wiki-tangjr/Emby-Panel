# 上游团队成员 API 与本地数据留存

## 文档来源

- 上游合作伙伴文档：`https://docs.uhdnow.com/partner/team-member-api-reference`
- 文档页面标题：团队成员管理 API
- 页面标示的创建时间：2026-07-10
- 页面标示的最近更新时间：2026-08-10
- 本次更新时间：2026-09-10
- 访问方式：受密码与验证码会话保护。访问凭据只保存在运维人员的密码管理工具中，禁止写入仓库、配置示例、日志、截图或本文件。

以下契约来自合作伙伴在浏览器会话中提供并确认的正式文档正文。`lib/uhd.ts` 的行为应与本节保持一致；任何未列出的字段或路径都不应再当作兼容分支保留——**唯一例外见下方「控制台镜像字段」**，那两个字段是我们实测上游控制台确实在发、而正式文档只在响应里列出的，属于有意的额外发送而非兼容残留。

## 调用范围

- 仅允许团队主账号调用，成员账号不能管理其他成员。
- 修改与删除只能作用于当前团队主账号名下的成员。
- 文档明确面向已确认的合作伙伴，不提供公开访问。

## 基础信息

- Base URL：`https://www.uhdnow.com/api/v1`
- `Content-Type: application/json`
- 成功响应：`{"ok": true, "data": {}}`
- 业务失败通常仍返回 HTTP 200，需要按 `ok` 判断，失败信息在 `msg` 字段：
  `{"ok": false, "msg": "团队成员配额已满"}`
- 本地部署当前把主 API 与流量 API 都指向 `https://www.uhdnow.com/api/v1`（见未纳入版本库的 `config/uhd.json` 的 `uhd_api_url` / `uhd_traffic_api_url`）。`.env` 里的 `UHD_API_URL` 留空是有意的：凭据只走该配置文件或后台设置页，不进仓库。正式文档只确认了 `www` 主机，后续如出现主机差异，应以正式文档主机为准并核对部署配置。

## 认证与 Token 缓存

- 先以团队主账号登录一次取得会话 token，在服务端安全缓存并复用；不要为每次新增、修改或删除成员重新登录。
- 请求头使用 `Authorization: <token>`。
- `Authorization` 的值是 token 本身，不要添加 `Bearer ` 前缀。
- 不要把 token 暴露在前端、日志、工单或截图中。
- token 无效或过期时返回 HTTP 401，响应形如：
  `{"ok": false, "msg": "invalid or expired token"}`
- 收到 401 后，清除缓存 token，重新登录取得新 token，再重试原请求。
- HTTP 200 且 `ok: false` 是业务失败，不需要重新登录。

## 单位与时间格式

| 字段 | 格式 / 单位 | 说明 |
| --- | --- | --- |
| `trafficLimit` | GB | 成员流量上限 |
| `trafficUsed` | MB | 成员已用流量 |
| `expireAt`（请求） | `YYYY-MM-DD HH:mm:ss` | 服务端本地时区的绝对到期时间 |
| `expireAt`（响应） | RFC3339 | 例如 `2026-12-31T23:59:59+08:00` |

## 查询团队成员

```
GET /owner/member?page=1&pageSize=20
Authorization: <token>
```

| 参数 | 必填 | 类型 | 范围 / 格式 | 说明 |
| --- | --- | --- | --- | --- |
| `page` | 是 | integer | ≥ 1 | 页码，从 1 开始 |
| `pageSize` | 是 | integer | 1–100 | 每页数量 |
| `memberId` | 否 | string | ULID | 精确筛选成员 ID |
| `memberName` | 否 | string | - | 按用户名模糊筛选 |
| `expired` | 否 | boolean | `true` / `false` | `true` 为已到期，`false` 为未到期 |

响应示例：

```json
{
  "ok": true,
  "data": {
    "page": 1,
    "page_size": 20,
    "total": 1,
    "list": [
      {
        "id": "01JZ1A2B3C4D5E6F7G8H9J0K1L",
        "name": "partner-member-01",
        "expireAt": "2026-12-31T23:59:59+08:00",
        "trafficLimit": 500,
        "trafficUsed": 12800,
        "renew_day": 1,
        "session_count": 2
      }
    ]
  }
}
```

返回字段：

| 字段 | 说明 |
| --- | --- |
| `id` | 成员 ID；修改和删除时使用 |
| `name` | 成员用户名 |
| `expireAt` | 成员到期时间，RFC3339 |
| `trafficLimit` | 流量上限，GB |
| `trafficUsed` | 已用流量，MB |
| `renew_day` | 每月流量重置日 |
| `session_count` | 当前有效登录会话数 |

注意响应分页字段是 `page_size`（下划线），请求参数是 `pageSize`（驼峰）。

## 新增团队成员

```
POST /owner/member
Authorization: <token>
Content-Type: application/json
```

| 字段 | 必填 | 类型 | 范围 / 格式 | 说明 |
| --- | --- | --- | --- | --- |
| `name` | 是 | string | 3–16 字符，全站唯一 | 成员用户名 |
| `password` | 是 | string | 8–32 字符 | 初始登录密码 |
| `trafficLimit` | 是 | integer | 1–4096，GB | 成员流量上限 |
| `days` | 条件必填 | integer | 1–1096 | 未传 `expireAt` 时必传；从创建时刻起计算有效天数 |
| `expireAt` | 条件必填 | string | `YYYY-MM-DD HH:mm:ss` | 绝对到期时间；与 `days` 同时传入时优先使用 |

请求示例：

```json
{
  "name": "partner-member-01",
  "password": "ChangeMe2026",
  "trafficLimit": 500,
  "expireAt": "2026-12-31 23:59:59"
}
```

成功时 `data` 返回成员的 `id`、`name`、`expireAt`、`trafficLimit`、`trafficUsed`、`renew_day` 和 `session_count`。

新增成员要求团队主账号订阅仍有效，且现有成员数未达到套餐成员配额。

## 修改团队成员

```
PUT /owner/member/:member_id
Authorization: <token>
Content-Type: application/json
```

`:member_id` 使用查询或创建接口返回的 `id`。请求体至少传入一个可修改字段。

| 字段 | 类型 | 范围 / 格式 | 说明 |
| --- | --- | --- | --- |
| `password` | string | 8–32 字符 | 设置新密码 |
| `days` | integer | -1096–1096；不能单独传 0 | 相对当前到期时间增减；负数表示缩短 |
| `expireAt` | string | `YYYY-MM-DD HH:mm:ss` | 直接设置绝对到期时间；优先于 `days` |
| `trafficLimit` | integer | 1–4096，GB | 直接设置流量上限 |
| `trafficUsed` | integer | 0–4096000，MB | 直接覆盖已用流量；传 0 可重置 |

请求示例：

```json
{"days": 30, "trafficLimit": 800}
```

```json
{"expireAt": "2027-01-31 23:59:59", "trafficUsed": 0}
```

成功响应：`{"ok": true}`

### 控制台镜像字段（文档未列为可写，但我们确实发送）

`lib/uhd.ts` 的 create/update 载荷里还带两个**本文档表格没有列出**的字段，这是有意为之，不要当作过期兼容分支删掉：

| 字段 | 类型 / 范围 | 文档口径 | 我们为什么仍发送 |
| --- | --- | --- | --- |
| `renewDay` | integer，1–31 | 只在**响应**里以 `renew_day`（每月流量重置日）出现，未列为可写 | 实测上游网页控制台在新增与修改成员时都会提交该字段；我们镜像控制台行为，`POST /api/team/members` 默认取当天日期（`clampInteger(body.renewDay, new Date().getDate(), 1, 31)`），并同步落到本地 `User.trafficResetDay` |
| `activeVideoDeliveryLimit` | integer，0–64（0 = 不限） | 未列出 | 支撑「修改团队同时播放数」：`POST /api/team/settings` 改团队并发后，需要逐个成员下发到上游才真正生效，只改本地库上游不会认 |

风险提示（尚未能实证，因为跑测期间对上游零触达）：若上游某次收紧校验、对未列字段返回 `无效参数`，新增成员会以 502 失败。届时的处理顺序是——先只在 create 上去掉 `renewDay`（重置日仍保留在本地库，功能降级但不阻断建号），确认恢复后再决定 `activeVideoDeliveryLimit` 是否改为「先建成员、再单独 PUT」。**不要因为读文档发现字段没列就顺手删掉**：删掉会让重置日与团队并发在上游侧静默失效，这比建号失败更难发现。

## 删除团队成员

```
DELETE /owner/member/:member_id
Authorization: <token>
```

成功响应：`{"ok": true}`

删除是不可恢复的硬删除：成员账号、成员订阅以及该成员的全部登录会话都会被删除。本地流程必须在删除前保留必要的客户映射与审计记录，不能依赖上游恢复。

## 团队规则与常见失败原因

- 用户名全站唯一；重复用户名不能创建。
- 成员数量受套餐成员配额限制。
- 成员到期后无法观看内容。通过修改接口延长 `days` 或设置新的 `expireAt` 后才能恢复观看。

| `msg` 示例 | 含义 | 处理建议 |
| --- | --- | --- |
| 非团队管理员 | 当前 token 不属于团队主账号 | 使用团队主账号 token |
| 团队成员配额已满 | 达到成员数量上限 | 删除闲置成员或调整套餐 |
| 用户名已存在 | `name` 已被使用 | 更换全站唯一的用户名 |
| 订阅已过期 | 团队主账号订阅已到期，不能新增成员 | 先恢复团队主账号订阅 |
| 成员不存在 | 成员 ID 不存在或不属于当前团队 | 核对 `member_id` 和团队归属 |
| 无效参数 | 字段范围、时间格式或更新内容无效 | 按本文参数说明重新提交 |

## 本地权威数据

上游不承担客户历史数据留存，本地数据库是以下信息的权威来源：客户本地 ID、用户名和联系方式、邀请关系与邀请码、订单和支付状态、余额与佣金、套餐映射、工单、公告阅读以外的运营记录，以及每个客户关联的 `uhdMemberId`。

上游适合提供当前成员的到期时间、流量限额和已用流量。同步只能创建或更新本地映射；上游列表中没有某个 ID 时，系统必须保留本地客户记录并输出待核对列表，不能自动级联删除订单、工单或邀请关系。

由于删除是硬删除且不可恢复，任何自动清理逻辑都必须先经过本地确认与审计，不能仅凭上游列表缺失就删除本地客户数据。

镜像同步的实现位于 `lib/user-sync.ts` 的 `syncUpstreamMembers()`，后台的 `POST /api/admin/sync-users` 与定时任务共用同一份逻辑：

1. 分页拉取全部上游成员（每页 100，最多 50 页，按 5 页一批串行请求，避免压垮上游）。
2. 以 `uhdMemberId` 优先、用户名其次匹配本地记录；命中则更新到期时间、流量限额、已用流量与重置日，未命中则创建镜像用户并补发邀请码。
3. 到期时间忽略 1 分钟以内的漂移，流量字段无变化时不写库，空闲同步因此保持零写入。
4. 每月流量重置日优先采用上游返回的 `renew_day`；缺失时才回退为按 `uhdMemberId`（ULID）解析出的创建日期。
5. 同步只创建或更新，从不删除本地客户；上游缺失的成员以 `missingUpstream` 列表返回，供管理员人工核对。

### 团队成员归属规则

团队主账号的判定不能来自「点击同步的后台管理员」，因为同一份同步逻辑也被定时备份以无请求上下文的方式调用。`getUpstreamAccountName()` 从唯一持有上游凭据的配置中解析出用于认证的账号名，`syncUpstreamMembers()` 再按用户名匹配本地团队主账号，作为镜像成员的 `inviterId`。

归属写入遵循两条不可回退的规则：新建镜像直接挂到该团队主账号；既有的本地邀请关系永不覆盖，只有 `inviterId` 为空的旧镜像才回填。这样既修复了旧同步未写 `inviterId` 导致成员在 `/user/team` 消失的问题，也不会把管理员手工调整过的团队关系改回去。

`GET /api/team/members` 在渲染前还会读取上游成员列表，并按 `uhdMemberId` 优先、用户名其次把本地镜像补进 `owner.referrals` 之外的展示集合。上游是本轮团队席位的权威来源，本地留存是客户历史的权威来源：尚未完成归属回填的旧镜像、以及本地独有的邀请客户都会保留在列表中，不会因为 `inviterId` 暂时为空而消失。

### 专项验收结果

`scripts/user-sync-stub-e2e.mjs` 在不读取真实凭据、不触达真实上游的前提下，用本地替身覆盖了：按上游 ID 匹配、按用户名匹配、新建镜像、旧镜像补齐归属与邀请码、本地独有客户保留、上游缺失成员报告、后台「同步上游」按钮，以及主账号 `/user/team` 的真实浏览器渲染。最近一次执行 16/16 项检查通过。

## 备份与恢复

数据库备份由 `lib/database-backup.ts` 统一执行：

1. 使用 SQLite `.backup` 创建一致性快照，避免直接复制运行中数据库遗漏 WAL 数据。
2. 对快照执行 `PRAGMA integrity_check`，并写入 SHA-256、大小、时间和原因元数据。
3. 记录创建、删除、恢复和失败恢复的 JSONL 审计事件，不写入客户内容或密码。
4. 恢复前先校验来源快照和哈希，再创建恢复前保护点，将经校验的临时数据库原子替换为正式数据库。
5. 自动清理由保留数量控制，保留策略同时作用于手动、定时和恢复前快照。

定时备份在生成快照前会先执行一次镜像同步（`lib/backup-scheduler.ts`）。这样每个快照都包含尽可能新的上游客户数据，避免上游停止留存后本地镜像陈旧。同步失败只记录日志，不会阻断备份本身。服务启动时若发现已超过备份间隔，会立即补跑一次「同步 + 备份」。

手动备份（后台「立即备份」或 `POST /api/admin/backup`）只做数据库快照，不触发上游同步，保证操作即时可预期。

快照文件及其元数据均为运行时数据，已被 Git 忽略。异地或加密副本需要由部署环境的备份系统负责；恢复到另一台服务器时，须同时恢复运行时配置和密钥材料。

## 自动化跑测期间的上游熔断闸门

自动化跑测（`scripts/theme-sweep.mjs`、`scripts/media-deep-pages-check.mjs` 等）绝不允许触发真实上游登录。这条约束曾被违反过一次：整跑主题扫描时 dev 日志记录了 897 次 `GET .../owner/member`（全部只读、无写入），来源是后台页加载时**服务端** route handler 直接用 `config/uhd.json` 的真凭据探测上游。

在浏览器侧用 `page.route` 拦截挡不住这类调用 —— 那些请求由 Node 直接发出，浏览器完全看不到。后台调度器（`lib/backup-scheduler.ts` 的备份前同步与「Missed schedule」补跑、`lib/auto-renew.ts`、`lib/commission-scheduler.ts`）同样与跑测无关却会真登录上游。

因此改为结构性闸门：

1. `lib/uhd.ts` 的三条出站路径（`getToken` / `request` / `checkUserExists`）在发出任何请求前先调用 `assertUpstreamAllowed()`，检查标记文件 `config/.upstream-blocked` 是否存在。
2. 标记存在时立即本地抛错，不发网络请求；调用方按「上游不可达」走既有的降级路径（本地镜像数据、`degraded: true`、离线状态徽标）。因为所有接口都必须经过这三个函数，新增的上游接口和调度器自动被覆盖，无需逐点枚举。
3. 错误信息里的路径斜杠会被转义成连字符（`GET -owner-member`），这样跑测结尾的日志闸门 `/uhdnow\.com|\/owner\/member/` 不会把「被拦下的调用」误判成「真的触达了上游」。
4. 标记文件由 `scripts/lib/upstream-guard.mjs` 的 `acquireUpstreamBlock()` 创建、`process.on('exit', ...)` 释放（覆盖正常退出、崩溃和 `process.exit` 三条路径），并已加入 `.gitignore`。释放不挂在 `cleanup()` 上，因为 `seed()` 开头也会调一次 `cleanup()`，那会在跑测刚起步时就解除保护。
5. 标记带 4 小时有效期（`isUpstreamBlocked()` 按 mtime 判断）：万一某次跑测被硬杀留下残留标记，真实同步也会自愈，不会让线上后台永久静默地停止同步。

`theme-sweep` 除了「日志零触达上游」，还加了正向断言「闸门确实拦住了后端调用」：日志里必须出现 `Upstream blocked by config/.upstream-blocked`，否则「零触达」可能只是本轮压根没走到那些接口（例如管理员登录失败），闸门失效就看不出来了。

### 写路径的替身指针（`config/.upstream-stub`，双钥设计）

熔断闸门解决的是「跑测期间不许碰上游」，代价是**写路径的上游成功分支被完全挡死**：`POST/PUT/DELETE /owner/member` 只在 `uhdMemberId = null`（纯本地）时被测到，「真的把写入同步到上游」这段代码一次也没跑过。以前的绕法是临时改写 `config/uhd.json` 再字节级还原 —— 那个文件存着真实凭据，任何一次还原疏漏都是事故。

现在的结构是 `lib/uhd.ts` 的**替身指针**，关键点是「双钥」而不是一把钥匙：

- `isUpstreamStubbed() = isUpstreamBlocked() && 指针有效`。替身只在熔断标记**同时**生效时才被承认，于是「走替身」与「可真连上游」在结构上互斥，不存在「忘记装闸门但装了指针」这种半开状态。
- 指针只认 `http:` + 本机 host 白名单（`127.0.0.1`/`localhost`/`::1`）+ 持有者 PID 存活 + 4h TTL，任一不满足即 fail closed 回正常路径。PID 存活检查是为了让被硬杀的残留指针自动失效。
- 替身生效时 `getUhdConfig()` **根本不读 `config/uhd.json`**，真实 URL 与凭据不进内存，因此不可能被发往替身。替身模式下硬编码的凭据是 `stub-owner`/`stub-password`，替身只认这一对。
- 出站日志打专用指纹 `Upstream stubbed: METHOD -owner-member…`（斜杠转连字符），`checkUpstreamIsolation` 的三个泄漏指纹（`uhdnow.com` / `/owner/member` / `Upstream Request:`）一个都不命中，于是既有的「零触达上游」闸门在替身轮次里依然成立，同时脚本可以正向断言「替身真的被调用过」。
- **顺序铁律：必须先删指针、再释放熔断标记。** 反过来会有一个窗口是「熔断已解除、指针还在」→ `isUpstreamStubbed()` 变 false → 后端按正常路径读真实凭据并真连上游。`teardown()` 与 `process.exit` 兜底都按这个顺序执行；`seed()` 开头的幂等清理只清种子行，绝不碰指针。
- 指针文件与熔断标记都已进 `.gitignore`。

跑测脚本 `scripts/team-write-stub-e2e.mjs`（**79/79**，本机 `http.createServer` 替身 + 单 Chromium 跑完即关）覆盖：凭据隔离、`Authorization` 值就是 token 本身（无 `Bearer` 前缀，文档口径）、POST 成功落库（`uhdMemberId`、逐字段 payload、`expireAt` 优先于 `days`、bcrypt + `plainPassword`）、PUT 多字段与仅密码、上游 `{ok:false}` → **502 + 中文 msg 透传**、上游 HTTP 500 → **502 + 中性文案**（不把上游主机名带给客户）、撤指针后回落熔断降级、日志闸门（零泄漏 + `Upstream stubbed:` 正向 hits + 密码脱敏）。段 B3 另有一次真实浏览器全链路：从 `/user/team` 填写并提交“添加新成员”，断言成功 toast、弹窗关闭、列表自动出现新成员，以及流量上限、重置日、同时播放、有效期、bcrypt 散列、`plainPassword`、上游 ULID 全部落库，并确认只多一次 `POST /owner/member`。已挂进 `verify.mjs` 的 `runE2EChecks()`。

#### 团队设置扇出的同时播放数（`PUT /api/team/settings`）

上游口径是「套餐及全部成员的同时播放数一起改」，所以这条路由要把 `activeVideoDeliveryLimit` **逐个成员**下发到 `PUT /owner/member/:id`。旧实现是**先写本地、再用 `Promise.allSettled()` 吞掉上游失败**，症状是控制台弹出成功、上游仍在按旧值限流，两边长期不一致且无人报警。现在的口径：

1. 只对**存在 `uhdMemberId`** 的成员串行调用上游（本地专属成员没有上游账号可同步，跳过）。
2. **全部上游写成功之后**，才用一个 Prisma 事务同时更新主账号与全部本地成员。
3. 任一成员失败即返回 **502**，body 带 `error` 与 `failedMembers: [{id, username, reason}]`；`reason` 只认 `upstreamOk === false` 的业务失败或 `response.data.msg`，网络层英文错误（常含 `getaddrinfo ENOTFOUND www.uhdnow.com`）一律替换为「上游同步失败」，不让上游主机名进浏览器。
4. **部分成功是显式状态，不是成功**：已写进上游的成员保留新值，本地镜像整体不提交，响应文案追加「已同步的成员会在本次操作中保留新值，但本地镜像未提交。」。当前策略是**失败可见 + 重试收敛**，尚未做上游补偿回滚——不要为了「看起来干净」把失败改成静默成功。
5. 重试同一值会**重发全部上游成员**（含上次已成功的那位），因为本路由不记录「谁已经同步过」；上游 PUT 是幂等的，重发一次即可把两边收敛到同一值。

`team-write-stub-e2e.mjs` 段 A2 用两个带上游 ID 的种子成员把三种结局钉死：全失败（502 + 两位点名 + 本地三类值全部不动）、部分成功（只让第二位失败，第一位上游确实写入新值，但本地仍整体不提交）、清除失败规则后用同一值重试（两位各重发一次 PUT，上游与本地全部收敛到新值），并断言每次请求体都恰好是 `{activeVideoDeliveryLimit: 新值}`。

#### 401 重登重试路径（此前零覆盖，现已纳入断言）

dev server 是常驻进程，`lib/uhd.ts` 的 token 缓存**跨轮次存活**。这带来两个后果：

1. 第 2 轮起后端不会重新登录（同模式下复用缓存 token 是设计如此），所以「Authorization 必须等于本轮 token」这类断言会偶发变红 —— 2026-09-19 实测 53/56 就是它。
2. 更糟的是，替身若在业务分支之前**不**验 token，上一轮的陈旧 token 会被无条件接受，`request()` 的 401 分支（清缓存 → 重新登录 → 重试原请求）永远测不到，那条断言就成了恒真的装饰。

修法：替身维护 `issuedTokens` 集合，成员路径（**含 GET**）在业务分支之前先验 `issuedTokens.has(auth)`，不属于本轮的 token 一律回 `401 {"ok":false,"msg":"invalid or expired token"}` 并计 `staleTokenHits`；每条记录带 `status` 字段以便区分「成功的」与「被 401 打回的」。判据是 `staleTokenHits === 0 || (发生过重新登录 && 之后仍有请求 200 成功)` —— 首轮冷进程没有陈旧 token，该路径自然不触发，不算失败；跑第二遍才会真正走到（实测 `staleTokenHits=1 logins=1 ok200=1`，仍全绿）。

**验证时必须跑两遍**：只跑一遍等于没测到 401 重登路径。

## 安全待办

- `User.plainPassword` 已完成加密迁移：实时库与历史备份中的可恢复密码现在都是 `v1:<iv>:<tag>:<ciphertext>` 的 AES-256-GCM 密文，密钥来自 `CREDENTIAL_ENCRYPTION_KEY` 环境变量或 `config/.credential-vault-key`（`0600`）。字段仍供上游重建、改密重放使用，但接口不得回传密文原文，后台也不提供明文展示。`scripts/encrypt-legacy-credentials.mjs --dry-run` 用作只读体检：`plaintext=0`、`undecryptable=0`、`updatedAtText=0`、各备份 `metadata=ok`。
- 密钥与数据库必须分开保管：备份 `prisma/dev.db` 或 `backups/*.db` 时必须同时安全保存对应密钥，否则恢复后的 `plainPassword` 永远无法解密；密钥泄露则等于全部客户可恢复密码泄露。生产环境未显式设置 `CREDENTIAL_ENCRYPTION_KEY` 会在启动或首次加解密时报错，不会自动生成临时密钥。轮换密钥必须先解密再用新密钥重新加密全部存量记录，不支持直接替换。
- 迁移脚本只允许更新 `plainPassword`，不得再写 `updatedAt`。历史遗留的 SQLite 文本时间已统一归一化为 UTC 毫秒整数；由于覆盖发生在同轮迁移且无可用本地快照，这些记录的原始精确时间不可恢复，现存值代表归一化时刻。
- 上游 TLS 证书校验默认开启。只有遗留端点确实使用私有或自签名证书时，才可在服务器环境中显式设置 `UHD_ALLOW_INSECURE_TLS=true`，并记录例外原因和到期时间。
- 正式文档未描述 `POST /auth/login` 的请求与响应结构。当前适配器保留对 `data.token` 与 `token` 的兼容解析，属于历史实现假设，后续如上游补充登录契约应据此收紧。
