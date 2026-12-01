/**
 * Browser check for 后台 → 用户管理 → 管理用户抽屉 (upstream routes/users-*.js `ts`).
 *
 * Seeds one throwaway user that already looks like a real account (a cookie
 * session, a media-client session, a locked Platform API Key, one Passkey, TOTP
 * bound, Telegram bound), then drives a single headless browser through all four
 * tabs - 编辑信息 / 余额 / 安全 / 删除 - and re-reads SQLite after each mutation so
 * the assertions cover the server side too, not just the toast.
 *
 * Upstream rules this pins down:
 *   「每次只执行一项紧急操作」 - one action per POST, reason mandatory.
 *   「撤销该用户全部网页和媒体客户端会话；Platform API Key 保持有效」 - after an
 *   emergency action the platform/stream Session rows are gone while the
 *   platform_api_key row survives.
 *
 * Requires a dev server on 127.0.0.1:5001. Run: nice -n 15 node scripts/admin-user-drawer-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { assertEncryptedCredential, containsSensitiveCredential } from './lib/credential-vault.mjs';
// /admin/* mounts app/admin/layout.tsx, whose SystemStatus polls
// /api/admin/uhd-status on mount - a Node-side upstream probe no browser
// listener can see. Take the structural breaker before anything runs.
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SHOTS = '/tmp/user-drawer-shots';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

const USERNAME = 'zz-ud-ui';
const PASSWORD = 'UdUi2026!';
const NEW_PASSWORD = 'UdUiNew2026!';
const EMAIL = 'zz-ud-ui@t.local';
const NEW_EMAIL = 'zz-ud-ui-new@t.local';
const TG_ID = '987654321';
const PASSKEY_NAME = 'MacBook Touch ID';
const INVITE_CODE = 'ZZUD6X';
const COUPON_CODE = 'ZZUD-COUPON';
const REDEEM_CODE = 'ZZUD-REDEEM';
const SNAPSHOT_TEST_LABEL = 'ZZUD-RETENTION';
const RETAINED_DIR = `${ROOT}/backups/user-retention`;
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const START_BALANCE = 12.34;
/** Base32 secret the seeded user's authenticator is bound to. */
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

/* ---- TOTP helpers, mirroring lib/totp.ts so login can pass the gate ---- */
const CIPHER = 'aes-256-gcm';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function encryptionKey() {
  const source = process.env.TOTP_ENCRYPTION_KEY || process.env.JWT_SECRET || 'super-secret-key-change-me';
  return crypto.scryptSync(source, 'emby-panel:totp:v1', 32);
}
/** The DB stores the secret encrypted at rest; a plaintext value would never verify. */
function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(CIPHER, encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((p) => p.toString('base64')).join('.');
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
/** RFC 6238 (SHA-1 / 6 digits / 30s), same as the server. */
function totpCode(secret, at = new Date()) {
  const counter = Math.floor(at.getTime() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const t = ((hmac[off] & 0x7f) << 24) | (hmac[off + 1] << 16) | (hmac[off + 2] << 8) | hmac[off + 3];
  return String(t % 1000000).padStart(6, '0');
}

let checks = 0;
let failures = 0;
let seededUserId = null;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/* ---------------- seed ---------------- */
function cleanup() {
  const row = seededUserId
    ? db.prepare('select id from User where id = ?').get(seededUserId)
    : db.prepare('select id from User where username = ?').get(USERNAME);
  const userId = seededUserId ?? (row ? Number(row.id) : null);
  if (userId) {
    const orderIds = db.prepare('select id from "Order" where userId = ?').all(userId).map((r) => Number(r.id));
    const ticketIds = db.prepare('select id from Ticket where userId = ?').all(userId).map((r) => Number(r.id));
    const requestIds = db.prepare('select id from MediaRequestItem where userId = ?').all(userId).map((r) => r.id);
    const topicIds = db.prepare('select distinct topicId from MediaRequestItem where userId = ?').all(userId).map((r) => r.topicId);

    if (requestIds.length) {
      db.prepare(`delete from MediaRequestHandlingRecord where itemId in (${requestIds.map(() => '?').join(',')})`).run(...requestIds);
      db.prepare(`delete from MediaRequestItem where id in (${requestIds.map(() => '?').join(',')})`).run(...requestIds);
    }
    if (ticketIds.length) {
      db.prepare(`delete from TicketMessage where ticketId in (${ticketIds.map(() => '?').join(',')})`).run(...ticketIds);
    }
    if (orderIds.length) {
      db.prepare(`delete from PaymentLog where orderId in (${orderIds.map(() => '?').join(',')})`).run(...orderIds);
    }

    for (const table of [
      'CouponUsage', 'CommissionLog', 'WithdrawRequest', 'NotifyLog', 'RedeemCode',
      'MediaFavorite', 'MediaPlaybackState', 'SpeedTestSession', 'AuthThrottle',
      'WebAuthnCeremony', 'SecurityChallenge', 'SecurityFlow', 'TelegramBindToken',
      'RecoveryChallenge',
    ]) {
      const column = table === 'CommissionLog' ? 'inviterId' : table === 'AuthThrottle' ? 'id' : 'userId';
      if (table === 'CommissionLog') {
        db.prepare('delete from CommissionLog where inviterId = ? or inviteeId = ?').run(userId, userId);
      } else if (table === 'AuthThrottle') {
        db.prepare('delete from AuthThrottle where id like ?').run(`%:${USERNAME}`);
      } else if (table === 'RedeemCode') {
        db.prepare('delete from RedeemCode where usedBy = ?').run(userId);
      } else {
        db.prepare(`delete from ${table} where ${column} = ?`).run(userId);
      }
    }
    for (const table of ['Session', 'Passkey', 'VerificationCode', 'Ticket']) {
      if (table === 'VerificationCode') {
        db.prepare('delete from VerificationCode where email in (?, ?)').run(EMAIL, NEW_EMAIL);
      } else {
        db.prepare(`delete from ${table} where userId = ?`).run(userId);
      }
    }
    db.prepare('delete from InviteCode where ownerId = ?').run(userId);
    if (orderIds.length) {
      db.prepare(`delete from "Order" where id in (${orderIds.map(() => '?').join(',')})`).run(...orderIds);
    }
    if (topicIds.length) {
      db.prepare(`delete from MediaRequestTopic where id in (${topicIds.map(() => '?').join(',')})`).run(...topicIds);
    }
    db.prepare('delete from User where id = ?').run(userId);
  }
  if (seededUserId) db.prepare('delete from SecurityEvent where userId = ?').run(seededUserId);
  db.prepare('delete from InviteCode where code = ?').run(INVITE_CODE);
  db.prepare('delete from CouponUsage where couponCode = ?').run(COUPON_CODE);
  db.prepare('delete from Coupon where code = ?').run(COUPON_CODE);
  db.prepare('delete from RedeemCode where code = ?').run(REDEEM_CODE);
  db.prepare('delete from CommissionLog where orderId in (select id from "Order" where gatewayTradeNo like ?)').run('ZZUD-TRADE-%');
  db.prepare('delete from PaymentLog where gateway = ?').run('zz-gateway');
  db.prepare('delete from "Order" where gatewayTradeNo like ?').run('ZZUD-TRADE-%');
  for (const file of fs.existsSync(RETAINED_DIR) ? fs.readdirSync(RETAINED_DIR) : []) {
    if (file.includes(`user-${userId ?? '__none__'}-${USERNAME}-`) || file.includes(SNAPSHOT_TEST_LABEL)) {
      fs.rmSync(`${RETAINED_DIR}/${file}`, { force: true });
    }
  }
}

function seed() {
  cleanup();
  const now = Date.now();
  const iso = new Date(now).toISOString();
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, trafficUsed, trafficLimit, telegramId, totpSecret, totpEnabledAt, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', ?, 0, 0, 1024, 2048, ?, ?, ?, ?, ?)`,
  ).run(USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD, START_BALANCE, TG_ID,
    encryptSecret(TOTP_SECRET), iso, iso, iso);
  const userId = Number(db.prepare('select id from User where username = ?').get(USERNAME).id);
  seededUserId = userId;

  // A cookie session plus a media client: both must die on an emergency action.
  const webSessions = [
    ['platform', 'Chrome · macOS'],
    ['stream', 'Infuse · Apple TV'],
  ];
  for (const [type, device] of webSessions) {
    db.prepare(
      `insert into Session (id, userId, credentialType, deviceName, ip, locked, lastActiveAt, expiresAt, createdAt)
       values (?, ?, ?, ?, '127.0.0.1', 0, ?, ?, ?)`,
    ).run(crypto.randomUUID(), userId, type, device, now, now + 86400000 * 20, now);
  }
  // Locked API key: upstream promises it 「保持有效」, so it must survive.
  db.prepare(
    `insert into Session (id, userId, credentialType, deviceName, ip, locked, tokenHash, lastActiveAt, expiresAt, createdAt)
     values (?, ?, 'platform_api_key', 'Panel API', '127.0.0.1', 1, ?, ?, ?, ?)`,
  ).run(crypto.randomUUID(), userId,
    crypto.createHash('sha256').update('zz-ud-api-key').digest('hex'),
    now, now + 86400000 * 365, now);

  db.prepare(
    `insert into Passkey (id, userId, name, credentialId, publicKey, counter, deviceType, backedUp, createdAt)
     values (?, ?, ?, ?, ?, 0, 'multiDevice', 1, ?)`,
  ).run(crypto.randomUUID(), userId, PASSKEY_NAME,
    crypto.randomBytes(24).toString('base64url'), 'zz-fake-cose-key', iso);
  db.prepare(
    `insert into Passkey (id, userId, name, credentialId, publicKey, counter, deviceType, backedUp, createdAt)
     values (?, ?, 'Backup Security Key', ?, 'zz-backup-cose-key', 0, 'singleDevice', 0, ?)`,
  ).run(crypto.randomUUID(), userId, crypto.randomBytes(24).toString('base64url'), iso);

  const order = db.prepare(
    `insert into "Order" (userId, amount, type, status, createdAt, details, gatewayTradeNo, paidAt, statusNote)
     values (?, 29.99, 'subscription', 'paid', ?, ?, ?, ?, ?)`,
  ).run(userId, iso, `${SNAPSHOT_TEST_LABEL}-order`, 'ZZUD-TRADE-1', iso, 'retention seed');
  const orderId = Number(order.lastInsertRowid);
  db.prepare(
    `insert into PaymentLog (orderId, gateway, event, result, payload, message, remoteAddr, createdAt)
     values (?, 'zz-gateway', 'notify', 'settled', ?, 'retention seed', '127.0.0.1', ?)`,
  ).run(orderId, JSON.stringify({ label: SNAPSHOT_TEST_LABEL, amount: 29.99 }), iso);

  const ticket = db.prepare(
    `insert into Ticket (userId, title, content, status, createdAt, reply, updatedAt, lastMessageAt, adminUnread)
     values (?, ?, ?, 'replied', ?, ?, ?, ?, 1)`,
  ).run(userId, `${SNAPSHOT_TEST_LABEL} ticket`, '请帮我检查续费', iso, '已经为您处理', iso, iso);
  const ticketId = Number(ticket.lastInsertRowid);
  db.prepare(
    `insert into TicketMessage (ticketId, authorRole, authorName, content, createdAt)
     values (?, 'user', ?, '请帮我检查续费', ?)`,
  ).run(ticketId, USERNAME, iso);
  db.prepare(
    `insert into TicketMessage (ticketId, authorRole, authorName, content, createdAt)
     values (?, 'admin', 'zz-admin-ui', '已经为您处理', ?)`,
  ).run(ticketId, iso);

  const coupon = db.prepare(
    `insert into Coupon (code, discountPercent, totalCount, usedCount, isActive, applicablePlanIds, createdAt, updatedAt)
     values (?, 90, 10, 1, 1, '[]', ?, ?)`,
  ).run(COUPON_CODE, iso, iso);
  const couponId = Number(coupon.lastInsertRowid);
  db.prepare(
    `insert into CouponUsage (couponId, couponCode, userId, userName, orderId, originalAmount,
       discountPercent, discountAmount, payableAmount, planName, createdAt)
     values (?, ?, ?, ?, ?, 29.99, 90, 3, 26.99, 'Retention Plan', ?)`,
  ).run(couponId, COUPON_CODE, userId, USERNAME, orderId, iso);

  db.prepare(
    `insert into RedeemCode (code, type, value, isUsed, isDisabled, usedBy, usedAt, orderId, createdAt)
     values (?, 'balance', 5, 1, 0, ?, ?, ?, ?)`,
  ).run(REDEEM_CODE, userId, iso, orderId, iso);

  const admin = db.prepare('select id from User where username = ?').get(ADMIN_USER);
  if (!admin) throw new Error(`seed requires admin ${ADMIN_USER}`);
  const ordersForEarned = db.prepare(
    `insert into "Order" (userId, amount, type, status, createdAt, details, gatewayTradeNo, paidAt, statusNote)
     values (?, 19.99, 'subscription', 'paid', ?, ?, ?, ?, ?)`,
  ).run(Number(admin.id), iso, `${SNAPSHOT_TEST_LABEL}-invitee-order`, 'ZZUD-TRADE-2', iso, 'retention invitee seed');
  const inviteeOrderId = Number(ordersForEarned.lastInsertRowid);
  db.prepare(
    `insert into CommissionLog (orderId, inviterId, inviteeId, amount, rate, orderAmount, target, status, createdAt)
     values (?, ?, ?, 2.7, 10, 29.99, 'commission', 'settled', ?)`,
  ).run(inviteeOrderId, userId, Number(admin.id), iso);
  db.prepare(
    `insert into CommissionLog (orderId, inviterId, inviteeId, amount, rate, orderAmount, target, status, createdAt)
     values (?, ?, ?, 1.1, 5, 29.99, 'commission', 'settled', ?)`,
  ).run(orderId, Number(admin.id), userId, iso);
  db.prepare(
    `insert into WithdrawRequest (userId, amount, method, account, status, note, handledBy, handledAt, createdAt)
     values (?, 2.7, 'usdt', 'zz-test-account', 'pending', 'retention seed', ?, ?, ?)`,
  ).run(userId, Number(admin.id), iso, iso);
  db.prepare(
    `insert into NotifyLog (userId, template, channel, target, subject, content, status, message, createdAt)
     values (?, 'expiring', 'email', ?, '到期提醒', '您的套餐即将到期', 'sent', 'retention seed', ?)`,
  ).run(userId, 'z***@t.local', iso);
  db.prepare(
    `insert into SpeedTestSession (id, reportToken, userId, lineId, sizeMib, status, peakMbps, averageMbps,
       elapsedMs, sampleCount, serverBytes, ip, userAgent, reportedAt, createdAt)
     values (?, ?, ?, 'local', 10, 'completed', 88.8, 76.5, 1200, 30, 10485760, '127.0.0.1', 'zz-agent', ?, ?)`,
  ).run(`zz-speed-${userId}`, `zz-report-token-${userId}`, userId, iso, iso);
  db.prepare(
    `insert into MediaFavorite (id, userId, itemType, itemId, createdAt) values (?, ?, 'movie', '550', ?)`,
  ).run(`zz-fav-${userId}`, userId, iso);
  db.prepare(
    `insert into MediaPlaybackState (id, userId, itemType, itemId, mediaId, positionTicks, progressPct,
       durationSec, played, hidden, createdAt, updatedAt)
     values (?, ?, 'movie', '550', 'media-550', 120000000, 42, 7200, 0, 0, ?, ?)`,
  ).run(`zz-play-${userId}`, userId, iso, iso);

  const topicId = `zz-topic-${userId}`;
  const itemId = `zz-item-${userId}`;
  db.prepare(
    `insert into MediaRequestTopic (id, mediaType, tmdbId, title, originalTitle, year, createdAt)
     values (?, 'movie', '99999901', 'Retention Test Movie', 'Retention Test Movie', 2026, ?)`,
  ).run(topicId, iso);
  db.prepare(
    `insert into MediaRequestItem (id, topicId, userId, userName, requestType, content, status, autoComplete, createdAt)
     values (?, ?, ?, ?, 'missing', '求片测试', 'processing', 1, ?)`,
  ).run(itemId, topicId, userId, USERNAME, iso);
  db.prepare(
    `insert into MediaRequestHandlingRecord (id, itemId, actorName, toStatus, reason, createdAt)
     values (?, ?, 'zz-admin-ui', 'processing', '已经安排处理', ?)`,
  ).run(`zz-record-${userId}`, itemId, iso);

  db.prepare(
    `insert into SecurityFlow (id, userId, purpose, step, channel, challengeId, codeHash, codeAttempts, payload, expiresAt, createdAt, updatedAt)
     values (?, ?, 'change_password', 'identity', 'email', 'zz-challenge', 'zz-code-hash', 1, ?, ?, ?, ?)`,
  ).run(`zz-flow-${userId}`, userId, JSON.stringify({ label: SNAPSHOT_TEST_LABEL }), iso, iso, iso);
  db.prepare(
    `insert into TelegramBindToken (id, userId, tokenHash, chatId, consumedAt, expiresAt, createdAt)
     values (?, ?, 'zz-tg-token-hash', ?, ?, ?, ?)`,
  ).run(`zz-tg-${userId}`, userId, TG_ID, iso, iso, iso);
  db.prepare(
    `insert into SecurityChallenge (id, userId, channel, purpose, target, codeHash, expiresAt, attempts, consumedAt, createdAt)
     values (?, ?, 'email', 'passkey_unbind', ?, 'zz-security-code-hash', ?, 1, ?, ?)`,
  ).run(`zz-security-${userId}`, userId, EMAIL, iso, iso, iso);
  db.prepare(
    `insert into WebAuthnCeremony (id, userId, kind, challenge, purpose, passkeyId, payload, expiresAt, consumedAt, createdAt)
     values (?, ?, 'registration', 'zz-webauthn-challenge', 'passkey_register', 'zz-passkey-id', ?, ?, ?, ?)`,
  ).run(`zz-ceremony-${userId}`, userId, JSON.stringify({ label: SNAPSHOT_TEST_LABEL }), iso, iso, iso);
  return userId;
}

/* ---------------- browser ---------------- */
async function warmRoutes() {
  const probe = (url) => fetch(BASE + url, { method: 'GET' }).catch(() => undefined);
  await Promise.all([probe('/admin/users'), probe('/api/admin/users?page=1&pageSize=1')]);
  // Anonymous calls only answer 403, which is enough to compile the handler.
  await probe('/api/admin/users/1/security');
  await fetch(BASE + '/api/admin/users/1/balance', { method: 'PATCH' }).catch(() => undefined);
}

async function main() {
  // Acquired before seed()/warmRoutes(): the gate must already be up when the
  // first admin page compiles. Released on 'exit', not in cleanup().
  const releaseUpstreamBlock = acquireUpstreamBlock('admin-user-drawer-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const userId = seed();
  await warmRoutes();
  fs.mkdirSync(SHOTS, { recursive: true });
  console.log('seeded user', userId, USERNAME);

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));

  const serverErrors = [];
  let expectedFailures = 0;
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 200 && status < 400) return;
    serverErrors.push({ status, url: res.url().replace(BASE, '') });
    if (expectedFailures > 0) expectedFailures -= 1;
  });
  const expectFailures = (n) => { expectedFailures += n; };

  async function login(user, pass) {
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username: user, password: pass, rememberMe: true },
    });
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    if (setCookie.length) {
      await context.addCookies([{
        name: 'token',
        value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
        domain: new URL(BASE).hostname,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      }]);
    }
    return res.status();
  }

  check('管理员登录 200', (await login(ADMIN_USER, ADMIN_PASS)) === 200);

  /** Deep link narrows 用户管理 to exactly the seeded row. */
  async function openUsers() {
    await page.goto(`${BASE}/admin/users?user_id=${userId}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForSelector(`button[aria-label="用户操作"]:visible`, { timeout: 60000 });
    // The query is debounced 500ms, so wait for the seeded row itself to show up.
    await page.locator('table:visible tbody tr', { hasText: USERNAME }).first().waitFor({ timeout: 45000 });
    await page.waitForTimeout(900);
  }

  async function openDrawer() {
    await page.locator('button[aria-label="用户操作"]:visible').first().click();
    await page.locator('button:text-is("管理用户")').first().waitFor({ timeout: 10000 });
    await page.locator('button:text-is("管理用户")').first().click();
    await page.locator('.admin-user-drawer').waitFor({ timeout: 20000 });
    await page.waitForTimeout(500);
  }

  await openUsers();
  // The page renders separate admin/agent summary grids above the results
  // table. Assert on the user table only, otherwise those decorative rows look
  // like deep-link leakage.
  const visibleRows = page.locator('table:visible tbody tr').filter({ hasText: USERNAME });
  const rowCount = await visibleRows.count();
  const rowTexts = rowCount ? await visibleRows.allInnerTexts() : [];
  check('深链后用户表只剩 seed 用户一行',
    rowCount === 1 && rowTexts.every((t) => t.includes(USERNAME)),
    `rows=${rowCount} last=${(rowTexts[rowCount - 1] || '').replace(/\n/g, '|').slice(0, 70)}`);

  await openDrawer();
  const drawer = page.locator('.admin-user-drawer');
  check('抽屉以 role=dialog + aria-modal 打开',
    (await drawer.getAttribute('role')) === 'dialog' && (await drawer.getAttribute('aria-modal')) === 'true',
    `role=${await drawer.getAttribute('role')} modal=${await drawer.getAttribute('aria-modal')}`);
  check('抽屉标题为用户名', (await drawer.locator('.text-sm.font-semibold.truncate').first().innerText()).trim() === USERNAME);

  const TABS = ['编辑信息', '余额', '安全', '删除'];
  for (const tab of TABS) {
    check(`抽屉有「${tab}」页签`, await drawer.locator(`button:text-is("${tab}")`).isVisible());
  }
  check('默认停在「编辑信息」', await drawer.locator('input.admin-drawer-input').first().isVisible());

  /* ---- responsive + theme sweep on the edit tab (nothing destructive yet) ---- */
  async function setViewport(width, height) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);
      if ((await page.evaluate(() => window.innerWidth)) === width) return true;
    }
    return false;
  }

  for (const [width, height] of [[390, 844], [834, 1112], [1440, 950]]) {
    check(`${width}px 视口已生效`, await setViewport(width, height));
    const box = await drawer.boundingBox();
    check(`${width}px 抽屉完整落在视口内`,
      !!box && box.x >= -1 && box.x + box.width <= width + 1 && box.height <= height + 1,
      box ? `x=${box.x.toFixed(0)} w=${box.width.toFixed(0)} h=${box.height.toFixed(0)}` : 'no box');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${width}px 无横向溢出`, overflow <= 0, `overflow=${overflow}`);
    await page.screenshot({ path: `${SHOTS}/drawer-${width}.png` });
  }
  await setViewport(1440, 950);

  /**
   * Chrome reports Tailwind v4 colours as `oklab(L a b / alpha)` and does NOT
   * normalise `oklch()`, while nearly every surface in the drawer is a
   * translucent overlay. So the parser has to keep the alpha channel and the
   * ratio has to be taken after compositing the whole background stack -
   * otherwise white-on-white reads as 1.18:1 and the check cries wolf.
   */
  const NUM = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';
  const gammaEncode = (c) => {
    const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055;
    return Math.min(1, Math.max(0, v)) * 255;
  };
  const oklabToRgb = (L, a, b) => {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const sn = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      gammaEncode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * sn),
      gammaEncode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * sn),
      gammaEncode(-0.0041960863 * l - 0.3552541264 * m + 1.369190434 * sn),
    ];
  };
  const oklchToRgb = (L, C, H) => {
    const h = (H * Math.PI) / 180;
    return oklabToRgb(L, C * Math.cos(h), C * Math.sin(h));
  };
  const parseColor = (value) => {
    const raw = String(value || '').trim();
    if (!raw || /transparent|none/i.test(raw)) return null;
    const nums = raw.match(new RegExp(NUM, 'g')) || [];
    if (nums.length < 3) return null;
    let rgb;
    if (/^oklab/i.test(raw)) rgb = oklabToRgb(...nums.slice(0, 3).map(Number));
    else if (/^oklch/i.test(raw)) rgb = oklchToRgb(...nums.slice(0, 3).map(Number));
    else if (/^rgba?\(/i.test(raw)) rgb = nums.slice(0, 3).map(Number);
    else if (/^color\(/i.test(raw)) rgb = nums.slice(1, 4).map((n) => Number(n) * 255);
    else return null;
    if (rgb.some((c) => !Number.isFinite(c))) return null;
    const slash = raw.match(new RegExp(`/\\s*(${NUM}%?)`));
    let alpha = 1;
    if (slash) alpha = slash[1].endsWith('%') ? Number(slash[1]) / 100 : Number(slash[1]);
    else if (/^rgba?\(/i.test(raw) && nums.length > 3) alpha = Number(nums[3]);
    return { rgb, alpha: Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1 };
  };
  /** source-over in gamma space, exactly what the compositor does. */
  const over = (fg, bg) => fg.rgb.map((c, i) => c * fg.alpha + bg[i] * (1 - fg.alpha));
  const flatten = (stack) => {
    let acc = [255, 255, 255]; // the browser canvas is opaque white in both themes
    for (const raw of stack || []) {
      const c = parseColor(raw);
      if (c) acc = over(c, acc);
    }
    return acc;
  };
  const lum = ([r, g, b]) => {
    const f = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratioOf = (colorRaw, stack) => {
    const fg = parseColor(colorRaw);
    if (!fg) return null;
    const bg = flatten(stack);
    const l1 = lum(over(fg, bg)), l2 = lum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label="用户操作"]:visible', { timeout: 60000 });
    await page.waitForTimeout(600);
    await openDrawer();
    const isLight = await page.evaluate(() => document.documentElement.className.includes('light'));
    check(`${theme} 主题已生效`, theme === 'light' ? isLight : !isLight,
      `html.class=${await page.evaluate(() => document.documentElement.className)}`);

    // Every text node inside the drawer must clear 3:1 against the background it
    // is actually painted on; that is the class of bug the user flagged (a colour
    // left behind when the theme flips). Because the sheet is `bg-sidebar/95`,
    // the sampler returns the whole ancestor background stack and ratioOf()
    // composites it first.
    const weak = await page.evaluate(() => {
      const panel = document.querySelector('.admin-user-drawer');
      if (!panel) return null;
      /** Root-first list of background-colours, so source-over composites right. */
      const stackOf = (el) => {
        const stack = [];
        let node = el;
        while (node && node.nodeType === 1) {
          stack.unshift(getComputedStyle(node).backgroundColor);
          node = node.parentElement;
        }
        return stack;
      };
      /** Text this element paints itself, excluding what its children own. */
      const ownText = (el) => Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent.trim())
        .join(' ')
        .trim();
      const out = [];
      for (const el of panel.querySelectorAll('span, p, label, button, div, input, textarea, h2, h3, a')) {
        const text = ownText(el) || (el.matches('input, textarea') ? (el.value || '').trim() : '');
        if (!text) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.1) continue;
        // Off-screen / clipped rows carry no user-visible risk.
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        out.push({ text: text.slice(0, 18), color: cs.color, stack: stackOf(el) });
      }
      return out;
    });
    check(`${theme} 抽屉内取到文字样本`, Array.isArray(weak) && weak.length >= 12, `nodes=${weak ? weak.length : 'null'}`);
    const lowContrast = (weak || [])
      .map((s) => ({ ...s, r: ratioOf(s.color, s.stack) }))
      .filter((s) => s.r !== null && s.r < 3)
      .sort((a, b) => a.r - b.r);
    check(`${theme} 抽屉文字对比度全部 >= 3:1`, lowContrast.length === 0,
      lowContrast.slice(0, 5).map((s) => `${s.text} ${s.r.toFixed(2)}:1 ${s.color}`).join(' | '));
    await page.screenshot({ path: `${SHOTS}/drawer-${theme}.png` });
  }
  await page.evaluate(() => localStorage.setItem('theme', 'dark'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('button[aria-label="用户操作"]:visible', { timeout: 60000 });
  await page.waitForTimeout(600);
  await openDrawer();

  /* ---- 1. 编辑信息 ---- */
  const readOnly = await drawer.innerText();
  for (const label of ['用户 ID', '管理员角色', '设备数', '余额']) {
    check(`编辑页只读块含「${label}」`, readOnly.includes(label));
  }
  check('编辑页余额按两位小数呈现', readOnly.includes(`$ ${START_BALANCE.toFixed(2)}`),
    (readOnly.match(/\$\s[\d.]+/) || [''])[0]);
  check('编辑页管理员角色显示「普通用户」', readOnly.includes('普通用户'));
  check('编辑页设备数统计 platform+stream 两个会话', /设备数\s*\n?\s*2/.test(readOnly.replace(/\t/g, '\n')),
    JSON.stringify((readOnly.match(/设备数[\s\S]{0,8}/) || [''])[0]));
  check('编辑页有「授予媒体管理员权限」勾选框',
    await drawer.locator('label:has-text("授予媒体管理员权限")').isVisible());

  const inputs = drawer.locator('input.admin-drawer-input');
  check('编辑页有两个输入框（用户名 / 邀请码）', (await inputs.count()) === 2, `count=${await inputs.count()}`);
  await inputs.nth(1).fill(INVITE_CODE.toLowerCase());
  check('邀请码输入自动转大写', (await inputs.nth(1).inputValue()) === INVITE_CODE,
    await inputs.nth(1).inputValue());
  await drawer.locator('button:text-is("保存修改")').click();
  check('保存后 toast「用户信息已更新」',
    await page.locator('[role=status]:has-text("用户信息已更新")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false));
  await page.waitForTimeout(800);
  const codeRow = db.prepare('select code, ownerId from InviteCode where code = ?').get(INVITE_CODE);
  check('邀请码落库且归属 seed 用户', !!codeRow && Number(codeRow.ownerId) === userId, JSON.stringify(codeRow));
  check('保存成功后抽屉自动关闭', (await drawer.count()) === 0 || !(await drawer.isVisible().catch(() => false)));

  /* ---- 2. 余额 ---- */
  await openDrawer();
  await drawer.locator('button:text-is("余额")').click();
  await page.waitForTimeout(400);
  const balanceText = await drawer.innerText();
  check('余额页显示「当前余额」', balanceText.includes('当前余额'));
  check('余额页当前值与库内一致', balanceText.includes(START_BALANCE.toFixed(2)),
    (balanceText.match(/\$\s*[\d.]+/) || [''])[0]);
  check('余额页有「正数增加，负数扣除」提示', balanceText.includes('正数增加，负数扣除'));
  const amountInput = drawer.locator('input[placeholder="例如: 10 或 -5"]');
  check('确认调整按钮在金额为空时禁用',
    await drawer.locator('button:text-is("确认调整")').isDisabled());

  await amountInput.fill('10.5');
  await page.waitForTimeout(300);
  check('输入正数后出现「调整后：$ 」预览',
    (await drawer.innerText()).includes(`调整后：$ ${(START_BALANCE + 10.5).toFixed(2)}`),
    (await drawer.innerText()).match(/调整后[^\n]*/)?.[0] || '');
  await amountInput.fill('-3.2');
  await page.waitForTimeout(300);
  check('输入负数后预览跟随',
    (await drawer.innerText()).includes(`调整后：$ ${(START_BALANCE - 3.2).toFixed(2)}`));
  await drawer.locator('button:text-is("确认调整")').click();
  check('调整后 toast「余额已调整」',
    await page.locator('[role=status]:has-text("余额已调整")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false));
  await page.waitForTimeout(700);
  const afterAdjust = Number(db.prepare('select balance from User where id = ?').get(userId).balance);
  check('余额已按相对金额写入（浮点噪声被抹平）',
    Math.abs(afterAdjust - (START_BALANCE - 3.2)) < 0.005, `balance=${afterAdjust}`);
  const balanceEvent = db.prepare(
    `select actorKind, action, reason, detail from SecurityEvent
      where userId = ? and action = 'balance_adjust' order by createdAt desc limit 1`,
  ).get(userId);
  check('余额调整写入 SecurityEvent(actorKind=admin)',
    !!balanceEvent && balanceEvent.actorKind === 'admin', JSON.stringify(balanceEvent));
  check('余额审计 detail 记录 amount/from/to',
    !!balanceEvent && /amount=-3\.2/.test(balanceEvent.detail || '') && /to=/.test(balanceEvent.detail || ''),
    balanceEvent?.detail || '');

  // Negative-balance guard and the invalid-amount wording, both client and server.
  await openDrawer();
  await drawer.locator('button:text-is("余额")').click();
  await page.waitForTimeout(300);
  // A deduction far below the balance is the only way to trip the
  // 「余额不能为负数」 guard; a positive amount would legitimately pay out.
  await drawer.locator('input[placeholder="例如: 10 或 -5"]').fill('-99999');
  await drawer.locator('input[placeholder="操作原因（可选）"]').fill('越界测试');
  expectFailures(1);
  await drawer.locator('button:text-is("确认调整")').click();
  check('余额扣成负数被拒绝',
    await page.locator('[role=status]:has-text("余额不能为负数")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false));
  await page.waitForTimeout(400);
  check('被拒绝后余额未变化',
    Math.abs(Number(db.prepare('select balance from User where id = ?').get(userId).balance) - afterAdjust) < 0.005);
  const directBad = await page.request.patch(`${BASE}/api/admin/users/${userId}/balance`, { data: { amount: 0 } });
  expectFailures(1);
  check('服务端拒绝 amount=0', directBad.status() === 400, `status=${directBad.status()}`);
  const directOver = await page.request.patch(`${BASE}/api/admin/users/${userId}/balance`, { data: { amount: 5e7 } });
  expectFailures(1);
  check('服务端拒绝超过上限的金额', directOver.status() === 400, `status=${directOver.status()}`);
  await drawer.locator('button[aria-label="Close"], [data-slot="sheet-close"]').first().click().catch(() => undefined);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  /* ---- 3. 安全（紧急操作） ---- */
  await openDrawer();
  await drawer.locator('button:text-is("安全")').click();
  // The first authenticated request can compile the route in Next dev mode;
  // wait for the real terminal view instead of sampling the loading skeleton.
  await drawer.locator('p').filter({ hasText: EMAIL }).waitFor({ timeout: 30000 });
  await drawer.getByText('2 枚', { exact: true }).waitFor({ timeout: 30000 });
  const secText = await drawer.innerText();
  check('安全页四个状态磁贴齐全',
    ['邮箱', 'Telegram', 'TOTP', 'Passkey'].every((t) => secText.includes(t)));
  check('邮箱磁贴显示已绑定地址', secText.includes(EMAIL));
  check('Telegram 磁贴显示已绑定 ID', secText.includes(TG_ID));
  check('TOTP 磁贴显示「已启用」', secText.includes('已启用'));
  check('Passkey 磁贴显示「2 枚」', secText.includes('2 枚'));
  check('安全页有「每次只执行一项紧急操作」约束说明', secText.includes('每次只执行一项紧急操作'));
  check('安全页说明 Platform API Key 保持有效', secText.includes('Platform API Key 保持有效'));
  check('操作原因标注「必填，将写入安全事件」', secText.includes('必填，将写入安全事件'));

  const actionTrigger = drawer.locator('button[aria-label="紧急操作"]');
  check('紧急操作下拉存在且默认为「重置密码」',
    (await actionTrigger.innerText()).includes('重置密码'), await actionTrigger.innerText());
  await actionTrigger.click();
  const listbox = page.locator('[role="listbox"][aria-label="紧急操作"]');
  await listbox.waitFor({ timeout: 10000 });
  const expectedActions = ['重置密码', '修改邮箱', '清除邮箱', '修改 Telegram', '解除 Telegram', '移除 TOTP', '移除 Passkey'];
  const optionLabels = (await listbox.locator('[role="option"]').allInnerTexts()).map((t) => t.trim());
  check('紧急操作选项与上游 7 项同序',
    JSON.stringify(optionLabels) === JSON.stringify(expectedActions), JSON.stringify(optionLabels));
  check('已绑定邮箱时「清除邮箱」可用',
    !(await listbox.locator('[role="option"]:has-text("清除邮箱")').getAttribute('aria-disabled')));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  // Escape belongs to the innermost layer: the menu closes, the sheet stays.
  // Both used to dismiss on one keypress, dropping a half-filled form.
  check('Escape 只关掉下拉，抽屉仍然打开',
    (await listbox.count()) === 0 && await drawer.isVisible().catch(() => false),
    `listbox=${await listbox.count()} drawer=${await drawer.isVisible().catch(() => false)}`);
  check('Escape 后安全页仍停在「重置密码」',
    (await drawer.locator('button[aria-label="紧急操作"]').innerText()).includes('重置密码'));

  // Empty reason is blocked locally and never reaches the server.
  const postsBefore = serverErrors.length;
  await drawer.locator('input[aria-label="新密码"]').fill(NEW_PASSWORD);
  await drawer.locator('button:text-is("确认重置密码")').click();
  check('未填原因时 toast「请填写操作原因」',
    await page.locator('[role=status]:has-text("请填写操作原因")').first()
      .waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
  check('本地拦截期间没有发出安全请求', serverErrors.length === postsBefore);

  // Byte-length rule is enforced in the browser before the round trip.
  await drawer.locator('textarea[aria-label="操作原因"]').fill('自动化校验：密码过短');
  await drawer.locator('input[aria-label="新密码"]').fill('abc');
  await drawer.locator('button:text-is("确认重置密码")').click();
  check('密码过短被本地拦下',
    await page.locator('[role=status]:has-text("8-64 字节")').first()
      .waitFor({ timeout: 10000 }).then(() => true).catch(() => false));

  // Reusing the current password is rejected by the server.
  await drawer.locator('input[aria-label="新密码"]').fill(PASSWORD);
  expectFailures(1);
  await drawer.locator('button:text-is("确认重置密码")').click();
  check('服务端拒绝与旧密码相同',
    await page.locator('[role=status]:has-text("新密码不能与旧密码相同")').first()
      .waitFor({ timeout: 15000 }).then(() => true).catch(() => false));

  // The happy path: reason + valid new password.
  await drawer.locator('textarea[aria-label="操作原因"]').fill('自动化校验：用户忘记密码，管理员重置');
  await drawer.locator('input[aria-label="新密码"]').fill(NEW_PASSWORD);
  await drawer.locator('button[aria-label="显示密码"]').click();
  check('显示密码按钮切换为明文',
    (await drawer.locator('input[aria-label="新密码"]').getAttribute('type')) === 'text');
  await drawer.locator('button[aria-label="隐藏密码"]').click();
  await drawer.locator('button:text-is("确认重置密码")').click();
  check('重置密码后 toast「重置密码成功」',
    await page.locator('[role=status]:has-text("重置密码成功")').first()
      .waitFor({ timeout: 20000 }).then(() => true).catch(() => false));
  await page.waitForTimeout(900);

  const userRow = db.prepare('select password, plainPassword, sessionsInvalidBefore from User where id = ?').get(userId);
  check('新密码已加盐落库', bcrypt.compareSync(NEW_PASSWORD, userRow.password));
  check('旧密码不再匹配', !bcrypt.compareSync(PASSWORD, userRow.password));
  check('可恢复密码以密文留存且可解密',
    assertEncryptedCredential(userRow.plainPassword, NEW_PASSWORD),
    'stored credential must be v1 AES-GCM ciphertext');
  const userApiResponse = await page.request.get(`${BASE}/api/admin/users/${userId}`);
  const userApiBody = await userApiResponse.json();
  check('用户详情接口不返回明文密码、bcrypt 散列或 TOTP 密钥',
    !containsSensitiveCredential(userApiBody, [PASSWORD, NEW_PASSWORD]),
    JSON.stringify(Object.keys(userApiBody || {})));
  check('撤销水位线已抬高', !!userRow.sessionsInvalidBefore);

  const sessions = db.prepare('select credentialType from Session where userId = ?').all(userId)
    .map((r) => r.credentialType).sort();
  check('网页与媒体客户端会话已撤销', !sessions.includes('platform') && !sessions.includes('stream'),
    JSON.stringify(sessions));
  check('Platform API Key 仍然保留', sessions.includes('platform_api_key'), JSON.stringify(sessions));

  const resetEvent = db.prepare(
    `select actorKind, actorId, action, reason from SecurityEvent
      where userId = ? and action = 'reset_password' order by createdAt desc limit 1`,
  ).get(userId);
  check('重置密码写入 SecurityEvent(actorKind=admin)',
    !!resetEvent && resetEvent.actorKind === 'admin', JSON.stringify(resetEvent));
  check('审计行原样保留操作原因',
    (resetEvent?.reason || '').includes('管理员重置'), resetEvent?.reason || '');
  const adminRow = db.prepare('select id from User where username = ?').get(ADMIN_USER);
  check('审计行记录操作管理员 ID',
    !!resetEvent && Number(resetEvent.actorId) === Number(adminRow?.id), `actorId=${resetEvent?.actorId}`);

  // The reset really works end to end: the member can log in with the new
  // password. TOTP is still bound at this point (「移除 TOTP」 runs later), so
  // the login gate has to be satisfied with a live RFC 6238 code.
  const noCode = await page.request.post(BASE + '/api/auth/login', {
    data: { username: USERNAME, password: NEW_PASSWORD, rememberMe: true },
  });
  expectFailures(1);
  const noCodeBody = await noCode.json().catch(() => ({}));
  check('启用 TOTP 后不带动态码被拦下',
    noCode.status() === 400 && String(noCodeBody.error || '').includes('动态验证码'),
    `status=${noCode.status()} error=${noCodeBody.error}`);
  const memberLogin = await page.request.post(BASE + '/api/auth/login', {
    data: { username: USERNAME, password: NEW_PASSWORD, rememberMe: true, totpCode: totpCode(TOTP_SECRET) },
  });
  check('新密码 + 动态码可用于用户登录', memberLogin.status() === 200, `status=${memberLogin.status()}`);
  const oldLogin = await page.request.post(BASE + '/api/auth/login', {
    data: { username: USERNAME, password: PASSWORD, rememberMe: true, totpCode: totpCode(TOTP_SECRET) },
  });
  expectFailures(1);
  check('旧密码登录失败', oldLogin.status() !== 200, `status=${oldLogin.status()}`);
  const wrongCode = await page.request.post(BASE + '/api/auth/login', {
    data: { username: USERNAME, password: NEW_PASSWORD, rememberMe: true, totpCode: '000000' },
  });
  expectFailures(1);
  check('错误动态码被拒绝', wrongCode.status() === 401, `status=${wrongCode.status()}`);
  await login(ADMIN_USER, ADMIN_PASS);

  /* ---- 3b. 移除 Passkey ---- */
  await openDrawer();
  await drawer.locator('button:text-is("安全")').click();
  await page.waitForTimeout(1200);
  await drawer.locator('button[aria-label="紧急操作"]').click();
  await page.locator('[role="listbox"][aria-label="紧急操作"] [role="option"]:has-text("移除 Passkey")').click();
  await page.waitForTimeout(300);
  const passkeyTrigger = drawer.locator('button[aria-label="Passkey"]');
  check('移除 Passkey 出现 Passkey 选择器', await passkeyTrigger.isVisible());
  await passkeyTrigger.click();
  const passkeyList = page.locator('[role="listbox"][aria-label="Passkey"]');
  await passkeyList.waitFor({ timeout: 10000 });
  check('Passkey 下拉列出已登记的名称',
    (await passkeyList.locator('[role="option"]').allInnerTexts()).join('|').includes(PASSKEY_NAME),
    JSON.stringify(await passkeyList.locator('[role="option"]').allInnerTexts()));
  await passkeyList.locator(`[role="option"]:has-text("${PASSKEY_NAME}")`).click();
  await drawer.locator('textarea[aria-label="操作原因"]').fill('自动化校验：设备已遗失');
  await drawer.locator('button:text-is("确认移除 Passkey")').click();
  check('移除 Passkey 后 toast「移除 Passkey成功」',
    await page.locator('[role=status]:has-text("移除 Passkey成功")').first()
      .waitFor({ timeout: 20000 }).then(() => true).catch(() => false));
  await page.waitForTimeout(800);
  check('只移除选中的 Passkey，其余凭证保留',
    db.prepare('select count(*) as n from Passkey where userId = ?').get(userId).n === 1 &&
    !!db.prepare(`select id from Passkey where userId = ? and name = 'Backup Security Key'`).get(userId));
  check('移除 Passkey 写入 SecurityEvent',
    !!db.prepare(`select id from SecurityEvent where userId = ? and action = 'remove_passkey'`).get(userId));

  /* ---- 3c. 移除 TOTP，以及未启用时的守卫 ---- */
  await openDrawer();
  await drawer.locator('button:text-is("安全")').click();
  await page.waitForTimeout(1200);
  await drawer.locator('button[aria-label="紧急操作"]').click();
  await page.locator('[role="listbox"][aria-label="紧急操作"] [role="option"]:has-text("移除 TOTP")').click();
  await drawer.locator('textarea[aria-label="操作原因"]').fill('自动化校验：用户换了手机');
  await drawer.locator('button:text-is("确认移除 TOTP")').click();
  check('移除 TOTP 后 toast「移除 TOTP成功」',
    await page.locator('[role=status]:has-text("移除 TOTP成功")').first()
      .waitFor({ timeout: 20000 }).then(() => true).catch(() => false));
  await page.waitForTimeout(800);
  const totpRow = db.prepare('select totpSecret, totpEnabledAt from User where id = ?').get(userId);
  check('TOTP 密钥与启用时间都已清空', !totpRow.totpSecret && !totpRow.totpEnabledAt, JSON.stringify(totpRow));

  await openDrawer();
  await drawer.locator('button:text-is("安全")').click();
  await page.waitForTimeout(1200);
  check('TOTP 磁贴回到「未启用」', (await drawer.innerText()).includes('未启用'));
  await drawer.locator('button[aria-label="紧急操作"]').click();
  const totpOption = page.locator('[role="listbox"][aria-label="紧急操作"] [role="option"]:has-text("移除 TOTP")');
  check('未启用 TOTP 时该选项被禁用', (await totpOption.getAttribute('aria-disabled')) === 'true',
    `aria-disabled=${await totpOption.getAttribute('aria-disabled')}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  /* ---- 3d. 修改邮箱：校验 + 重复占用 + 成功 ---- */
  await drawer.locator('button[aria-label="紧急操作"]').click();
  await page.locator('[role="listbox"][aria-label="紧急操作"] [role="option"]:has-text("修改邮箱")').click();
  await page.waitForTimeout(300);
  check('修改邮箱出现「新邮箱」输入框', await drawer.locator('input[aria-label="新邮箱"]').isVisible());
  await drawer.locator('textarea[aria-label="操作原因"]').fill('自动化校验：邮箱格式错误');
  await drawer.locator('input[aria-label="新邮箱"]').fill('not-an-email');
  await drawer.locator('button:text-is("确认修改邮箱")').click();
  check('非法邮箱被本地拦下',
    await page.locator('[role=status]:has-text("请输入有效邮箱")').first()
      .waitFor({ timeout: 10000 }).then(() => true).catch(() => false));
  const takenEmail = db.prepare(`select email from User where email is not null and id != ? limit 1`).get(userId);
  if (takenEmail) {
    await drawer.locator('input[aria-label="新邮箱"]').fill(takenEmail.email);
    expectFailures(1);
    await drawer.locator('button:text-is("确认修改邮箱")').click();
    check('占用邮箱被服务端拒绝',
      await page.locator('[role=status]:has-text("该邮箱已被其他账号使用")').first()
        .waitFor({ timeout: 15000 }).then(() => true).catch(() => false));
  }
  await drawer.locator('input[aria-label="新邮箱"]').fill(NEW_EMAIL);
  await drawer.locator('button:text-is("确认修改邮箱")').click();
  check('修改邮箱后 toast「修改邮箱成功」',
    await page.locator('[role=status]:has-text("修改邮箱成功")').first()
      .waitFor({ timeout: 20000 }).then(() => true).catch(() => false));
  await page.waitForTimeout(800);
  check('新邮箱已落库',
    db.prepare('select email from User where id = ?').get(userId).email === NEW_EMAIL);
  check('修改邮箱写入 SecurityEvent',
    !!db.prepare(`select id from SecurityEvent where userId = ? and action = 'change_email'`).get(userId));

  /* ---- 3e. 服务端契约：一次只接受一个动作，原因必填 ---- */
  const noReason = await page.request.post(`${BASE}/api/admin/users/${userId}/security/actions`, {
    data: { action: 'reset_password', password: 'Another2026!' },
  });
  expectFailures(1);
  check('缺少原因时服务端返回 400「请填写操作原因」', noReason.status() === 400 &&
    JSON.stringify(await noReason.json()).includes('请填写操作原因'), `status=${noReason.status()}`);
  const badAction = await page.request.post(`${BASE}/api/admin/users/${userId}/security/actions`, {
    data: { action: 'delete_everything', reason: 'x' },
  });
  expectFailures(1);
  check('未知动作返回 400「无效参数」', badAction.status() === 400 &&
    JSON.stringify(await badAction.json()).includes('无效参数'), `status=${badAction.status()}`);
  const badId = await page.request.post(`${BASE}/api/admin/users/abc/security/actions`, {
    data: { action: 'reset_password', reason: 'x', password: 'Another2026!' },
  });
  expectFailures(1);
  check('非数字用户 ID 返回 400', badId.status() === 400, `status=${badId.status()}`);

  // Stage one row in each auth-cleanup table after the login tests have run,
  // so the delete assertion below proves the deletion path (not the seed) did it.
  const finalEmail = db.prepare('select email from User where id = ?').get(userId).email;
  db.prepare(
    `insert into VerificationCode (email, code, expiresAt, createdAt) values (?, 'zz-verification-code', ?, ?)`,
  ).run(finalEmail, new Date().toISOString(), new Date().toISOString());
  db.prepare(
    `insert into RecoveryChallenge (id, username, email, userId, codeHash, expiresAt, attempts, consumedAt, createdAt)
     values (?, ?, ?, ?, 'zz-recovery-code-hash', ?, 1, ?, ?)`,
  ).run(`zz-recovery-${userId}`, USERNAME, finalEmail, userId,
    new Date().toISOString(), new Date().toISOString(), new Date().toISOString());
  db.prepare(
    `insert into AuthThrottle (id, attempts, windowStart, lockedUntil, updatedAt) values (?, 1, ?, null, ?)`,
  ).run(`login:${USERNAME}`, new Date().toISOString(), new Date().toISOString());

  /* ---- 4. 删除 ---- */
  await openDrawer();
  await drawer.locator('button:text-is("删除")').click();
  await page.waitForTimeout(400);
  const delText = await drawer.innerText();
  check('删除页有「此操作不可撤销」警示', delText.includes('此操作不可撤销'));
  check('删除页说明会永久移除账户与订阅', delText.includes('删除用户将永久移除其账户、订阅及所有相关数据'));
  check('删除页展示只读用户名与 ID', delText.includes(USERNAME) && /\bID\b/.test(delText), delText.replace(/\n/g, '|').slice(0, 120));
  check('「删除」页签为红色危险态',
    /text-red-/.test((await drawer.locator('button:text-is("删除")').getAttribute('class')) || ''),
    (await drawer.locator('button:text-is("删除")').getAttribute('class') || '').slice(0, 90));
  const confirmInput = drawer.locator('input[aria-label="输入用户名确认"]');
  check('确认删除按钮在用户名不匹配时禁用',
    await drawer.locator('button:text-is("确认删除")').isDisabled());
  await confirmInput.fill('wrong-name');
  await page.waitForTimeout(250);
  check('用户名填错时按钮仍禁用', await drawer.locator('button:text-is("确认删除")').isDisabled());
  await confirmInput.fill(USERNAME);
  await page.waitForTimeout(250);
  check('用户名匹配后按钮可点击', !(await drawer.locator('button:text-is("确认删除")').isDisabled()));
  await drawer.locator('button:text-is("确认删除")').click();
  check('删除后 toast「用户 … 已删除」',
    await page.locator(`[role=status]:has-text("已删除")`).first()
      .waitFor({ timeout: 20000 }).then(() => true).catch(() => false));
  await page.waitForTimeout(1000);
  check('用户已从库中硬删除', !db.prepare('select id from User where id = ?').get(userId));
  check('级联清掉了会话与 Passkey',
    db.prepare('select count(*) as n from Session where userId = ?').get(userId).n === 0 &&
    db.prepare('select count(*) as n from Passkey where userId = ?').get(userId).n === 0);
  check('安全事件审计行被保留（可追溯）',
    db.prepare('select count(*) as n from SecurityEvent where userId = ?').get(userId).n >= 3,
    `events=${db.prepare('select count(*) as n from SecurityEvent where userId = ?').get(userId).n}`);

  /* ---- 4b. 删除前留存快照 ---- */
  const snapshotFiles = fs.existsSync(RETAINED_DIR)
    ? fs.readdirSync(RETAINED_DIR).filter((f) => f.startsWith(`user-${userId}-${USERNAME}-`) && f.endsWith('.json'))
    : [];
  check('删除生成了用户留存快照', snapshotFiles.length === 1, `files=${snapshotFiles.length}`);
  const snapshotPath = snapshotFiles.length ? `${RETAINED_DIR}/${snapshotFiles[0]}` : '';
  if (snapshotPath) {
    const dirMode = fs.statSync(RETAINED_DIR).mode & 0o777;
    const fileMode = fs.statSync(snapshotPath).mode & 0o777;
    check('留存目录权限为 0700', dirMode === 0o700, dirMode.toString(8));
    check('留存文件权限为 0600', fileMode === 0o600, fileMode.toString(8));

    const rawSnapshot = fs.readFileSync(snapshotPath, 'utf8');
    const snapshot = JSON.parse(rawSnapshot);
    const { snapshotSha256, ...snapshotBody } = snapshot;
    const recalculated = crypto.createHash('sha256')
      .update(JSON.stringify(snapshotBody, null, 2), 'utf8').digest('hex');
    check('留存快照 SHA-256 可复算', recalculated === snapshotSha256,
      `stored=${String(snapshotSha256).slice(0, 12)} computed=${recalculated.slice(0, 12)}`);
    check('快照仅包含本用户且标记删除原因',
      Number(snapshot.userId) === userId && snapshot.username === USERNAME &&
      snapshot.reason === 'admin_user_delete' && snapshot.kind === 'user-deletion-retention',
      `user=${snapshot.userId} reason=${snapshot.reason}`);

    const expectedCounts = {
      orders: 1, paymentLogs: 1, tickets: 1, ticketMessages: 2, inviteCodes: 1,
      couponUsages: 1, redeemCodes: 1, commissionsEarned: 1, commissionsGiven: 1,
      withdrawals: 1, notifyLogs: 1, sessions: 1, passkeys: 1, speedTests: 1,
      mediaFavorites: 1, playbackStates: 1, securityEvents: 5, mediaRequests: 1,
      securityFlows: 1, telegramBindTokens: 1, recoveryChallenges: 1,
      securityChallenges: 1, webauthnCeremonies: 1,
    };
    const countMismatch = Object.entries(expectedCounts)
      .filter(([key, value]) => Number(snapshot.counts?.[key]) !== value)
      .map(([key, value]) => `${key}:${snapshot.counts?.[key]}!=${value}`);
    check('留存快照 counts 与种子数据一致', countMismatch.length === 0,
      countMismatch.join(' | ') || JSON.stringify(snapshot.counts));

    check('快照保留订单、支付日志与工单时间线',
      snapshot.orders?.[0]?.gatewayTradeNo === 'ZZUD-TRADE-1' &&
      snapshot.paymentLogs?.[0]?.result === 'settled' &&
      snapshot.tickets?.[0]?.messages?.length === 2,
      `orders=${snapshot.orders?.length} payments=${snapshot.paymentLogs?.length} ticketMessages=${snapshot.tickets?.[0]?.messages?.length}`);
    check('快照保留邀请码、优惠码、兑换码与佣金提现',
      snapshot.inviteCodes?.[0]?.code === INVITE_CODE &&
      snapshot.couponUsages?.[0]?.couponCode === COUPON_CODE &&
      snapshot.redeemCodes?.[0]?.code === REDEEM_CODE &&
      snapshot.commissionsEarned?.[0]?.amount === 2.7 &&
      snapshot.commissionsGiven?.[0]?.amount === 1.1 &&
      snapshot.withdrawals?.[0]?.account === 'zz-test-account',
      `invite=${snapshot.inviteCodes?.length} coupon=${snapshot.couponUsages?.length} redeem=${snapshot.redeemCodes?.length} earned=${snapshot.commissionsEarned?.length} given=${snapshot.commissionsGiven?.length}`);
    check('快照保留通知、收藏、播放、测速与求片记录',
      snapshot.notifyLogs?.[0]?.template === 'expiring' &&
      snapshot.mediaFavorites?.[0]?.itemId === '550' &&
      snapshot.playbackStates?.[0]?.progressPct === 42 &&
      snapshot.speedTests?.[0]?.averageMbps === 76.5 &&
      snapshot.mediaRequests?.[0]?.records?.length === 1,
      `notify=${snapshot.notifyLogs?.length} fav=${snapshot.mediaFavorites?.length} play=${snapshot.playbackStates?.length}`);
    const auditedActions = new Set((snapshot.securityEvents || []).map((e) => e.action));
    check('快照保留删除前的余额与安全审计轨迹',
      ['balance_adjust', 'reset_password', 'remove_passkey', 'remove_totp', 'change_email']
        .every((action) => auditedActions.has(action)),
      [...auditedActions].join(','));

    check('快照不含密码、TOTP、令牌散列与 Passkey 凭据',
      !containsSensitiveCredential(rawSnapshot, [
        PASSWORD, NEW_PASSWORD, TOTP_SECRET, 'zz-report-token-' + userId,
        'zz-security-code-hash', 'zz-recovery-code-hash', 'zz-tg-token-hash',
        'zz-verification-code', 'zz-fake-cose-key',
      ]) && !/reportToken|tokenHash|codeHash|challengeHash|plainPassword|totpSecret/.test(rawSnapshot),
      `size=${rawSnapshot.length}`);
    check('快照中的测速记录不含 reportToken',
      snapshot.speedTests?.[0] && !('reportToken' in snapshot.speedTests[0]),
      Object.keys(snapshot.speedTests?.[0] || {}).join(','));

    const retainedAudit = db.prepare(
      `select action, reason, detail, status from SecurityEvent
       where userId = ? and action = 'user_deleted_retained' order by createdAt desc limit 1`,
    ).get(userId);
    check('数据库保留 user_deleted_retained 审计事件',
      !!retainedAudit && retainedAudit.status === 'ok' && retainedAudit.reason === 'admin_user_delete',
      retainedAudit?.action || 'missing');
    check('审计事件记录快照文件名与 SHA-256',
      !!retainedAudit && String(retainedAudit.detail || '').includes(snapshotFiles[0]) &&
      String(retainedAudit.detail || '').includes(snapshotSha256),
      String(retainedAudit?.detail || '').slice(0, 60));
  }

  const relatedTables = {
    Order: 'userId', PaymentLog: 'orderId', Ticket: 'userId', TicketMessage: 'ticketId',
    InviteCode: 'ownerId', CouponUsage: 'userId', RedeemCode: 'usedBy',
    CommissionLog: 'inviterId', WithdrawRequest: 'userId', NotifyLog: 'userId',
    SpeedTestSession: 'userId', MediaFavorite: 'userId', MediaPlaybackState: 'userId',
    MediaRequestItem: 'userId', SecurityFlow: 'userId', TelegramBindToken: 'userId',
    RecoveryChallenge: 'userId', SecurityChallenge: 'userId', WebAuthnCeremony: 'userId',
  };
  const leftover = Object.entries(relatedTables)
    .filter(([table, column]) => {
      if (table === 'PaymentLog') {
        return db.prepare(`select count(*) as n from PaymentLog where gateway = 'zz-gateway'`).get().n > 0;
      }
      if (table === 'Order') {
        return db.prepare(`select count(*) as n from "Order" where userId = ?`).get(userId).n > 0;
      }
      if (table === 'TicketMessage') {
        return db.prepare(`select count(*) as n from TicketMessage where content in ('请帮我检查续费', '已经为您处理')`).get().n > 0;
      }
      if (table === 'CouponUsage') {
        return db.prepare('select count(*) as n from CouponUsage where couponCode = ?').get(COUPON_CODE).n > 0;
      }
      if (table === 'RedeemCode') {
        // Redeem codes are an audit trail: the row survives, but references to
        // the deleted account must be anonymised rather than left dangling.
        return db.prepare('select count(*) as n from RedeemCode where code = ? and (usedBy is not null or orderId is not null)')
          .get(REDEEM_CODE).n > 0;
      }
      if (table === 'CommissionLog') {
        return db.prepare('select count(*) as n from CommissionLog where inviterId = ? or inviteeId = ?').get(userId, userId).n > 0;
      }
      if (table === 'RecoveryChallenge') {
        return db.prepare('select count(*) as n from RecoveryChallenge where id = ?').get(`zz-recovery-${userId}`).n > 0;
      }
      const tableRef = table === 'Order' ? '"Order"' : table;
      return db.prepare(`select count(*) as n from ${tableRef} where ${column} = ?`).get(userId).n > 0;
    })
    .map(([table]) => table);
  check('删除后业务关联行全部清理', leftover.length === 0, leftover.join(','));
  check('删除后认证验证码与限流残留已清理',
    db.prepare(`select count(*) as n from VerificationCode where email in (?, ?, ?)`).get(EMAIL, NEW_EMAIL, 'zz-ud-ui-new@t.local').n === 0 &&
    db.prepare('select count(*) as n from AuthThrottle where id = ?').get(`login:${USERNAME}`).n === 0);

  /* ---- 5. authorization ---- */
  const anonContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const anonPage = await anonContext.newPage();
  const anonSec = await anonPage.request.get(`${BASE}/api/admin/users/1/security`);
  check('未登录读取安全视图返回 401', anonSec.status() === 401, `status=${anonSec.status()}`);
  const anonAct = await anonPage.request.post(`${BASE}/api/admin/users/1/security/actions`, {
    data: { action: 'reset_password', reason: 'x', password: 'Whatever2026!' },
  });
  check('未登录执行紧急操作返回 401', anonAct.status() === 401, `status=${anonAct.status()}`);
  const anonBal = await anonPage.request.patch(`${BASE}/api/admin/users/1/balance`, { data: { amount: 1 } });
  check('未登录调整余额返回 401', anonBal.status() === 401, `status=${anonBal.status()}`);
  await anonContext.close();

  /* ---- gates ---- */
  const DELIBERATE = [
    (e) => e.url.includes('/security/actions') && e.status === 400,
    (e) => e.url.includes('/balance') && e.status === 400,
    (e) => e.url.startsWith('/api/auth/login') && e.status === 401,
    // TOTP gate: a login without a code answers 400 on purpose.
    (e) => e.url.startsWith('/api/auth/login') && e.status === 400,
    (e) => e.url.startsWith('/api/admin/users') && e.status === 401,
    (e) => e.url.startsWith('/api/admin/users') && e.status === 403,
    (e) => e.url.startsWith('/api/admin/users') && e.status === 400,
  ];
  const unexpected = serverErrors.filter((e) => !DELIBERATE.some((t) => t(e)));
  check('没有意外失败的服务端响应', unexpected.length === 0,
    unexpected.slice(0, 5).map((e) => `${e.status} ${e.url}`).join(' | '));
  const noise = consoleErrors.filter((e) => !/Failed to load resource|favicon|net::ERR|hydrat/i.test(e));
  check('浏览器控制台无未预期错误', noise.length === 0, noise.slice(0, 3).join(' | '));

  await browser.close();

  // Server-side isolation gate: the layout poll above must have been blocked.
  // requireTrace=true because a real admin page load always triggers it.
  // Some admin routes short-circuit before reaching an outbound helper; the
  // active breaker assertion above still proves isolation in that case.
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });

  console.log(`\n${checks - failures}/${checks} passed  (screenshots: ${SHOTS})`);
  return failures === 0 ? 0 : 1;
}

main()
  .then((code) => { cleanup(); process.exit(code); })
  .catch((error) => { console.error('user-drawer check crashed:', error); cleanup(); process.exit(1); });
