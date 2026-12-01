/**
 * Browser check for the Passkey feature set: login-page sign-in, the security
 * card's three-step 「添加 Passkey」 wizard, rename, both removal branches, the
 * 5-credential cap, the email gate, responsive layout and both themes.
 *
 * Seeds two throwaway accounts (one with email + TOTP, one without email so the
 * gate can be proven) and drives a single headless browser with a CDP virtual
 * authenticator. Every seeded row is removed at the end.
 *
 * WebAuthn credentials are bound to an origin, so this check must run against
 * `http://localhost:5001` - a credential registered on 127.0.0.1 is invisible
 * there and vice versa.
 *
 * Requires a dev server on localhost:5001. Run: nice -n 15 node scripts/passkey-ui-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { SoftwareAuthenticator } from './lib/software-authenticator.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { COLOR_PROBE_INIT, collectRuns, composite, contrastRatio } from './lib/color.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://localhost:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SHOTS = '/tmp/passkey-shots';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

const USERNAME = 'zz-pk-ui';
const PASSWORD = 'UiPass2026!';
const EMAIL = 'zz-pk-ui@t.local';
const BARE_USERNAME = 'zz-pk-bare';
const BARE_PASSWORD = 'BarePass2026!';
const PK_NAME = '测试 MacBook Touch ID';
const PK_RENAMED = '改名的 Passkey';

let checks = 0;
let failures = 0;
const failedChecks = [];
/** Set inside `main` so the top-level handler can dump context on a crash. */
let crashDump = null;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    // Collected so the run can repeat them at the end: a full pass prints several
    // hundred lines, and a FAIL scrolled off above a `tail`-truncated readout is
    // indistinguishable from a clean run.
    failedChecks.push(`${name}${detail ? ' :: ' + detail : ''}`);
  }
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function printFailureSummary() {
  if (failedChecks.length === 0) return;
  console.log(`\n--- ${failedChecks.length} 条失败 ---`);
  for (const f of failedChecks) console.log(`FAIL ${f}`);
}

/* ---------------- seed ---------------- */
const CIPHER = 'aes-256-gcm';
function encryptionKey() {
  const source = process.env.TOTP_ENCRYPTION_KEY || process.env.JWT_SECRET || 'super-secret-key-change-me';
  return crypto.scryptSync(source, 'emby-panel:totp:v1', 32);
}
function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(CIPHER, encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((p) => p.toString('base64')).join('.');
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function randomSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(secret) {
  let bits = 0, value = 0; const out = [];
  for (const ch of secret.replace(/=+$/g, '').toUpperCase()) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error('bad base32');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
/** RFC 6238, so the wizards can be driven with a live code. */
function totpCode(secret, at = new Date()) {
  const counter = Math.floor(at.getTime() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const t = ((hmac[off] & 0x7f) << 24) | (hmac[off + 1] << 16) | (hmac[off + 2] << 8) | hmac[off + 3];
  return String(t % 1000000).padStart(6, '0');
}

function dropUser(username) {
  const row = db.prepare('select id from User where username = ?').get(username);
  if (!row) return;
  db.prepare('delete from Passkey where userId = ?').run(row.id);
  db.prepare('delete from WebAuthnCeremony where userId = ?').run(row.id);
  db.prepare('delete from SecurityChallenge where userId = ?').run(row.id);
  db.prepare('delete from SecurityEvent where userId = ?').run(row.id);
  db.prepare('delete from SecurityFlow where userId = ?').run(row.id);
  db.prepare('delete from Session where userId = ?').run(row.id);
  db.prepare('delete from NotifyLog where userId = ?').run(row.id);
  db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
  db.prepare('delete from User where id = ?').run(row.id);
}
function cleanup() {
  dropUser(USERNAME);
  dropUser(BARE_USERNAME);
  db.prepare('delete from VerificationCode where email = ?').run(EMAIL);
  db.prepare('delete from Session where userId not in (select id from User)').run();
  db.prepare('delete from Passkey where userId not in (select id from User)').run();
  db.prepare('delete from WebAuthnCeremony where userId is not null and userId not in (select id from User)').run();
  db.prepare('delete from WebAuthnCeremony where userId is null').run();
  db.prepare('delete from SecurityEvent where userId not in (select id from User)').run();
}

let secret = '';
function seed() {
  cleanup();
  secret = randomSecret();
  const now = Date.now();
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, totpSecret, totpEnabledAt, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?, ?, ?)`,
  ).run(USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD, encryptSecret(secret), now, now, now);
  // No email, no TOTP: the account that has to hit the 「请先绑定邮箱」 gate.
  db.prepare(
    `insert into User (username, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt)
     values (?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
  ).run(BARE_USERNAME, bcrypt.hashSync(BARE_PASSWORD, 8), BARE_PASSWORD, now, now);
  return Number(db.prepare('select id from User where username = ?').get(USERNAME).id);
}

/** Newest retained code for the seeded mailbox; both code paths write one. */
const lastCodeId = () =>
  Number(db.prepare('select id from VerificationCode where email = ? order by id desc limit 1').get(EMAIL)?.id ?? 0);

/** Insert filler credentials so the 5-row cap can be provoked from the UI. */
function seedFakePasskeys(userId, count) {
  const now = new Date().toISOString();
  const ids = [];
  for (let i = 0; i < count; i += 1) {
    const id = crypto.randomUUID();
    db.prepare(
      `insert into Passkey (id, userId, name, credentialId, publicKey, counter, transports,
         deviceType, backedUp, createdAt)
       values (?, ?, ?, ?, ?, 0, '[]', 'singleDevice', 0, ?)`,
    ).run(id, userId, `备用安全密钥 ${i + 1}`, `zz-fake-cred-${id}`, Buffer.from('zz').toString('base64'), now);
    ids.push(id);
  }
  return ids;
}

/* ---------------- browser ---------------- */
const CARD = 'section:has(h2:text-is("Passkeys"))';

/**
 * Pre-compile every endpoint this check drives. Each one authenticates first,
 * so an anonymous request only compiles the route and answers 401.
 */
async function warmRoutes() {
  const id = '00000000-0000-0000-0000-000000000000';
  const posts = [
    '/api/auth/passkey/options',
    '/api/auth/passkey/verify',
    '/api/user/security/flows',
    `/api/user/security/flows/${id}/verify-identity`,
    `/api/user/security/flows/${id}/send-code`,
    `/api/user/security/flows/${id}/verify-code`,
    '/api/user/security/reauthentication/passkey/options',
    '/api/user/security/reauthentication/passkey/verify',
    '/api/user/security/recovery-channel-challenges',
    '/api/user/passkeys/registration/options',
    '/api/user/passkeys/registration/verify',
    `/api/user/passkeys/${id}/removal/options`,
    `/api/user/passkeys/${id}/removal/verify`,
    `/api/user/passkeys/${id}/recover`,
  ];
  for (const path of posts) {
    await fetch(BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }).catch(() => undefined);
  }
  for (const path of ['/api/user/passkeys', '/api/auth/me']) {
    await fetch(BASE + path).catch(() => undefined);
  }
  await fetch(BASE + `/api/user/passkeys/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => undefined);

  // Page routes compile on demand in dev, and a cold compile can take tens of
  // seconds under load, which reads as a navigation timeout later on. Warm them
  // up front; the protected ones 307 to /login, which still triggers the
  // compile we care about.
  for (const path of ['/login', '/user', '/user/security', '/user/team']) {
    await fetch(BASE + path, { redirect: 'manual' }).catch(() => undefined);
  }
}

async function main() {
  // 本脚本会访问 /user/team，其 GET 由服务端直调上游；闸门必须先于 seed 与
  // warmRoutes()（预热同样会打到路由处理器），释放挂 'exit' 而非 cleanup()。
  const releaseUpstreamBlock = acquireUpstreamBlock('passkey-ui-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const userId = seed();
  await warmRoutes();
  console.log('seeded user', userId);
  const fs = await import('node:fs');
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  // Installs window.__px before any document loads so the colour measurements
  // below can normalise oklch/oklab computed values to real sRGB channels.
  await context.addInitScript(COLOR_PROBE_INIT);
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));

  // A hang in dev leaves no stack, so capture the live page state for triage.
  crashDump = async () => {
    await page.screenshot({ path: SHOTS + '/99-crash.png', fullPage: false }).catch(() => undefined);
    console.error('--- crash context ---');
    console.error('url:', page.url());
    console.error('console errors:', JSON.stringify(consoleErrors.slice(-8), null, 0));
    console.error('server errors:', JSON.stringify(serverErrors.slice(-8).map((e) => `${e.status} ${e.url}`)));
  };

  const serverErrors = [];
  let expectedFailures = 0;
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 200 && status < 400) return;
    serverErrors.push({ status, url: res.url().replace(BASE, ''), expected: expectedFailures > 0 });
    if (expectedFailures > 0) expectedFailures -= 1;
  });
  const expectFailures = (n) => { expectedFailures += n; };

  /* --- software WebAuthn authenticator -------------------------------- */
  // Headless Chrome's CDP virtual authenticator answers `credentials.create`
  // but parks every `credentials.get` ceremony forever, which made the login,
  // reauth and removal flows untestable. Instead the page keeps calling the
  // real navigator.credentials API while a Node-side P-256 key store forges
  // spec-valid ceremonies (none attestation, ES256 assertions), so the server
  // verifies genuine signatures end to end.
  const authenticator = new SoftwareAuthenticator();
  const RP_ID = new URL(BASE).hostname;
  const ORIGIN = BASE;
  await page.exposeFunction('__pkAuthCreate', (challenge) =>
    authenticator.create({ challenge, origin: ORIGIN, rpId: RP_ID }));
  await page.exposeFunction('__pkAuthGet', (challenge, allow) =>
    authenticator.get({ challenge, origin: ORIGIN, rpId: RP_ID, allow }));
  await page.addInitScript(() => {
    if (window.__pkInstalled) return;
    window.__pkInstalled = true;
    const toBuf = (s) =>
      Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '=='.slice(0, (4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0)).buffer;
    const toB64u = (buf) =>
      btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const aborted = () => Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' });
    const nativeCreate = navigator.credentials.create.bind(navigator.credentials);
    const nativeGet = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.create = async (opts) => {
      const pk = opts && opts.publicKey;
      if (!pk) return nativeCreate(opts);
      const res = await window.__pkAuthCreate(toB64u(pk.challenge));
      if (!res) throw aborted();
      return {
        id: res.id,
        rawId: toBuf(res.rawId),
        type: 'public-key',
        response: {
          clientDataJSON: toBuf(res.clientDataJSON),
          attestationObject: toBuf(res.attestationObject),
          getTransports: () => ['usb'],
        },
        getClientExtensionResults: () => ({}),
      };
    };
    navigator.credentials.get = async (opts) => {
      const pk = opts && opts.publicKey;
      if (!pk) return nativeGet(opts);
      const allow = (pk.allowCredentials || []).map((c) => toB64u(c.id));
      const res = await window.__pkAuthGet(toB64u(pk.challenge), allow);
      if (!res) throw aborted();
      return {
        id: res.id,
        rawId: toBuf(res.rawId),
        type: 'public-key',
        response: {
          clientDataJSON: toBuf(res.clientDataJSON),
          authenticatorData: toBuf(res.authenticatorData),
          signature: toBuf(res.signature),
          userHandle: null,
        },
        getClientExtensionResults: () => ({}),
      };
    };
  });
  /** A fresh device == an empty key store; the override survives reloads. */
  async function newAuthenticator() {
    authenticator.clear();
  }

  /* --- helpers -------------------------------------------------------- */
  /** Sign in through the real form; retries because dev compiles lazily. */
  async function signIn(username = USERNAME, password = PASSWORD, totp = true) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(1000);
      await page.locator('#login-username').fill(username);
      await page.locator('#login-password').fill(password);
      const totpInput = page.locator('#login-totp');
      if (totp && secret && username === USERNAME) await totpInput.fill(totpCode(secret));
      await page.locator('button[type=submit]').first().click();
      try {
        await page.waitForURL(/\/user/, { timeout: 30000 });
        return true;
      } catch { /* retry after a compile */ }
    }
    return false;
  }

  async function signOut() {
    await page.request.post(BASE + '/api/auth/logout');
    await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
  }

  /** react-hot-toast stacks newest first, so match by text. */
  async function toastShown(text, timeoutMs = 30000) {
    const loc = page.locator(`[role=status]:has-text("${text}")`).first();
    try {
      await loc.waitFor({ timeout: timeoutMs });
      return true;
    } catch {
      return false;
    }
  }

  async function setViewport(width, height) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      if ((await page.evaluate(() => window.innerWidth)) === width) return width;
    }
    return page.evaluate(() => window.innerWidth);
  }

  /**
   * Under load, Next's dev renderer intermittently dies with
   * `SyntaxError: Unexpected end of JSON input` while writing `.next`
   * artefacts, and the same URL answers 200 on the next attempt. Navigation
   * therefore retries instead of taking the whole run down with it.
   */
  async function gotoWithRetry(url, attempts = 4) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const response = await page
        .goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
        .catch(() => null);
      const status = response?.status();
      if (!status || (status >= 200 && status < 500)) break;
      await page.waitForTimeout(1500);
    }
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(700);
  }

  // Declared before the helpers so `gotoSecurity()` can wait on it safely.
  const card = page.locator(CARD).first();

  /**
   * Dev sometimes serves a page whose client bundle never hydrates: the markup
   * renders with its initial `loading` state and no fetch ever fires, so the
   * card stays a skeleton with every button disabled. Detect it by looking for
   * an enabled button, and reload when the page is dead.
   */
  async function awaitHydration(scope, timeoutMs = 15000) {
    return until(async () => (await scope.locator('button:not([disabled])').count()) > 0, timeoutMs);
  }

  async function reloadUntilReady(scope, attempts = 4) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      if (await awaitHydration(scope)) return true;
    }
    return false;
  }

  async function gotoSecurity() {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await gotoWithRetry(BASE + '/user/security');
      if (await awaitHydration(card)) return;
    }
  }

  /**
   * The Passkeys card renders a skeleton while its rows load, so reading it
   * straight after navigation races the empty state. Wait for the card to exist
   * and for every pulse placeholder inside it to be gone.
   */
  async function settledCard(card) {
    await card.waitFor({ timeout: 30000 }).catch(() => undefined);
    await card.locator('.animate-pulse').first().waitFor({ state: 'detached', timeout: 30000 })
      .catch(() => undefined);
    await until(async () => {
      const text = await card.innerText();
      return text.length > 0 && !/^\s*$/.test(text);
    }, 20000);
  }

  /**
   * The order assertion reads every `section h2`, so the neighbouring cards
   * have to be on the page too - a cold dev compile can still be streaming them.
   */
  async function settledSections(card) {
    await settledCard(card);
    await until(() => page.evaluate(() => {
      const titles = [...document.querySelectorAll('section h2')].map((h) => h.textContent.trim());
      return titles.includes('Passkeys') && titles.includes('活跃会话');
    }), 30000);
  }

  /** Poll `test` until true; every mutation toasts before its refetch lands. */
  async function until(test, timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await test().catch(() => false)) return true;
      if (Date.now() > deadline) return false;
      await page.waitForTimeout(250);
    }
  }

  async function panelText(scope, text, timeoutMs = 30000) {
    await scope.locator(`text=${text}`).first().waitFor({ timeout: timeoutMs }).catch(() => undefined);
    return scope.innerText();
  }

  /** Poll for a verification code newer than `sinceId`. */
  async function waitForNewCode(sinceId, timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const row = db.prepare('select id, code from VerificationCode where email = ? order by id desc limit 1').get(EMAIL);
      if (row && Number(row.id) > sinceId) return String(row.code);
      if (Date.now() > deadline) return '';
      await page.waitForTimeout(250);
    }
  }

  const passkeyRow = (name) => page.locator(CARD).locator(`> div.divide-y > div`).filter({ hasText: name }).first();
  const dbPasskeys = () => db.prepare('select id, name, credentialId, counter, lastUsedAt from Passkey where userId = ?').all(userId);
  const events = (action) =>
    db.prepare('select id, action, status, detail from SecurityEvent where userId = ? and action = ? order by rowid desc').all(userId, action);

  /* ================================================================== */
  /* 1. 登录页：Passkey 按钮存在、失败文案、成功登录                        */
  /* ================================================================== */
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  const passkeyButton = page.locator('button.public-account-secondary-action').first();
  check('登录页有 Passkey 按钮', (await passkeyButton.count()) === 1);
  check('Passkey 按钮文案一致', (await passkeyButton.innerText()).trim() === '使用 Passkey 登录', await passkeyButton.innerText());
  await page.screenshot({ path: SHOTS + '/01-login-dark.png' });

  // Server-side failure surfaces upstream's own copy.
  await page.route('**/api/auth/passkey/options', async (route) => {
    // The page may abort the fetch first, which settles the route for us.
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '无法开始 Passkey 登录' }) })
      .catch(() => undefined);
  });
  expectFailures(1);
  await passkeyButton.click();
  check('options 失败时提示上游文案', await toastShown('无法开始 Passkey 登录'));
  check('失败后按钮恢复可用', !(await passkeyButton.isDisabled()));
  await page.unroute('**/api/auth/passkey/options');
  await page.screenshot({ path: SHOTS + '/02-login-passkey-error.png' });

  // Pending copy, proven by holding the options request open.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let heldHandled = false;
  await page.route('**/api/auth/passkey/options', async (route) => {
    if (heldHandled) return;
    heldHandled = true;
    await gate;
    await route.continue().catch(() => undefined);
  });
  await passkeyButton.click();
  await page.waitForTimeout(400);
  check('挂起时显示 等待 Passkey…', (await passkeyButton.innerText()).includes('等待 Passkey'), await passkeyButton.innerText());
  check('挂起时按钮禁用', await passkeyButton.isDisabled());
  release();
  await page.unroute('**/api/auth/passkey/options').catch(() => undefined);
  // No credential exists, so the discovery ceremony has nothing to fail fast
  // on; headless Chrome sometimes parks it until the 60s WebAuthn timeout.
  // Give it 8s to settle on its own, otherwise leave the page like a user
  // would and assert the button comes back clean on a fresh render.
  let settled = await until(async () => (await passkeyButton.innerText()).includes('使用 Passkey 登录'), 8000);
  if (!settled) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    settled = await until(async () => (await passkeyButton.innerText()).includes('使用 Passkey 登录'), 15000);
  }
  check('无凭证时不崩溃、按钮复位', settled && !(await passkeyButton.isDisabled()));
  await newAuthenticator();

  /* ================================================================== */
  /* 2. 安全页：空态 + 三步添加向导                                        */
  /* ================================================================== */
  check('密码登录成功', await signIn(), page.url());
  await gotoSecurity();
  // A clean authenticator keeps the registration ceremony away from whatever
  // the parked login discovery left behind in the virtual device.
  await newAuthenticator();
  await settledSections(card);
  check('Passkeys 卡片渲染', (await card.count()) > 0);
  check('卡片位置在身份卡之后、会话卡之前',
    await page.evaluate((sel) => {
      const titles = [...document.querySelectorAll('section h2')].map((h) => h.textContent.trim());
      const i = titles.indexOf('Passkeys');
      const s = titles.indexOf('活跃会话');
      return i > -1 && s > -1 && i < s;
    }, CARD));
  // Read the empty state only once the row fetch has resolved.
  await until(async () => (await card.innerText()).includes('尚未添加 Passkey'), 20000);
  const headerText = await card.innerText();
  check('卡头描述一致', headerText.includes('最多可保存 5 枚'), headerText.slice(0, 90));
  check('空态标题一致', headerText.includes('尚未添加 Passkey'));
  check('空态描述一致', headerText.includes('添加后可使用 Touch ID、Face ID 或安全密钥登录'));
  check('空态有行动按钮', (await card.locator('button:has-text("添加第一枚 Passkey")').count()) === 1);
  check('卡头有添加按钮', (await card.locator('button:has-text("添加 Passkey")').count()) > 0);
  await page.screenshot({ path: SHOTS + '/03-card-empty.png' });

  await card.locator('button:has-text("添加 Passkey")').first().click();
  const addDialog = page.locator('[role=dialog]:has(h2:text-is("添加 Passkey"))');
  await addDialog.waitFor({ timeout: 20000 });
  check('添加弹窗打开', (await addDialog.count()) === 1);
  const addText = await addDialog.innerText();
  check('弹窗描述一致', addText.includes('确认当前身份和恢复渠道后'));
  check('步骤条从确认身份开始', addText.includes('确认身份') && addText.includes('恢复验证') && addText.includes('完成操作'));
  check('身份步有密码框', (await addDialog.locator('input[type=password]').count()) === 1);
  check('身份步有动态码框', (await addDialog.locator('input[autocomplete=one-time-code]').count()) === 1);
  check('尚无 Passkey 时不显示 Passkey 验证按钮',
    (await addDialog.locator('button:has-text("使用 Passkey 验证")').count()) === 0);
  await page.screenshot({ path: SHOTS + '/04-add-identity.png' });

  // Empty password is blocked client-side, before the flow is spent.
  const continueBtn = addDialog.locator('button:has-text("继续")').first();
  await continueBtn.waitFor({ state: 'visible', timeout: 20000 });
  // The bootstrap flow request keeps the footer disabled until it lands.
  await until(async () => !(await continueBtn.isDisabled()), 45000);
  await continueBtn.click();
  check('空密码被拦下', await toastShown('请输入当前密码'));

  expectFailures(1); // POST verify-identity -> 400 on purpose
  await addDialog.locator('input[type=password]').fill('wrong-password');
  await addDialog.locator('input[autocomplete=one-time-code]').first().fill(totpCode(secret));
  await addDialog.locator('button:has-text("继续")').click();
  check('密码错误被拒', await toastShown('当前密码不正确'));
  check('仍停在身份步', (await addDialog.locator('input[type=password]').count()) === 1);

  await addDialog.locator('input[type=password]').fill(PASSWORD);
  await addDialog.locator('input[autocomplete=one-time-code]').first().fill(totpCode(secret));
  await addDialog.locator('button:has-text("继续")').click();
  await panelText(addDialog, '当前登录身份已确认');
  check('进入恢复验证步', (await addDialog.innerText()).includes('当前登录身份已确认'));
  check('发码前验证码框禁用', await addDialog.locator('input[autocomplete=one-time-code]').last().isDisabled());
  check('发码前提示 请先发送验证码', (await addDialog.innerText()).includes('请先发送验证码'));

  const before = lastCodeId();
  await addDialog.locator('button:has-text("发送验证码")').click();
  await panelText(addDialog, '重新发送验证码');
  const flowCode = await waitForNewCode(before);
  check('恢复渠道验证码已入库', /^\d{6}$/.test(flowCode), flowCode);
  check('验证码已留存（我们不依赖上游保存客户数据）', flowCode.length === 6);
  check('发码后按钮变重新发送', (await addDialog.innerText()).includes('重新发送验证码'));
  check('发码后验证码框可用', !(await addDialog.locator('input[autocomplete=one-time-code]').last().isDisabled()));
  await page.screenshot({ path: SHOTS + '/05-add-recovery.png' });

  expectFailures(1); // wrong code -> 400
  await addDialog.locator('input[autocomplete=one-time-code]').last().fill('000000');
  await addDialog.locator('button:has-text("继续")').click();
  check('错误验证码被拒', await toastShown('验证码不正确'));

  await addDialog.locator('input[autocomplete=one-time-code]').last().fill(flowCode);
  await addDialog.locator('button:has-text("继续")').click();
  await panelText(addDialog, '当前身份和恢复渠道均已验证');
  check('进入完成操作步', (await addDialog.innerText()).includes('当前身份和恢复渠道均已验证'));
  check('名称占位符一致',
    (await addDialog.locator('input').first().getAttribute('placeholder')) === '例如：MacBook Touch ID');
  check('名称辅助文案一致', (await addDialog.innerText()).includes('使用容易识别的名称'));
  check('底部提示调用生物识别', (await addDialog.innerText()).includes('浏览器将调用设备上的生物识别或安全密钥'));
  await page.screenshot({ path: SHOTS + '/06-add-action.png' });

  await addDialog.locator('button:has-text("创建 Passkey")').click();
  check('空名称被拦下', await toastShown('请为 Passkey 命名'));
  check('仍停在完成操作步', (await addDialog.locator('input').first().getAttribute('placeholder')) === '例如：MacBook Touch ID');

  await addDialog.locator('input').first().fill(PK_NAME);
  await addDialog.locator('button:has-text("创建 Passkey")').click();
  check('成功提示 Passkey 已添加', await toastShown('Passkey 已添加'));
  await addDialog.first().waitFor({ state: 'detached', timeout: 25000 }).catch(() => undefined);
  check('添加后弹窗关闭', (await addDialog.count()) === 0);
  check('新凭证出现在列表', await until(async () => (await card.innerText()).includes(PK_NAME)));
  const rowsAfterAdd = dbPasskeys();
  check('凭证已落库', rowsAfterAdd.length === 1 && rowsAfterAdd[0].name === PK_NAME, JSON.stringify(rowsAfterAdd.map((r) => r.name)));
  check('credentialId 为 base64url', /^[A-Za-z0-9_-]+=*$/.test(rowsAfterAdd[0]?.credentialId ?? ''), String(rowsAfterAdd[0]?.credentialId).slice(0, 24));
  check('添加事件已审计', events('passkey_add').some((e) => e.status === 'ok'));
  const rowText = await passkeyRow(PK_NAME).innerText();
  check('行副标题一致', rowText.includes('可用于登录和敏感操作验证'));
  check('每行两个操作按钮', (await passkeyRow(PK_NAME).locator('button').count()) === 2);
  check('行按钮带 aria-label',
    (await passkeyRow(PK_NAME).locator(`button[aria-label="重命名 ${PK_NAME}"]`).count()) === 1 &&
    (await passkeyRow(PK_NAME).locator(`button[aria-label="移除 ${PK_NAME}"]`).count()) === 1);
  await page.screenshot({ path: SHOTS + '/07-card-one-row.png' });

  /* ================================================================== */
  /* 3. 重命名                                                          */
  /* ================================================================== */
  await passkeyRow(PK_NAME).locator(`button[aria-label="重命名 ${PK_NAME}"]`).click();
  const renameDialog = page.locator('[role=dialog]:has(h2:text-is("重命名 Passkey"))');
  await renameDialog.waitFor({ timeout: 15000 });
  check('重命名弹窗打开', (await renameDialog.count()) === 1);
  check('重命名描述一致', (await renameDialog.innerText()).includes('名称仅用于帮助你识别这枚凭证'));
  check('名称已预填', (await renameDialog.locator('input').first().inputValue()) === PK_NAME);
  await renameDialog.locator('input').first().fill('   ');
  await renameDialog.locator('button:has-text("保存名称")').click();
  check('空名称被拦下（重命名）', await toastShown('请输入 Passkey 名称'));
  check('重命名弹窗未关闭', (await renameDialog.count()) === 1);
  await renameDialog.locator('input').first().fill(PK_RENAMED);
  await renameDialog.locator('button:has-text("保存名称")').click();
  check('重命名成功提示', await toastShown('Passkey 已重命名'));
  await renameDialog.first().waitFor({ state: 'detached', timeout: 20000 }).catch(() => undefined);
  check('新名称已显示', await until(async () => (await card.innerText()).includes(PK_RENAMED)));
  check('重命名已落库', dbPasskeys()[0]?.name === PK_RENAMED);
  await page.screenshot({ path: SHOTS + '/08-renamed.png' });

  /* ================================================================== */
  /* 4. 登录页 Passkey 登录（真实凭证）                                    */
  /* ================================================================== */
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  const meRes = await page.request.get(BASE + '/api/auth/me');
  const meBody = await meRes.json().catch(() => ({}));
  check('me 返回 hasPasskey=true', meBody?.user?.hasPasskey === true, JSON.stringify(meBody?.user?.hasPasskey));

  await signOut();
  const sessionsBefore = Number(db.prepare('select count(*) as n from Session where userId = ?').get(userId).n);
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(900);
  const loginButton = page.locator('button.public-account-secondary-action').first();

  // Hold the verify request so the pending copy can be observed for real.
  let releaseVerify;
  const verifyGate = new Promise((resolve) => { releaseVerify = resolve; });
  // The client may cancel the fetch (e.g. navigating away), which leaves the
  // route already handled; swallow that instead of killing the whole run.
  let gateRelease = Promise.resolve();
  await page.route('**/api/auth/passkey/verify', (route) => {
    gateRelease = verifyGate
      .then(() => route.continue())
      .catch(() => undefined);
  });
  await loginButton.click();
  await page.waitForTimeout(500);
  check('Passkey 登录挂起文案', (await loginButton.innerText()).includes('等待 Passkey'), await loginButton.innerText());
  releaseVerify();
  await gateRelease;
  await page.unroute('**/api/auth/passkey/verify');
  // The success toast fires before the router transition starts, and dev can
  // spend tens of seconds compiling `/user`. Watch both concurrently, or the
  // toast expires while the script is still waiting for the URL to change.
  const toastPromise = toastShown('登录成功', 25000);
  const urlPromise = page.waitForURL(/\/user/, { timeout: 60000 }).catch(() => undefined);
  const loginToasted = await toastPromise;
  await urlPromise;
  check('Passkey 登录跳转 /user', /\/user/.test(page.url()), page.url());
  check('Passkey 登录成功提示', loginToasted);
  const sessionsAfter = Number(db.prepare('select count(*) as n from Session where userId = ?').get(userId).n);
  check('Passkey 登录创建会话', sessionsAfter > sessionsBefore, `${sessionsBefore} -> ${sessionsAfter}`);
  check('passkey_login 事件已审计', events('passkey_login').some((e) => e.status === 'ok'));
  check('凭证 lastUsedAt 已更新', Boolean(dbPasskeys()[0]?.lastUsedAt));
  check('凭证计数器已推进', Number(dbPasskeys()[0]?.counter ?? 0) > 0, String(dbPasskeys()[0]?.counter));
  await page.screenshot({ path: SHOTS + '/09-passkey-login.png' });

  /* ================================================================== */
  /* 5. 向导身份步改用 Passkey 验证                                        */
  /* ================================================================== */
  await gotoSecurity();
  const apiCard = page.locator('section:has(h2:text-is("活跃会话"))').first();
  await apiCard.locator('button:has-text("创建 API Key")').click();
  const keyDialog = page.locator('[role=dialog]:has(h2:text-is("创建平台 API Key"))');
  await keyDialog.waitFor({ timeout: 20000 });
  check('API Key 向导身份步提供 Passkey 验证',
    (await keyDialog.locator('button:has-text("使用 Passkey 验证")').count()) === 1);
  check('身份步提示条为 KeyRound 文案',
    (await keyDialog.innerText()).includes('输入当前登录凭证，或使用已绑定的 Passkey 完成验证'));
  await keyDialog.locator('button:has-text("使用 Passkey 验证")').click();
  await panelText(keyDialog, '当前登录身份已确认');
  check('Passkey 验证跳过密码进入恢复步', (await keyDialog.innerText()).includes('当前登录身份已确认'));
  check('passkey_reauth 事件已审计', events('passkey_reauth').some((e) => e.status === 'ok'));
  await page.screenshot({ path: SHOTS + '/10-wizard-passkey-identity.png' });
  await keyDialog.locator('button[aria-label="关闭弹窗"]').click();
  await keyDialog.first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
  check('关闭向导弹窗', (await keyDialog.count()) === 0);

  /* ================================================================== */
  /* 6. 移除：可以使用 Passkey 分支                                        */
  /* ================================================================== */
  await passkeyRow(PK_RENAMED).locator(`button[aria-label="移除 ${PK_RENAMED}"]`).click();
  const removeDialog = page.locator('[role=dialog]:has(h2:text-is("移除 Passkey"))');
  await removeDialog.waitFor({ timeout: 20000 });
  const removeText = await removeDialog.innerText();
  check('移除弹窗回显名称（弯引号）', removeText.includes(`正在移除“${PK_RENAMED}”`), removeText.slice(0, 120));
  check('移除弹窗有两个模式分段', (await removeDialog.locator('button:has-text("可以使用 Passkey")').count()) === 1 &&
    (await removeDialog.locator('button:has-text("Passkey 已丢失")').count()) === 1);
  check('默认模式不显示密码框', (await removeDialog.locator('input[type=password]').count()) === 0);
  check('默认模式提示调用设备 Passkey', removeText.includes('将调用设备上的 Passkey 确认移除'));
  check('主按钮文案 验证并移除', (await removeDialog.locator('button:has-text("验证并移除")').count()) === 1);
  await page.screenshot({ path: SHOTS + '/11-remove-normal.png' });

  // Removing without proving the recovery channel is refused client-side.
  await removeDialog.locator('button:has-text("验证并移除")').click();
  check('未验证恢复渠道被拦下', await toastShown('请先验证恢复渠道'));

  const beforeRemove = lastCodeId();
  await removeDialog.locator('button:has-text("发送验证码")').click();
  await panelText(removeDialog, '重新发送验证码');
  const removeCode = await waitForNewCode(beforeRemove);
  check('移除验证码已入库', /^\d{6}$/.test(removeCode), removeCode);

  expectFailures(1); // wrong recovery code -> 400
  await removeDialog.locator('input[autocomplete=one-time-code]').last().fill('000000');
  await removeDialog.locator('button:has-text("验证并移除")').click();
  check('错误移除验证码被拒', await toastShown('验证码不正确'));

  await removeDialog.locator('input[autocomplete=one-time-code]').last().fill(removeCode);
  await removeDialog.locator('button:has-text("验证并移除")').click();
  check('移除成功提示', await toastShown('Passkey 已移除'));
  await removeDialog.first().waitFor({ state: 'detached', timeout: 25000 }).catch(() => undefined);
  check('移除后弹窗关闭', (await removeDialog.count()) === 0);
  check('凭证从列表消失', await until(async () => !(await card.innerText()).includes(PK_RENAMED)));
  check('凭证已从库中删除', dbPasskeys().length === 0, `n=${dbPasskeys().length}`);
  check('移除后回到空态', await until(async () => (await card.innerText()).includes('尚未添加 Passkey')));
  check('passkey_remove 事件已审计', events('passkey_remove').some((e) => e.status === 'ok'));
  check('普通移除不撤销会话', Number(db.prepare('select count(*) as n from Session where userId = ?').get(userId).n) > 0);
  await page.screenshot({ path: SHOTS + '/12-after-remove.png' });

  /* ================================================================== */
  /* 7. 移除：Passkey 已丢失（恢复删除并撤销全部会话）                        */
  /* ================================================================== */
  await newAuthenticator(); // fresh authenticator -> a second, distinct credential
  await card.locator('button:has-text("添加 Passkey")').first().click();
  await addDialog.waitFor({ timeout: 20000 });
  await addDialog.locator('input[type=password]').fill(PASSWORD);
  await addDialog.locator('input[autocomplete=one-time-code]').first().fill(totpCode(secret));
  await addDialog.locator('button:has-text("继续")').click();
  await panelText(addDialog, '当前登录身份已确认');
  const beforeAdd2 = lastCodeId();
  await addDialog.locator('button:has-text("发送验证码")').click();
  await panelText(addDialog, '重新发送验证码');
  await addDialog.locator('input[autocomplete=one-time-code]').last().fill(await waitForNewCode(beforeAdd2));
  await addDialog.locator('button:has-text("继续")').click();
  await panelText(addDialog, '当前身份和恢复渠道均已验证');
  await addDialog.locator('input').first().fill('丢失的密钥');
  await addDialog.locator('button:has-text("创建 Passkey")').click();
  check('第二枚 Passkey 添加成功', await toastShown('Passkey 已添加'));
  await addDialog.first().waitFor({ state: 'detached', timeout: 25000 }).catch(() => undefined);
  check('第二枚已入库', await until(async () => dbPasskeys().length === 1));

  await passkeyRow('丢失的密钥').locator('button[aria-label="移除 丢失的密钥"]').click();
  await removeDialog.waitFor({ timeout: 20000 });
  await removeDialog.locator('button:has-text("Passkey 已丢失")').click();
  await page.waitForTimeout(400);
  const recoveryText = await removeDialog.innerText();
  check('恢复模式警告撤销全部会话', recoveryText.includes('恢复删除会撤销包括当前设备在内的全部网页登录和媒体客户端会话'));
  check('恢复模式要求当前密码', (await removeDialog.locator('input[type=password]').count()) === 1);
  check('恢复模式要求动态验证码', (await removeDialog.locator('input[autocomplete=one-time-code]').count()) === 2);
  check('恢复模式提示联系客服兜底', recoveryText.includes('如果动态验证码也已丢失，请联系客服处理'));
  check('恢复模式主按钮文案', (await removeDialog.locator('button:has-text("恢复删除并退出")').count()) === 1);
  await page.screenshot({ path: SHOTS + '/13-remove-recovery.png' });

  // Missing password is refused before any request is sent.
  await removeDialog.locator('button:has-text("恢复删除并退出")').click();
  check('恢复模式缺密码被拦下', await toastShown('请输入当前密码'));

  // Recovery mode renders two `one-time-code` fields (channel code, then TOTP),
  // so they are addressed by their label association rather than by position.
  const recoverPassword = removeDialog.getByLabel('当前密码');
  const recoverChannelCode = removeDialog.getByLabel('邮箱验证码');
  const recoverTotp = removeDialog.getByLabel('当前动态验证码');

  expectFailures(1); // wrong password -> 400
  await recoverPassword.fill('wrong-password');
  await recoverTotp.fill(totpCode(secret));
  const beforeRecover = lastCodeId();
  await removeDialog.locator('button:has-text("发送验证码")').click();
  await panelText(removeDialog, '重新发送验证码');
  const recoverCode = await waitForNewCode(beforeRecover);
  check('恢复模式收到邮箱验证码', /^\d{6}$/.test(recoverCode), recoverCode);
  await recoverChannelCode.fill(recoverCode);
  // TOTP windows are short and dev can be slow, so refresh it right before use.
  await recoverTotp.fill(totpCode(secret));
  await removeDialog.locator('button:has-text("恢复删除并退出")').click();
  check('密码错误被拒（恢复模式）', await toastShown('当前密码不正确'));
  // The rejected attempt consumed nothing: the server checks the password before
  // the challenge, so the same recovery code is still valid.
  check('密码错误后弹窗仍开着', (await removeDialog.count()) === 1);

  await recoverPassword.fill(PASSWORD);
  await recoverTotp.fill(totpCode(secret));
  await removeDialog.locator('button:has-text("恢复删除并退出")').click();
  check('恢复删除成功提示', await toastShown('Passkey 已移除，所有会话已撤销，请重新登录'));
  await page.waitForURL(/\/login/, { timeout: 25000 }).catch(() => undefined);
  check('恢复删除后跳登录页', /\/login/.test(page.url()), page.url());
  check('凭证已删除', dbPasskeys().length === 0, `n=${dbPasskeys().length}`);
  check('全部会话已撤销',
    Number(db.prepare('select count(*) as n from Session where userId = ?').get(userId).n) === 0);
  check('passkey_recover 事件已审计', events('passkey_recover').some((e) => e.status === 'ok'));
  await page.screenshot({ path: SHOTS + '/14-after-recover.png' });

  /* ================================================================== */
  /* 8. 5 枚上限                                                        */
  /* ================================================================== */
  check('重新登录成功（上限测试）', await signIn(), page.url());
  await gotoSecurity();
  const fakeIds = seedFakePasskeys(userId, 5);
  await reloadUntilReady(card);
  await settledCard(card);
  await until(async () => (await card.locator('> div.divide-y > div').count()) === 5, 20000);
  const rendered = await card.locator('> div.divide-y > div').count();
  check('卡片渲染 5 枚凭证', rendered === 5, `n=${rendered}`);
  await card.locator('button:has-text("添加 Passkey")').first().click();
  await addDialog.waitFor({ timeout: 20000 });
  await addDialog.locator('input[type=password]').fill(PASSWORD);
  await addDialog.locator('input[autocomplete=one-time-code]').first().fill(totpCode(secret));
  await addDialog.locator('button:has-text("继续")').click();
  await panelText(addDialog, '当前登录身份已确认');
  const beforeCap = lastCodeId();
  await addDialog.locator('button:has-text("发送验证码")').click();
  await panelText(addDialog, '重新发送验证码');
  await addDialog.locator('input[autocomplete=one-time-code]').last().fill(await waitForNewCode(beforeCap));
  await addDialog.locator('button:has-text("继续")').click();
  await panelText(addDialog, '当前身份和恢复渠道均已验证');
  await addDialog.locator('input').first().fill('第六枚');
  expectFailures(1); // registration/options -> 400 (cap)
  await addDialog.locator('button:has-text("创建 Passkey")').click();
  check('超过 5 枚被拒并提示上限', await toastShown('最多可保存 5 枚 Passkey'));
  check('上限拒绝后仍留在向导', (await addDialog.count()) === 1);
  check('上限拒绝后未新增凭证', dbPasskeys().length === 5, `n=${dbPasskeys().length}`);
  await page.screenshot({ path: SHOTS + '/15-cap.png' });
  await addDialog.locator('button[aria-label="关闭弹窗"]').click();
  await addDialog.first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
  db.prepare(`delete from Passkey where id in (${fakeIds.map(() => '?').join(',')})`).run(...fakeIds);
  await reloadUntilReady(card);
  await settledCard(card);
  check('清理填充凭证后回到空态', await until(async () => (await card.innerText()).includes('尚未添加 Passkey')));

  /* ================================================================== */
  /* 9. 未绑定邮箱的门控                                                  */
  /* ================================================================== */
  await signOut();
  check('无邮箱账号登录成功', await signIn(BARE_USERNAME, BARE_PASSWORD, false), page.url());
  await gotoSecurity();
  const bareCard = page.locator(CARD).first();
  await bareCard.locator('button:has-text("添加 Passkey")').first().click();
  const bareDialog = page.locator('[role=dialog]:has(h2:text-is("添加 Passkey"))');
  await bareDialog.waitFor({ timeout: 20000 });
  const bareText = await bareDialog.innerText();
  check('无邮箱时提示先绑定邮箱', bareText.includes('请先绑定邮箱，才能添加 Passkey'), bareText.slice(0, 120));
  check('无邮箱时不渲染向导步骤', !bareText.includes('恢复验证'));
  check('无邮箱时没有继续按钮', (await bareDialog.locator('button:has-text("继续")').count()) === 0);
  check('无邮箱时未创建安全流程',
    db.prepare('select count(*) as n from SecurityFlow where userId = (select id from User where username = ?)').get(BARE_USERNAME).n === 0);
  await page.screenshot({ path: SHOTS + '/16-no-email-gate.png' });
  await bareDialog.locator('button[aria-label="关闭弹窗"]').click();
  await bareDialog.first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
  check('关闭门控弹窗', (await bareDialog.count()) === 0);

  /* ================================================================== */
  /* 10. 响应式                                                          */
  /* ================================================================== */
  await signOut();
  check('重新登录成功（响应式）', await signIn(), page.url());
  for (const [width, height, label] of [[390, 844, '手机 390'], [834, 1112, '平板 834'], [1440, 950, '桌面 1440']]) {
    const actual = await setViewport(width, height);
    await gotoSecurity();
    await page.waitForTimeout(700);
    check(`${label} 视口生效`, actual === width, `inner=${actual}`);
    const box = await card.boundingBox();
    check(`${label} Passkeys 卡片在视口内`, Boolean(box) && box.width <= width + 1 && box.x >= -1,
      `x=${Math.round(box?.x ?? -1)} w=${Math.round(box?.width ?? -1)}`);
    const addBtn = card.locator('button:has-text("添加 Passkey")').first();
    // The card sits below the fold on a phone, exactly as upstream's does, so
    // reachability means "scrolls into view and then stays inside the viewport".
    await addBtn.scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(350);
    const btnBox = await addBtn.boundingBox();
    check(`${label} 添加按钮可点击`, Boolean(btnBox) && btnBox.width > 40 && btnBox.y >= -1 &&
      btnBox.y + btnBox.height <= height + 1, `y=${Math.round(btnBox?.y ?? -1)}`);
    await addBtn.click();
    await addDialog.waitFor({ timeout: 20000 });
    const dBox = await addDialog.boundingBox();
    check(`${label} 弹窗不超屏`, Boolean(dBox) && dBox.width <= width + 1 && dBox.height <= height + 1,
      `w=${Math.round(dBox?.width ?? -1)} h=${Math.round(dBox?.height ?? -1)}`);
    const footer = addDialog.locator('button:has-text("继续")').first();
    const fBox = await footer.boundingBox();
    check(`${label} 弹窗主按钮在视口内`, Boolean(fBox) && fBox.y + fBox.height <= height + 1, `y=${Math.round(fBox?.y ?? -1)}`);
    await page.screenshot({ path: SHOTS + `/17-${label.replace(/\s/g, '-')}.png` });
    // Upstream's wizard passes `onEscapeKeyDown` to `preventDefault`, so Escape
    // must NOT drop a half-filled destructive flow; only the close button ends it.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    check(`${label} Esc 不关闭向导（与上游一致）`, (await addDialog.count()) === 1);
    await addDialog.locator('button[aria-label="关闭弹窗"]').click();
    await addDialog.first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
    check(`${label} 关闭按钮结束向导`, (await addDialog.count()) === 0);
  }

  /* ================================================================== */
  /* 11. 明暗主题                                                        */
  /* ================================================================== */
  await setViewport(1440, 950);

  /**
   * The old version asserted `/rgba?\(/.test(ink)` and compared raw colour
   * strings across themes. Both are blind in this app: computed colours come
   * back as `oklch(...)`/`oklab(...)` whenever they passed through color-mix()
   * (every Tailwind opacity modifier), so "has a foreground colour" could fail
   * on a perfectly rendered card, and two strings that differ
   * (`rgb(21,24,33)` vs `oklch(0.21 ...)`) can be the *same* colour, letting a
   * genuinely frozen heading pass the inequality. Everything below therefore
   * compares normalised channels instead of strings.
   */
  const sameColor = (a, b) =>
    Array.isArray(a) && Array.isArray(b) &&
    a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= 1);

  /**
   * Measured text-run contrast for a scope. The scope is a locator, not a CSS
   * string: CARD and the dialog scope both use Playwright-only `:text-is()`,
   * which document.querySelector rejects. locator.evaluate hands collectRuns the
   * resolved element instead.
   */
  async function contrastRuns(scope) {
    const runs = await scope.evaluate(collectRuns);
    return runs.map((r) => ({ ...r, ratio: contrastRatio(composite(r.crgba, r.bgrgba), r.bgrgba) }));
  }
  /**
   * Floor is "a human can read this at all" (3:1), not WCAG AA for body copy:
   * the muted labels in this design sit near 4:1 on purpose, matching upstream,
   * and an AA default would paint every run red. MIN_TEXT_CONTRAST=4.5 audits.
   */
  const MIN_TEXT_CONTRAST = Number(process.env.MIN_TEXT_CONTRAST || 3);
  const faint = (runs) => runs
    .filter((r) => r.ratio < MIN_TEXT_CONTRAST)
    .sort((a, b) => a.ratio - b.ratio);
  const describeRuns = (list) => list.slice(0, 8)
    .map((r) => `${r.text} ${r.color} on ${r.bg} = ${r.ratio.toFixed(2)}:1`)
    .join(' | ');

  const dialogScope = () => page.locator('[role=dialog]:has(h2:text-is("添加 Passkey"))').first();
  const inks = {};
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => { try { localStorage.setItem('theme', t); } catch { /* opaque */ } }, theme);
    await gotoSecurity();
    await page.waitForTimeout(900);
    const applied = await page.evaluate(() => document.documentElement.className);
    check(`${theme} 主题已应用`, applied.includes(theme), applied);

    const cardRuns = await contrastRuns(card);
    check(`${theme} 卡片文本可读`, cardRuns.length > 0 && faint(cardRuns).length === 0,
      `n=${cardRuns.length} | ${describeRuns(faint(cardRuns))}`);

    // Dialog copy had never been measured: the loop above reloads the page to
    // reach a theme, and a reload closes every dialog. Re-open the wizard after
    // each reload and walk only the dialog subtree.
    await card.locator('button:has-text("添加 Passkey")').first().click();
    await dialogScope().waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForTimeout(700);
    const dialogRuns = await contrastRuns(dialogScope());
    check(`${theme} 主题下弹窗已打开`, (await dialogScope().count()) === 1);
    check(`${theme} 弹窗文本可读`, dialogRuns.length > 3 && faint(dialogRuns).length === 0,
      `n=${dialogRuns.length} | ${describeRuns(faint(dialogRuns))}`);

    const heading = await card.locator('h2').first().evaluate((el) => getComputedStyle(el).color);
    inks[theme] = heading;
    await page.screenshot({ path: SHOTS + `/18-theme-${theme}.png` });
    await page.locator('button[aria-label="关闭弹窗"]').first().click();
    await page.waitForTimeout(600);
  }
  // Two themes must not share one ink colour, or one of them is unreadable.
  const darkProbe = await page.evaluate((css) => (window.__px && window.__px.rgba(css)) || null, inks.dark);
  const lightProbe = await page.evaluate((css) => (window.__px && window.__px.rgba(css)) || null, inks.light);
  check('明暗主题标题颜色不同', !sameColor(darkProbe, lightProbe),
    `dark=${inks.dark} ${JSON.stringify(darkProbe)} light=${inks.light} ${JSON.stringify(lightProbe)}`);

  /* ================================================================== */
  /* 12. 控制台与响应账本                                                  */
  /* ================================================================== */
  const DELIBERATE = [
    (e) => /\/verify-identity$/.test(e.url) && e.status === 400,
    (e) => /\/verify-code$/.test(e.url) && e.status === 400,
    (e) => /\/removal\/verify$/.test(e.url) && e.status === 400,
    (e) => /\/recover$/.test(e.url) && e.status === 400,
    (e) => /\/registration\/options$/.test(e.url) && e.status === 400,
    (e) => e.url === '/api/auth/passkey/options' && e.status === 500,
    (e) => /^\/api\/(user|auth)\//.test(e.url) && e.status === 401,
    // Dev-only: the renderer intermittently 500s while writing `.next`
    // artefacts. `gotoWithRetry` re-navigates, so a *document* 5xx is tolerated;
    // API routes still have to be clean.
    (e) => e.status === 500 && /^\/(user|login|admin|stream|speed)/.test(e.url),
  ];
  const unexpected = serverErrors.filter((e) => !DELIBERATE.some((t) => t(e)));
  check('没有意外失败的服务端响应', unexpected.length === 0,
    unexpected.slice(0, 5).map((e) => `${e.status} ${e.url}`).join(' | '));
  const noise = consoleErrors.filter((e) => !/Failed to load resource|favicon|net::ERR|hydrat/i.test(e));
  check('浏览器控制台无未预期错误', noise.length === 0, noise.slice(0, 3).join(' | '));

  await browser.close();
  // 日志切片在浏览器关闭之后再读，避免漏掉仍在飞行中的服务端上游请求。
  checkUpstreamIsolation({ logStart, check, requireTrace: false });
  printFailureSummary();
  console.log(`\n${checks - failures}/${checks} passed  (screenshots: ${SHOTS})`);
  return failures === 0 ? 0 : 1;
}

main()
  .then((code) => { cleanup(); process.exit(code); })
  .catch(async (error) => {
    console.error('Passkey UI check crashed:', error);
    await crashDump?.().catch(() => undefined);
    cleanup();
    process.exit(1);
  });
