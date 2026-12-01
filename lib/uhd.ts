import axios, { type AxiosRequestConfig } from 'axios';
import https from 'https';
import fs from 'fs';
import path from 'path';

type UnknownRecord = Record<string, unknown>;
type QueryParams = Record<string, string | number | boolean | null | undefined>;
type TeamTrafficPayload = {
  ok: boolean;
  code?: number;
  msg: string;
  data: {
    traffic: string | number;
    total: string | number;
    limit: string | number;
    members: number;
    source: string;
  };
};

/**
 * The documented member-list shape is deliberately kept narrow.  Upstream
 * values are normalized by the API contract before they reach callers; the
 * index signature preserves forward-compatible fields without widening the
 * fields consumed by the local routes.
 */
type UhdMember = {
  id?: string | number | null;
  memberId?: string | number | null;
  name?: string | null;
  expireAt?: string | null;
  trafficUsed?: number | null;
  trafficLimit?: number | null;
  renew_day?: number | null;
  session_count?: number | null;
  activeVideoDeliveryLimit?: number | null;
  [key: string]: unknown;
};
type MemberListResponse = {
  ok?: boolean;
  code?: number;
  msg?: string;
  data?: { list?: UhdMember[] | null; total?: number | null; [key: string]: unknown } | null;
  list?: UhdMember[] | null;
  total?: number | null;
  [key: string]: unknown;
};

type UpstreamWriteMember = {
  id?: string | number | null;
  memberId?: string | number | null;
  expireAt?: string | null;
  session_count?: unknown;
};
type UpstreamWriteResponse = {
  ok?: boolean;
  code?: number;
  msg?: string;
  id?: string | number | null;
  memberId?: string | number | null;
  expireAt?: string | null;
  session_count?: unknown;
  data?: UpstreamWriteMember | null;
};

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorCode(error: unknown): unknown {
  return isRecord(error) ? error.code : undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  return String(error);
}

// Load config from the active runtime root/config directory.  Staging and
// disposable E2E copies can point at their own config without changing cwd.
const RUNTIME_ROOT = process.env.PANEL_PROJECT_ROOT
  ? path.resolve(process.env.PANEL_PROJECT_ROOT)
  : process.cwd();
const CONFIG_DIR = process.env.PANEL_CONFIG_DIR
  ? path.resolve(process.env.PANEL_CONFIG_DIR)
  : path.join(RUNTIME_ROOT, 'config');
const CONFIG_PATH = path.join(CONFIG_DIR, 'uhd.json');

/**
 * 离线闸门：只要这个标记文件存在，本进程就绝不向上游发出任何真实请求。
 *
 * 自动化跑测（theme-sweep / media-deep-pages-check 等）会临时创建它。它存在的
 * 意义是「结构性」的：所有出站路径都必须经过下面的三个函数（getToken / request /
 * checkUserExists），因此新增的上游接口、后台调度器（备份前同步、自动续费、佣金
 * 对账）都自动被挡住，不需要在每个调用点重复枚举。运行时凭据只从部署环境或
 * 本机忽略配置读取，自动化期间不会进入替身或浏览器响应。
 */
const TEST_FLAG_DIR = process.env.PANEL_CONFIG_DIR
  ? path.resolve(process.env.PANEL_CONFIG_DIR)
  : process.env.UPSTREAM_TEST_FLAG_DIR
    ? path.resolve(process.env.UPSTREAM_TEST_FLAG_DIR)
    : path.join(RUNTIME_ROOT, 'config');
const UPSTREAM_BLOCK_FLAG = path.join(TEST_FLAG_DIR, '.upstream-blocked');

/**
 * 标记文件的最长有效期。跑测正常 10-15 分钟，4 小时是极大余量；超过它就把标记
 * 当作「上一次跑测被硬杀留下的残留」忽略掉，让真实同步自愈，而不是让线上后台
 * 永久静默地停止同步。
 */
const UPSTREAM_BLOCK_MAX_AGE_MS = Number(process.env.UPSTREAM_BLOCK_MAX_AGE_MS || 4 * 60 * 60 * 1000);

/**
 * 测试替身（stub）指针文件：`config/.upstream-stub`，内容形如
 * `{"baseUrl":"http://127.0.0.1:54321","pid":1234,"label":"team-write-e2e"}`。
 *
 * **为什么要有它**：团队成员写路径（POST/PUT/DELETE `/owner/member`）的「上游成功」
 * 分支此前零自动化覆盖。现有脚本能测的都是 `uhdMemberId = null` 的纯本地路径；
 * 要测真同步不能修改真实运行时凭据配置；测试使用本机替身指针，任何一次测试都不
 * 应把账号、密码或远端地址写入源码、日志或浏览器响应。
 *
 * **为什么用文件指针而不是环境变量**：dev server 是常驻进程，环境变量改了要重启才
 * 生效（多起一个 Next 进程，机器已经很容易热）。指针文件在每次出站时读取，脚本
 * 写完即刻生效、删掉即刻恢复。
 *
 * **双钥设计：替身只在熔断标记生效时才被承认。** 也就是说「替身模式」与「可以真连
 * 上游」这两个状态在结构上互斥——想走替身就必须先让本进程禁止真实出站。加上下面
 * 的 loopback 白名单与持有者存活检查，误配或残留的指针最坏结果是**退回正常行为**
 * （熔断态下即抛错降级），绝不会把请求发到某个远端地址。
 */
const UPSTREAM_STUB_FLAG = path.join(TEST_FLAG_DIR, '.upstream-stub');
const UPSTREAM_STUB_MAX_AGE_MS = Number(process.env.UPSTREAM_STUB_MAX_AGE_MS || 4 * 60 * 60 * 1000);
/** 替身只允许指向本机；任何远端主机一律忽略指针（fail closed）。 */
const STUB_ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

type UpstreamStub = { baseUrl: string; accountName: string };

/** `stat` 每次调用（很便宜），内容只在 mtime+size 变化时重新解析。 */
let stubCache: { mtimeMs: number; size: number; value: UpstreamStub | null } | null = null;

/** 持有者进程是否还活着；EPERM 保守当"活着"。 */
function stubPidAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return errorCode(error) === 'EPERM';
  }
}

/**
 * 解析替身指针。任何一条不满足就返回 null，调用方按正常（非替身）路径走。
 */
function readUpstreamStub(): UpstreamStub | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(UPSTREAM_STUB_FLAG);
  } catch {
    stubCache = null;
    return null;
  }
  if (stubCache && stubCache.mtimeMs === stat.mtimeMs && stubCache.size === stat.size) {
    return stubCache.value;
  }
  let value: UpstreamStub | null = null;
  try {
    if (Date.now() - stat.mtimeMs <= UPSTREAM_STUB_MAX_AGE_MS) {
      const parsed = JSON.parse(fs.readFileSync(UPSTREAM_STUB_FLAG, 'utf-8'));
      const raw = typeof parsed?.baseUrl === 'string' ? parsed.baseUrl.trim() : '';
      const u = raw ? new URL(raw) : null;
      // 只认 http: 本机端口。https 会牵出证书与 insecure agent 另一套语义，
      // 替身没必要走那条路。
      if (u && u.protocol === 'http:' && STUB_ALLOWED_HOSTS.has(u.hostname) && stubPidAlive(parsed?.pid)) {
        const accountName = typeof parsed?.accountName === 'string' ? parsed.accountName.trim().slice(0, 64) : '';
        value = { baseUrl: `${u.protocol}//${u.host}`, accountName };
      }
    }
  } catch {
    value = null;
  }
  stubCache = { mtimeMs: stat.mtimeMs, size: stat.size, value };
  return value;
}

/**
 * 替身当前是否生效。生效的前提之一是熔断标记也在生效（见上面的双钥说明），
 * 所以 `true` 同时意味着「本进程不可能真连上游」。
 */
export function isUpstreamStubbed(): boolean {
  return isUpstreamBlocked() && readUpstreamStub() !== null;
}

export function isUpstreamBlocked(): boolean {
  try {
    const stat = fs.statSync(UPSTREAM_BLOCK_FLAG);
    return Date.now() - stat.mtimeMs <= UPSTREAM_BLOCK_MAX_AGE_MS;
  } catch {
    return false;
  }
}

/** 被闸门拦下时抛出：调用方按「上游不可达」降级，浏览器侧则由 mock 顶上。 */
function assertUpstreamAllowed(where: string) {
  // 替身模式下出站目标是本机 loopback、真实凭据不在内存里，「不触达真实上游」由
  // 构造保证，所以不必让熔断标记把它一并挡掉（否则替身永远调不通）。
  if (isUpstreamStubbed()) return;
  if (!isUpstreamBlocked()) return;
  // 斜杠转义：被拦下的调用不能在日志里留下 `/owner/member` 这种与真实请求
  // 无法区分的字面量 —— 跑测的日志闸门正是靠这一点判断「零触达上游」。
  const safe = where.replace(/\//g, '-');
  throw new Error(
    `Upstream blocked by config/.upstream-blocked (${safe}): refusing to call the real upstream API from an automated run`
  );
}

function getUhdConfig() {
  // 替身生效时**根本不读 config/uhd.json**：真实 base URL 与真实凭据都不进内存，
  // 于是既不可能被发往替身（替身会记录收到的 Authorization 头），也不可能被误发往
  // 真实上游。这里是全仓唯一的凭据读取点，所以在这一处覆盖就等于全覆盖
  // （getToken / request / checkUserExists 都经它拿 url）。
  const stub = isUpstreamStubbed() ? readUpstreamStub() : null;
  if (stub) {
    return {
      url: stub.baseUrl,
      trafficUrl: stub.baseUrl,
      username: stub.accountName || 'stub-owner',
      password: 'stub-password',
      allowInsecureTls: false,
      totpCode: '',
    };
  }

  const config = {
    url: process.env.UHD_API_URL || '',
    trafficUrl: process.env.UHD_TRAFFIC_API_URL || '',
    username: process.env.UHD_USERNAME || '',
    password: process.env.UHD_PASSWORD || '',
    allowInsecureTls: process.env.UHD_ALLOW_INSECURE_TLS === 'true',
    totpCode: process.env.UHD_TOTP_CODE || '',
  };

  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const fileContent = fs.readFileSync(CONFIG_PATH, 'utf-8');
      const fileConfig = JSON.parse(fileContent);
      if (fileConfig.uhd_api_url) config.url = fileConfig.uhd_api_url;
      if (fileConfig.uhd_traffic_api_url) config.trafficUrl = fileConfig.uhd_traffic_api_url;
      if (fileConfig.uhd_username) config.username = fileConfig.uhd_username;
      if (fileConfig.uhd_password) config.password = fileConfig.uhd_password;
      if (fileConfig.uhd_allow_insecure_tls === true) config.allowInsecureTls = true;
      if (fileConfig.uhd_totp_code) config.totpCode = String(fileConfig.uhd_totp_code);
    }
  } catch (e) {
    console.error('Error reading upstream config file:', e);
  }
  return config;
}

/**
 * The account name the upstream adapter authenticates with.
 *
 * Team-member mirroring needs to know which local row is the authoritative team
 * owner. That cannot come from the caller's session: the same sync also runs
 * from the backup scheduler with no request in flight, and an administrator is
 * not necessarily the upstream team owner. Resolve it from the one place that
 * already owns the upstream credentials instead.
 *
 * Stub mode deliberately returns the stub account. The production config file is
 * never read in that mode, so a test can point the stub at a temporary local
 * owner without ever exposing or reusing the real account.
 */
export function getUpstreamAccountName(): string {
  return getUhdConfig().username.trim();
}

// Certificate verification remains enabled unless a legacy upstream endpoint is
// explicitly opted in through server-only configuration.
const insecureAgent = new https.Agent({ rejectUnauthorized: false });

function getHttpsAgent() {
  return getUhdConfig().allowInsecureTls ? insecureAgent : undefined;
}

// 缓存 Token，避免每次请求都重新登录
let cachedToken: string | null = null;
/**
 * 缓存 token 是在哪种模式下取得的（替身 / 真实）。两种模式的 token 绝不通用，
 * 见 `getToken()` 里的说明。
 */
let cachedTokenStubbed: boolean | null = null;
let lastTeamTraffic: TeamTrafficPayload | null = null;
let lastTeamTrafficTime: number = 0;
let lastTeamTrafficError: { message: string; time: number } | null = null;

// Cold login is measured at ~1.2-1.5s against the upstream. Keep a generous
// ceiling so a slow login cannot hang a request forever, but never so tight
// that a healthy login is reported as an outage.
const LOGIN_TIMEOUT_MS = 12000;

type DateInput = string | Date | null | undefined;

export type CreateMemberInput = {
    name: string;
    password: string;
    days?: number | null;
    expireAt?: DateInput;
    trafficLimit: number;
    /**
     * Monthly traffic reset day (1-31). The upstream console sends this on both
     * create and update even though the partner API doc only lists it as a
     * read-only `renew_day` response field; we mirror the console.
     */
    renewDay?: number | null;
    /** Concurrent stream cap for the member; 0 means unlimited (0-64). */
    activeVideoDeliveryLimit?: number | null;
};

export type UpdateMemberInput = {
    password?: string | null;
    days?: number | null;
    expireAt?: DateInput;
    expireDate?: DateInput;
    trafficUsed?: number | null;
    trafficLimit?: number | null;
    /** See CreateMemberInput.renewDay: console-sent, doc-listed as read-only. */
    renewDay?: number | null;
    activeVideoDeliveryLimit?: number | null;
};

function assertStringLength(value: string, field: string, min: number, max: number) {
    if (typeof value !== 'string') {
        throw new Error(`${field} must be a string`);
    }

    const length = value.length;
    if (length < min || length > max) {
        throw new Error(`${field} length must be between ${min} and ${max}`);
    }
}

function toInteger(value: number | string, field: string) {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) {
        throw new Error(`${field} must be an integer`);
    }
    return numeric;
}

function assertIntegerRange(value: number | string, field: string, min: number, max: number) {
    const numeric = toInteger(value, field);
    if (numeric < min || numeric > max) {
        throw new Error(`${field} must be between ${min} and ${max}`);
    }
    return numeric;
}

function formatDateParts(date: Date) {
    const pad = (value: number) => String(value).padStart(2, '0');
    return [
        date.getFullYear(),
        pad(date.getMonth() + 1),
        pad(date.getDate()),
    ].join('-') + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatUpstreamDateTime(value: string | Date) {
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) {
            throw new Error('expireAt must be a valid date');
        }
        return formatDateParts(value);
    }

    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
        return trimmed;
    }

    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
        throw new Error('expireAt must use YYYY-MM-DD HH:mm:ss or a parseable date string');
    }

    return formatDateParts(parsed);
}

function maskSensitivePayload(payload: unknown): unknown {
    if (!payload || typeof payload !== 'object') return payload;
    if (Array.isArray(payload)) return payload.map(maskSensitivePayload);

    return Object.fromEntries(Object.entries(payload as UnknownRecord).map(([key, value]) => {
        if (/password/i.test(key)) return [key, '***'];
        if (value && typeof value === 'object') return [key, maskSensitivePayload(value)];
        return [key, value];
    }));
}

function normalizeCreateMemberPayload(input: CreateMemberInput) {
    assertStringLength(input.name, 'name', 3, 16);
    assertStringLength(input.password, 'password', 8, 32);

    const payload: UnknownRecord = {
        name: input.name,
        password: input.password,
        trafficLimit: assertIntegerRange(input.trafficLimit, 'trafficLimit', 1, 4096),
    };

    // Upstream contract: `days` is conditionally required when `expireAt` is
    // absent. Without this guard the adapter would forward an incomplete
    // payload and let the upstream decide, which turns a local validation bug
    // into a real network write attempt.
    if (!input.expireAt && (input.days === undefined || input.days === null)) {
        throw new Error('days is required when expireAt is not provided');
    }

    if (input.days !== undefined && input.days !== null) {
        payload.days = assertIntegerRange(input.days, 'days', 1, 1096);
    }

    if (input.expireAt) {
        payload.expireAt = formatUpstreamDateTime(input.expireAt);
    }

    if (input.renewDay !== undefined && input.renewDay !== null) {
        payload.renewDay = assertIntegerRange(input.renewDay, 'renewDay', 1, 31);
    }

    if (input.activeVideoDeliveryLimit !== undefined && input.activeVideoDeliveryLimit !== null) {
        payload.activeVideoDeliveryLimit = assertIntegerRange(
            input.activeVideoDeliveryLimit,
            'activeVideoDeliveryLimit',
            0,
            64
        );
    }

    return payload;
}

function normalizeUpdateMemberPayload(input: UpdateMemberInput) {
    const payload: UnknownRecord = {};

    if (input.password !== undefined && input.password !== null && input.password !== '') {
        assertStringLength(input.password, 'password', 8, 32);
        payload.password = input.password;
    }

    const expireAt = input.expireAt ?? input.expireDate;
    if (expireAt) {
        payload.expireAt = formatUpstreamDateTime(expireAt);
    }

    if (input.days !== undefined && input.days !== null) {
        const days = assertIntegerRange(input.days, 'days', -1096, 1096);
        if (days === 0 && !expireAt) {
            throw new Error('days cannot be 0 unless expireAt is also provided');
        }
        payload.days = days;
    }

    if (input.trafficUsed !== undefined && input.trafficUsed !== null) {
        payload.trafficUsed = assertIntegerRange(input.trafficUsed, 'trafficUsed', 0, 4096000);
    }

    if (input.trafficLimit !== undefined && input.trafficLimit !== null) {
        payload.trafficLimit = assertIntegerRange(input.trafficLimit, 'trafficLimit', 1, 4096);
    }

    if (input.renewDay !== undefined && input.renewDay !== null) {
        payload.renewDay = assertIntegerRange(input.renewDay, 'renewDay', 1, 31);
    }

    if (input.activeVideoDeliveryLimit !== undefined && input.activeVideoDeliveryLimit !== null) {
        payload.activeVideoDeliveryLimit = assertIntegerRange(
            input.activeVideoDeliveryLimit,
            'activeVideoDeliveryLimit',
            0,
            64
        );
    }

    return payload;
}

/**
 * 获取上游媒体 API 访问令牌 (Token)
 * 如果缓存中有 Token 则直接使用，否则执行登录操作
 */
async function getToken() {
  const stubbed = isUpstreamStubbed();
  /**
   * 跨模式复用缓存 token 是真实的凭据泄漏路径：真实上游 token 若在替身生效前就
   * 已缓存，`request()` 会把它放进 Authorization 头发给替身服务器，而替身会把收到的
   * 请求头写进测试输出。所以只要「本次模式 ≠ 铸造该 token 时的模式」就作废缓存，
   * 重新登录。替身模式下重新登录打的是本机替身的 `/auth/login`，拿到的是替身自己
   * 发的 token。
   */
  if (cachedToken && cachedTokenStubbed !== stubbed) {
    cachedToken = null;
    cachedTokenStubbed = null;
  }
  if (cachedToken) return cachedToken;

  assertUpstreamAllowed('auth/login');

  const { url, username, password, totpCode } = getUhdConfig();

  if (!url || !username || !password) {
    throw new Error('Upstream credentials not configured (请在系统设置中配置 API 账号密码)');
  }

  try {
    const res = await axios.post(`${url}/auth/login`, {
      username: username,
      password: password,
      totp_code: totpCode || '',
    }, { httpsAgent: getHttpsAgent(), timeout: LOGIN_TIMEOUT_MS });
    
    // 解析 Token
    if (res.data && res.data.data && res.data.data.token) {
        cachedToken = res.data.data.token;
    } else if (res.data && res.data.token) {
        cachedToken = res.data.token;
    } else if (typeof res.data === 'string') {
        cachedToken = res.data;
    } else {
        console.error("Unknown login response structure:", res.data);
    }
    
    if (cachedToken) cachedTokenStubbed = stubbed;
    return cachedToken;
  } catch (error) {
    console.error('Upstream login failed:', error);
    throw error;
  }
}

/**
 * Ensure the shared upstream token is cached before timing health probes.
 * Without this, the first status check after a restart races the login
 * round-trip inside the probe timeout and reports a false outage.
 */
export const warmUpToken = async (): Promise<boolean> => {
  await getToken();
  return true;
};

/**
 * 发送请求到上游媒体 API
 * 自动添加 Authorization 头，并处理 Token 过期重试
 * @param baseUrlOverride Optional: Override the default base URL
 */
async function request<T = unknown>(method: string, path: string, data?: unknown, params?: QueryParams, baseUrlOverride?: string, timeoutMs = 8000): Promise<T> {
  // 先于 `Upstream Request:` 日志断言：被拦下的调用不能在日志里留下真实上游 URL。
  assertUpstreamAllowed(`${method} ${path}`);
  const token = await getToken();
  const { url } = getUhdConfig();
  const baseUrl = baseUrlOverride || url;
  
  try {
    const config: AxiosRequestConfig = {
      method: method as AxiosRequestConfig['method'],
      url: `${baseUrl}${path}`,
      headers: {
        Authorization: `${token}`, 
      },
      data,
      params,
      httpsAgent: getHttpsAgent(),
      timeout: timeoutMs,
    };
    
    if (isUpstreamStubbed()) {
      // 专用指纹 `Upstream stubbed:`：既不含 `Upstream Request:`（跑测的泄漏正则
      // 会把它当成真调上游），路径也把斜杠换成连字符，于是既有的「零触达」闸门在
      // 替身轮次里依然成立，同时脚本可以正向断言「替身真的被调用过」。
      console.log(
        `Upstream stubbed: ${method} ${path.replace(/\//g, '-')}`,
        JSON.stringify(maskSensitivePayload(params || data || {})),
      );
    } else {
      console.log(`Upstream Request: ${method} ${config.url}`, JSON.stringify(maskSensitivePayload(params || data || {})));
    }
    const res = await axios.request<T>(config);
    return res.data;
  } catch (error: unknown) {
    // 如果返回 401 Unauthorized，说明 Token 过期
    if (axios.isAxiosError(error) && error.response?.status === 401) {
      cachedToken = null; // 清除缓存
      cachedTokenStubbed = null;
      // 重新获取 Token 并重试一次
      const newToken = await getToken();
      const config: AxiosRequestConfig = {
        method: method as AxiosRequestConfig['method'],
        url: `${baseUrl}${path}`,
        headers: {
            Authorization: `${newToken}`,
        },
        data,
        params,
        httpsAgent: getHttpsAgent(),
        timeout: timeoutMs,
      };
      const res = await axios.request<T>(config);
      return res.data;
    }
    throw error;
  }
}

// 导出的上游媒体客户端对象，包含常用的 API 方法
// 3. 查看团队成员接口
// GET {UPSTREAM_API_URL}/owner/member
export const getMembers = async (
    page = 1,
    pageSize = 20,
    memberName?: string,
    memberId?: string,
    timeoutMs = 8000,
    expired?: boolean
) => {
    assertIntegerRange(page, 'page', 1, Number.MAX_SAFE_INTEGER);
    assertIntegerRange(pageSize, 'pageSize', 1, 100);

    const params: QueryParams = { page, pageSize };
    if (memberName) params.memberName = memberName;
    if (memberId) params.memberId = memberId;
    if (expired !== undefined) params.expired = expired;
    return assertUpstreamOk(
        await request<MemberListResponse>('GET', '/owner/member', null, params, undefined, timeoutMs),
        '查询代理商下级用户'
    );
};

class UpstreamResponseError extends Error {
    readonly upstreamOk = false;
    readonly upstreamResponse: unknown;

    constructor(message: string, upstreamResponse: unknown) {
        super(message);
        this.upstreamResponse = upstreamResponse;
        this.name = 'UpstreamResponseError';
    }
}

/**
 * 上游业务失败仍可能是 HTTP 200，只在 body 里用 ok:false + msg 表达。
 * 所有成员读写操作都必须经过这里；调用层再决定是显示错误还是降级到本地镜像。
 */
function assertUpstreamOk<T>(res: T, operation: string): T {
    if (isRecord(res) && res.ok === false) {
        const message = typeof res.msg === 'string' && res.msg.trim()
            ? res.msg.trim()
            : `${operation} failed`;
        throw new UpstreamResponseError(message, res);
    }
    return res;
}

// 4. 增加成员接口
// POST {UPSTREAM_API_URL}/owner/member
export async function createMember(input: CreateMemberInput): Promise<UpstreamWriteResponse>;
export async function createMember(name: string, password: string, days: number | undefined, trafficLimit: number, expireAt?: DateInput): Promise<UpstreamWriteResponse>;
export async function createMember(
    inputOrName: string | CreateMemberInput,
    password?: string,
    days?: number,
    trafficLimit?: number,
    expireAt?: DateInput
) {
    const payload = normalizeCreateMemberPayload(
        typeof inputOrName === 'string'
            ? {
                name: inputOrName,
                password: password || '',
                days,
                trafficLimit: trafficLimit as number,
                expireAt,
            }
            : inputOrName
    );

    return assertUpstreamOk(await request('POST', '/owner/member', payload), '创建代理商下级用户');
}

// 6. 修改用户信息 (续期、修改流量限制)
// PUT {UPSTREAM_API_URL}/owner/member/{memberID}
export const updateMember = async (memberId: string, data: UpdateMemberInput): Promise<UpstreamWriteResponse> => {
    if (!memberId || typeof memberId !== 'string') {
        throw new Error('memberId must be a non-empty string');
    }
    const payload = normalizeUpdateMemberPayload(data);
    if (Object.keys(payload).length === 0) {
        throw new Error('at least one updatable field is required');
    }
    return assertUpstreamOk(await request('PUT', `/owner/member/${memberId}`, payload), '修改代理商下级用户');
};

// Update password helper
export const updatePassword = async (memberId: string, password: string) => {
    return updateMember(memberId, { password });
};

// 5. 删除成员接口
// DELETE {UPSTREAM_API_URL}/owner/member/{memberID}
export const deleteMember = async (memberId: string): Promise<UpstreamWriteResponse> => {
    if (!memberId || typeof memberId !== 'string') {
        throw new Error('memberId must be a non-empty string');
    }
    return assertUpstreamOk(await request('DELETE', `/owner/member/${memberId}`), '删除代理商下级用户');
};

// 2. 流量接口 (查看团队已用流量)
// 上游未提供独立的团队流量查询端点（成员 API 文档仅含成员 CRUD），
// 因此按文档口径从成员列表聚合：used = Σ member.trafficUsed (MB)，
// total = Σ member.trafficLimit (GB -> MB)。结果缓存 5 分钟。
export const getTeamTraffic = async () => {
    const now = Date.now();
    if (lastTeamTraffic && (now - lastTeamTrafficTime < 5 * 60 * 1000)) {
        return lastTeamTraffic;
    }
    if (lastTeamTrafficError && (now - lastTeamTrafficError.time < 60 * 1000)) {
        throw new Error(lastTeamTrafficError.message);
    }

    try {
        let usedMB = 0;
        let totalMB = 0;
        let members = 0;
        let total = 0;
        let page = 1;
        do {
            const res = await getMembers(page, 100, undefined, undefined, 6000);
            const response = isRecord(res) ? res : {};
            const data = isRecord(response.data) ? response.data : {};
            const rawList = Array.isArray(data.list)
                ? data.list
                : Array.isArray(response.list)
                    ? response.list
                    : [];
            const list = rawList.filter(isRecord);
            total = Number(data.total ?? response.total ?? list.length) || list.length;
            for (const item of list) {
                usedMB += Number(item.trafficUsed || 0);
                totalMB += Number(item.trafficLimit || 0) * 1024;
                members += 1;
            }
            page += 1;
        } while (members < total && page <= 20);

        const payload: TeamTrafficPayload = {
            ok: true,
            msg: 'success',
            data: {
                traffic: String(usedMB),
                total: String(totalMB),
                limit: String(totalMB),
                members,
                source: 'member-aggregate',
            },
        };
        lastTeamTraffic = payload;
        lastTeamTrafficTime = now;
        lastTeamTrafficError = null;
        return payload;
    } catch (error: unknown) {
        const message = errorMessage(error) || 'traffic aggregate unavailable';
        lastTeamTrafficError = { message, time: now };
        throw error;
    }
};

export const getUserTraffic = async () => {
    return request('GET', '/user/traffic');
};

// Helper to get info for a single user (simulated via getMembers search)
export const getUserInfo = async (username: string) => {
    // Try to search by memberName
    const res = await getMembers(1, 10, username); // Increase pageSize to avoid missing user if multiple similar names
    const list = res.data?.list ?? res.list ?? [];
    if (list.length > 0) {
        // Find exact match just in case search is fuzzy
        return list.find((user) => user.name === username) || null;
    }
    return null;
};

// Check if user exists globally by attempting login
export const checkUserExists = async (username: string): Promise<boolean> => {
    assertUpstreamAllowed('auth/login (checkUserExists)');
    const { url } = getUhdConfig();
    try {
        const res = await axios.post(`${url}/auth/login`, {
            username: username,
            password: 'CheckExists_' + Math.random().toString(36).substring(7),
            totp_code: getUhdConfig().totpCode || '',
        }, { 
            httpsAgent: getHttpsAgent(), 
            timeout: LOGIN_TIMEOUT_MS,
            validateStatus: () => true // Handle 400/500 manually if they occur
        });

        if (res.data && res.data.msg === 'user not exists') {
            return false;
        }
        if (res.data && res.data.msg === 'password error') {
            return true;
        }
        
        if (res.data && (res.data.token || res.data.data?.token)) {
            return true;
        }

        console.warn(`Unexpected response checking user ${username}:`, res.data);
        return true; 
    } catch (error: unknown) {
        console.error(`Failed to check user existence for ${username}:`, errorMessage(error));
        return true; 
    }
};

export const uhdClient = {
    getMembers,
    createMember,
    updateMember,
    updatePassword,
    deleteMember,
    getTeamTraffic,
    getUserTraffic,
    getUserInfo,
    checkUserExists,
    warmUpToken
};
