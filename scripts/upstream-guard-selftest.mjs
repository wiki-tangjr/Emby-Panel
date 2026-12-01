#!/usr/bin/env node
/**
 * `scripts/lib/upstream-guard.mjs` 的闸门所有权自测（离线、无 dev server、不写库）。
 *
 * 为什么单独有它：闸门的失败模式是**静默的**。2026-09-19 实测到的真实事故 ——
 * 上一轮跑测被 SIGKILL 留下 `config/.upstream-blocked`，而旧实现见到标记就无条件
 * 刷新 mtime，于是那个残留被之后每一次跑测续命：`lib/uhd.ts` 靠 mtime 判 4h 过期，
 * 标记永不过期，线上后台的上游同步被永久停掉，且没有任何日志会提这件事。
 * 反过来，另一个方向同样危险：把**活跑测**的标记当残留删掉，那一轮就真的打上游了。
 *
 * 两个方向都必须有断言，所以自测覆盖四条所有权规则：
 *   1. 自己创建 → 自己释放（并删掉标记）；
 *   2. 持有者已死 / 标记已过期 → **接管**，释放时删掉（残留能自愈）；
 *   3. 持有者活着且未过期 → **不接管**，只刷新 mtime，释放时**不删**（不拆别人的闸）；
 *   4. 认不出 PID 的旧两行格式 → 按"持有者已死"处理（向后兼容，不永久残留）。
 *
 * 全程在 `UPSTREAM_BLOCK_FLAG_PATH` 指的临时文件上做，绝不触碰真标记：自测会反复
 * 造"残留/活持有者"场景，在真标记上跑等于拆并发跑测的闸。
 *
 * 运行：nice -n 15 node scripts/upstream-guard-selftest.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const TMP_FLAG = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'upstream-guard-selftest-')),
  'config',
  '.upstream-blocked',
);
process.env.UPSTREAM_BLOCK_FLAG_PATH = TMP_FLAG;

// 必须在设置 env 之后再 import：UPSTREAM_BLOCK_FLAG 是模块加载时定值的。
const guard = await import('./lib/upstream-guard.mjs');
const { acquireUpstreamBlock, assertUpstreamBlocked, UPSTREAM_BLOCK_FLAG } = guard;

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

if (UPSTREAM_BLOCK_FLAG !== TMP_FLAG) {
  console.error(`闸门路径覆盖没生效（拿到 ${UPSTREAM_BLOCK_FLAG}），拒绝继续：会拆掉真闸门`);
  process.exit(2);
}

const readFlag = () => (fs.existsSync(UPSTREAM_BLOCK_FLAG) ? fs.readFileSync(UPSTREAM_BLOCK_FLAG, 'utf8') : null);
const flagPid = () => (readFlag()?.split('\n')[1] ?? null);
const mtime = () => (fs.existsSync(UPSTREAM_BLOCK_FLAG) ? fs.statSync(UPSTREAM_BLOCK_FLAG).mtimeMs : null);
const clear = () => fs.rmSync(UPSTREAM_BLOCK_FLAG, { force: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 起一个活得足够久的子进程，返回 `{ pid, kill }`；PID 一定是活的。 */
function spawnAlive() {
  const child = spawn('sleep', ['30'], { stdio: 'ignore', detached: true });
  child.unref();
  return { pid: child.pid, kill: () => { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } } };
}

/** 起一个立刻退出并被回收的子进程，返回一个**已死**的 PID。 */
async function spawnDeadPid() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    child.on('close', () => resolve(child.pid));
  });
}

/** 把标记写成"某个持有者、某个年龄"的样子，模拟历史残留。 */
function seedFlag(label, pid, ageMs) {
  fs.mkdirSync(path.dirname(UPSTREAM_BLOCK_FLAG), { recursive: true });
  fs.writeFileSync(UPSTREAM_BLOCK_FLAG, `${label}\n${pid}\n${new Date(Date.now() - ageMs).toISOString()}\n`);
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(UPSTREAM_BLOCK_FLAG, t, t);
}

const staleAge = 2 * 60 * 60 * 1000;          // 2h：未过期，但持有者已死
const expiredAge = 5 * 60 * 60 * 1000;         // 5h：已过 uhd.ts 的 4h 线

try {
  /* ---- 1. 自己创建、自己释放 ---- */
  clear();
  let release = acquireUpstreamBlock('selftest-1');
  check('无标记时创建标记', readFlag() !== null);
  check('标记里记下本进程 PID', flagPid() === String(process.pid), String(readFlag()));
  assertUpstreamBlocked();
  release();
  check('自己持有的标记释放后被删除', readFlag() === null);

  /* ---- 2. 持有者已死 → 接管（残留能自愈）---- */
  const deadPid = await spawnDeadPid();
  seedFlag('auth-throttle-e2e', deadPid, staleAge);
  release = acquireUpstreamBlock('selftest-2');
  check('死持有者的残留被接管（PID 改成本进程）', flagPid() === String(process.pid), String(readFlag()));
  check('接管时重写了标签', readFlag().startsWith('selftest-2\n'), readFlag().split('\n')[0]);
  release();
  check('接管后释放会删掉标记（不再被永久续命）', readFlag() === null);

  /* ---- 2b. mtime 已过期（哪怕 PID 恰好活着）→ 也接管 ---- */
  const aliveExpired = spawnAlive();
  seedFlag('verify', aliveExpired.pid, expiredAge);
  release = acquireUpstreamBlock('selftest-2b');
  check('标记已过 4h 线即视为残留（PID 活着也接管）', flagPid() === String(process.pid), String(readFlag()));
  release();
  aliveExpired.kill();

  /* ---- 3. 持有者活着且未过期 → 不接管、只刷新 mtime、释放不删 ---- */
  const alive = spawnAlive();
  seedFlag('theme-sweep', alive.pid, staleAge);
  const before = mtime();
  await sleep(20); // mtime 精度足够，但给一点间隔确保可辨
  release = acquireUpstreamBlock('selftest-3');
  check('活跑测持有：不接管（PID 仍是对方）', flagPid() === String(alive.pid), String(readFlag()));
  check('活跑测持有：刷新了 mtime（有效期续上）', mtime() > before, `${before} -> ${mtime()}`);
  release();
  check('活跑测持有：释放不抢删（对方的闸还在）', readFlag() !== null);
  check('活跑测持有：标签未被改写', readFlag().startsWith('theme-sweep\n'), readFlag().split('\n')[0]);
  alive.kill();
  clear();

  /* ---- 4. 旧两行格式 → 按"持有者已死"处理 ---- */
  seedFlag('verify', undefined, staleAge);
  fs.writeFileSync(UPSTREAM_BLOCK_FLAG, `verify\n${new Date(Date.now() - staleAge).toISOString()}\n`);
  const t = new Date(Date.now() - staleAge);
  fs.utimesSync(UPSTREAM_BLOCK_FLAG, t, t);
  release = acquireUpstreamBlock('selftest-4');
  check('旧格式标记被接管（认不出 PID 就当持有者已死）', flagPid() === String(process.pid), String(readFlag()));
  release();
  check('旧格式接管后释放删掉标记', readFlag() === null);

  /* ---- 5. 重复释放幂等；释放后不删别人重写的标记 ---- */
  release = acquireUpstreamBlock('selftest-5');
  release();
  let threw = null;
  try { release(); } catch (error) { threw = error; }
  check('重复释放不抛', threw === null, String(threw));

  // 释放前被别人重写（PID 变成对方且活着）→ 释放不得抢删。
  const alive2 = spawnAlive();
  release = acquireUpstreamBlock('selftest-6');
  seedFlag('locale-sweep', alive2.pid, 0);
  release();
  check('释放时标记已属他人 → 不抢删', readFlag() !== null && flagPid() === String(alive2.pid),
    String(readFlag()));
  alive2.kill();
  clear();
} finally {
  // 临时目录整棵删掉（沙箱拦 rm，用 fs.rmSync）。
  fs.rmSync(path.dirname(path.dirname(UPSTREAM_BLOCK_FLAG)), { recursive: true, force: true });
}

console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
process.exit(failures ? 1 : 0);
