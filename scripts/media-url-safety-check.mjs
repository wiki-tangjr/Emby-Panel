#!/usr/bin/env node

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const sourcePath = path.join(root, 'lib', 'public-media-url.ts');
const output = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
  fileName: sourcePath,
}).outputText;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'emby-media-url-'));
const compiledPath = path.join(scratch, 'public-media-url.cjs');
fs.writeFileSync(compiledPath, output);
const require = createRequire(import.meta.url);
const { assertPublicMediaUrl, PublicMediaUrlError } = require(compiledPath);

let passed = 0;
function check(name, run) {
  try {
    run();
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } catch (error) {
    console.error(`not ok ${passed + 1} - ${name}`);
    throw error;
  }
}

function accepts(value, expected = value) {
  assert.equal(assertPublicMediaUrl(value, '播放地址'), expected);
}

function rejects(value) {
  assert.throws(() => assertPublicMediaUrl(value, '播放地址'), PublicMediaUrlError);
}

try {
  check('local root paths remain valid', () => accepts('/assets/demo/bbb-720-10s.mp4'));
  check('public HTTPS URLs remain valid', () => accepts('https://cdn.example.com/movie/master.m3u8'));
  check('public HTTP URLs remain valid', () => accepts('http://media.example.com/movie.mp4'));
  check('protocol-relative URLs are rejected', () => rejects('//evil.example.com/movie.mp4'));
  check('non-HTTP protocols are rejected', () => rejects('file:///etc/passwd'));
  check('localhost is rejected', () => rejects('http://localhost:5001/private'));
  check('localhost subdomains are rejected', () => rejects('http://video.localhost/private'));
  check('mDNS .local names are rejected', () => rejects('http://router.local/status'));
  check('private .internal names are rejected', () => rejects('http://metadata.internal/latest'));
  check('loopback IPv4 is rejected', () => rejects('http://127.0.0.1/admin'));
  check('private 10/8 is rejected', () => rejects('http://10.0.0.7/video'));
  check('private 172.16/12 is rejected', () => rejects('http://172.31.255.254/video'));
  check('private 192.168/16 is rejected', () => rejects('http://192.168.1.1/video'));
  check('carrier-grade NAT is rejected', () => rejects('http://100.64.0.1/video'));
  check('link-local metadata is rejected', () => rejects('http://169.254.169.254/latest/meta-data'));
  check('IPv6 loopback is rejected', () => rejects('http://[::1]/private'));
  check('IPv6 unique-local addresses are rejected', () => rejects('http://[fd00::1]/private'));
  check('IPv4-mapped private addresses are rejected', () => rejects('http://[::ffff:192.168.0.1]/private'));

  console.log(`${passed}/${passed} passed`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
