import { chromium, resolveChromiumExecutable } from './lib/browser-runtime.mjs';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:5511').replace(/\/$/, '');
const executablePath = process.env.CHROMIUM_PATH || resolveChromiumExecutable();
let browser;
let passed = 0;
const total = 10;

function assert(condition, message) {
  if (!condition) throw new Error(message);
  passed += 1;
}

try {
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--disable-gpu', '--no-proxy-server'],
  });
  const page = await browser.newPage();
  const consoleErrors = [];
  const requestFailures = [];
  const badResponses = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      const location = message.location()?.url || '';
      consoleErrors.push(`${message.text()} @ ${location}`);
    }
  });
  page.on('requestfailed', (request) => requestFailures.push(`${request.method()} ${request.url()}`));
  page.on('response', (response) => {
    if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`);
  });

  const healthResponse = await page.goto(`${BASE_URL}/api/healthz`, { waitUntil: 'domcontentloaded' });
  assert(healthResponse?.status() === 200, `health status=${healthResponse?.status()}`);
  const healthBody = await page.locator('body').innerText();
  assert(healthBody === '{"ok":true,"service":"emby-panel"}', `health body=${healthBody}`);
  const healthHeaders = healthResponse.headers();
  assert(healthHeaders['cache-control'] === 'no-store, max-age=0', `cache-control=${healthHeaders['cache-control']}`);
  assert(!('x-powered-by' in healthHeaders), 'x-powered-by leaked');
  assert(healthResponse.url().endsWith('/api/healthz'), `health url=${healthResponse.url()}`);

  const landingResponse = await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
  assert((landingResponse?.status() || 0) >= 200 && (landingResponse?.status() || 0) < 400, `landing status=${landingResponse?.status()}`);
  assert((await page.locator('body').innerText()).length > 20, 'landing body unexpectedly empty');
  assert(consoleErrors.length === 0, `console errors=${consoleErrors.join(' | ')}; bad responses=${badResponses.join(' | ')}`);
  assert(requestFailures.length === 0, `request failures=${requestFailures.join(' | ')}; bad responses=${badResponses.join(' | ')}`);
  assert(badResponses.length === 0, `bad responses=${badResponses.join(' | ')}`);

  console.log(`RELEASE_BROWSER_RESULT ${passed}/${total} passed`);
} finally {
  await browser?.close();
}
