import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'emby-manifest-'));
const require = createRequire(import.meta.url);

function compile(source, fileName) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName,
  }).outputText;
}

const proxySource = fs.readFileSync(path.join(root, 'lib/media/playback-proxy.ts'), 'utf8').replace(
  "import { getJwtSecret } from '../jwt-secret';",
  "const getJwtSecret = () => process.env.JWT_SECRET || 'test-manifest-secret';",
);
const proxyPath = path.join(scratch, 'playback-proxy.cjs');
fs.writeFileSync(proxyPath, compile(proxySource, 'playback-proxy.ts'));

const manifestSource = fs.readFileSync(path.join(root, 'lib/media/manifest.ts'), 'utf8').replace(
  "import { createPlaybackResourceToken } from '@/lib/media/playback-proxy';",
  `const { createPlaybackResourceToken } = require(${JSON.stringify(proxyPath)});`,
);
const manifestPath = path.join(scratch, 'manifest.cjs');
fs.writeFileSync(manifestPath, compile(manifestSource, 'manifest.ts'));
const { rewriteManifest } = require(manifestPath);
const { verifyPlaybackResourceToken } = require(proxyPath);

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('loopback HLS and DASH manifests hide and proxy nested resources', async () => {
  const upstream = http.createServer((req, res) => {
    const isDash = req.url?.endsWith('.mpd');
    const body = isDash
      ? `<?xml version="1.0"?><MPD><BaseURL>http://upstream.invalid/video/</BaseURL><Representation media="chunk-1.m4s" initialization="init.mp4" /></MPD>`
      : '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\nsegment-1.ts\n';
    res.writeHead(200, { 'content-type': isDash ? 'application/dash+xml' : 'application/vnd.apple.mpegurl' });
    res.end(body);
  });
  const port = await listen(upstream);
  try {
    const base = `http://127.0.0.1:${port}/video/master.m3u8`;
    const hlsResponse = await fetch(base);
    const hls = rewriteManifest(await hlsResponse.text(), new URL(base), { assetId: 'asset-1', userId: 7, kind: 'video' }, 'signed-proxy-token', 'line-a');
    assert.doesNotMatch(hls, /127\.0\.0\.1|upstream\.invalid|uhdnow/i);
    const hlsUrls = [...hls.matchAll(/(?:URI=")([^\"]+)/g)].map((match) => match[1]).concat(hls.split('\n').filter((line) => line.startsWith('/api/media/proxy?')));
    assert.equal(hlsUrls.length, 2);
    for (const value of hlsUrls) {
      const resource = new URL(`http://panel.test${value}`).searchParams.get('resource');
      assert.match(verifyPlaybackResourceToken(resource)?.target || '', /127\.0\.0\.1/);
    }

    const dashUrl = `http://127.0.0.1:${port}/video/master.mpd`;
    const dashResponse = await fetch(dashUrl);
    const dash = rewriteManifest(await dashResponse.text(), new URL(dashUrl), { assetId: 'asset-1', userId: 7, kind: 'video' }, 'signed-proxy-token', 'line-a');
    assert.doesNotMatch(dash, /127\.0\.0\.1|upstream\.invalid|uhdnow/i);
    assert.equal((dash.match(/\/api\/media\/proxy\?/g) || []).length, 3);
  } finally {
    await new Promise((resolve) => upstream.close(resolve));
  }
});
