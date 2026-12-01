#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(process.argv[2] || process.cwd());
const file = path.join(root, 'lib/media-state-client.ts');
const source = fs.readFileSync(file, 'utf8');
const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
let sendNode = null;
parsed.forEachChild((node) => {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'send') sendNode = node;
});
if (!sendNode) throw new Error('send() not found');
const sendText = sendNode.getText(parsed);
const compiled = ts.transpileModule(`globalThis.send = ${sendText};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

let checks = 0;
let failures = 0;
function check(name, value, detail = '') {
  checks += 1;
  if (!value) failures += 1;
  console.log(`${value ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

class TestBlob {
  constructor(parts, options) {
    this.text = parts.join('');
    this.type = options?.type || '';
  }
}

async function runBeaconAccepted() {
  const beacons = [];
  let fetchCalls = 0;
  const context = vm.createContext({
    Blob: TestBlob,
    navigator: {
      sendBeacon(url, body) {
        beacons.push({ url, body });
        return true;
      },
    },
    fetch: async () => {
      fetchCalls += 1;
      throw new Error('fetch should not run after accepted beacon');
    },
    isBrowser: () => true,
    generation: 7,
    expireMediaSession: () => {},
    console,
  });
  vm.runInContext(compiled, context);
  const result = await context.send('/api/stream/playback/stopped', {
    method: 'POST',
    body: '{"item_id":"m-0001"}',
    keepalive: true,
  });
  check('接受 beacon 后立即视为已排队', result === true);
  check('beacon 使用终态接口地址', beacons.length === 1 && beacons[0].url === '/api/stream/playback/stopped', JSON.stringify(beacons));
  check('beacon body 保持 JSON 内容类型', beacons[0]?.body?.type === 'application/json' && beacons[0]?.body?.text.includes('m-0001'));
  check('beacon 接受时不重复发 fetch', fetchCalls === 0, String(fetchCalls));
}

async function runBeaconRejected() {
  let beaconCalls = 0;
  let fetchCalls = 0;
  const context = vm.createContext({
    Blob: TestBlob,
    navigator: { sendBeacon: () => { beaconCalls += 1; return false; } },
    fetch: async () => {
      fetchCalls += 1;
      return { status: 200, ok: true, json: async () => ({ ok: true }) };
    },
    isBrowser: () => true,
    generation: 8,
    expireMediaSession: () => {},
    console,
  });
  vm.runInContext(compiled, context);
  const result = await context.send('/api/stream/playback/finished', {
    method: 'POST',
    body: '{"item_id":"m-0001"}',
    keepalive: true,
  });
  check('beacon 队列拒绝时仍返回 fetch 业务成功', result === true);
  check('beacon 拒绝后只回退一次 fetch', beaconCalls === 1 && fetchCalls === 1, `${beaconCalls}/${fetchCalls}`);
}

async function runFetchOnly() {
  let beaconCalls = 0;
  let fetchCalls = 0;
  const context = vm.createContext({
    Blob: TestBlob,
    navigator: { sendBeacon: () => { beaconCalls += 1; return true; } },
    fetch: async () => {
      fetchCalls += 1;
      return { status: 200, ok: true, json: async () => ({ ok: true }) };
    },
    isBrowser: () => true,
    generation: 9,
    expireMediaSession: () => {},
    console,
  });
  vm.runInContext(compiled, context);
  const result = await context.send('/api/stream/playback/progress', {
    method: 'POST',
    body: '{"item_id":"m-0001"}',
    keepalive: false,
  });
  check('普通进度上报不走 beacon', beaconCalls === 0 && fetchCalls === 1, `${beaconCalls}/${fetchCalls}`);
  check('普通 fetch 读取业务响应 body', result === true);
}

await runBeaconAccepted();
await runBeaconRejected();
await runFetchOnly();
console.log(`media-playback-beacon: ${checks - failures}/${checks}`);
process.exitCode = failures ? 1 : 0;
