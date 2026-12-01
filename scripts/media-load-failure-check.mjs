/**
 * Source-level regression guard for the stream catalogue's failure contract.
 *
 * The catalogue pages are browser-facing, but their failure seam is the
 * route/query boundary: a server read error must be a retryable failed query,
 * never an HTTP-200 empty list. This check stays deterministic and runnable
 * without a browser (the native Chrome verification remains a separate CUA
 * step when the machine is unlocked).
 *
 * Run: node scripts/media-load-failure-check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
let checks = 0;
let failures = 0;

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

function check(name, condition) {
  checks += 1;
  if (!condition) failures += 1;
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}`);
}

const shared = read('app/api/stream/_shared.ts');
check('catalogue failure helper is exported', /export function catalogUnavailable\(\)/.test(shared));
check('catalogue failure uses a non-2xx status', /status: 503/.test(shared));
check('catalogue failure keeps the media error envelope', /ok: false, msg: CATALOG_UNAVAILABLE_MSG/.test(shared));

for (const route of [
  'app/api/stream/library/hot/route.ts',
  'app/api/stream/library/collections/route.ts',
  'app/api/stream/library/collections/[collectionID]/items/route.ts',
]) {
  const source = read(route);
  check(`${route} uses catalogUnavailable`, /catalogUnavailable/.test(source) && /return catalogUnavailable\(\)/.test(source));
  check(`${route} does not convert catch into an empty success`, !/catch[\s\S]{0,400}return ok\(\{[^}]*items:\s*\[\]\s*\}/.test(source));
}

const query = read('components/media-service/use-catalog-query.ts');
check('catalog query stores a failure', /const \[error, setError\] = useState<unknown>\(null\)/.test(query));
check('catalog query exposes retry state', /const \[retryNonce, setRetryNonce\] = useState\(0\)/.test(query));
check('catalog query records rejected loads', /\.catch\(\(reason\) =>/.test(query) && /setError\(reason\)/.test(query));
check('catalog query returns error and retry', /error,\n\s*retry: \(\) => setRetryNonce/.test(query));

for (const page of [
  'components/media-service/StreamHome.tsx',
  'components/media-service/HotPage.tsx',
  'components/media-service/LibraryPage.tsx',
]) {
  const source = read(page);
  check(`${page} renders a localized failure component`, /LoadFailureNotice/.test(source) && /PanelLoadFailure/.test(source));
  check(`${page} wires a retry callback`, /retry/.test(source));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
