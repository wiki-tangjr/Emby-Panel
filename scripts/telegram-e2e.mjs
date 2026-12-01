/**
 * Telegram recovery-channel E2E: bot deep-link binding, Telegram-delivered
 * security codes, and the unbind flow.
 *
 * A throwaway Bot API stub runs on 127.0.0.1 and is registered through
 * `tg_api_base`, so every outbound `sendMessage` is captured instead of hitting
 * Telegram. Inbound updates are posted to the real `/api/telegram/webhook`
 * route, which means the webhook secret check, deep-link redemption and reply
 * delivery are all exercised end to end. Verification codes are read from the
 * retained `VerificationCode` rows. Every seeded row and setting is restored.
 *
 * Requires a dev server on 127.0.0.1:5001. No browser, no admin token.
 */
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  captureTelegramSettings,
  installTelegramSettingsGuards,
} from './lib/telegram-settings.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
// The dev server writes concurrently; without a busy timeout SQLite throws
// `database is locked` instead of waiting, which made runs flaky.
db.exec('PRAGMA busy_timeout = 15000');

const USERNAME = 'zz-tg-e2e';
const PASS = 'TgPass123!';
const EMAIL = 'zz-tg-e2e@t.local';
const CHAT_A = '990001';
const CHAT_B = '990002';
const BOT_USERNAME = 'zz_e2e_bot';
const BOT_TOKEN = `1:${crypto.randomBytes(12).toString('hex')}`;
const WEBHOOK_SECRET = crypto.randomBytes(16).toString('base64url');

let checks = 0;
let failures = 0;
/** Settings this script owns; hoisted so cleanup runs even if `main` throws early. */
let saved = {};
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
/** Retry a statement while another writer holds the lock. */
function withLockRetry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      if (error?.code !== 'ERR_SQLITE_ERROR' || error?.errcode !== 5 || attempt > 8) throw error;
      console.log(`retry(${attempt}) ${label}: ${error.errstr}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * attempt);
    }
  }
}
function run(sql, ...args) { return withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args)); }
function q1(sql, ...args) { return withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args)); }
function qa(sql, ...args) { return withLockRetry(sql.slice(0, 40), () => db.prepare(sql).all(...args)); }

/* ---------------- Bot API stub ---------------- */
/** Outbound calls the panel made, in order: `{ method, body }`. */
const sent = [];
let failNextSend = false;
let webhookUrl = '';

const stub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
    const method = String(req.url || '').split('/').filter(Boolean).pop() || '';
    sent.push({ method, body, url: req.url });
    res.setHeader('content-type', 'application/json');

    if (method === 'setWebhook') {
      webhookUrl = String(body.url || '');
      return res.end(JSON.stringify({ ok: true, result: true }));
    }
    if (method === 'getWebhookInfo') {
      return res.end(JSON.stringify({ ok: true, result: { url: webhookUrl, pending_update_count: 0 } }));
    }
    if (method === 'sendMessage') {
      if (failNextSend) {
        failNextSend = false;
        return res.end(JSON.stringify({ ok: false, description: 'Bad Gateway: stub transport failure' }));
      }
      return res.end(JSON.stringify({ ok: true, result: { message_id: sent.length, chat: { id: body.chat_id } } }));
    }
    res.end(JSON.stringify({ ok: true, result: true }));
  });
});

async function startStub() {
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${stub.address().port}`;
}

/* ---------------- settings ---------------- */
function settingOf(key) {
  const row = q1('select value from SystemSetting where key = ?', key);
  return row ? row.value : null;
}
function upsertSetting(key, value) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, 0)
     on conflict(key) do update set value = excluded.value`,
    key, value,
  );
}

/* ---------------- http helpers ---------------- */
let token = '';
async function call(p, { method = 'GET', body, headers } = {}) {
  const h = { ...(headers || {}) };
  if (token) h.cookie = `token=${token}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(BASE + p, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  let cookieToken = '';
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) cookieToken = pair.split('=').slice(1).join('=');
  }
  return { status: res.status, cookieToken };
}
const errOf = (res) => res.data?.error || res.data?.msg || '';
const flowPath = (id) => `/api/user/security/flows/${id}`;

function latestCode(target) {
  const row = q1('select code from VerificationCode where email = ? order by id desc limit 1', target);
  return row ? String(row.code) : '';
}

/** Post one Bot API update to the real webhook route. */
async function botUpdate(text, chatId, { secret = WEBHOOK_SECRET } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (secret) headers['x-telegram-bot-api-secret-token'] = secret;
  const res = await fetch(`${BASE}/api/telegram/webhook`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      update_id: Math.floor(Math.random() * 1e9),
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: Number(chatId), type: 'private' },
        from: { id: Number(chatId), is_bot: false, first_name: 'E2E' },
        text,
      },
    }),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

async function openFlow(purpose) {
  const res = await call('/api/user/security/flows', { method: 'POST', body: { purpose } });
  if (res.status !== 200 || !res.data?.data?.flow_id) {
    throw new Error(`open ${purpose} failed: ${res.status} ${JSON.stringify(res.data).slice(0, 300)}`);
  }
  return res.data.data;
}

/**
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A dev server recompiling mid-request answers an HTML error page, not JSON. */
async function callWithCompileRetry(p, options, attempts = 4) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await call(p, options);
    const isHtml = typeof res.data === 'string' && res.data.startsWith('<!DOCTYPE html');
    if (!isHtml || attempt >= attempts) return res;
    console.log(`retry(${attempt}) ${p}: dev server recompiling`);
    await sleep(1200 * attempt);
  }
}

/**
 * Mint the inline recovery-email code the 「添加 Telegram」 dialog asks for.
 * Upstream drives that dialog with `recovery-channel-challenges` under purpose
 * `recovery_channel_change`, not with the flow wizard.
 */
async function bindChallenge(channel = 'email', purpose = 'recovery_channel_change') {
  const res = await callWithCompileRetry('/api/user/security/recovery-channel-challenges', {
    method: 'POST',
    body: { channel, purpose },
  });
  if (res.status !== 200 || !res.data?.data?.challenge_id) {
    throw new Error(`challenge ${purpose} failed: ${res.status} ${JSON.stringify(res.data).slice(0, 300)}`);
  }
  return res.data.data;
}

/* ---------------- seed / cleanup ---------------- */
function cleanupUser() {
  const ids = qa("select id from User where username like 'zz-tg-%'").map((r) => Number(r.id));
  for (const id of ids) {
    run('delete from SecurityFlow where userId = ?', id);
    run('delete from SecurityChallenge where userId = ?', id);
    run('delete from SecurityEvent where userId = ?', id);
    run('delete from NotifyLog where userId = ?', id);
    run('delete from TelegramBindToken where userId = ?', id);
    run('delete from InviteCode where ownerId = ?', id);
  }
  run("delete from User where username like 'zz-tg-%'");
  run('delete from VerificationCode where email in (?, ?, ?)', EMAIL, CHAT_A, CHAT_B);
  run("delete from User where telegramId in (?, ?)", CHAT_A, CHAT_B);
}

function deleteSetting(key) {
  run('delete from SystemSetting where key = ?', key);
}

/** 把 4 个 tg_* 键还原成跑测之前的状态；null 表示删除该键。 */
function restoreSettings() {
  for (const [key, value] of Object.entries(saved)) {
    if (value === null) deleteSetting(key);
    else upsertSetting(key, value);
  }
}

async function main() {
  const apiBase = await startStub();
  // 先捕获并自愈：若库里是上一次跑测崩溃留下的 stub 配置，这里会当场删掉，
  // 否则残留会被当成"原值"备份再还原，永远洗不掉。
  saved = captureTelegramSettings({ readValue: settingOf, deleteKey: deleteSetting });
  cleanupUser();

  upsertSetting('tg_bot_token', BOT_TOKEN);
  upsertSetting('tg_bot_username', BOT_USERNAME);
  upsertSetting('tg_api_base', apiBase);
  upsertSetting('tg_webhook_secret', WEBHOOK_SECRET);

  run(
    `insert into User (username, email, password, role, balance, commissionBalance, autoRenew, createdAt, updatedAt)
     values (?, ?, ?, 'user', 0, 0, 0, strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    USERNAME, EMAIL, await bcrypt.hash(PASS, 8),
  );
  const userId = Number(q1('select id from User where username = ?', USERNAME).id);

  /* --- 0. transport + authz --- */
  const probe = await call('/api/telegram/webhook');
  check('webhook GET 健康探针 ok', probe.status === 200 && probe.data.ok === true && probe.data.configured === true, JSON.stringify(probe.data));

  const anonBind = await fetch(`${BASE}/api/user/telegram/bind-link`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'x' }),
  });
  check('未登录取绑定链接 401', anonBind.status === 401, `status=${anonBind.status}`);
  const anonUnbind = await fetch(`${BASE}/api/user/telegram/unbind`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flow_id: 'x' }),
  });
  check('未登录解绑 401', anonUnbind.status === 401, `status=${anonUnbind.status}`);

  token = (await login(USERNAME, PASS)).cookieToken;
  check('登录成功', Boolean(token));

  const bindNoFlow = await call('/api/user/telegram/bind-link', { method: 'POST', body: {} });
  check('缺密码取链接 400', bindNoFlow.status === 400 && errOf(bindNoFlow) === '请输入当前密码或使用 Passkey 验证', errOf(bindNoFlow));

  /* --- 1. bind: flow prerequisites --- */
  const meBefore = await call('/api/auth/me');
  check('绑定前 recovery_channels 只有邮箱', JSON.stringify(meBefore.data.user.recovery_channels) === '["email"]', JSON.stringify(meBefore.data.user.recovery_channels));

  const noEmailUser = 'zz-tg-noemail';
  run(
    `insert into User (username, email, password, role, balance, commissionBalance, autoRenew, createdAt, updatedAt)
     values (?, null, ?, 'user', 0, 0, 0, strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    noEmailUser, await bcrypt.hash(PASS, 8),
  );
  const mine = token;
  token = (await login(noEmailUser, PASS)).cookieToken;
  const bindNoEmail = await call('/api/user/telegram/bind-link', { method: 'POST', body: { password: PASS } });
  check('未绑邮箱取绑定链接被拒', bindNoEmail.status === 400 && errOf(bindNoEmail) === '请先绑定邮箱，再添加 Telegram。', errOf(bindNoEmail));
  token = mine;

  const unbindNotBound = await call('/api/user/security/flows', { method: 'POST', body: { purpose: 'telegram_unbind' } });
  check('未绑定时开 telegram_unbind 被拒', unbindNotBound.status === 400 && errOf(unbindNotBound) === '尚未绑定 Telegram', errOf(unbindNotBound));

  /* --- 2. bind: inline proof + recovery email code -> deep link --- */
  sent.length = 0;
  const challenge = await bindChallenge();
  check('添加 Telegram 邮箱发码成功', challenge.channel === 'email', JSON.stringify(challenge));
  check('邮箱发码不走 Bot API', sent.length === 0, `sent=${sent.length}`);
  check('邮箱验证码已留存', /^\d{6}$/.test(latestCode(EMAIL)), latestCode(EMAIL));
  const masked = challenge.masked_target;
  check('邮箱掩码不泄露全文', masked.includes('***') && !masked.includes(EMAIL), masked);

  const proofOf = (over = {}) => ({
    password: PASS,
    current_challenge_id: challenge.challenge_id,
    current_channel: 'email',
    current_code: latestCode(EMAIL),
    ...over,
  });

  const badProof = await call('/api/user/telegram/bind-link', { method: 'POST', body: proofOf({ password: 'nope' }) });
  check('绑定错密码被拒', badProof.status === 400 && errOf(badProof) === '当前密码不正确', errOf(badProof));
  check(
    '错密码不消耗验证码',
    q1('select id from SecurityChallenge where id = ? and consumedAt is null', challenge.challenge_id) !== undefined,
  );

  const noCode = await call('/api/user/telegram/bind-link', { method: 'POST', body: { password: PASS } });
  check('缺验证码取链接被拒', noCode.status === 400 && errOf(noCode) === '请先发送验证码', errOf(noCode));

  const badCode = await call('/api/user/telegram/bind-link', { method: 'POST', body: proofOf({ current_code: '000000' }) });
  check('错误邮箱验证码被拒', badCode.status === 400 && errOf(badCode).includes('验证码不正确'), errOf(badCode));

  const wrongChannel = await call('/api/user/telegram/bind-link', { method: 'POST', body: proofOf({ current_channel: 'telegram' }) });
  check('渠道不符的验证码被拒', wrongChannel.status === 400 && errOf(wrongChannel) === '无效的恢复渠道', errOf(wrongChannel));

  // A code minted for another purpose must never unlock binding.
  const otherPurpose = await call('/api/user/security/recovery-channel-challenges', {
    method: 'POST',
    body: { channel: 'email', purpose: 'passkey_unbind' },
  });
  check('其他用途发码成功', otherPurpose.status === 200 && Boolean(otherPurpose.data.data.challenge_id), errOf(otherPurpose));
  const crossPurpose = await call('/api/user/telegram/bind-link', {
    method: 'POST',
    body: proofOf({ current_challenge_id: otherPurpose.data.data.challenge_id }),
  });
  check(
    '跨用途验证码不能用于绑定',
    crossPurpose.status === 400 && errOf(crossPurpose) === '验证码已失效，请重新发送',
    errOf(crossPurpose),
  );
  // The bind-purpose code is still live after the rejected attempts above.
  challenge.challenge_id = (await bindChallenge()).challenge_id;

  const emailCode = latestCode(EMAIL);
  let r = await call('/api/user/telegram/bind-link', { method: 'POST', body: proofOf({ current_code: emailCode }) });
  check('取绑定链接成功', r.status === 200 && Boolean(r.data.data.token), errOf(r));
  const link = r.data.data;
  check('深链格式正确', link.bind_url === `https://t.me/${BOT_USERNAME}?start=bind${link.token}`, link.bind_url);
  check('链接 10 分钟内有效', new Date(link.expires_at).getTime() - Date.now() > 9 * 60 * 1000);
  const digest = crypto.createHash('sha256').update(`tg-bind:${link.token}`).digest('hex');
  check(
    '库内只存摘要不存明文',
    q1('select id from TelegramBindToken where tokenHash = ?', digest) !== undefined &&
      qa('select tokenHash from TelegramBindToken').every((row) => row.tokenHash.length === 64) &&
      JSON.stringify(q1('select * from TelegramBindToken where tokenHash = ?', digest)).includes(link.token) === false,
  );
  check('已用邮箱验证码被清除', q1('select id from VerificationCode where email = ? and code = ?', EMAIL, emailCode) === undefined);
  check(
    '已用 challenge 被标记消费',
    q1('select consumedAt from SecurityChallenge where id = ?', challenge.challenge_id)?.consumedAt !== null,
  );
  check(
    '取链接写入安全事件',
    q1("select id from SecurityEvent where userId = ? and action = 'telegram_bind_link'", userId) !== undefined,
  );

  const secondLink = await call('/api/user/telegram/bind-link', { method: 'POST', body: proofOf({ current_code: emailCode }) });
  check('同一验证码不能二次取链接', secondLink.status === 400 && errOf(secondLink) === '验证码已失效，请重新发送', errOf(secondLink));

  /* --- 3. webhook secret gate --- */
  sent.length = 0;
  const noSecret = await botUpdate(`/start bind${link.token}`, CHAT_A, { secret: '' });
  check('缺密钥的回调被拒', noSecret.status === 200 && noSecret.data.ok === false, JSON.stringify(noSecret.data));
  const badSecret = await botUpdate(`/start bind${link.token}`, CHAT_A, { secret: 'wrong-secret' });
  check('错误密钥的回调被拒', badSecret.status === 200 && badSecret.data.ok === false, JSON.stringify(badSecret.data));
  check('被拒的回调不发消息', sent.length === 0, `sent=${sent.length}`);
  check('被拒后 telegramId 仍为空', q1('select telegramId from User where id = ?', userId).telegramId === null);

  /* --- 4. deep link redemption --- */
  sent.length = 0;
  const bound = await botUpdate(`/start bind${link.token}`, CHAT_A);
  check('绑定回调 200 ok', bound.status === 200 && bound.data.ok === true, JSON.stringify(bound.data));
  check('机器人收到回复', sent.length === 1 && sent[0].method === 'sendMessage', JSON.stringify(sent[0] ?? null));
  check('回复发到正确 chat', String(sent[0]?.body?.chat_id) === CHAT_A, String(sent[0]?.body?.chat_id));
  check('回复文案含绑定成功', String(sent[0]?.body?.text ?? '').includes('绑定成功'), String(sent[0]?.body?.text ?? '').slice(0, 60));
  check('回复文案含用户名', String(sent[0]?.body?.text ?? '').includes(USERNAME));
  check('Bot API 走自建代理地址', String(sent[0]?.url ?? '').startsWith(`/bot${BOT_TOKEN}/`), String(sent[0]?.url));
  check('telegramId 已写入', q1('select telegramId from User where id = ?', userId).telegramId === CHAT_A);
  check('令牌已消耗', q1('select consumedAt from TelegramBindToken where userId = ?', userId).consumedAt !== null);

  const replay = await botUpdate(`/start bind${link.token}`, CHAT_B);
  check('同一链接重放被拒', replay.status === 200 && String(sent[sent.length - 1]?.body?.text ?? '').includes('绑定链接无效或已失效'), String(sent[sent.length - 1]?.body?.text ?? ''));
  check('重放没有抢占绑定', q1('select telegramId from User where id = ?', userId).telegramId === CHAT_A);

  const garbage = await botUpdate('/start bind!!!not-a-token!!!', CHAT_B);
  check('非法深链参数被拒', garbage.status === 200 && String(sent[sent.length - 1]?.body?.text ?? '').includes('绑定链接无效或已失效'));

  const boundChallenge = await bindChallenge();
  const again = await call('/api/user/telegram/bind-link', {
    method: 'POST',
    body: {
      password: PASS,
      current_challenge_id: boundChallenge.challenge_id,
      current_channel: 'email',
      current_code: latestCode(EMAIL),
    },
  });
  check('已绑定后再取链接被拒', again.status === 400 && errOf(again) === 'Telegram 已绑定，请先解绑后再重新添加', errOf(again));

  /* --- 5. profile API can no longer set the channel directly --- */
  const profileWrite = await call('/api/auth/profile', { method: 'PUT', body: { telegramId: CHAT_B } });
  check('profile 接口拒绝直接改 telegramId', profileWrite.status === 400 && errOf(profileWrite).includes('账户安全'), errOf(profileWrite));
  check('profile 拒绝后绑定未变', q1('select telegramId from User where id = ?', userId).telegramId === CHAT_A);

  /* --- 6. Telegram becomes a recovery channel --- */
  const meAfter = await call('/api/auth/me');
  check('绑定后 recovery_channels 含 telegram', JSON.stringify(meAfter.data.user.recovery_channels) === '["email","telegram"]', JSON.stringify(meAfter.data.user.recovery_channels));
  check('/api/auth/me 暴露 telegramId', meAfter.data.user.telegramId === CHAT_A);

  let flow = await openFlow('password_change');
  check('改密流程列出两个渠道', JSON.stringify(flow.recovery_channels) === '["email","telegram"]', JSON.stringify(flow.recovery_channels));
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASS } });
  flow = r.data.data;

  const bogusChannel = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: { channel: 'sms' } });
  check('未知渠道被拒', bogusChannel.status === 400 && errOf(bogusChannel) === '无效的恢复渠道', errOf(bogusChannel));

  sent.length = 0;
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: { channel: 'telegram' } });
  check('Telegram 渠道发码成功', r.status === 200 && r.data.data.channel === 'telegram', errOf(r));
  check('Bot API 收到 sendMessage', sent.length === 1 && sent[0].method === 'sendMessage', JSON.stringify(sent[0] ?? null));
  check('验证码发到绑定 chat', String(sent[0]?.body?.chat_id) === CHAT_A, String(sent[0]?.body?.chat_id));
  const tgCode = String(sent[0]?.body?.text ?? '').match(/(\d{6})/)?.[1] ?? '';
  check('Telegram 消息含 6 位验证码', /^\d{6}$/.test(tgCode), tgCode);
  check('Telegram 验证码同样留存', latestCode(CHAT_A) === tgCode, latestCode(CHAT_A));
  check('Telegram 掩码不泄露全文', r.data.data.masked_target.includes('***') && !r.data.data.masked_target.includes(CHAT_A), r.data.data.masked_target);
  const tgLog = q1("select id, channel, target, status from NotifyLog where userId = ? and channel = 'telegram' order by id desc limit 1", userId);
  check('Telegram 发码写入审计日志', Boolean(tgLog) && tgLog.status === 'sent' && String(tgLog.target).includes('***'), JSON.stringify(tgLog ?? null));

  r = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: tgCode } });
  check('Telegram 验证码通过', r.status === 200 && r.data.data.step === 'action', `${r.status} ${errOf(r)}`);
  check('已用 Telegram 验证码被清除', q1('select id from VerificationCode where email = ? and code = ?', CHAT_A, tgCode) === undefined);

  /* --- 7. transport failure surfaces a usable error --- */
  failNextSend = true;
  const failedSend = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: { channel: 'telegram' } });
  check('Bot 发送失败返回 502 且提示改用邮箱', failedSend.status === 502 && errOf(failedSend).includes('改用邮箱验证'), `${failedSend.status} ${errOf(failedSend)}`);
  const failLog = q1("select status, message from NotifyLog where userId = ? and channel = 'telegram' order by id desc limit 1", userId);
  check('发送失败也留审计', failLog.status === 'failed' && String(failLog.message).length > 0, JSON.stringify(failLog));

  /* --- 8. unbind --- */
  const unbindNoFlow = await call('/api/user/telegram/unbind', { method: 'POST', body: { flow_id: flow.flow_id } });
  check('改密流程不能用来解绑', unbindNoFlow.status === 404 && unbindNoFlow.data.error_code === 'SECURITY_OPERATION_EXPIRED', `${unbindNoFlow.status} ${errOf(unbindNoFlow)}`);

  let unbindFlow = await openFlow('telegram_unbind');
  check('开 telegram_unbind 流程 200', unbindFlow.step === 'identity', unbindFlow.step);
  check('解绑流程只给邮箱渠道', JSON.stringify(unbindFlow.recovery_channels) === '["email"]', JSON.stringify(unbindFlow.recovery_channels));

  const earlyUnbind = await call('/api/user/telegram/unbind', { method: 'POST', body: { flow_id: unbindFlow.flow_id } });
  check('未验证就解绑被拒', earlyUnbind.status === 400 && earlyUnbind.data.error_code === 'SECURITY_OPERATION_STEP_INVALID', `${earlyUnbind.status} ${earlyUnbind.data.error_code}`);
  check('被拒后绑定仍在', q1('select telegramId from User where id = ?', userId).telegramId === CHAT_A);

  r = await call(flowPath(unbindFlow.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASS } });
  unbindFlow = r.data.data;
  sent.length = 0;
  r = await call(flowPath(unbindFlow.flow_id) + '/send-code', { method: 'POST', body: { channel: 'email' } });
  check('解绑流程邮箱发码成功', r.status === 200, errOf(r));
  check('解绑发码不走 Bot', sent.length === 0, `sent=${sent.length}`);
  r = await call(flowPath(unbindFlow.flow_id) + '/verify-code', { method: 'POST', body: { code: latestCode(EMAIL) } });
  check('解绑流程恢复验证通过', r.status === 200 && r.data.data.step === 'action', errOf(r));
  unbindFlow = r.data.data;

  r = await call('/api/user/telegram/unbind', { method: 'POST', body: { flow_id: unbindFlow.flow_id } });
  check('解绑成功', r.status === 200 && r.data.data.unbound === true, JSON.stringify(r.data));
  check('telegramId 已清空', q1('select telegramId from User where id = ?', userId).telegramId === null);
  check('解绑后渠道回到只有邮箱', JSON.stringify((await call('/api/auth/me')).data.user.recovery_channels) === '["email"]');
  check('解绑后待用令牌清零', Number(q1('select count(*) as c from TelegramBindToken where userId = ?', userId).c) === 0);

  const lateBind = await botUpdate(`/start bind${link.token}`, CHAT_B);
  check('解绑后旧深链不可用', lateBind.status === 200 && String(sent[sent.length - 1]?.body?.text ?? '').includes('绑定链接无效或已失效'));

  /* --- 9. bot guidance replies --- */
  sent.length = 0;
  const hello = await botUpdate('/start', CHAT_B);
  check('未绑定用户 /start 收到引导', hello.status === 200 && String(sent[0]?.body?.text ?? '').includes('账户安全'), String(sent[0]?.body?.text ?? ''));
  await botUpdate('/unbind', CHAT_B);
  check('/unbind 引导回网站', String(sent[sent.length - 1]?.body?.text ?? '').includes('解绑需要在网站上完成'));

  /* --- 10. another chat cannot steal a pending link --- */
  const freshChallenge = await bindChallenge();
  const fresh = (await call('/api/user/telegram/bind-link', {
    method: 'POST',
    body: {
      password: PASS,
      current_challenge_id: freshChallenge.challenge_id,
      current_channel: 'email',
      current_code: latestCode(EMAIL),
    },
  })).data.data;
  check('解绑后可重新生成链接', Boolean(fresh?.token));
  check('旧令牌已被新令牌替换', Number(q1('select count(*) as c from TelegramBindToken where userId = ?', userId).c) === 1);

  const other = 'zz-tg-other';
  run(
    `insert into User (username, email, password, role, balance, commissionBalance, autoRenew, createdAt, updatedAt)
     values (?, 'zz-tg-other@t.local', ?, 'user', 0, 0, 0, strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    other, await bcrypt.hash(PASS, 8),
  );
  run('update User set telegramId = ? where username = ?', CHAT_B, other);
  const taken = await botUpdate(`/start bind${fresh.token}`, CHAT_B);
  check('已被占用的 chat 不能绑定', taken.status === 200 && String(sent[sent.length - 1]?.body?.text ?? '').includes('已绑定其他账号'), String(sent[sent.length - 1]?.body?.text ?? ''));
  check('占用冲突后本人仍未绑定', q1('select telegramId from User where id = ?', userId).telegramId === null);

  console.log(`\n${checks - failures}/${checks} passed${failures ? ` (${failures} FAILED)` : ''}`);
}

// 信号 / 退出兜底：被打断时也要还原设置，避免把 stub 配置留在 dev 库里。
const restoreOnce = installTelegramSettingsGuards(restoreSettings);

main()
  .catch((error) => { console.error(error); failures += 1; })
  .finally(() => {
    restoreOnce();
    cleanupUser();
    run("delete from NotifyLog where userId not in (select id from User)");
    stub.close();
    console.log('cleanup done');
    process.exit(failures ? 1 : 0);
  });
