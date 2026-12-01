/**
 * Browser check for the Telegram recovery-channel dialogs on /user/security.
 *
 * Seeds two throwaway accounts (one with a recovery email, one without), points
 * the panel's Bot transport at a local Bot API stub, then drives a single
 * headless browser through the bind dialog (inline password + emailed code ->
 * deep-link hand-off -> webhook redemption -> bound row) and the unbind wizard,
 * plus the "no email yet" blocked state, both themes and 390/834/1440 viewports.
 * Every seeded row and every SystemSetting it touches is restored at the end.
 *
 * Requires a dev server on 127.0.0.1:5001. Run: nice -n 15 node scripts/telegram-ui-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import {
  captureTelegramSettings,
  installTelegramSettingsGuards,
} from './lib/telegram-settings.mjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SHOTS = '/tmp/tg-ui-shots';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
// The dev server holds the same SQLite file; without this the first concurrent
// write used to fail with SQLITE_BUSY instead of waiting its turn.
db.exec('PRAGMA busy_timeout = 15000');

const USERNAME = 'zz-tg-ui';
const PASSWORD = 'UiTg2026!';
const EMAIL = 'zz-tg-ui@t.local';
const CHAT = '990100';
const NOEMAIL = 'zz-tg-ui-nomail';
const NOEMAIL_PASS = 'UiTgNoMail2026!';
const BOT_USERNAME = 'zz_ui_bot';
const BOT_TOKEN = `1:${crypto.randomBytes(12).toString('hex')}`;
const WEBHOOK_SECRET = crypto.randomBytes(16).toString('base64url');

let checks = 0;
let failures = 0;
let saved = {};
/** 提到模块级，信号兜底才能把它关掉，避免中断时漏一个 headless Chrome。 */
let activeBrowser = null;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function q1(sql, ...args) { return db.prepare(sql).get(...args); }
function qa(sql, ...args) { return db.prepare(sql).all(...args); }

/* ---------------- Bot API stub ---------------- */
/** Outbound Bot API calls the panel made, in order: `{ method, body }`. */
const sent = [];
const stub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
    const method = String(req.url || '').split('/').filter(Boolean).pop() || '';
    sent.push({ method, body });
    res.setHeader('content-type', 'application/json');
    if (method === 'sendMessage') {
      return res.end(JSON.stringify({ ok: true, result: { message_id: sent.length, chat: { id: body.chat_id } } }));
    }
    res.end(JSON.stringify({ ok: true, result: true }));
  });
});
async function startStub() {
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${stub.address().port}`;
}
const lastSentText = () => String(sent[sent.length - 1]?.body?.text ?? '');

/* ---------------- settings / seed ---------------- */
const settingOf = (key) => q1('select value from SystemSetting where key = ?', key)?.value ?? null;
function upsertSetting(key, value) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, 0)
     on conflict(key) do update set value = excluded.value`,
    key, value,
  );
}
function deleteSetting(key) {
  run('delete from SystemSetting where key = ?', key);
}

function cleanup() {
  for (const name of [USERNAME, NOEMAIL]) {
    const row = q1('select id from User where username = ?', name);
    if (row) {
      run('delete from Session where userId = ?', row.id);
      run('delete from SecurityFlow where userId = ?', row.id);
      run('delete from SecurityChallenge where userId = ?', row.id);
      run('delete from SecurityEvent where userId = ?', row.id);
      run('delete from NotifyLog where userId = ?', row.id);
      run('delete from TelegramBindToken where userId = ?', row.id);
      run('delete from InviteCode where ownerId = ?', row.id);
      run('delete from User where id = ?', row.id);
    }
  }
  run('delete from VerificationCode where email in (?, ?)', EMAIL, CHAT);
  run('delete from User where telegramId = ?', CHAT);
  run('delete from Session where userId not in (select id from User)');
  run('delete from SecurityEvent where userId not in (select id from User)');
  run('delete from SecurityChallenge where userId not in (select id from User)');
}

function seed() {
  cleanup();
  const now = Date.now();
  run(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
    USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD, now, now,
  );
  // No recovery email: the bind wizard must land on its blocked notice.
  run(
    `insert into User (username, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt)
     values (?, ?, ?, 'user', 0, 0, 0, ?, ?)`,
    NOEMAIL, bcrypt.hashSync(NOEMAIL_PASS, 8), NOEMAIL_PASS, now, now,
  );
  return Number(q1('select id from User where username = ?', USERNAME).id);
}

/** Highest VerificationCode id for `target`, used as a freshness baseline. */
const lastCodeId = (target) => Number(q1('select id from VerificationCode where email = ? order by id desc limit 1', target)?.id ?? 0);

/** Post one Bot API update to the real webhook route, like Telegram would. */
async function botUpdate(text, chatId) {
  const res = await fetch(`${BASE}/api/telegram/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET },
    body: JSON.stringify({
      update_id: Math.floor(Math.random() * 1e9),
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: Number(chatId), type: 'private' },
        from: { id: Number(chatId), is_bot: false, first_name: 'UI' },
        text,
      },
    }),
  });
  return { status: res.status };
}

const SECURITY = 'section:has(h2:text-is("身份与恢复"))';
/** The Telegram slab row, found through its own <h3> so the copy stays honest. */
const tgRow = (page) =>
  page.locator(SECURITY).first()
    .locator('xpath=.//div[contains(@class,"group")][.//h3[text()="Telegram"]]');

async function main() {
  const apiBase = await startStub();
  // 先捕获并自愈：库里若是上一次跑测崩溃留下的 stub 配置，当场删掉，
  // 否则残留会被当成"原值"备份再还原，永远洗不掉。
  saved = captureTelegramSettings({ readValue: settingOf, deleteKey: deleteSetting });
  const userId = seed();
  upsertSetting('tg_bot_token', BOT_TOKEN);
  upsertSetting('tg_bot_username', BOT_USERNAME);
  upsertSetting('tg_api_base', apiBase);
  upsertSetting('tg_webhook_secret', WEBHOOK_SECRET);
  fs.mkdirSync(SHOTS, { recursive: true });
  await warmRoutes();
  console.log('seeded user', userId);

  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'] });
  activeBrowser = browser;
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  // Capture the hand-off URL instead of really opening Telegram.
  await page.addInitScript(() => {
    window.__opened = [];
    window.open = (url) => { window.__opened.push(String(url)); return null; };
  });

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));

  const serverErrors = [];
  let expectedFailures = 0;
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 200 && status < 400) return;
    serverErrors.push({ status, url: res.url().replace(BASE, ''), expected: expectedFailures > 0 });
    if (expectedFailures > 0) expectedFailures -= 1;
  });
  const expectFailures = (n) => { expectedFailures += n; };
  let flowPosts = 0;
  page.on('request', (req) => { if (req.url().endsWith('/api/user/security/flows') && req.method() === 'POST') flowPosts += 1; });
  // The single-screen dialog must not reach the network until both proofs are
  // filled, so every submission attempt is counted rather than inferred.
  let bindPosts = 0;
  page.on('request', (req) => { if (req.url().endsWith('/api/user/telegram/bind-link') && req.method() === 'POST') bindPosts += 1; });

  async function signIn(username, password) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(1100);
      await page.locator('#login-username').fill(username);
      await page.locator('#login-password').fill(password);
      await page.locator('button[type=submit]').first().click();
      try {
        await page.waitForURL(/\/user/, { timeout: 25000 });
        return true;
      } catch { /* retry after a dev compile */ }
    }
    return false;
  }
  async function signOut() {
    await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST' }));
    await context.clearCookies();
    await page.waitForTimeout(400);
  }
  /** react-hot-toast stacks newest first; match by text, not position. */
  async function toastShown(text) {
    try {
      await page.locator(`[role=status]:has-text("${text}")`).first().waitFor({ timeout: 30000 });
      return true;
    } catch {
      return false;
    }
  }
  async function gotoSecurity() {
    await page.goto(BASE + '/user/security', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(800);
  }
  /**
   * Warm the flow routes before the browser starts asserting on them. In dev
   * the first hit of a dynamic segment compiles for 3-7s, which used to land
   * mid-wizard and read as a product failure.
   */
  async function warmRoutes() {
    const targets = [
      '/api/user/security/flows',
      '/api/user/security/recovery-channel-challenges',
      '/api/user/security/flows/00000000-0000-0000-0000-000000000000/verify-identity',
      '/api/user/security/flows/00000000-0000-0000-0000-000000000000/send-code',
      '/api/user/security/flows/00000000-0000-0000-0000-000000000000/verify-code',
      '/api/user/security/flows/00000000-0000-0000-0000-000000000000/complete',
      '/api/user/telegram/bind-link',
      '/api/user/telegram/unbind',
    ];
    // Every one of them authenticates first, so an anonymous empty POST only
    // compiles the route and answers 401; no state is touched.
    for (const path of targets) {
      await fetch(BASE + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }).catch(() => undefined);
    }
  }

  /** Wait until `text` shows up in `scope`, then read the whole panel. */
  async function panelText(scope, text, timeoutMs = 30000) {
    await scope.locator(`text=${text}`).first().waitFor({ timeout: timeoutMs }).catch(() => undefined);
    return scope.innerText();
  }

  /** Poll the database for a code newer than `sinceId`; never sample blind. */
  async function waitForNewCode(target, sinceId, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const row = q1('select id, code from VerificationCode where email = ? order by id desc limit 1', target);
      if (row && Number(row.id) > sinceId) return String(row.code);
      if (Date.now() > deadline) return '';
      await page.waitForTimeout(250);
    }
  }

  /** UpField renders `<label for>` next to its `<input id>`, so the label text
   *  is the only stable handle (the code field carries no inputmode). */
  const fieldByLabel = (scope, label) =>
    scope.locator(`xpath=.//label[normalize-space()="${label}"]/following-sibling::input[1]`);

  /** 「添加 Telegram」 sets `dismissible={false}`, so Escape and the scrim are
   *  inert and only the explicit X ends it. Every teardown goes through here so
   *  a regression in that flag fails loudly instead of hanging the next step. */
  async function closeDialog(scope) {
    await scope.locator('button[aria-label="关闭弹窗"]').click();
    await scope.first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
    await page.waitForTimeout(350);
  }

  async function setViewport(width, height) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      if ((await page.evaluate(() => window.innerWidth)) === width) return width;
    }
    return page.evaluate(() => window.innerWidth);
  }

  check('登录成功', await signIn(USERNAME, PASSWORD), page.url());
  await gotoSecurity();

  /* --- 1. the Telegram row before binding --- */
  const row = tgRow(page);
  check('Telegram 行渲染', (await row.count()) === 1, `n=${await row.count()}`);
  const rowText = await row.innerText();
  check('行描述为辅助恢复渠道', rowText.includes('辅助恢复渠道，由 Bot 发送验证码'), rowText.replace(/\n/g, ' ').slice(0, 70));
  check('未绑定时显示 尚未绑定', rowText.includes('尚未绑定'));
  check('未绑定时操作是 添加', rowText.includes('添加') && !rowText.includes('解绑'));
  await page.screenshot({ path: SHOTS + '/01-row-unbound.png' });

  /* --- 2. bind dialog: one screen, both proofs inline (upstream's `et`) --- */
  await row.locator('button:has-text("添加")').click();
  await page.waitForTimeout(900);
  const dialog = page.locator('[role=dialog]:has(h2:text-is("添加 Telegram"))');
  check('添加 Telegram 弹窗打开', (await dialog.count()) === 1);
  const headText = await dialog.innerText();
  check('弹窗描述含 Bot 交接说明', headText.includes('验证当前身份和恢复邮箱，然后在 Telegram Bot 中完成绑定。'));
  check('单屏没有步骤条', !['确认身份', '恢复验证', '完成操作'].some((s) => headText.includes(s)));
  check('单屏没有向导页脚提示', !headText.includes('验证结果不会延长当前会话'));
  check('身份区有密码框', (await dialog.locator('input[type=password]').count()) === 1);
  check('未启用 TOTP 时不要求动态码', (await dialog.locator('label:text-is("动态验证码")').count()) === 0);
  check('恢复邮箱卡有发码按钮', headText.includes('验证恢复邮箱') && headText.includes('发送邮箱验证码'));
  check('发码前按钮还不是重新发送', !headText.includes('重新发送验证码'));
  const cta = dialog.locator('button:has-text("验证并继续")');
  check('页脚主按钮为 验证并继续', (await cta.count()) === 1 && !(await cta.isDisabled()));
  await page.screenshot({ path: SHOTS + '/02-bind-form.png' });

  // Upstream gates both halves in the browser (`requireLoginProof` /
  // `requireRecoveryProof`), so an incomplete form must never hit the network.
  await cta.click();
  check('缺密码时本地拦截', await toastShown('请输入当前密码或使用 Passkey 验证'));
  await dialog.locator('input[type=password]').fill(PASSWORD);
  await cta.click();
  check('缺验证码时本地拦截', await toastShown('请先验证当前邮箱'));
  check('本地拦截期间不发请求', bindPosts === 0, `posts=${bindPosts}`);

  /* --- 3. send the email code, then submit both proofs in one shot --- */
  const codeBefore = lastCodeId(EMAIL);
  await dialog.locator('button:has-text("发送邮箱验证码")').click();
  // The toast fires once the response lands, which is after the row commits,
  // so it is the reliable gate and the DB read that follows can only succeed.
  check('发码 toast 指明邮箱渠道', await toastShown('验证码已发送到邮箱'));
  const code = await waitForNewCode(EMAIL, codeBefore);
  check('邮箱验证码已入库', /^\d{6}$/.test(code), code);
  check('发码后按钮变重新发送', (await dialog.innerText()).includes('重新发送验证码'));
  const codeField = fieldByLabel(dialog, '邮箱验证码');
  check('发码后验证码框可用', !(await codeField.isDisabled()));
  // The dialog posts `current_*`, so the challenge it minted has to be the
  // `recovery_channel_change` one, still unspent and with no attempts burned.
  const challengeRow = () =>
    q1(
      `select id, channel, purpose, attempts, consumedAt from SecurityChallenge
       where userId = ? and purpose = 'recovery_channel_change' order by createdAt desc limit 1`,
      userId,
    ) ?? null;
  const issued = challengeRow();
  check('挑战行按 recovery_channel_change 落库',
    Boolean(issued) && issued.channel === 'email' && issued.attempts === 0 && issued.consumedAt === null,
    issued ? `ch=${issued.channel} att=${issued.attempts}` : '(missing)');

  // A wrong password is caught by the login half, which upstream checks first:
  // the emailed code must survive so the user can simply retype the password.
  expectFailures(1); // bind-link -> 400 on purpose
  await dialog.locator('input[type=password]').fill('wrong-password');
  await codeField.fill(code);
  await cta.click();
  check('密码错误被拒并提示', await toastShown('当前密码不正确'));
  check('密码错误后仍是同一屏', (await dialog.locator('input[type=password]').count()) === 1
    && (await dialog.locator('button:has-text("验证并继续")').count()) === 1);
  check('密码错误没有消耗验证码', (() => {
    const now = challengeRow();
    return Boolean(now) && now.attempts === 0 && now.consumedAt === null;
  })());

  expectFailures(1); // bind-link -> 400 on purpose
  await dialog.locator('input[type=password]').fill(PASSWORD);
  await codeField.fill('000000');
  await cta.click();
  check('错误验证码被拒并提示', await toastShown('验证码不正确'));
  check('验证码错误后仍可重新发送', (await dialog.locator('button:has-text("重新发送验证码")').count()) === 1);
  check('验证码错误只记一次尝试', challengeRow()?.attempts === 1, `att=${challengeRow()?.attempts}`);

  await codeField.fill(code);
  await cta.click();
  check('两段证明都通过后提示可以打开 Bot', await toastShown('验证完成，可以打开 Telegram Bot'));

  /* --- 4. hand-off: same screen, only the footer button swaps --- */
  await dialog.locator('text=网页验证已完成').first().waitFor({ timeout: 30000 });
  const actionText = await dialog.innerText();
  check('成功提示引导去 Telegram', actionText.includes('网页验证已完成。请在 Telegram 中完成绑定，然后返回本页刷新。'));
  check('成功后没有变成多步向导', !['确认身份', '恢复验证', '完成操作'].some((s) => actionText.includes(s)));
  const openBtn = dialog.locator('button:has-text("打开 Telegram")');
  check('页脚按钮换成 打开 Telegram', (await openBtn.count()) === 1 && !(await openBtn.isDisabled()));
  check('验证并继续 已被替换', (await dialog.locator('button:has-text("验证并继续")').count()) === 0);
  check('验证码已被消耗', Boolean(challengeRow()?.consumedAt));
  // Same for the row: poll the database until the token is committed.
  let tokenRow = null;
  for (let attempt = 0; attempt < 40 && !tokenRow; attempt += 1) {
    tokenRow = q1('select id, tokenHash, chatId, consumedAt, expiresAt from TelegramBindToken where userId = ?', userId) ?? null;
    if (!tokenRow) await page.waitForTimeout(300);
  }
  check('绑定令牌已落库且未使用', Boolean(tokenRow) && tokenRow.chatId === null && tokenRow.consumedAt === null);
  const ttl = tokenRow ? (new Date(tokenRow.expiresAt).getTime() - Date.now()) / 1000 : -1;
  check('令牌 10 分钟后过期', Math.abs(ttl - 600) < 60, `ttl=${Math.round(ttl)}s`);
  await page.screenshot({ path: SHOTS + '/03-handoff.png' });

  await openBtn.click();
  await page.waitForTimeout(700);
  const opened = await page.evaluate(() => window.__opened);
  check('点击后打开 Telegram 深链', opened.length === 1 && opened[0].startsWith(`https://t.me/${BOT_USERNAME}?start=bind`), opened[0] ?? '(none)');
  const token = String(opened[0] ?? '').replace(/^.*start=bind/, '');
  check('深链令牌与库中摘要一致',
    token.length > 16 && Boolean(tokenRow)
      && crypto.createHash('sha256').update(`tg-bind:${token}`).digest('hex') === tokenRow.tokenHash,
    `len=${token.length}`);

  /* --- 5. redeem through the real webhook, then refresh in the UI --- */
  const webhook = await botUpdate(`/start bind${token}`, CHAT);
  check('webhook 接受绑定更新', webhook.status === 200, `status=${webhook.status}`);
  check('Bot 回执绑定成功', lastSentText().includes('绑定成功') && lastSentText().includes(USERNAME), lastSentText().slice(0, 70));
  check('telegramId 已写入库', q1('select telegramId from User where id = ?', userId).telegramId === CHAT);
  check('令牌已标记为已用',
    Boolean(tokenRow) && Boolean(q1('select consumedAt from TelegramBindToken where id = ?', tokenRow.id)?.consumedAt));

  // Upstream's single-screen dialog has no "refresh state" button: the bot's
  // write lands behind our back, so closing the dialog is what re-reads the
  // profile (`closeTelegramDialog` -> `loadUser`) and repaints the row.
  await dialog.locator('button[aria-label="关闭弹窗"]').click();
  await dialog.first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
  check('点 X 关闭弹窗', (await dialog.count()) === 0);
  // Closing kicks off the profile reload; wait for the bound row rather than
  // sampling a fixed timeout.
  await row.locator('text=解绑').first().waitFor({ timeout: 20000 }).catch(() => undefined);
  const boundText = await row.innerText();
  check('关闭后卡片重新拉取到绑定状态', boundText.includes(`ID ${CHAT}`), boundText.replace(/\n/g, ' ').slice(0, 70));
  check('绑定后操作变为 解绑', boundText.includes('解绑'));
  await page.screenshot({ path: SHOTS + '/04-bound.png' });

  /* --- 6. unbind wizard --- */
  await row.locator('button:has-text("解绑")').click();
  await page.waitForTimeout(900);
  const unbindDialog = page.locator('[role=dialog]:has(h2:text-is("解绑 Telegram"))');
  check('解绑弹窗打开', (await unbindDialog.count()) === 1);
  check('解绑弹窗描述一致', (await unbindDialog.innerText()).includes('依次验证当前身份和恢复邮箱，再确认解绑。'));
  check('解绑也从身份步开始', (await unbindDialog.locator('input[type=password]').count()) === 1);
  await unbindDialog.locator('input[type=password]').fill(PASSWORD);
  await unbindDialog.locator('button:has-text("继续")').click();
  await panelText(unbindDialog, '当前登录身份已确认');
  check('解绑恢复步只给邮箱渠道（被解绑渠道不能自证）',
    (await unbindDialog.locator('button[aria-pressed]').count()) === 1,
    `n=${await unbindDialog.locator('button[aria-pressed]').count()}`);
  const unbindBefore = lastCodeId(EMAIL);
  await unbindDialog.locator('button:has-text("发送验证码")').click();
  check('解绑发码 toast', await toastShown('验证码已发送到邮箱'));
  const unbindCode = await waitForNewCode(EMAIL, unbindBefore);
  check('解绑验证码已入库', /^\d{6}$/.test(unbindCode), unbindCode);
  check('解绑发码没有走 Bot', sent.filter((s) => s.method === 'sendMessage').every((s) => s.body.chat_id !== EMAIL));
  await fieldByLabel(unbindDialog, '恢复渠道验证码').fill(unbindCode);
  await unbindDialog.locator('button:has-text("继续")').click();
  const unbindAction = await panelText(unbindDialog, 'Telegram 解绑后将不能再用于密码找回或安全验证');
  check('解绑确认步有危险警示', unbindAction.includes('Telegram 解绑后将不能再用于密码找回或安全验证。你可以稍后重新添加。'));
  const destructive = unbindDialog.locator('button:has-text("解绑 Telegram")');
  const dClass = String(await destructive.getAttribute('class') ?? '');
  const dVariant = String(await destructive.getAttribute('data-variant') ?? '');
  // `--destructive` resolves to oklch(), which computed style returns verbatim;
  // round-trip it through a 1x1 canvas to get rgb channels.
  const dBg = await destructive.evaluate((n) => {
    const cv = document.createElement('canvas');
    cv.width = 1; cv.height = 1;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.fillStyle = getComputedStyle(n).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return { rgb: [d[0], d[1], d[2]], alpha: d[3] };
  });
  const [dR, dG, dB] = dBg.rgb;
  const redDominant = dBg.alpha > 0 && dR > dG + 40 && dR > dB + 40;
  check('确认按钮为危险样式', (await destructive.count()) === 1 && (dVariant === 'destructive' || /destructive|bg-red/.test(dClass) || redDominant), `${dClass.slice(0, 60)} variant=${dVariant} bg=rgb(${dBg.rgb.join(',')})`);
  await page.screenshot({ path: SHOTS + '/05-unbind-confirm.png' });

  await destructive.click();
  check('解绑成功 toast', await toastShown('Telegram 已解绑'));
  await unbindDialog.first().waitFor({ state: 'detached', timeout: 15000 }).catch(() => undefined);
  check('解绑后弹窗关闭', (await unbindDialog.count()) === 0);
  check('telegramId 已清空', q1('select telegramId from User where id = ?', userId).telegramId === null);
  check('待用绑定令牌已清零', qa('select id from TelegramBindToken where userId = ?', userId).length === 0);
  await page.waitForTimeout(500);
  check('行回到 尚未绑定 / 添加', (await row.innerText()).includes('尚未绑定'));

  /* --- 7. blocked state: no recovery email --- */
  await signOut();
  check('无邮箱账号登录成功', await signIn(NOEMAIL, NOEMAIL_PASS), page.url());
  await gotoSecurity();
  const before = flowPosts;
  await tgRow(page).locator('button:has-text("添加")').click();
  await page.waitForTimeout(1200);
  const blocked = page.locator('[role=dialog]:has(h2:text-is("添加 Telegram"))');
  check('无邮箱时直接给出阻塞提示', (await blocked.count()) === 1 && (await blocked.innerText()).includes('请先绑定邮箱，再添加 Telegram。'));
  check('阻塞态不发流程请求', flowPosts === before, `posts=${flowPosts - before}`);
  check('阻塞态没有身份表单', (await blocked.locator('input[type=password]').count()) === 0);
  check('阻塞态没有步骤条', !(await blocked.innerText()).includes('确认身份'));
  check('阻塞态没有页脚按钮', (await blocked.locator('[data-slot=dialog-footer] button').count()) === 0);
  await page.screenshot({ path: SHOTS + '/06-blocked.png' });
  // Upstream pins this dialog shut (`onEscapeKeyDown` preventDefault) so a
  // half-finished proof cannot be dropped by an accidental keypress or by
  // clicking the scrim; only the X ends it.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  check('Esc 不能关闭（与上游一致）', (await blocked.count()) === 1);
  await page.mouse.click(12, 12);
  await page.waitForTimeout(500);
  check('点遮罩不能关闭（与上游一致）', (await blocked.count()) === 1);
  await closeDialog(blocked);
  check('点 X 关闭阻塞弹窗', (await blocked.count()) === 0);

  /* --- 8. both themes, dialog included --- */
  await signOut();
  check('重新登录主账号', await signIn(USERNAME, PASSWORD), page.url());
  const sampleColors = () =>
    page.evaluate(() => {
      const cv = document.createElement('canvas');
      cv.width = 1; cv.height = 1;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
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
      const out = [];
      for (const el of document.querySelectorAll('main *, main, [role=dialog] *, [role=dialog]')) {
        const text = el.textContent?.trim();
        if (!text || el.children.length > 0) continue;
        // Solid buttons intentionally paint `--primary-foreground` on
        // `--primary`, so their text reads "inverted" relative to the theme.
        const inButton = Boolean(el.closest('[data-slot=button]'));
        const fg = parse(getComputedStyle(el).color);
        if (!fg) continue;
        const a = fg[3] / 255;
        const bg = bgOf(el);
        const mixed = [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a));
        const bgLum = (0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]) / 255;
        const lum = (0.299 * mixed[0] + 0.587 * mixed[1] + 0.114 * mixed[2]) / 255;
        out.push({ text: text.slice(0, 30), lum, bgLum, rgb: mixed.map(Math.round), inButton });
      }
      return out;
    });

  const contrastProblems = [];
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await gotoSecurity();
    await page.waitForTimeout(900);
    check(`${theme} 主题已应用`, (await page.evaluate(() => document.documentElement.className)).includes(theme));
    await row.locator('button:has-text("添加")').click();
    await page.waitForTimeout(1000);
    const samples = await sampleColors();
    check(`${theme} 主题下扫描到文字节点`, samples.length > 20, `nodes=${samples.length}`);
    const bad = samples
      .filter((s) => {
        const diff = s.lum - s.bgLum;
        const inverted = theme === 'dark' ? diff < -0.06 : diff > 0.06;
        // Solid buttons paint primary-foreground on primary: the text is meant
        // to be inverted, and anything with a wide gap stays readable.
        if (s.inButton && Math.abs(diff) >= 0.4) return false;
        return inverted || Math.abs(diff) < 0.2;
      })
      .slice(0, 8)
      .map((s) => `${theme} ${s.text} lum=${s.lum.toFixed(2)} bg=${s.bgLum.toFixed(2)} rgb(${s.rgb.join(',')})`);
    if (bad.length) contrastProblems.push(bad.join(' | '));
    await page.screenshot({ path: `${SHOTS}/07-${theme}-dialog.png` });
    await closeDialog(page.locator('[role=dialog]:has(h2:text-is("添加 Telegram"))'));
  }
  check('两种主题下文字都与背景有足够对比', contrastProblems.length === 0, contrastProblems.join(' ;; '));

  /* --- 9. responsive: mobile / tablet / desktop --- */
  for (const [w, h, label] of [[390, 844, 'mobile'], [834, 1112, 'tablet'], [1440, 950, 'desktop']]) {
    check(`${label} 视口已生效`, (await setViewport(w, h)) === w);
    await gotoSecurity();
    await page.waitForTimeout(1000);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${label}(${w}px) 无横向溢出`, overflow <= 1, `overflow=${overflow}`);
    await row.locator('button:has-text("添加")').click();
    await page.waitForTimeout(1000);
    const dlg = page.locator('[role=dialog]:has(h2:text-is("添加 Telegram"))');
    const box = await dlg.boundingBox();
    check(`${label}(${w}px) 弹窗在视口内`, Boolean(box) && box.width <= w && box.x >= -1, `w=${Math.round(box?.width ?? -1)} x=${Math.round(box?.x ?? -1)}`);
    check(`${label}(${w}px) 弹窗不超屏高`, Boolean(box) && box.height <= h, `h=${Math.round(box?.height ?? -1)}`);
    // The single screen's only footer action; `has-text("继续")` alone would
    // also match 「重新发送验证码」-adjacent copy in a future layout change.
    const cta9 = dlg.locator('button:has-text("验证并继续")').first();
    check(`${label}(${w}px) 主按钮文案为 验证并继续`, (await dlg.locator('button:has-text("验证并继续")').count()) === 1);
    const ctaBox = await cta9.boundingBox();
    check(`${label}(${w}px) 主按钮可见`, Boolean(ctaBox) && ctaBox.y + ctaBox.height <= h + 1, `y=${Math.round(ctaBox?.y ?? -1)}`);
    const clipped = await page.evaluate(() => {
      const inner = window.innerWidth;
      return [...document.querySelectorAll('[role=dialog] *')]
        .map((n) => ({ n, r: n.getBoundingClientRect() }))
        .filter((e) => e.r.width > inner + 1 || e.r.right > inner + 1)
        .slice(0, 4)
        .map((e) => `${e.n.tagName}.${String(e.n.className).slice(0, 30)}=${Math.round(e.r.width)}`);
    });
    check(`${label}(${w}px) 弹窗内无超宽内容`, clipped.length === 0, clipped.join(' '));
    await page.screenshot({ path: `${SHOTS}/08-${label}.png` });
    await closeDialog(dlg);
  }

  /* --- 10. response ledger + console gate --- */
  const DELIBERATE = [
    (e) => /\/verify-identity$/.test(e.url) && e.status === 400,
    (e) => /\/verify-code$/.test(e.url) && e.status === 400,
    // 「添加 Telegram」 posts both proofs in one shot, so a wrong password or a
    // wrong emailed code surfaces as a 400 on bind-link rather than on the
    // wizard's per-step endpoints.
    (e) => /\/telegram\/bind-link$/.test(e.url) && e.status === 400,
    (e) => /^\/api\/user\//.test(e.url) && e.status === 401,
    (e) => e.url === '/api/auth/me' && e.status === 401,
  ];
  const unexpected = serverErrors.filter((e) => !DELIBERATE.some((t) => t(e)));
  check('没有意外失败的服务端响应', unexpected.length === 0,
    unexpected.slice(0, 4).map((e) => `${e.status} ${e.url}`).join(' | '));
  // Two rejected in the browser (section 2) plus three that really posted:
  // wrong password, wrong emailed code, and the successful pair.
  check('本地拦截没有打到服务端，三次提交都发了请求', bindPosts === 3, `posts=${bindPosts}`);
  check('故意制造的失败都真的发生了', expectedFailures === 0, `remaining=${expectedFailures}`);
  const noise = consoleErrors.filter((e) => !/Failed to load resource|favicon|net::ERR|hydrat/i.test(e));
  check('浏览器控制台无未预期错误', noise.length === 0, noise.slice(0, 3).join(' | '));

  await browser.close();
  activeBrowser = null;
  console.log(`\n${checks - failures}/${checks} passed  (screenshots: ${SHOTS})`);
  return failures === 0 ? 0 : 1;
}

/** 幂等：信号兜底与正常结束路径都可能调用。 */
let restoreDone = false;
function restore() {
  if (restoreDone) return;
  restoreDone = true;
  for (const [key, value] of Object.entries(saved)) {
    if (value === null) deleteSetting(key);
    else upsertSetting(key, value);
  }
  cleanup();
  run('delete from NotifyLog where userId not in (select id from User)');
  stub.close();
  console.log('cleanup done');
}

// 信号 / 退出兜底：被打断时也要还原设置并关掉浏览器。
installTelegramSettingsGuards(restore, {
  asyncTeardown: async () => { if (activeBrowser) await activeBrowser.close().catch(() => {}); },
});

main()
  .then((code) => { restore(); process.exit(code); })
  .catch((error) => { console.error('UI check crashed:', error); restore(); process.exit(1); });
