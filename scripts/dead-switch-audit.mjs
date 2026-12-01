/**
 * 后台设置页「死开关」审计（只读，不改任何文件）。
 *
 * 一个键如果**后台能改、却没有一行代码读它**，那界面上那句功能承诺就是从未兑现的
 * 谎言（`enable_email_alerts`、`currency_unit`、`enable_email_captcha` 都是这样被抓出来的）。
 * 这个脚本把判定口径固化下来，免得每轮靠 `rg` 手敲、口径飘移得出互相矛盾的清单
 * （2026-09-19 就出现过一次："把前端也消费的键算进去"得出 37，实际是 28）。
 *
 * 口径：
 * - 可改的键 = `app/admin/settings/page.tsx` 里出现的 `handleChange('key'`、
 *   `settings['key']`，以及白名单数组里的独立字符串行；
 * - 消费方 = `lib/ app/ components/ context/ locales/` + `instrumentation.ts` +
 *   `proxy.ts` 里对该键的**字符串字面量或属性访问**，设置页自身不算消费方
 *   （它只负责把键写回库）；
 * - `startsWith('prefix')` 的派生消费单独列出（site-config 白名单、`app_` 系列
 *   批量读取），不算死键但也不算被真正消费 —— 是否兑现界面承诺要人工读那段派生逻辑。
 *
 * 跑法：`node scripts/dead-switch-audit.mjs`（约 1s，不开浏览器、不碰库）。
 * 接线一个键之后重跑，死键数必须下降；下降数与本轮接线的键数不符就说明有键
 * 被别的脚本顺手"引用"了却没真生效。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SCAN_DIRS = ['lib', 'app', 'components', 'context', 'locales'];
const SCAN_FILES = ['instrumentation.ts', 'proxy.ts'];
const SOURCE_RE = /\.(tsx?|jsx?|mjs)$/;
/** 设置页自身不算消费方：它只负责把键写回库。 */
const SKIP = new Set([path.join(ROOT, 'app/admin/settings/page.tsx')]);

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (SOURCE_RE.test(e.name) && !SKIP.has(p)) yield p;
  }
}

const files = [];
for (const d of SCAN_DIRS) {
  const abs = path.join(ROOT, d);
  if (fs.existsSync(abs)) files.push(...walk(abs));
}
for (const f of SCAN_FILES) {
  const abs = path.join(ROOT, f);
  if (fs.existsSync(abs)) files.push(abs);
}
const corpus = new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]));

/** 后台设置页能改的键：`handleChange('key'` / `settings['key']` / 白名单数组里的 'key'。 */
const settingsSrc = fs.readFileSync(path.join(ROOT, 'app/admin/settings/page.tsx'), 'utf8');
const keys = new Set();
for (const m of settingsSrc.matchAll(/handleChange\('([a-z0-9_]+)'/g)) keys.add(m[1]);
for (const m of settingsSrc.matchAll(/settings\['([a-z0-9_]+)'\]/g)) keys.add(m[1]);
for (const m of settingsSrc.matchAll(/^\s+'([a-z0-9_]+)',\s*$/gm)) keys.add(m[1]);

// 派生消费也算：按前缀放行（site-config 白名单）、按前缀批量读（app_ 系列）。
const PREFIX_RE = /[A-Za-z_]+\.startsWith\('([a-z0-9_]+)'\)/g;
const prefixes = new Set();
for (const [, src] of corpus) for (const m of src.matchAll(PREFIX_RE)) prefixes.add(m[1]);

const dead = [];
const byPrefix = [];
for (const key of [...keys].sort()) {
  const re = new RegExp(`(['"\`.])${key}\\1|\\.${key}\\b`);
  const hits = [];
  for (const [f, src] of corpus) {
    if (re.test(src)) hits.push(path.relative(ROOT, f));
  }
  if (hits.length > 0) continue;
  const viaPrefix = [...prefixes].find((p) => key.startsWith(p));
  if (viaPrefix) byPrefix.push(`${key}（经 startsWith('${viaPrefix}') 前缀消费）`);
  else dead.push(key);
}

console.log(`扫描文件 ${corpus.size} 个，设置页可改 ${keys.size} 个键`);
console.log(`前缀消费豁免 ${byPrefix.length} 个：\n  ${byPrefix.join('\n  ') || '（无）'}`);
console.log(`\n真死开关 ${dead.length} 个：\n  ${dead.join('\n  ') || '（无）'}`);
