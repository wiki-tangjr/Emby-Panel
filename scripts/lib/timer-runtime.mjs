/**
 * 「定时器真的在运行进程里注册了」的运行时闸门。
 *
 * 为什么不能只读源码断言：`instrumentation.ts` 里写了 `initXxxService()` 只代表
 * **代码已接线**，不代表**当前跑着的 dev server 加载过这份代码**。
 *
 * 2026-09-19 的真实事故：dev server 进程是前一天 23:08 起的，`instrumentation.ts`
 * 是当天 08:17 才加上 telegram notify 与 email alert 两个定时器的注册。Next dev
 * 只在**进程启动时**调一次 `register()`，热更新不会重跑它，于是运行进程里两个
 * 定时器一个都没注册（`/tmp/panel-dev.log` 里只有 3 条 `Registering`），而
 * email-alerts-e2e 的代码层断言照绿 —— 「已接线」被误当成「正在运行」。
 * 自动提醒发不出去、又不报任何错，这类静默失效只能靠观测运行时日志发现。
 *
 * 用法：
 *   const r = assertTimerRegistered({ logLabel: 'EmailAlerts', registerLine: 'Registering email alert service...' });
 *   if (r.status === 'ok' || r.status === 'fail') check(..., r.status === 'ok', r.detail);
 *   else note(..., r.detail);   // 观测点不存在：既不算绿也不算红
 */
import fs from 'node:fs';

export const DEV_LOG = process.env.PANEL_DEV_LOG || '/tmp/panel-dev.log';

/**
 * @param {object} opts
 * @param {string} opts.logLabel    定时器自己打印的标签，如 'EmailAlerts'
 * @param {string} opts.registerLine instrumentation.ts 里那行 console.log 原文
 * @param {string} [opts.logPath]
 * @returns {{status:'ok'|'fail'|'skip', detail:string}}
 */
export function assertTimerRegistered({ logLabel, registerLine, logPath = DEV_LOG }) {
  const restartHint = `进程启动早于 instrumentation.ts 接线（Next dev 只在启动时调一次 register()，热更新不重跑），需重启 dev server（node /tmp/dev-launch.mjs）`;

  if (!fs.existsSync(logPath)) {
    return { status: 'skip', detail: `未找到 dev 日志 ${logPath}，这条测不了` };
  }

  const log = fs.readFileSync(logPath, 'utf8');

  // 先确认这确实是 dev server 的输出：一条 Registering 都没有说明日志被别的东西覆盖，
  // 此时断言毫无意义（会恒定判红），只能跳过。
  if (!/Registering\s+\w+ service\.\.\./.test(log)) {
    return { status: 'skip', detail: `${logPath} 里没有 Registering 行，不是 dev server 输出` };
  }

  const re = new RegExp(
    `${registerLine.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?\\[${logLabel}\\] Scheduled every \\d+ minutes`,
  );
  return re.test(log)
    ? { status: 'ok', detail: `dev 日志已见 [${logLabel}] Scheduled` }
    : { status: 'fail', detail: restartHint };
}
