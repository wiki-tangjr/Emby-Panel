#!/usr/bin/env node

/**
 * Regression check for catalogue artwork URL handling.
 *
 * `mediaImage()` is used by stream cards, hero artwork, person avatars and
 * request posters. Keep this check Node-only so it can run while the desktop
 * is locked; the browser follow-up still needs to confirm the resulting image
 * fallback is visually acceptable on the stream pages.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'emby-media-image-'));
const safeLinkOutput = path.join(scratch, 'safe-link.cjs');
const formatOutput = path.join(scratch, 'format.cjs');

function compile(sourcePath, outputPath) {
  const source = fs.readFileSync(path.join(root, sourcePath), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: sourcePath,
  }).outputText;
  fs.writeFileSync(outputPath, output);
}

compile('lib/safe-link.ts', safeLinkOutput);
compile('lib/media/format.ts', formatOutput);

const originalLoad = Module._load;
const require = createRequire(import.meta.url);
Module._load = function load(request, parent, isMain) {
  if (request === '@/lib/safe-link') return originalLoad.call(this, safeLinkOutput, parent, isMain);
  return originalLoad.call(this, request, parent, isMain);
};

let passed = 0;
function check(name, actual, expected) {
  assert.equal(actual, expected, name);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

try {
  // eslint-disable-next-line global-require, import/no-commonjs
  const { mediaImage } = require(formatOutput);
  check('local root path remains valid', mediaImage('/assets/posters/p1a.jpg'), '/assets/posters/p1a.jpg');
  check('legacy bare local path is promoted safely', mediaImage('assets/posters/p1a.jpg'), '/assets/posters/p1a.jpg');
  check('operator CDN artwork remains valid', mediaImage('https://cdn.example.com/posters/p1a.jpg'), 'https://cdn.example.com/posters/p1a.jpg');
  check('upstream artwork host is removed', mediaImage('https://images.uhdnow.com/posters/p1a.jpg'), '');
  check('protocol-relative artwork host is removed', mediaImage('//images.example.com/p1a.jpg'), '');
  check('non-http artwork scheme is removed', mediaImage('javascript:alert(1)'), '');
  check(
    'safe base URL resolves relative artwork',
    mediaImage('posters/p1a.jpg', 'https://cdn.example.com/media'),
    'https://cdn.example.com/media/posters/p1a.jpg',
  );
  check('upstream base URL is removed', mediaImage('posters/p1a.jpg', 'https://cdn.uhdnow.com/media'), '');
  console.log(`${passed}/${passed} passed`);
} finally {
  Module._load = originalLoad;
  fs.rmSync(scratch, { recursive: true, force: true });
}
