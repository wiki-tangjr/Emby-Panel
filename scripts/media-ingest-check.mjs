#!/usr/bin/env node

/**
 * Isolated media-ingest regression check. It provisions a throwaway SQLite
 * database, imports a small normalized snapshot, repeats it for idempotency,
 * then exercises source-owned reconciliation and cross-source retention.
 * No browser, network, or shared development database is used.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import Module from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'emby-media-ingest-'));
const databaseUrl = `file:${path.join(scratch, 'ingest.db')}`;
const env = { ...process.env, DATABASE_URL: databaseUrl };
// Prisma's SQLite engine expects an existing file on this runtime.
fs.writeFileSync(path.join(scratch, 'ingest.db'), '');

function compile(source, destination, replacements = []) {
  let text = fs.readFileSync(path.join(root, source), 'utf8');
  for (const [from, to] of replacements) text = text.replaceAll(from, to);
  const output = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: source,
  }).outputText;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, output);
}

try {
  process.env.NODE_PATH = path.join(root, 'node_modules');
  Module._initPaths();
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: root, env, stdio: 'pipe' });
  const out = path.join(scratch, 'lib');
  compile('lib/prisma.ts', path.join(out, 'prisma.cjs'));
  compile('lib/public-media-url.ts', path.join(out, 'public-media-url.cjs'));
  compile('lib/db-transaction.ts', path.join(out, 'db-transaction.cjs'), [['@/lib/prisma', './prisma.cjs']]);
  compile('lib/media/ingest.ts', path.join(out, 'media', 'ingest.cjs'), [
    ['@/lib/db-transaction', '../db-transaction.cjs'],
    ['@/lib/public-media-url', '../public-media-url.cjs'],
  ]);
  const require = createRequire(import.meta.url);
  const { PrismaClient } = require('@prisma/client');
  const { ingestMedia, normalizeMediaFeed } = require(path.join(out, 'media', 'ingest.cjs'));
  const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const baselineItems = await db.mediaItem.count();
  const baselineAssets = await db.mediaAsset.count();
  const snapshot = {
    complete: true,
    items: [
      {
        remoteId: 'movie-1', type: 'movie', title: 'Imported Movie', releaseYear: 2026,
        assets: [{ remoteId: 'asset-a', name: 'movie.mp4', playPath: '/assets/movie.mp4', duration: 90 }],
      },
      { remoteId: 'series-1', type: 'tv', title: 'Imported Series' },
    ],
    episodes: [{
      remoteId: 'episode-1', parentRemoteId: 'series-1', seasonNumber: 1, episodeNumber: 1,
      title: 'Pilot', assets: [{ remoteId: 'asset-e', name: 'pilot.mp4', playPath: '/assets/pilot.mp4' }],
    }],
  };
  const normalized = normalizeMediaFeed(snapshot, 'snapshot');
  assert.equal(normalized.items.length, 2);
  assert.equal(normalized.episodes.length, 1);
  const emby = normalizeMediaFeed({ Items: [{ Id: 'emby-1', Type: 'Movie', Name: 'Emby Movie', MediaSources: [{ Id: 'source-1', DirectStreamUrl: '/assets/emby.mp4', RunTimeTicks: 900000000 }] }] }, 'emby');
  assert.equal(emby.items[0].title, 'Emby Movie');
  assert.equal(emby.items[0].assets?.[0].duration, 90);
  assert.throws(() => normalizeMediaFeed({ items: [{ remoteId: 'bad', type: 'movie', title: 'Bad', assets: [{ name: 'bad', playPath: 'http://127.0.0.1/bad' }] }] }, 'snapshot'), /本机或内网/);
  await assert.rejects(ingestMedia({ provider: 'snapshot', sourceKey: 'fixture-a', payload: { complete: true, items: [{ remoteId: 'duplicate', type: 'movie', title: 'A' }, { remoteId: 'duplicate', type: 'movie', title: 'B' }] }, reconcileAssets: true }, db), /重复/);
  await assert.rejects(ingestMedia({ provider: 'snapshot', sourceKey: 'fixture-a', payload: { items: snapshot.items, episodes: snapshot.episodes }, reconcileAssets: true }, db), /complete/);
  const first = await ingestMedia({ provider: 'snapshot', sourceKey: 'fixture-a', payload: snapshot, reconcileAssets: true }, db);
  assert.deepEqual({ items: first.items, episodes: first.episodes, assets: first.assets, removedAssets: first.removedAssets }, { items: 2, episodes: 1, assets: 2, removedAssets: 0 });
  assert.equal(await db.mediaAsset.count(), baselineAssets + 2);
  const second = await ingestMedia({ provider: 'snapshot', sourceKey: 'fixture-a', payload: snapshot, reconcileAssets: true }, db);
  assert.equal(second.removedAssets, 0);
  assert.equal(await db.mediaAsset.count(), baselineAssets + 2);
  await ingestMedia({ provider: 'snapshot', sourceKey: 'fixture-b', payload: { items: [{ remoteId: 'movie-1', type: 'movie', title: 'Shared', assets: [{ remoteId: 'asset-b', name: 'shared.mp4', playPath: '/assets/shared.mp4' }] }] } }, db);
  const empty = { complete: true, items: [{ remoteId: 'movie-1', type: 'movie', title: 'Imported Movie' }] };
  const reconciled = await ingestMedia({ provider: 'snapshot', sourceKey: 'fixture-a', payload: empty, reconcileAssets: true }, db);
  assert.equal(reconciled.removedAssets, 2);
  assert.equal(await db.mediaItem.count(), baselineItems + 3, 'reconcile keeps catalog rows and never deletes source items');
  assert.equal(await db.mediaAsset.count(), baselineAssets + 1, 'other source asset survives reconcile');
  console.log('media-ingest-check: 14/14 passed');
  await db.$disconnect();
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
