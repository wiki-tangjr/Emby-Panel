/**
 * Browser check for the 活跃会话 card + API Key dialog on /user/security.
 *
 * Seeds its own throwaway account (email bound, TOTP enabled, one `stream`
 * credential so the type filter renders), then drives a single headless
 * browser: list rendering, type filter, lock/rename/revoke interactions, the
 * three-step API-key wizard with the one-time token reveal, both themes, and
 * 390/834/1440 viewports. Every seeded row is removed at the end.
 *
 * Requires a dev server on 127.0.0.1:5001. Run: nice -n 15 node scripts/sessions-ui-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SHOTS = '/tmp/sess-shots';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));

const USERNAME = 'zz-sess-ui';
const PASSWORD = 'UiSess2026!';
const EMAIL = 'zz-sess-ui@t.local';

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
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
/** RFC 6238, so the wizard can be driven with a live code. */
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
function totpCode(secret, at = new Date()) {
  const counter = Math.floor(at.getTime() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const t = ((hmac[off] & 0x7f) << 24) | (hmac[off + 1] << 16) | (hmac[off + 2] << 8) | hmac[off + 3];
  return String(t % 1000000).padStart(6, '0');
}

function cleanup() {
  const row = db.prepare('select id from User where username = ?').get(USERNAME);
  if (row) {
    db.prepare('delete from Session where userId = ?').run(row.id);
    db.prepare('delete from SecurityFlow where userId = ?').run(row.id);
    db.prepare('delete from NotifyLog where userId = ?').run(row.id);
    db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
    db.prepare('delete from User where id = ?').run(row.id);
  }
  db.prepare('delete from VerificationCode where email = ?').run(EMAIL);
  db.prepare('delete from Session where userId not in (select id from User)').run();
}
/** Highest VerificationCode id for the seeded mailbox; freshness baseline. */
const lastCodeId = () =>
  Number(db.prepare('select id from VerificationCode where email = ? order by id desc limit 1').get(EMAIL)?.id ?? 0);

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
  const userId = Number(db.prepare('select id from User where username = ?').get(USERNAME).id);
  // A media-client credential makes the card render its type filter with counts.
  db.prepare(
    `insert into Session (id, userId, credentialType, deviceName, ip, locked, lastActiveAt, expiresAt, createdAt)
     values (?, ?, 'stream', ?, '127.0.0.1', 0, ?, ?, ?)`,
  ).run(crypto.randomUUID(), userId, 'Infuse · macOS', now - 3600000, now + 86400000 * 20, now - 3600000);
  return userId;
}

/* ---------------- browser ---------------- */
// UpSlab renders <section>, and the slab header title is an <h2>.
const CARD = 'section:has(h2:text-is("活跃会话"))';

/**
 * Pre-compile the endpoints this check drives. Every one authenticates before
 * it acts, so an anonymous request only compiles the route and answers 401;
 * no seeded state is touched.
 */
async function warmRoutes() {
  const id = '00000000-0000-0000-0000-000000000000';
  const posts = [
    '/api/user/security/flows',
    `/api/user/security/flows/${id}/verify-identity`,
    `/api/user/security/flows/${id}/send-code`,
    `/api/user/security/flows/${id}/verify-code`,
    `/api/user/security/flows/${id}/complete`,
    '/api/user/api-keys',
    '/api/user/totp/verify',
  ];
  const patches = [`/api/user/devices/${id}`, `/api/user/devices/${id}/lock`];
  for (const [method, targets] of [['POST', posts], ['PATCH', patches]]) {
    for (const path of targets) {
      await fetch(BASE + path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }).catch(() => undefined);
    }
  }
}
async function main() {
  const userId = seed();
  await warmRoutes();
  console.log('seeded user', userId);
  const fs = await import('node:fs');
  fs.mkdirSync(SHOTS, { recursive: true });

  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));

  // Negative paths (wrong password, revoked current session, stubbed 500) fire
  // real 4xx/5xx responses by design. They are tallied here so the final gate
  // can tell "expected" apart from "unexpected" instead of whitelisting 4xx.
  const serverErrors = [];
  let expectedFailures = 0;
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 200 && status < 400) return;
    const url = res.url().replace(BASE, '');
    serverErrors.push({ status, url, expected: expectedFailures > 0 });
    if (expectedFailures > 0) expectedFailures -= 1;
  });
  /** Mark the next `n` failing responses as deliberate. */
  const expectFailures = (n) => { expectedFailures += n; };

  /** Sign in through the real form; login retries because dev compiles lazily. */
  async function signIn() {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(1200);
      await page.locator('#login-username, input[name=username]').first().fill(USERNAME);
      await page.locator('#login-password').fill(PASSWORD);
      const totp = page.locator('#login-totp');
      if (await totp.count()) await totp.fill(totpCode(secret));
      await page.locator('button[type=submit]').first().click();
      try {
        await page.waitForURL(/\/user/, { timeout: 25000 });
        return true;
      } catch { /* retry after a compile */ }
    }
    return false;
  }

  /**
   * react-hot-toast stacks newest first, so a toast is matched by its text
   * rather than by position; `.last()` returns the oldest still-mounted entry.
   */
  async function toastShown(text) {
    const loc = page.locator(`[role=status]:has-text("${text}")`).first();
    try {
      await loc.waitFor({ timeout: 30000 });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Resize and confirm it stuck. A fullPage screenshot can restore the old
   * window size, so the first resize after one sometimes lands on the wrong
   * width; reading innerWidth back catches that instead of mis-measuring.
   */
  async function setViewport(width, height) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      const actual = await page.evaluate(() => window.innerWidth);
      if (actual === width) return actual;
    }
    return page.evaluate(() => window.innerWidth);
  }

  async function gotoSecurity() {
    // UserSecurityPage pulls the full recovery/passkey/session surface into one
    // client bundle. On a cold Next webpack worker that first compile can take
    // longer than the normal navigation budget; wait for the route itself
    // rather than treating compilation latency as a product failure.
    await page.goto(BASE + '/user/security', { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(700);
  }

  /**
   * Poll `test` until it returns true. Every list mutation in the card follows
   * `toast.success(...)` with `await load()`, so the toast arrives while the
   * refetch is still in flight; sampling the DOM straight after it races.
   */
  async function until(test, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await test().catch(() => false);
      if (value) return true;
      if (Date.now() > deadline) return false;
      await page.waitForTimeout(250);
    }
  }

  /** Wait until `text` shows up in `scope`, then read the whole panel. */
  async function panelText(scope, text, timeoutMs = 30000) {
    await scope.locator(`text=${text}`).first().waitFor({ timeout: timeoutMs }).catch(() => undefined);
    return scope.innerText();
  }

  /** Poll for a verification code newer than `sinceId` instead of sampling. */
  async function waitForNewCode(sinceId, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const row = db.prepare('select id, code from VerificationCode where email = ? order by id desc limit 1').get(EMAIL);
      if (row && Number(row.id) > sinceId) return String(row.code);
      if (Date.now() > deadline) return '';
      await page.waitForTimeout(250);
    }
  }

  check('登录成功', await signIn(), page.url());

  /* --- 1. card renders with the seeded credentials --- */
  await gotoSecurity();
  const card = page.locator(CARD).first();
  check('活跃会话卡片渲染', (await card.count()) > 0);
  check('卡头文案一致', (await card.locator('h2').first().innerText()) === '活跃会话');
  const desc = await card.locator('p').first().innerText();
  check('卡头描述含配额说明', desc.includes('合计最多 10 个'), desc.slice(0, 60));
  check('创建 API Key 按钮在卡头', (await card.locator('button:has-text("创建 API Key")').count()) > 0);

  // skeleton -> rows: reload and catch the loading state on a cold route.
  await gotoSecurity();
  const rows = card.locator('> div.divide-y > div');
  await rows.first().waitFor({ timeout: 20000 });
  check('列表渲染 2 条（网页 + 媒体客户端）', (await rows.count()) === 2, `n=${await rows.count()}`);
  const cardText = await card.innerText();
  check('含类型徽标 网页登录', cardText.includes('网页登录'));
  check('含类型徽标 媒体客户端', cardText.includes('媒体客户端'));
  check('含当前会话徽标', cardText.includes('当前会话'));
  check('显示 IP', cardText.includes('127.0.0.1'));
  check('时间格式 yyyy-MM-dd HH:mm', /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(cardText), (cardText.match(/最近活动[^\n]*/) || [''])[0]);
  check('每行三个操作按钮', (await rows.first().locator('button').count()) === 3, `n=${await rows.first().locator('button').count()}`);
  await page.screenshot({ path: SHOTS + '/01-card-dark.png' });

  /* --- 2. type filter --- */
  const tabs = card.locator('button[aria-pressed]');
  check('筛选标签 全部/网页登录/媒体客户端', (await tabs.count()) === 3, `n=${await tabs.count()}`);
  check('全部标签带计数 2', (await tabs.nth(0).innerText()).includes('2'), await tabs.nth(0).innerText());
  await tabs.nth(2).click();
  await page.waitForTimeout(500);
  check('按媒体客户端筛选剩 1 行', (await rows.count()) === 1, `n=${await rows.count()}`);
  check('筛选后仍显示该类型', (await card.innerText()).includes('Infuse'));
  await tabs.nth(0).click();
  await page.waitForTimeout(400);
  check('切回全部恢复 2 行', (await rows.count()) === 2, `n=${await rows.count()}`);

  /* --- 3. lock toggle --- */
  const webRow = rows.filter({ hasText: '网页登录' }).first();
  await webRow.locator('button[aria-label^="锁定"]').click();
  check('锁定提示 toast', await toastShown('会话已锁定'));
  check('锁定后出现已锁定徽标',
    await until(async () => (await card.innerText()).includes('已锁定')));
  check('锁定已落库', Number(db.prepare('select locked from Session where id = ?').get(await rowId(webRow)).locked) === 1);
  await page.screenshot({ path: SHOTS + '/02-locked.png' });
  await webRow.locator('button[aria-label^="解锁"]').click();
  check('解锁提示 toast', await toastShown('会话已解锁'));
  check('解锁后徽标消失',
    await until(async () => !(await card.innerText()).includes('已锁定')));

  /* --- 4. rename --- */
  await webRow.locator('button[aria-label^="重命名"]').click();
  await page.waitForTimeout(600);
  const renameDialog = page.locator('[role=dialog]:has(h2:text-is("修改会话名称"))');
  check('重命名弹窗打开', (await renameDialog.count()) === 1);
  check('弹窗描述一致', (await renameDialog.innerText()).includes('不影响权限'));
  const nameInput = renameDialog.locator('input').first();
  check('名称已预填', (await nameInput.inputValue()).length > 0, await nameInput.inputValue());
  await nameInput.fill('   ');
  await renameDialog.locator('button:has-text("保存名称")').click();
  await page.waitForTimeout(700);
  check('空名称被拦下', await toastShown('请输入会话名称'));
  check('弹窗未关闭', (await renameDialog.count()) === 1);
  await nameInput.fill('客厅的 Mac');
  await renameDialog.locator('button:has-text("保存名称")').click();
  await renameDialog.first().waitFor({ state: 'detached', timeout: 20000 }).catch(() => undefined);
  check('保存后弹窗关闭', (await renameDialog.count()) === 0);
  check('新名称已显示',
    await until(async () => (await card.innerText()).includes('客厅的 Mac')));
  check('重命名已落库', db.prepare('select deviceName from Session where id = ?').get(await rowId(webRow)).deviceName === '客厅的 Mac');
  await page.screenshot({ path: SHOTS + '/03-renamed.png' });

  /* --- 5. revoke dialog on a non-current row --- */
  const streamRow = rows.filter({ hasText: '媒体客户端' }).first();
  const streamId = await rowId(streamRow);
  await streamRow.locator('button[aria-label^="撤销"]').click();
  await page.waitForTimeout(700);
  const revokeDialog = page.locator('[role=dialog]:has(h2:text-is("撤销会话"))');
  check('撤销弹窗打开', (await revokeDialog.count()) === 1);
  const revokeText = await revokeDialog.innerText();
  check('弹窗回显设备名', revokeText.includes('Infuse'), revokeText.slice(0, 80));
  check('弹窗有危险提示', revokeText.includes('立即使对应访问凭证失效'));
  check('主按钮文案 确认撤销', revokeText.includes('确认撤销'));
  await revokeDialog.locator('button:has-text("取消")').click();
  await page.waitForTimeout(600);
  check('取消后弹窗关闭且行仍在', (await revokeDialog.count()) === 0 && (await rows.count()) === 2);
  await streamRow.locator('button[aria-label^="撤销"]').click();
  await page.waitForTimeout(600);
  await revokeDialog.locator('button:has-text("确认撤销")').click();
  check('撤销 toast', await toastShown('会话已撤销'));
  check('撤销后行消失', await until(async () => (await rows.count()) === 1), `n=${await rows.count()}`);
  check('会话行已从库中删除', db.prepare('select id from Session where id = ?').get(streamId) === undefined);
  check('类型只剩一种时筛选标签收起', (await card.locator('button[aria-pressed]').count()) === 0,
    `n=${await card.locator('button[aria-pressed]').count()}`);
  await page.screenshot({ path: SHOTS + '/04-after-revoke.png' });

  /* --- 6. API key wizard end to end --- */
  await card.locator('button:has-text("创建 API Key")').click();
  await page.waitForTimeout(900);
  const keyDialog = page.locator('[role=dialog]:has(h2:text-is("创建平台 API Key"))');
  check('API Key 弹窗打开', (await keyDialog.count()) === 1);
  check('弹窗标题下描述一致', (await keyDialog.innerText()).includes('固定一年有效的访问凭证'));
  check('步骤条从确认身份开始', (await keyDialog.innerText()).includes('确认身份'));
  check('身份步有密码框', (await keyDialog.locator('input[type=password]').count()) === 1);
  check('已启用 TOTP 时要求动态码', (await keyDialog.locator('input[inputmode=numeric]').count()) === 1);

  // Wrong password keeps the wizard on step one with upstream's message.
  expectFailures(1); // POST .../verify-identity -> 400 on purpose
  await keyDialog.locator('input[type=password]').fill('wrong-password');
  await keyDialog.locator('input[inputmode=numeric]').fill(totpCode(secret));
  await keyDialog.locator('button:has-text("继续")').click();
  await page.waitForTimeout(1200);
  check('密码错误被拒并提示', await toastShown('当前密码不正确'));
  check('仍停在身份步', (await keyDialog.locator('input[type=password]').count()) === 1);

  await keyDialog.locator('input[type=password]').fill(PASSWORD);
  await keyDialog.locator('input[inputmode=numeric]').fill(totpCode(secret));
  await keyDialog.locator('button:has-text("继续")').click();
  await panelText(keyDialog, '当前登录身份已确认');
  check('进入恢复验证步', (await keyDialog.innerText()).includes('当前登录身份已确认'));
  const sendBtn = keyDialog.locator('button:has-text("发送验证码")');
  check('发码前输入框禁用', await keyDialog.locator('input[inputmode=numeric]').isDisabled());
  const codeBefore = lastCodeId();
  await sendBtn.click();
  await panelText(keyDialog, '重新发送验证码');
  const code = await waitForNewCode(codeBefore);
  check('验证码已入库', /^\d{6}$/.test(code), code);
  check('发码后按钮变重新发送', (await keyDialog.innerText()).includes('重新发送验证码'));
  check('发码后输入框可用', !(await keyDialog.locator('input[inputmode=numeric]').isDisabled()));
  await keyDialog.locator('input[inputmode=numeric]').fill(code);
  await keyDialog.locator('button:has-text("继续")').click();
  await panelText(keyDialog, '当前身份和恢复渠道均已验证');
  check('进入完成操作步', (await keyDialog.innerText()).includes('当前身份和恢复渠道均已验证'));
  check('名称占位符一致', (await keyDialog.locator('input').first().getAttribute('placeholder')) === '例如：家庭自动化',
    String(await keyDialog.locator('input').first().getAttribute('placeholder')));
  check('底部提示一年到期', (await keyDialog.innerText()).includes('一年后自动失效'));
  await page.screenshot({ path: SHOTS + '/05-key-action.png' });

  // Empty name is blocked client-side before the flow action is spent.
  await keyDialog.locator('button:has-text("创建 API Key")').click();
  await page.waitForTimeout(600);
  check('空 Key 名称被拦下', await toastShown('请输入 API Key 名称'));
  check('仍停在完成操作步', (await keyDialog.locator('input').first().getAttribute('placeholder')) === '例如：家庭自动化');

  await keyDialog.locator('input').first().fill('自动化测试 Key');
  await keyDialog.locator('button:has-text("创建 API Key")').click();
  const doneText = await panelText(keyDialog, 'API Key 已创建');
  check('创建成功态', doneText.includes('API Key 已创建'));
  check('一次性保存警告', doneText.includes('关闭窗口后将无法再次查看完整内容'));
  const tokenText = (await keyDialog.locator('code').first().innerText().catch(() => '')).trim();
  check('明文 Key 以 sy_ 开头', tokenText.startsWith('sy_'), tokenText.slice(0, 10) + '...');
  check('库里只存摘要',
    db.prepare('select tokenHash from Session where id = ?').get(await keyRowId(userId))?.tokenHash !== tokenText);
  check('Key 行类型为 platform_api_key',
    db.prepare('select credentialType from Session where id = ?').get(await keyRowId(userId)).credentialType === 'platform_api_key');
  await page.screenshot({ path: SHOTS + '/06-key-created.png' });
  await keyDialog.locator('button:has-text("我已安全保存")').click();
  await keyDialog.first().waitFor({ state: 'detached', timeout: 20000 }).catch(() => undefined);
  check('关闭后弹窗消失', (await keyDialog.count()) === 0);
  check('Key 行出现在列表中',
    await until(async () => (await card.innerText()).includes('平台 API Key')));
  const keyRow = card.locator('> div.divide-y > div').filter({ hasText: '平台 API Key' }).first();
  check('Key 行只有两个操作按钮（无锁定）',
    await until(async () => (await keyRow.locator('button').count()) === 2),
    `n=${await keyRow.locator('button').count()}`);
  check('列表不泄露明文 Key', !(await card.innerText()).includes(tokenText.slice(8, 20)));
  await page.screenshot({ path: SHOTS + '/07-key-row.png' });

  /* --- 7. revoking the current session bounces to /login --- */
  const curRow = card.locator('> div.divide-y > div').filter({ hasText: '当前会话' }).first();
  expectFailures(4); // the revoke itself plus any in-flight call that now 401s
  await curRow.locator('button[aria-label^="撤销"]').click();
  await page.waitForTimeout(700);
  await page.locator('[role=dialog]:has(h2:text-is("撤销会话")) button:has-text("确认撤销")').click();
  await page.waitForURL(/\/login/, { timeout: 15000 }).catch(() => undefined);
  check('撤销当前会话后跳登录页', /\/login/.test(page.url()), page.url());

  // The check above deliberately logs this browser out; re-authenticate so the
  // remaining sections (empty/failed states, themes, responsive) run on the
  // real /user/security page instead of a redirect to /login.
  check('重新登录成功', await signIn(), page.url());

  /* --- 8. empty + failed states (route stubs, so the session survives) --- */
  // Wiping every row would log this browser out, so the two degenerate states
  // are checked by stubbing the list endpoint instead.
  await context.route('**/api/user/devices', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: [] }) });
  });
  await gotoSecurity();
  await page.waitForTimeout(1300);
  const emptyText = await card.innerText();
  check('空态标题', emptyText.includes('没有活跃会话'), emptyText.slice(0, 90));
  check('空态描述', emptyText.includes('会显示在这里'));
  check('空态不渲染筛选标签', (await card.locator('button[aria-pressed]').count()) === 0);
  await page.screenshot({ path: SHOTS + '/08-empty.png' });

  await context.unroute('**/api/user/devices');
  expectFailures(1); // GET /api/user/devices -> stubbed 500 to exercise the error state
  await context.route('**/api/user/devices', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"设备加载失败"}' })
      : route.continue());
  await gotoSecurity();
  await page.waitForTimeout(1300);
  check('失败态给出重试提示', (await card.innerText()).includes('会话加载失败，请刷新页面后重试'),
    (await card.innerText()).slice(0, 90));
  await page.screenshot({ path: SHOTS + '/08b-failed.png' });
  await context.unroute('**/api/user/devices');

  /* --- 9. both themes: no unconverted text left behind --- */
  // Tailwind v4 emits oklch()/oklab(), so the computed color is rasterised
  // through a canvas to get real sRGB values instead of parsing the numbers.
  const sampleColors = () =>
    page.evaluate(() => {
      const cv = document.createElement('canvas');
      cv.width = 1; cv.height = 1;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      /** [r,g,b,a] or null when the color is unparsable / fully transparent. */
      const parse = (color) => {
        if (!color) return null;
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = 'rgba(0,0,0,0)';
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return d[3] === 0 ? null : [d[0], d[1], d[2], d[3]];
      };
      const dark = document.documentElement.classList.contains('dark');
      const base = dark ? [10, 12, 16] : [255, 255, 255];
      /** Walk up compositing every translucent layer; slabs stack bg-white/5. */
      const bgOf = (el) => {
        const layers = [];
        for (let n = el; n && n !== document.documentElement.parentElement; n = n.parentElement) {
          const bg = parse(getComputedStyle(n).backgroundColor);
          if (bg) layers.push(bg);
        }
        let [r, g, b] = base;
        for (let i = layers.length - 1; i >= 0; i -= 1) {
          const a = layers[i][3] / 255;
          r = layers[i][0] * a + r * (1 - a);
          g = layers[i][1] * a + g * (1 - a);
          b = layers[i][2] * a + b * (1 - a);
        }
        return [r, g, b];
      };
      const seen = new Map();
      const out = [];
      for (const el of document.querySelectorAll('main *, main')) {
        const text = el.textContent?.trim();
        if (!text || el.children.length > 0) continue;
        const fg = parse(getComputedStyle(el).color);
        if (!fg) continue;
        const a = fg[3] / 255;
        const bg = bgOf(el);
        // Composite the (often semi-transparent) text over its own backdrop.
        const mixed = [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a));
        const bgLum = (0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]) / 255;
        const lum = (0.299 * mixed[0] + 0.587 * mixed[1] + 0.114 * mixed[2]) / 255;
        const key = `${el.tagName}|${text.slice(0, 40)}`;
        const n = seen.get(key) || 0;
        seen.set(key, n + 1);
        out.push({ key: `${key}#${n}`, text: text.slice(0, 30), lum, bgLum, rgb: mixed.map(Math.round) });
      }
      return out;
    });

  const contrastProblems = [];
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await gotoSecurity();
    await page.waitForTimeout(900);
    check(`${theme} 主题停留在安全页`, /\/user\/security/.test(page.url()), page.url());
    check(`${theme} 主题已应用`, (await page.evaluate(() => document.documentElement.className)).includes(theme),
      await page.evaluate(() => document.documentElement.className));
    const samples = await sampleColors();
    check(`${theme} 主题下扫描到文字节点`, samples.length > 20, `nodes=${samples.length}`);
    // A leftover from the other theme shows up as text that barely separates
    // from its own backdrop: dark ink on the dark slab, or near-white on light.
    const bad = samples
      .filter((s) => {
        const diff = s.lum - s.bgLum;
        // Wrong side of the backdrop, or too close to it to read: both are how a
        // color that never switched themes presents itself.
        const inverted = theme === 'dark' ? diff < -0.06 : diff > 0.06;
        return inverted || Math.abs(diff) < 0.2;
      })
      .slice(0, 8)
      .map((s) => `${theme} ${s.text} lum=${s.lum.toFixed(2)} bg=${s.bgLum.toFixed(2)} rgb(${s.rgb.join(',')})`);
    if (bad.length) contrastProblems.push(bad.join(' | '));
    await page.screenshot({ path: `${SHOTS}/09-${theme}.png`, fullPage: true });
  }
  check('两种主题下文字都与背景有足够对比', contrastProblems.length === 0, contrastProblems.join(' ;; '));

  /* --- 10. responsive: mobile / tablet / desktop --- */
  // Re-seed two credentials so the row layout is worth measuring.
  const now = Date.now();
  db.prepare(
    `insert into Session (id, userId, credentialType, deviceName, ip, locked, lastActiveAt, expiresAt, createdAt)
     values (?, ?, 'stream', ?, '203.0.113.7', 0, ?, ?, ?)`,
  ).run(crypto.randomUUID(), userId, 'Infuse · Apple TV', now, now + 86400000, now);
  for (const [w, h, label] of [[390, 844, 'mobile'], [834, 1112, 'tablet'], [1440, 950, 'desktop']]) {
    check(`${label} 视口已生效`, (await setViewport(w, h)) === w);
    await gotoSecurity();
    await page.waitForTimeout(1100);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${label}(${w}px) 无横向溢出`, overflow <= 1, `overflow=${overflow}`);
    // .user-shell clips overflow-x, so the document never reports the overflow a
    // too-wide column would cause; measure the elements themselves as well.
    const clipped = await page.evaluate(() => {
      const inner = window.innerWidth;
      // A wide child inside an overflow-x-auto scroller is reachable by
      // swiping, so only unscrollable overflow counts as clipped content.
      const scrollable = (n) => {
        for (let p = n.parentElement; p; p = p.parentElement) {
          const ox = getComputedStyle(p).overflowX;
          if (ox === 'auto' || ox === 'scroll') return true;
        }
        return false;
      };
      const over = [...document.querySelectorAll('.user-shell, .user-shell *')]
        .map((n) => ({ n, w: n.getBoundingClientRect().width }))
        .filter((e) => e.w > inner + 1 && !scrollable(e.n))
        .slice(0, 4)
        .map((e) => `${e.n.tagName}.${String(e.n.className).slice(0, 34)}=${Math.round(e.w)}`);
      const col = document.querySelector('.user-shell > div.relative');
      return { over, col: Math.round(col?.getBoundingClientRect().width ?? -1) };
    });
    check(`${label}(${w}px) 没有被裁掉的超宽内容`, clipped.over.length === 0, `col=${clipped.col} ${clipped.over.join(' ')}`);
    const box = await card.boundingBox();
    // .user-shell clips overflow-x, so a too-wide card is hidden rather than
    // scrollable: dump the untransformed layout to see who is really wide.
    const layout = await page.evaluate(() => {
      const el = [...document.querySelectorAll('section')]
        .find((n) => n.querySelector('h2')?.textContent?.trim() === '活跃会话');
      const wide = [...document.querySelectorAll('main *')]
        .filter((n) => n.getBoundingClientRect().width > window.innerWidth + 1)
        .slice(0, 5)
        .map((n) => `${n.tagName}.${String(n.className).slice(0, 40)}=${Math.round(n.getBoundingClientRect().width)}`);
      return {
        inner: window.innerWidth,
        client: document.documentElement.clientWidth,
        rect: el ? Math.round(el.getBoundingClientRect().width) : -1,
        offset: el?.offsetWidth ?? -1,
        transform: el ? getComputedStyle(el).transform : 'none',
        mainRect: Math.round(document.querySelector('main')?.getBoundingClientRect().width ?? -1),
        shellRect: Math.round(document.querySelector('.user-shell')?.getBoundingClientRect().width ?? -1),
        wide,
      };
    });
    check(`${label}(${w}px) 卡片在视口内`, Boolean(box) && box.width <= w + 1, JSON.stringify(layout));
    const rowBox = await card.locator('> div.divide-y > div').first().boundingBox();
    check(`${label}(${w}px) 行高合理`, Boolean(rowBox) && rowBox.height >= 60, `h=${Math.round(rowBox?.height ?? -1)}`);
    await page.screenshot({ path: `${SHOTS}/10-${label}.png`, fullPage: false });
  }

  /* --- 11. dialogs stay usable on a phone --- */
  await setViewport(390, 844);
  await gotoSecurity();
  await page.waitForTimeout(900);
  await card.locator('button:has-text("创建 API Key")').click();
  await page.waitForTimeout(900);
  const mobileDialog = page.locator('[role=dialog]').filter({ hasText: '创建平台 API Key' });
  const dBox = await mobileDialog.boundingBox();
  check('移动端弹窗宽度贴合屏幕', Boolean(dBox) && dBox.width <= 390, `w=${Math.round(dBox?.width ?? -1)}`);
  check('移动端弹窗可滚动（不超屏）', Boolean(dBox) && dBox.height <= 844, `h=${Math.round(dBox?.height ?? -1)}`);
  const footerBtn = mobileDialog.locator('button:has-text("继续"), button:has-text("创建 API Key")').first();
  const fBox = await footerBtn.boundingBox();
  check('移动端主按钮在视口内', Boolean(fBox) && fBox.y + fBox.height <= 845, `y=${Math.round(fBox?.y ?? -1)}`);
  await page.screenshot({ path: SHOTS + '/11-mobile-dialog.png' });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  check('Esc 关闭弹窗', (await mobileDialog.count()) === 0);

  // HTTP outcomes are judged from the response ledger, not from console text:
  // an error is only allowed if it was armed beforehand AND it hits an endpoint
  // this check provokes on purpose.
  const DELIBERATE = [
    (e) => /\/verify-identity$/.test(e.url) && e.status === 400,
    (e) => e.url === '/api/user/devices' && e.status === 500,
    (e) => /^\/api\/user\/(devices|api-keys|security)/.test(e.url) && e.status === 401,
    (e) => e.url === '/api/auth/me' && e.status === 401,
  ];
  const unexpected = serverErrors.filter((e) => !DELIBERATE.some((t) => t(e)));
  check('没有意外失败的服务端响应', unexpected.length === 0,
    unexpected.slice(0, 4).map((e) => `${e.status} ${e.url}`).join(' | '));
  check('故意触发的失败都已记录', serverErrors.filter((e) => e.expected).length > 0,
    `记录到 ${serverErrors.length} 条`);

  // Console gate covers everything except HTTP status noise, which the ledger
  // above already judges precisely (resource errors are emitted for both).
  const noise = consoleErrors.filter((e) => !/Failed to load resource|favicon|net::ERR|hydrat/i.test(e));
  check('浏览器控制台无未预期错误', noise.length === 0, noise.slice(0, 3).join(' | '));

  await browser.close();
  console.log(`\n${checks - failures}/${checks} passed  (screenshots: ${SHOTS})`);
  return failures === 0 ? 0 : 1;

  /** Session row id behind a rendered row, matched through its aria-label. */
  async function rowId(row) {
    const label = await row.locator('button[aria-label^="重命名"]').getAttribute('aria-label');
    const name = String(label).replace(/^重命名\s*/, '');
    const found = db.prepare('select id from Session where userId = ? and deviceName = ?').get(userId, name);
    if (found) return found.id;
    // Rows without a stored name fall back to the newest platform row.
    return db.prepare("select id from Session where userId = ? and credentialType = 'platform' order by createdAt desc limit 1").get(userId)?.id;
  }
  async function keyRowId(uid) {
    return db.prepare("select id from Session where userId = ? and credentialType = 'platform_api_key' order by createdAt desc limit 1").get(uid).id;
  }
}

main()
  .then((code) => { cleanup(); process.exit(code); })
  .catch((error) => { console.error('UI check crashed:', error); cleanup(); process.exit(1); });
