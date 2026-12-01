#!/usr/bin/env node

/** Local liveness check for the systemd timer and external monitoring bridge. */
const endpoint = process.env.HEALTHCHECK_URL?.trim() || 'http://127.0.0.1:5001/api/healthz';
const timeoutMs = Math.min(Math.max(Number(process.env.HEALTHCHECK_TIMEOUT_SECONDS || 10) * 1000, 1000), 60_000);

function fail(message) {
  console.error(`HEALTHCHECK_FAILED ${message}`);
  process.exitCode = 1;
}

async function main() {
  let url;
  try { url = new URL(endpoint); } catch {
    fail('invalid endpoint');
    return;
  }
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)) {
    fail('endpoint must be a local HTTP(S) URL');
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!response.ok) {
      fail(`http-status=${response.status}`);
      return;
    }
    let payload;
    try { payload = await response.json(); } catch {
      fail('invalid-json');
      return;
    }
    if (payload?.ok !== true || payload?.service !== 'emby-panel') {
      fail('unexpected-payload');
      return;
    }
    console.log(`HEALTHCHECK_PASS status=${response.status} service=${payload.service}`);
  } catch (error) {
    fail(error?.name === 'AbortError' ? 'timeout' : 'request-failed');
  } finally {
    clearTimeout(timer);
  }
}

await main();
