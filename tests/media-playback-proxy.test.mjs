import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const sourcePath = path.join(root, 'lib/media/playback-proxy.ts');
const source = fs.readFileSync(sourcePath, 'utf8').replace(
  "import { getJwtSecret } from '../jwt-secret';",
  "const getJwtSecret = () => process.env.JWT_SECRET || 'test-playback-proxy-secret';",
);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'emby-playback-proxy-'));
const compiledPath = path.join(scratch, 'playback-proxy.cjs');
fs.writeFileSync(compiledPath, ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: sourcePath,
}).outputText);
const require = createRequire(import.meta.url);
const {
  createPlaybackProxyUrl,
  isTrustedPlaybackProviderTarget,
  playbackProviderHeaders,
  resolvePlaybackTarget,
  verifyPlaybackProxyToken,
} = require(compiledPath);

test('proxy capability is opaque, signed, member-bound, and expires', () => {
  const issuedAt = Date.now() + 60 * 60 * 1000;
  const url = createPlaybackProxyUrl(
    { assetId: 'asset-local-1', userId: 42, kind: 'video' },
    issuedAt,
  );
  assert.match(url, /^\/api\/media\/proxy\?token=[A-Za-z0-9%._-]+$/);
  assert.doesNotMatch(url, /uhdnow|secret|play_path/i);

  const token = new URL(`http://panel.test${url}`).searchParams.get('token');
  assert.deepEqual(verifyPlaybackProxyToken(token), {
    assetId: 'asset-local-1',
    userId: 42,
    kind: 'video',
    exp: Math.floor(issuedAt / 1000) + 6 * 60 * 60,
  });
  assert.equal(verifyPlaybackProxyToken(`${token}x`), null);
  assert.equal(
    verifyPlaybackProxyToken(
      new URL(`http://panel.test${createPlaybackProxyUrl({ assetId: 'asset-local-1', userId: 42, kind: 'video' }, Date.now() - 7 * 60 * 60 * 1000)}`).searchParams.get('token'),
    ),
    null,
  );

  const seededOwnerUrl = createPlaybackProxyUrl({ assetId: 'asset-local-1', userId: 0, kind: 'video' });
  const seededOwnerToken = new URL(`http://panel.test${seededOwnerUrl}`).searchParams.get('token');
  assert.equal(verifyPlaybackProxyToken(seededOwnerToken)?.userId, 0);
});

test('proxy target resolution keeps local paths local and accepts provider HTTP(S)', () => {
  assert.equal(
    resolvePlaybackTarget('/assets/demo/bbb-720-10s.mp4', 'https://panel.example/api/media/proxy').toString(),
    'https://panel.example/assets/demo/bbb-720-10s.mp4',
  );
  assert.equal(
    resolvePlaybackTarget('https://provider.example/video.mp4', 'https://panel.example/api/media/proxy').hostname,
    'provider.example',
  );
  assert.equal(resolvePlaybackTarget('javascript:alert(1)', 'https://panel.example/api/media/proxy'), null);
  assert.equal(resolvePlaybackTarget('//provider.example/video.mp4', 'https://panel.example/api/media/proxy'), null);
});

test('provider credentials require an explicit trusted origin and stay server-only', () => {
  process.env.UHD_MEDIA_PROVIDER_ORIGINS = 'https://provider.example';
  process.env.UHD_MEDIA_AUTHORIZATION = 'server-only-token';
  try {
    assert.equal(isTrustedPlaybackProviderTarget('https://provider.example/video.mp4'), true);
    assert.equal(isTrustedPlaybackProviderTarget('https://evil.example/video.mp4'), false);

    const authorized = playbackProviderHeaders('https://provider.example/video.mp4', 'upstream-member-7');
    assert.equal(authorized.get('authorization'), 'server-only-token');
    assert.equal(authorized.get('x-upstream-member-id'), 'upstream-member-7');

    const untrusted = playbackProviderHeaders('https://evil.example/video.mp4', 'upstream-member-7');
    assert.equal(untrusted.get('authorization'), null);
    assert.equal(untrusted.get('x-upstream-member-id'), null);
  } finally {
    delete process.env.UHD_MEDIA_AUTHORIZATION;
    delete process.env.UHD_MEDIA_PROVIDER_ORIGINS;
  }
});
