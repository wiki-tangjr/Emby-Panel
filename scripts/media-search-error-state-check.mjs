import assert from 'node:assert/strict';
import fs from 'node:fs';

const searchSource = fs.readFileSync('components/media-service/StreamSearch.tsx', 'utf8');
const copySource = fs.readFileSync('components/media-service/media-copy.ts', 'utf8');
const cssSource = fs.readFileSync('app/globals.css', 'utf8');

const checks = [
  ['keyword query exposes its error state', /searchQuery\.error\s*\?/],
  ['keyword query offers a retry callback', /onRetry=\{searchQuery\.retry\}/],
  ['recommendation query exposes its error state', /hotQuery\.error\s*\?/],
  ['recommendation loading stops when the request fails', /const hotLoading = open && hotQuery\.pending && hotQuery\.data === undefined/],
  ['search failure has an accessible alert role', /className="media-search-error[^>]*role="alert"/],
  ['all five locales provide a failure message', /searchFailed:\s*['"]/g, 5],
  ['all five locales provide a retry label', /searchRetry:\s*['"]/g, 5],
  ['dark theme styles the failure panel', /\.media-search-error\s*\{/],
  ['light theme styles the failure panel', /\.light \.media-search-error\s*\{/],
  ['dark theme styles the retry control', /\.media-search-retry\s*\{/],
  ['light theme styles the retry control', /\.light \.media-search-retry\s*\{/],
];

let passed = 0;
for (const [label, pattern, expectedCount] of checks) {
  const count = typeof expectedCount === 'number'
    ? (copySource.match(pattern) ?? []).length
    : (pattern.test(searchSource) || pattern.test(cssSource));
  if (typeof expectedCount === 'number') {
    assert.equal(count, expectedCount, `${label}: expected ${expectedCount}, got ${count}`);
  } else {
    assert.equal(count, true, label);
  }
  passed += 1;
}

console.log(`media-search-error-state: ${passed}/${checks.length}`);
