#!/usr/bin/env node
/**
 * Offline self-test for `requestJsonResilient` in scripts/lib/dev-nav.mjs.
 *
 * Starts one loopback HTTP server and uses a small fetch-backed adapter shaped
 * like Playwright's APIRequestContext. No browser, dev server, database or
 * external network is involved.
 *
 * Run: nice -n 15 node scripts/dev-nav-selftest.mjs
 */
import http from 'node:http';
import { requestJsonResilient } from './lib/dev-nav.mjs';

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

const hits = new Map();
function hit(path) {
  hits.set(path, (hits.get(path) || 0) + 1);
}

const server = http.createServer((req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  hit(path);

  if (path === '/api/ping') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
    return;
  }

  if (path === '/html-then-json') {
    if (hits.get(path) === 1) {
      res.writeHead(500, { 'content-type': 'text/html' });
      res.end('<!doctype html><h1>compile race</h1>');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true,"data":{"source":"retry"}}');
    }
    return;
  }

  if (path === '/json-business-error') {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end('{"ok":false,"msg":"business error"}');
    return;
  }

  if (path === '/always-html') {
    res.writeHead(503, { 'content-type': 'text/html' });
    res.end('<!doctype html><h1>still compiling</h1>');
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"ok":false,"msg":"not found"}');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}`;

/** Minimal APIRequestContext-compatible adapter backed by global fetch. */
function makeRequest({ failFirst } = {}) {
  let calls = 0;
  return {
    calls: () => calls,
    async fetch(url, options = {}) {
      calls += 1;
      const failure = failFirst?.[calls - 1];
      if (failure) throw new Error(failure);

      const method = String(options.method || 'GET').toUpperCase();
      const headers = { ...(options.headers || {}) };
      let body;
      if (options.data !== undefined) {
        body = typeof options.data === 'string' ? options.data : JSON.stringify(options.data);
        headers['content-type'] ||= 'application/json';
      }
      const response = await fetch(url, { method, headers, body });
      return {
        status: () => response.status,
        ok: () => response.ok,
        text: () => response.text(),
      };
    },
  };
}

try {
  {
    const request = makeRequest();
    const result = await requestJsonResilient(request, `${BASE}/html-then-json`, {}, { base: BASE, attempts: 3 });
    check('HTML 500 后重试并返回 JSON', result.status === 200 && result.body?.data?.source === 'retry',
      JSON.stringify(result.body));
    check('HTML 竞态只发生一次重试', request.calls() === 2, `calls=${request.calls()}`);
  }

  {
    const request = makeRequest();
    const result = await requestJsonResilient(request, `${BASE}/json-business-error`, {}, { base: BASE, attempts: 3 });
    check('JSON 业务错误保留状态码和响应体', result.status === 400 && result.body?.msg === 'business error',
      JSON.stringify(result.body));
    check('JSON 业务错误绝不重试', request.calls() === 1, `calls=${request.calls()}`);
  }

  {
    const request = makeRequest({ failFirst: ['ERR_CONNECTION_REFUSED: dev server restarting', null] });
    const result = await requestJsonResilient(request, `${BASE}/api/ping`, {}, { base: BASE, attempts: 3 });
    check('GET 连接拒绝会等待服务器并重试', result.body?.ok === true, JSON.stringify(result.body));
    check('GET 连接拒绝只重试一次', request.calls() === 2, `calls=${request.calls()}`);
  }

  {
    const request = makeRequest({ failFirst: ['ERR_CONNECTION_RESET: connection opened then dropped'] });
    let message = '';
    try {
      await requestJsonResilient(request, `${BASE}/json-business-error`, {
        method: 'POST', data: { amount: 25 },
      }, { base: BASE, attempts: 3 });
    } catch (error) {
      message = String(error?.message || error);
    }
    check('写请求连接重置不重试，避免重复写入', request.calls() === 1 && message.includes('ERR_CONNECTION_RESET'),
      `calls=${request.calls()} error=${message.slice(0, 80)}`);
  }

  {
    const request = makeRequest({ failFirst: ['ERR_CONNECTION_REFUSED: dev server restarting', null] });
    const result = await requestJsonResilient(request, `${BASE}/json-business-error`, {
      method: 'POST', data: { amount: 25 },
    }, { base: BASE, attempts: 3 });
    check('写请求明确未送达时会重试', result.status === 400 && request.calls() === 2,
      `calls=${request.calls()} status=${result.status}`);
  }

  {
    const request = makeRequest();
    let message = '';
    try {
      await requestJsonResilient(request, `${BASE}/always-html`, {}, { base: BASE, attempts: 2 });
    } catch (error) {
      message = String(error?.message || error);
    }
    check('持续 HTML 错误页在尝试耗尽后抛错', request.calls() === 2 && message.includes('HTML 错误页'),
      `calls=${request.calls()} error=${message.slice(0, 80)}`);
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log(`${checks - failures}/${checks} passed`);
if (failures) process.exitCode = 1;
