#!/usr/bin/env node
/** Isolated route check: invalid encrypted resource capabilities must not fall back to the root asset. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import ts from 'typescript';

const routeFile = path.resolve(process.argv[2] || 'app/api/media/proxy/route.ts');
const source = fs.readFileSync(routeFile, 'utf8');
const code = ts.transpileModule(source, {
  fileName: routeFile,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const require = createRequire(import.meta.url);
const assetId = 'resource-gate-fixture';
let fetchCalls = 0;
const owner = { role: 'user', trafficLimit: 100, expireDate: new Date(Date.now() + 86_400_000), uhdMemberId: 'fixture-member' };
const token = { assetId, userId: 19, kind: 'video' };
const mocks = {
  'next/server': { NextResponse: { json: (body, { status }) => Response.json(body, { status }) } },
  '@/lib/auth': { getSession: async () => ({ id: 19 }) },
  '@/lib/prisma': { prisma: {
    user: { findUnique: async () => owner },
    mediaAsset: { findUnique: async () => ({ id: assetId, enabled: true, playPath: '/assets/demo/fixture.mp4', subtitles: [] }) },
  } },
  '@/lib/public-media-url': { assertPublicMediaUrl: () => undefined, PublicMediaUrlError: class extends Error {} },
  '@/lib/media/access': { hasMediaAccess: () => true, MEDIA_ACCESS_DENIED_MESSAGE: 'no access' },
  '@/lib/media/playback-proxy': {
    verifyPlaybackProxyToken: (value) => value === 'signed' ? token : null,
    verifyPlaybackResourceToken: (value) => value === 'valid-resource' ? { ...token, target: '/assets/demo/fixture.mp4', lineId: '' } : null,
    resolvePlaybackTarget: (value, base) => new URL(value, base),
    playbackProviderHeaders: () => new Headers(),
  },
  '@/lib/media/line-config': { findConfiguredMediaLine: async () => null, resolveMediaLineSource: (value) => value },
  '@/lib/media/manifest': { rewriteManifest: (value) => value },
};
const loaded = new Module(routeFile, undefined);
loaded.filename = routeFile;
loaded.paths = Module._nodeModulePaths(path.dirname(routeFile));
loaded.require = (name) => Object.hasOwn(mocks, name) ? mocks[name] : require(name);
loaded._compile(code, routeFile);
const previousFetch = globalThis.fetch;
globalThis.fetch = async () => {
  fetchCalls += 1;
  return new Response('fixture-video', { status: 200, headers: { 'content-type': 'video/mp4' } });
};
let checks = 0;
let failures = 0;
function check(name, pass, detail) {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name} :: ${detail}`);
}
try {
  let response = await loaded.exports.GET(new Request('http://panel.local/api/media/proxy?token=signed'));
  check('原始播放根地址仍可用', response.status === 200 && fetchCalls === 1, `status=${response.status}, fetchCalls=${fetchCalls}`);
  fetchCalls = 0;
  response = await loaded.exports.GET(new Request('http://panel.local/api/media/proxy?token=signed&resource=tampered'));
  check('篡改资源令牌拒绝且零回源', response.status === 403 && fetchCalls === 0, `status=${response.status}, fetchCalls=${fetchCalls}`);
  fetchCalls = 0;
  response = await loaded.exports.GET(new Request('http://panel.local/api/media/proxy?token=signed&resource='));
  check('空资源令牌拒绝且零回源', response.status === 403 && fetchCalls === 0, `status=${response.status}, fetchCalls=${fetchCalls}`);
  fetchCalls = 0;
  response = await loaded.exports.GET(new Request('http://panel.local/api/media/proxy?token=signed&resource=valid-resource'));
  check('有效资源令牌不受影响', response.status === 200 && fetchCalls === 1, `status=${response.status}, fetchCalls=${fetchCalls}`);
  console.log(`${checks - failures}/${checks} passed`);
  if (failures) process.exitCode = 1;
} finally {
  globalThis.fetch = previousFetch;
}
