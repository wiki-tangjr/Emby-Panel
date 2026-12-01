/**
 * Telegram 跑测配置：捕获 / 自愈 / 还原。
 *
 * 为什么需要它：`telegram-e2e.mjs` 与 `telegram-ui-check.mjs` 都会把 4 个
 * `tg_*` 键改成本地 Bot API stub，跑完再还原成「跑之前读到的值」。一旦某次
 * 跑测被 SIGKILL / OOM 打断，还原就没执行，于是下一次跑测把**残留值当成原值**
 * 备份下来，再原样还原回去 —— 残留就此永久留在 dev 库里。真实后果已经踩过：
 * 库里躺着 `tg_bot_token=1:2e9782…`、`tg_api_base=http://127.0.0.1:64899`，
 * 导致 `/api/admin/notify` 的 `channelReady.telegram` 变成 true，
 * `user-lifecycle-e2e` 的「Telegram 未配置」断言连锁失败。
 *
 * 自愈判据（真实生产配置绝不可能满足）：
 *   - `tg_api_base` 指向 127.0.0.1 / localhost（stub）
 *   - `tg_bot_username` 是跑测夹具机器人（zz_e2e_bot / zz_ui_bot）
 * 命中即认定 4 个键全是夹具残留，捕获阶段立刻删掉（把脏窗口压到最小），
 * 并把 saved 记为 null，使结束时的还原等价于删除。
 */

/** 这些键归 Telegram 跑测独占，任何脚本都不该把它们当成"用户真实配置"。 */
export const TELEGRAM_OWNED_KEYS = [
  'tg_bot_token', 'tg_bot_username', 'tg_api_base', 'tg_webhook_secret',
];

/** 跑测夹具机器人用户名；出现在库里就说明是残留。 */
const FIXTURE_BOT_NAMES = ['zz_e2e_bot', 'zz_ui_bot', 'zz_notify_bot'];

const LOCAL_API_BASE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i;

function isFixtureResidue(saved) {
  const apiBase = String(saved.tg_api_base ?? '').trim();
  const botName = String(saved.tg_bot_username ?? '').trim();
  return LOCAL_API_BASE.test(apiBase) || FIXTURE_BOT_NAMES.includes(botName);
}

/**
 * 读出现有配置；若判定为夹具残留则当场清除。
 *
 * @param {object} opts
 * @param {(key:string)=>string|null} opts.readValue 读单个 SystemSetting 值
 * @param {(key:string)=>void} opts.deleteKey        删除单个 SystemSetting 键
 * @param {(line:string)=>void} [opts.log]           日志输出（默认 console.log）
 * @returns {Record<string,string|null>} 应当被还原成的值（残留场景全为 null）
 */
export function captureTelegramSettings({ readValue, deleteKey, log = console.log }) {
  const saved = Object.fromEntries(TELEGRAM_OWNED_KEYS.map((key) => [key, readValue(key)]));
  if (!isFixtureResidue(saved)) return saved;

  const dirty = TELEGRAM_OWNED_KEYS.filter((key) => saved[key] !== null);
  for (const key of dirty) deleteKey(key);
  log(`heal 清掉上一次跑测残留的 Telegram 配置: ${dirty.join(', ')}`);
  return Object.fromEntries(TELEGRAM_OWNED_KEYS.map((key) => [key, null]));
}

/**
 * 挂上信号 / 退出兜底，保证还原在被打断时也会跑一次。
 *
 * `process.exit()` 不会执行 `.finally()`，SIGINT/SIGTERM 更是直接终止，
 * 所以还原必须同时挂在这三处；`once` 标记确保幂等。
 *
 * @param {() => void} restore 还原函数（需自身可重入）
 * @param {{ asyncTeardown?: () => Promise<void>|void }} [options]
 *   `asyncTeardown` 用于关浏览器 / stub 这类异步资源。`process.on('exit')`
 *   跑不了异步，所以它只在信号路径上等待；退出路径仍尽力做同步还原。
 * @returns {() => void} 立即还原一次（供正常结束路径调用）
 */
export function installTelegramSettingsGuards(restore, options = {}) {
  const { asyncTeardown } = options;
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    try { restore(); } catch (error) { console.error('telegram settings restore failed:', error); }
  };
  process.on('exit', once);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, async () => {
      if (typeof asyncTeardown === 'function') {
        try { await asyncTeardown(); } catch (error) { console.error('teardown failed:', error); }
      }
      once();
      process.exit(130);
    });
  }
  return once;
}
