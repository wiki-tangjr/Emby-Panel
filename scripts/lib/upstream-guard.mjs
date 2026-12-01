/**
 * 上游熔断闸门：让自动化跑测期间后端绝不真调上游。
 *
 * 为什么不在浏览器侧用 `page.route` 拦：那 897 次触达是**服务端** route handler
 * （`/api/admin/dashboard`、`/api/admin/members`、`/api/admin/uhd-status`、
 * `/api/admin/sync-users`…）直接从 Node 打过去的，浏览器根本看不到这些请求。
 * 更麻烦的是后台调度器（备份前同步、自动续费、佣金对账）与跑测无关也会触发。
 *
 * 因此这里走结构性方案：`lib/uhd.ts` 的三条出站路径（getToken / request /
 * checkUserExists）都会先读 `config/.upstream-blocked`，标记存在就本地抛错。
 * 一个文件挡住所有现在和将来新增的上游接口，不需要逐点枚举。
 *
 * 用法：
 *   const release = acquireUpstreamBlock();
 *   try { ...跑测... } finally { release(); }
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const DEFAULT_DEV_LOG = path.join(os.tmpdir(), 'panel-dev.log');
/**
 * 与 lib/uhd.ts 的 UPSTREAM_BLOCK_FLAG 必须一致（默认值逐字相同）。
 *
 * `UPSTREAM_BLOCK_FLAG_PATH` 只给 `scripts/upstream-guard-selftest.mjs` 用：自测要
 * 反复造"残留标记""活持有者"这些场景，必须能在临时文件上做，否则它会拆掉并发跑测
 * 的真闸门。后端（lib/uhd.ts）不读这个变量，所以覆盖路径不会让真实保护失效。
 */
export const UPSTREAM_BLOCK_FLAG =
  process.env.UPSTREAM_BLOCK_FLAG_PATH || path.join(
    process.env.PANEL_CONFIG_DIR ? path.resolve(process.env.PANEL_CONFIG_DIR)
      : process.env.UPSTREAM_TEST_FLAG_DIR ? path.resolve(process.env.UPSTREAM_TEST_FLAG_DIR)
        : path.join(ROOT, 'config'),
    '.upstream-blocked',
  );

/** 闸门生效期间后端应写进日志的痕迹，供跑测断言「真的拦住了」。 */
export const UPSTREAM_BLOCK_MARKER = 'Upstream blocked by config/.upstream-blocked';

/** 标记文件第一行的持有者标签，第二行 PID，第三行时间戳。 */
function writeFlag(label, pid) {
  fs.mkdirSync(path.dirname(UPSTREAM_BLOCK_FLAG), { recursive: true });
  fs.writeFileSync(UPSTREAM_BLOCK_FLAG, `${label}\n${pid}\n${new Date().toISOString()}\n`);
}

/** 读标记里的持有者 PID；格式不认识（旧版两行制）返回 null。 */
function readFlagOwnerPid() {
  try {
    const lines = fs.readFileSync(UPSTREAM_BLOCK_FLAG, 'utf8').split('\n');
    const pid = Number(lines[1]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** 持有者进程是否还活着（signal 0 只做存在性检查，不发真信号）。 */
function isPidAlive(pid) {
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH = 进程不存在；EPERM = 存在但不是我们的（保守当"活着"）。
    return error?.code === 'EPERM';
  }
}

/**
 * 与 `lib/uhd.ts` 的 `UPSTREAM_BLOCK_MAX_AGE_MS` 同值同口径。
 *
 * 为什么光看 PID 不够：PID 会被回收，一个已死跑测的 PID 可能正好被某个无关进程
 * 占用，于是"持有者还活着"判成 true，标记又被续命。所以接管规则是
 * **PID 活着 _且_ mtime 未过期** 才算真的有人在用 —— 活着的跑测每次 acquire 都会
 * 刷新 mtime，而超过 4h 的标记在 uhd.ts 那边本来就已经算失效了，两边判据一致，
 * 不会出现"脚本以为在保护、后端已经放行"的错位。
 */
export const UPSTREAM_BLOCK_MAX_AGE_MS =
  Number(process.env.UPSTREAM_BLOCK_MAX_AGE_MS || 4 * 60 * 60 * 1000);

/** 标记是否仍代表一个正在进行中的跑测。 */
function isFlagHeld() {
  if (!fs.existsSync(UPSTREAM_BLOCK_FLAG)) return false;
  try {
    const age = Date.now() - fs.statSync(UPSTREAM_BLOCK_FLAG).mtimeMs;
    return age <= UPSTREAM_BLOCK_MAX_AGE_MS && isPidAlive(readFlagOwnerPid());
  } catch {
    return false;
  }
}

/**
 * 创建标记文件，返回释放函数。
 *
 * 只有本进程自己创建的标记才由本进程删除：如果标记是别的跑测留下的（并行跑测，
 * 或 verify 派生的子脚本），释放时不能把它抢走，否则那一个跑测就会失去保护。
 *
 * **持有者死了的标记必须接管，不能只是刷新 mtime**（2026-09-19 实测的真实事故）：
 * `lib/uhd.ts` 用 `mtime` 判断标记是否过期（4 小时后视为残留、自愈恢复同步）。
 * 旧实现见到标记就无条件 `utimesSync`，于是"上一轮被 SIGKILL 留下的残留"会被
 * 之后每一次跑测续命 —— 只要有人天天跑测，它就永远不过期，线上后台的上游同步
 * 被静默停掉，而且没有任何一处日志会说这件事。修法：标记里记下持有者 PID，
 * acquire 时检测持有者是否还活着；死了就当作残留**接管**（重写标记、取得所有权，
 * 于是本轮结束会正常删掉它）。认不出 PID 的旧格式一律按"持有者已死"处理。
 */
export function acquireUpstreamBlock(label = 'automated run') {
  let owned = false;
  if (isFlagHeld()) {
    // 别的活跑测在用（含 verify 派生的子脚本）：刷新 mtime 让它别在本轮中途过期，
    // 但不接管所有权。
    fs.utimesSync(UPSTREAM_BLOCK_FLAG, new Date(), new Date());
  } else {
    if (fs.existsSync(UPSTREAM_BLOCK_FLAG)) {
      console.log(
        `NOTE 发现残留的上游熔断标记（持有者 ${readFlagOwnerPid() ?? '未知'} 已不在或标记已过期），`
        + '由本轮接管并在结束时清除',
      );
    }
    writeFlag(label, process.pid);
    owned = true;
  }
  return () => {
    if (!owned) return;
    // 只删自己那份：释放时若标记已被别的活跑测重写（PID 不同），抢删等于拆它的闸。
    if (readFlagOwnerPid() === process.pid) fs.rmSync(UPSTREAM_BLOCK_FLAG, { force: true });
    owned = false;
  };
}

/** 断言闸门当前生效（跑测开跑前用，失败就直接红，而不是静默真调上游）。 */
export function assertUpstreamBlocked() {
  if (!fs.existsSync(UPSTREAM_BLOCK_FLAG)) {
    throw new Error(`上游熔断标记未生效：${UPSTREAM_BLOCK_FLAG} 不存在`);
  }
}

/** 上游出站调用的日志指纹：真实域名、上游成员路径、以及后端自己打的请求日志。 */
export const UPSTREAM_LOG_LEAK_RE = /uhdnow\.com|\/owner\/member|Upstream Request:/;

/**
 * 记录 dev 日志的当前末尾。必须在 `acquireUpstreamBlock()` **之后**调用：闸门拦下
 * 的调用会以 `Upstream blocked` 写进日志，先取偏移才能把这些痕迹算进本轮切片。
 */
export function logMark(devLog = DEFAULT_DEV_LOG) {
  return fs.existsSync(devLog) ? fs.statSync(devLog).size : 0;
}

/**
 * 取本轮新增的日志切片（日志被轮转/重建时返回空串而不是整份历史）。
 *
 * **必须按字节切，不能按字符切。** `logMark()` 返回的是 `statSync().size`，即
 * *字节*偏移；而 `fs.readFileSync(p, 'utf8').slice(logStart)` 是按*字符*索引切。
 * dev 日志里满是中文（`✓ Ready`、路由名、错误消息），两者因此持续漂移——实测一份
 * 1684550 字节的日志只有 1675560 个字符，差 8990。用字节偏移去切字符串会**多切掉
 * 8990 个字符**，也就是本轮最后约 9KB 日志从来没被闸门看过；更糟的是偏移一旦超过
 * 字符总数，切片直接变成空串，「日志中没有触达上游」就在**空串上恒真**（假绿），
 * 而一次真调上游恰好写在那 9KB 里的话完全查不出来。这正是 verify 的
 * `熔断闸门留下了拦截痕迹` 断言报红的原因——那道正向断言把假绿抓了出来。
 */
export function readLogDelta(logStart, devLog = DEFAULT_DEV_LOG) {
  if (!fs.existsSync(devLog)) return '';
  const buf = fs.readFileSync(devLog);
  if (buf.length <= logStart) return '';   // 轮转/重建：没有本轮新增
  // Buffer.toString 从字节偏移解码；若正好切在多字节字符中间，边界处会出现一个
  // U+FFFD，只影响一行的首字符，而闸门要匹配的全是 ASCII 指纹，不受影响。
  return buf.toString('utf8', logStart);
}

/**
 * 收尾闸门，两条断言：
 *
 * 1. **零泄漏（硬）**：本轮日志里不得出现任何上游指纹。
 * 2. **痕迹**：日志里必须能看到闸门自己的 `Upstream blocked`。没有它，「零触达」
 *    可能只是这轮压根没走到那些接口 —— 一个坏掉的闸门和一个好用的会表现一样。
 *
 * `requireTrace=false` 用于种子数据本身就会在调上游前短路的脚本（例如套餐没有
 * 团队席位时 `/api/team/members` 直接返回空表）：此时没有痕迹是正常的，降级为 NOTE。
 */
export function checkUpstreamIsolation({
  logStart,
  check,
  requireTrace = false,
  devLog = DEFAULT_DEV_LOG,
  /**
   * 只在「dev server 的 stdout 确实没有落盘」的调用点显式打开。默认关闭：把
   * 「日志文件不存在」当通过，会让零泄漏断言在空串上恒真，而 `verify.mjs` 这类
   * 在重定向日志下运行的脚本必须继续在日志消失时报红。
   */
  allowMissingLog = false,
}) {
  // 日志口径不是永远可用：dev server 若由前台终端启动，stdout 走的是管道而不是
  // 文件，`devLog` 压根不存在。旧行为在此时静默返回空切片，于是「零泄漏」在空串上
  // 恒真、`requireTrace` 则恒红 —— 一个是假绿，一个是假红，都不该出现。
  // 真实证据由 `assertUpstreamBlocked()`（跑测开跑前断言熔断标记已生效）承担，这里
  // 只说清楚日志口径不可用，不冒充已校验。
  if (!fs.existsSync(devLog) && allowMissingLog) {
    console.log(`NOTE dev 日志 ${devLog} 不存在（dev server 的 stdout 未落盘），`
      + '本轮跳过日志口径的上游隔离断言；结构性证据来自跑测开跑前的熔断标记断言');
    return '';
  }
  const slice = readLogDelta(logStart, devLog);
  const leak = UPSTREAM_LOG_LEAK_RE.exec(slice);
  check('dev 日志中没有触达上游', !leak, leak ? leak[0] : '');
  if (slice.includes(UPSTREAM_BLOCK_MARKER)) {
    check('上游熔断闸门确实拦住了后端调用', true);
  } else if (requireTrace) {
    check('上游熔断闸门确实拦住了后端调用', false, '日志中没有 Upstream blocked 痕迹');
  } else {
    console.log('NOTE 本轮后端在发起上游调用前已短路，没有可拦的请求，闸门处于待命状态');
  }
  return slice;
}
