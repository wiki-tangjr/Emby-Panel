/**
 * Re-measure how much of an upstream chunk's user-facing Chinese copy we cover.
 *
 * The numbers in docs/upstream-frontend-spec.md come from this script, so they
 * can always be reproduced instead of going stale. Usage:
 *
 *   node scripts/copy-coverage.mjs <chunk.js> [<chunk.js> ...]
 *   node scripts/copy-coverage.mjs            # every chunk under UP_ASSETS
 *
 * Upstream bundles are *not* committed here (they are a third party's build
 * output), so point UP_ASSETS at a local snapshot, e.g.
 * /tmp/up-assets-1789422361. Exit code is 1 when anything is still missing.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SOURCE_ROOTS = ['app', 'components', 'lib', 'locales'];
const SOURCE_RE = /\.(tsx?|jsx?|json)$/;
/** Anything upstream only logs to the console, not copy a user can see. */
const NOISE_RE = /^\[(libmediaEngine|player)\]/;

function collectChunks(target) {
  const stat = fs.statSync(target);
  if (stat.isFile()) return [target];
  const out = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const p = path.join(target, entry.name);
    if (entry.isDirectory()) out.push(...collectChunks(p));
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

/** Every Chinese string literal upstream renders, de-duplicated. */
function copyOf(file) {
  const src = fs.readFileSync(file, 'utf8');
  const strings = new Set();
  for (const m of src.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    const raw = m[1];
    if (!/[\u4e00-\u9fff]/.test(raw) || raw.length > 120) continue;
    if (NOISE_RE.test(raw)) continue;
    strings.add(raw);
  }
  return [...strings];
}

function listSources() {
  const files = [];
  for (const root of SOURCE_ROOTS) {
    const abs = path.join(ROOT, root);
    if (!fs.existsSync(abs)) continue;
    (function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (SOURCE_RE.test(entry.name)) files.push(p);
      }
    })(abs);
  }
  return files;
}

/**
 * Upstream's minifier keeps whitespace-padded literals such as `" 收藏"` as their
 * own text nodes. We render the same output as `<Icon /> {copy.fav.personFav}` in
 * JSX, so for those strings a trimmed comparison is the honest one.
 */
function covered(source, needle) {
  if (source.includes(needle)) return true;
  const trimmed = needle.trim();
  return trimmed !== needle && trimmed.length > 0 && source.includes(trimmed);
}

const targets = process.argv.slice(2);
const chunks = targets.length ? targets : collectChunks(process.env.UP_ASSETS || '/tmp');
if (!chunks.length) {
  console.error('没有找到上游 chunk。用法：node scripts/copy-coverage.mjs <chunk.js>，或设 UP_ASSETS=<快照目录>');
  process.exit(2);
}

const sources = listSources();
const contents = sources.map((f) => fs.readFileSync(f, 'utf8'));
let totalMissing = 0;

for (const chunk of chunks) {
  const copy = copyOf(chunk);
  if (!copy.length) continue;
  // Filter per string rather than joining every source file into one blob.
  const missing = copy.filter((s) => !contents.some((c) => covered(c, s))).sort();
  totalMissing += missing.length;
  console.log(`${path.basename(chunk)}: 共 ${copy.length} 条，已覆盖 ${copy.length - missing.length}，缺 ${missing.length}`);
  if (process.env.SHOW_MISSING && missing.length) {
    console.log(missing.map((s) => `  - ${s}`).join('\n'));
  }
}

console.log(`\n扫描源码文件 ${sources.length} 个，合计仍缺 ${totalMissing} 条（SHOW_MISSING=1 可打印清单）`);
process.exit(totalMissing === 0 ? 0 : 1);
