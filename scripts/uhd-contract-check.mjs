#!/usr/bin/env node
/**
 * `lib/uhd.ts` 的入参契约自测：**离线、不启动 dev server、不写库、零上游请求**。
 *
 * 上游成员 API 文档规定：
 *   - `days` 与 `expireAt` 条件必填，未传 `expireAt` 时 `days` 必填；
 *   - `trafficLimit` 为 1–4096 GB，`trafficUsed` 为 0–4096000 MB；
 *   - `page` ≥ 1，`pageSize` 为 1–100；
 *   - 修改接口至少传一个可修改字段，`days` 不能单独传 0。
 *
 * 这些边界必须在适配器内部拦下。若只在页面或路由层校验，适配器仍会把残缺请求
 * 发往真实上游——既是无效流量，也让「本地校验」看起来比实际更牢固。
 *
 * 本脚本只调用**必定在发请求前抛错**的入参，并用 console 捕获证明没有任何出站
 * 日志产生；因此不需要熔断标记，也不会触达上游。
 *
 * 运行：nice -n 15 node scripts/uhd-contract-check.mjs
 */
import assert from 'node:assert/strict';

const logged = [];
const originalLog = console.log;
const originalError = console.error;
console.log = (...args) => logged.push(['log', args.join(' ')]);
console.error = (...args) => logged.push(['error', args.join(' ')]);

const uhd = await import('../lib/uhd.ts');

let checks = 0;
let failures = 0;
async function check(name, fn) {
  checks += 1;
  try {
    await fn();
    originalLog(`  ok  ${name}`);
  } catch (error) {
    failures += 1;
    originalLog(`FAIL  ${name}\n      ${error?.message || error}`);
  }
}

function rejects(promise, pattern) {
  return promise.then(
    (value) => {
      throw new Error(`expected rejection matching ${pattern}, resolved with ${JSON.stringify(value)}`);
    },
    (error) => {
      const message = String(error?.message || error);
      assert.match(message, pattern);
    },
  );
}

await check('创建成员：缺少 days 且缺少 expireAt 时本地拒绝', async () => {
  await rejects(
    uhd.createMember({ name: 'abc', password: 'password123', trafficLimit: 100 }),
    /days is required when expireAt is not provided/,
  );
});

await check('创建成员：days=0 被拒绝', async () => {
  await rejects(
    uhd.createMember({ name: 'abc', password: 'password123', days: 0, trafficLimit: 100 }),
    /days must be between 1 and 1096/,
  );
});

await check('创建成员：days=1097 被拒绝', async () => {
  await rejects(
    uhd.createMember({ name: 'abc', password: 'password123', days: 1097, trafficLimit: 100 }),
    /days must be between 1 and 1096/,
  );
});

await check('创建成员：trafficLimit 超出 1–4096 被拒绝', async () => {
  await rejects(
    uhd.createMember({ name: 'abc', password: 'password123', days: 30, trafficLimit: 4097 }),
    /trafficLimit must be between 1 and 4096/,
  );
});

await check('创建成员：用户名长度与密码长度被拒绝', async () => {
  await rejects(
    uhd.createMember({ name: 'ab', password: 'password123', days: 30, trafficLimit: 100 }),
    /name length must be between 3 and 16/,
  );
  await rejects(
    uhd.createMember({ name: 'abc', password: 'short', days: 30, trafficLimit: 100 }),
    /password length must be between 8 and 32/,
  );
});

await check('创建成员：非法 expireAt 在本地拒绝', async () => {
  await rejects(
    uhd.createMember({ name: 'abc', password: 'password123', expireAt: 'not-a-date', trafficLimit: 100 }),
    /expireAt must use YYYY-MM-DD HH:mm:ss or a parseable date string/,
  );
});

await check('修改成员：没有任何可修改字段时被拒绝', async () => {
  await rejects(uhd.updateMember('01JZ1A2B3C4D5E6F7G8H9J0K1L', {}), /at least one updatable field is required/);
});

await check('修改成员：days=0 且无 expireAt 时被拒绝', async () => {
  await rejects(
    uhd.updateMember('01JZ1A2B3C4D5E6F7G8H9J0K1L', { days: 0 }),
    /days cannot be 0 unless expireAt is also provided/,
  );
});

await check('修改成员：trafficUsed 与 trafficLimit 超界被拒绝', async () => {
  await rejects(
    uhd.updateMember('01JZ1A2B3C4D5E6F7G8H9J0K1L', { trafficUsed: -1 }),
    /trafficUsed must be between 0 and 4096000/,
  );
  await rejects(
    uhd.updateMember('01JZ1A2B3C4D5E6F7G8H9J0K1L', { trafficLimit: 0 }),
    /trafficLimit must be between 1 and 4096/,
  );
});

await check('成员 ID 不能为空', async () => {
  await rejects(uhd.updateMember('', { days: 1 }), /memberId must be a non-empty string/);
  await rejects(uhd.deleteMember(''), /memberId must be a non-empty string/);
});

await check('查询成员：page 与 pageSize 边界被拒绝', async () => {
  await rejects(uhd.getMembers(0, 20), /page must be between 1 and/);
  await rejects(uhd.getMembers(1, 101), /pageSize must be between 1 and 100/);
});

await check('formatUpstreamDateTime：透传标准格式并格式化 Date', () => {
  assert.equal(uhd.formatUpstreamDateTime('2026-12-31 23:59:59'), '2026-12-31 23:59:59');
  const formatted = uhd.formatUpstreamDateTime(new Date(2026, 11, 31, 23, 59, 59));
  assert.equal(formatted, '2026-12-31 23:59:59');
});

console.log = originalLog;
console.error = originalError;

// 本轮所有调用都应在发请求前失败。出现 `Upstream Request:` / `Upstream stubbed:`
// 任何一条，都证明适配器把非法请求放了出去，脚本必须直接失败。
const outbound = logged.filter(([, line]) => /Upstream Request:|Upstream stubbed:/.test(line));
if (outbound.length) {
  failures += 1;
  originalLog(`FAIL  契约校验期间不得产生上游请求日志，实际 ${outbound.length} 条`);
}

originalLog(`\n共 ${checks} 项检查，失败 ${failures} 项`);
process.exit(failures ? 1 : 0);
