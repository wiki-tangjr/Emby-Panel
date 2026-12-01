/**
 * 「安全模式」定向 E2E。
 *
 * 验证的不是设置页能不能改，而是 lib/safe-mode.ts + proxy.ts 是否真的把
 * 「除 site_url 以外的域名 403」执行到了请求入口。用后台自己的
 * `/api/admin/site-config` 保存开关（与运营者点界面走同一条路径），这样也能
 * 覆盖「保存后立即失效缓存」这一条。
 *
 * 严格低负载：一个 headless Chromium、串行、不触达上游；结束时无论成败都把
 * safe_mode / site_url 还原为跑前值。
 *
 * 跑法：nice -n 15 node scripts/safe-mode-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import http from 'node:http';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { requestJsonResilient } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const SITE_HOST = new URL(BASE).host;
const FOREIGN_HOST = 'safe-mode-probe.invalid';

let checks = 0;
let failures = 0;
let browser = null;
let releaseUpstreamBlock = () => {};
let original = null;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

async function saveSettings(request, data) {
  const res = await request.post(`${BASE}/api/admin/site-config`, { data });
  if (!res.ok()) throw new Error(`site-config save failed: ${res.status()} ${await res.text()}`);
  return res;
}

/**
 * Playwright / undici 会剥离调用方设置的 Host 头（实测 `fetch(..., {headers:{host}})` 
 * 到服务端仍是 127.0.0.1:5001），而安全模式判定的正是 Host。这里用 node:http
 * 直接发原始请求，确保测的是产品逻辑而不是测试客户端的改写。
 */
function probe(host, headerName = 'Host') {
  const target = new URL(BASE);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: '/api/ping',
      method: 'GET',
      headers: { [headerName]: host },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.setTimeout(5_000, () => req.destroy(new Error('probe timeout')));
    req.end();
  });
}

async function restore(request) {
  if (!original) return;
  await saveSettings(request, original).catch((error) => {
    console.error('failed to restore safe mode settings:', error);
  });
}

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('safe-mode-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);

  browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const request = context.request;

  const login = await request.post(`${BASE}/api/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  check('管理员登录 200', login.status() === 200, `status=${login.status()}`);

  const current = await request.get(`${BASE}/api/admin/site-config`);
  check('读取后台设置 200', current.ok(), `status=${current.status()}`);
  const body = await current.json();
  original = {
    safe_mode: String(body.safe_mode ?? ''),
    site_url: String(body.site_url ?? ''),
  };
  console.log(`original settings: safe_mode=${JSON.stringify(original.safe_mode)} site_url=${JSON.stringify(original.site_url)}`);

  try {
    // 1. 空 site_url 时必须放行：否则运营者一开开关就把全站锁死。
    await saveSettings(request, { safe_mode: 'true', site_url: '' });
    check('安全模式 + 空 site_url 放行外域', (await probe(FOREIGN_HOST)) === 200);

    // 2. 配置站点域名后，站点域名放行、外域 403，且保存后无需等 TTL。
    await saveSettings(request, { safe_mode: 'true', site_url: BASE });
    check('安全模式站点域名放行', (await probe(SITE_HOST)) === 200);
    check('安全模式外域 403', (await probe(FOREIGN_HOST)) === 403);

    // 3. 反向代理常用 x-forwarded-host，且首值之后可能带逗号列表。
    check('x-forwarded-host 首值判定', (await probe(`evil.example, ${SITE_HOST}`, 'x-forwarded-host')) === 403);
    check('x-forwarded-host 站点域名放行', (await probe(`${SITE_HOST}, evil.example`, 'x-forwarded-host')) === 200);

    // 4. 关闭后同一外域立即恢复 200。
    await saveSettings(request, { safe_mode: 'false' });
    check('关闭安全模式后外域恢复 200', (await probe(FOREIGN_HOST)) === 200);
  } finally {
    await restore(request);
    const restored = (await requestJsonResilient(request, `${BASE}/api/admin/site-config`)).body;
    check('设置已还原', restored?.safe_mode === original.safe_mode && restored?.site_url === original.site_url,
      JSON.stringify(restored && { safe_mode: restored.safe_mode, site_url: restored.site_url }));
  }

  checkUpstreamIsolation({ logStart, check, allowMissingLog: true });
}

main()
  .catch((error) => {
    failures += 1;
    console.error('safe-mode e2e crashed:', error);
  })
  .finally(async () => {
    await browser?.close().catch(() => undefined);
    releaseUpstreamBlock();
    console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} ${checks - failures}/${checks}`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
