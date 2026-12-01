/**
 * Account-security E2E: TOTP lifecycle + the three-step `flow_id` wizard.
 *
 * Seeds one throwaway user, then drives every real endpoint (login, TOTP
 * initiate/verify/unbind, security flow open/verify-identity/send-code/
 * verify-code/complete) over HTTP so auth, validation, code delivery and
 * session re-issue are all exercised end to end. Verification codes are read
 * from the retained `VerificationCode` rows and cross-checked against the
 * local mail spool. Every seeded row is removed at the end.
 *
 * Requires a dev server on 127.0.0.1:5001. No browser, no admin token.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { assertEncryptedCredential } from './lib/credential-vault.mjs';

/** RFC 6238 code generator mirroring lib/totp.ts (SHA-1 / 6 digits / 30s). */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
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

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const SPOOL = path.join(ROOT, '.mail-spool');
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
// The dev server writes concurrently; without a busy timeout SQLite throws
// `database is locked` instead of waiting, which made runs flaky.
db.exec('PRAGMA busy_timeout = 15000');

const USERNAME = 'zz-sec-e2e';
const PASS_A = 'E2ePass123!';
const PASS_B = 'E2ePass456!';
const EMAIL_A = 'zz-sec-e2e@t.local';
const EMAIL_B = 'zz-sec-rebind@t.local';

let checks = 0;
let failures = 0;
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

/* ---------------- http helpers ---------------- */
let token = '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A dev server caught mid-recompile answers an HTML error page instead of JSON,
 * and the handler never runs - so replaying the request is safe and keeps these
 * runs from flaking whenever a file was just saved.
 */
async function call(p, { method = 'GET', body } = {}) {
  let res;
  let text;
  for (let attempt = 1; ; attempt += 1) {
    const headers = {};
    if (token) headers.cookie = `token=${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    res = await fetch(BASE + p, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    text = await res.text();
    if (text.startsWith('<!DOCTYPE html') && attempt < 5) {
      console.log(`retry(${attempt}) ${method} ${p}: dev server recompiling`);
      await sleep(1200 * attempt);
      continue;
    }
    break;
  }
  let data; try { data = JSON.parse(text); } catch { data = text; }
  // Adopt a re-issued session cookie (TOTP unbind revokes and re-signs).
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) token = pair.split('=').slice(1).join('=');
  }
  return { status: res.status, data };
}
async function login(username, password, extra = {}) {
  let res;
  let text;
  for (let attempt = 1; ; attempt += 1) {
    res = await fetch(BASE + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password, ...extra }),
    });
    text = await res.text();
    if (text.startsWith('<!DOCTYPE html') && attempt < 5) {
      console.log(`retry(${attempt}) login ${username}: dev server recompiling`);
      await sleep(1200 * attempt);
      continue;
    }
    break;
  }
  let data; try { data = JSON.parse(text); } catch { data = text; }
  let cookieToken = '';
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) cookieToken = pair.split('=').slice(1).join('=');
  }
  return { status: res.status, data, cookieToken };
}
const errOf = (res) => res.data?.error || res.data?.msg || '';

/** Newest retained code for an address (our own retention mechanism). */
function latestCode(email) {
  const row = q1('select code from VerificationCode where email = ? order by id desc limit 1', email);
  return row ? String(row.code) : '';
}
/** Newest spooled mail for an address; proves delivery fell back to spool. */
function latestSpool(email) {
  if (!fs.existsSync(SPOOL)) return null;
  const files = fs.readdirSync(SPOOL).filter((f) => f.endsWith(`-${email}.json`)).sort();
  const last = files[files.length - 1];
  return last ? JSON.parse(fs.readFileSync(path.join(SPOOL, last), 'utf8')) : null;
}


/** Open a flow and return its view, failing loudly instead of dereferencing undefined. */
const flowBase = '/api/user/security/flows';

async function openFlow(purpose) {
  const res = await call(flowBase, { method: 'POST', body: { purpose } });
  if (res.status !== 200 || !res.data?.data?.flow_id) {
    throw new Error(`open ${purpose} failed: ${res.status} ${JSON.stringify(res.data).slice(0, 300)}`);
  }
  return res.data.data;
}

/**
 * Mint the inline recovery-email code the standalone dialogs ask for. Upstream
 * routes TOTP binding through `authenticator-challenges` (purpose pinned
 * server-side) and every other dialog through `recovery-channel-challenges`.
 */
async function standaloneCode({ endpoint = 'recovery-channel-challenges', channel = 'email', purpose } = {}) {
  const res = await call(`/api/user/security/${endpoint}`, {
    method: 'POST',
    body: purpose ? { channel, purpose } : { channel },
  });
  if (res.status !== 200 || !res.data?.data?.challenge_id) {
    throw new Error(`challenge ${endpoint} failed: ${res.status} ${JSON.stringify(res.data).slice(0, 300)}`);
  }
  return res.data.data;
}

/* ---------------- seed / cleanup ---------------- */
function cleanup() {
  const row = q1('select id from User where username = ?', USERNAME);
  const id = row ? Number(row.id) : null;
  if (id !== null) {
    run('delete from SecurityFlow where userId = ?', id);
    run('delete from SecurityChallenge where userId = ?', id);
    run('delete from NotifyLog where userId = ?', id);
    run('delete from InviteCode where ownerId = ?', id);
    run('delete from User where id = ?', id);
  }
  run('delete from User where username = ?', USERNAME);
  run('delete from VerificationCode where email in (?, ?)', EMAIL_A, EMAIL_B);
  run("delete from NotifyLog where userId not in (select id from User)");
  if (fs.existsSync(SPOOL)) {
    for (const f of fs.readdirSync(SPOOL)) {
      if (f.endsWith(`-${EMAIL_A}.json`) || f.endsWith(`-${EMAIL_B}.json`)) fs.rmSync(path.join(SPOOL, f));
    }
  }
}

async function main() {
  cleanup();
  run(
    `insert into User (username, email, password, role, balance, commissionBalance, autoRenew, createdAt, updatedAt)
     values (?, null, ?, 'user', 0, 0, 0, strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    USERNAME, await bcrypt.hash(PASS_A, 8),
  );
  const userId = Number(q1('select id from User where username = ?', USERNAME).id);
  const flowPath = (id) => `${flowBase}/${id}`;

  /* --- 0. session bootstrap + authz --- */
  const anon = await (await fetch(BASE + flowBase, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ purpose: 'password_change' }),
  }));
  check('未登录开流程 401', anon.status === 401, `status=${anon.status}`);
  const badLogin = await login(USERNAME, 'wrong-password');
  check('错误密码登录 401', badLogin.status === 401, `status=${badLogin.status}`);
  const ok = await login(USERNAME, PASS_A);
  check('正确密码登录 200', ok.status === 200 && ok.cookieToken, `status=${ok.status}`);
  token = ok.cookieToken;
  const me0 = await call('/api/auth/me');
  check('/api/auth/me 返回本人', me0.status === 200 && me0.data.user.username === USERNAME);
  check('初始无邮箱、无 TOTP', me0.data.user.email === null && me0.data.user.totp_enabled === false);
  check('recovery_channels 为空', Array.isArray(me0.data.user.recovery_channels) && me0.data.user.recovery_channels.length === 0);

  /* --- 1. password change with no recovery channel: identity -> action --- */
  const badPurpose = await call(flowBase, { method: 'POST', body: { purpose: 'nope' } });
  check('非法 purpose 400', badPurpose.status === 400 && errOf(badPurpose) === '无效参数', errOf(badPurpose));

  let opened = await call(flowBase, { method: 'POST', body: { purpose: 'password_change' } });
  check('开改密流程 200', opened.status === 200 && opened.data.ok === true);
  let flow = opened.data.data;
  check('改密流程起始 identity', flow.step === 'identity', flow.step);
  check('requires_totp=false', flow.requires_totp === false);
  check('flow_id 可读回', (await call(flowPath(flow.flow_id))).data.data.flow_id === flow.flow_id);

  const skip = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { new_password: PASS_B } });
  check('跳过身份验证被拒', skip.status === 400 && skip.data.error_code === 'SECURITY_OPERATION_STEP_INVALID', `${skip.status} ${skip.data.error_code}`);

  const wrongPass = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: 'nope' } });
  check('身份验证密码错误被拒', wrongPass.status === 400 && errOf(wrongPass) === '当前密码不正确', errOf(wrongPass));
  check('被拒后仍停在 identity', (await call(flowPath(flow.flow_id))).data.data.step === 'identity');

  let r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASS_A } });
  check('身份验证通过', r.status === 200);
  flow = r.data.data;
  check('无恢复渠道时直达 action', flow.step === 'action', flow.step);

  const noChannel = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: {} });
  check('无渠道发码被拦', noChannel.status === 400 && errOf(noChannel).includes('请先绑定邮箱或 Telegram'), errOf(noChannel));

  r = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { new_password: '短' } });
  check('新密码过短被拒', r.status === 400 && errOf(r).includes('8-64 字节'), errOf(r));
  r = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { new_password: PASS_A } });
  check('新旧密码相同被拒', r.status === 400 && errOf(r) === '新密码不能与旧密码相同', errOf(r));
  r = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { new_password: PASS_B } });
  check('无渠道改密成功', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
  check('改密后会话仍有效', (await call('/api/auth/me')).status === 200);
  check('旧密码登录失败', (await login(USERNAME, PASS_A)).status === 401);
  const relogin = await login(USERNAME, PASS_B);
  check('新密码登录成功', relogin.status === 200);
  token = relogin.cookieToken;
  const storedCredential = q1('select plainPassword from User where id = ?', userId).plainPassword;
  check('可恢复密码以密文留存且可解密',
    assertEncryptedCredential(storedCredential, PASS_B),
    'stored credential must be v1 AES-GCM ciphertext');

  /* --- 2. bind recovery email (recovery_channel_change, action step proof) --- */
  flow = await openFlow('recovery_channel_change');
  check('绑邮箱流程起始 identity', flow.step === 'identity', flow.step);
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASS_B } });
  check('绑邮箱身份验证通过', r.status === 200 && r.data.data.step === 'action', r.data?.data?.step);
  flow = r.data.data;

  const badEmail = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: { new_email: 'not-an-email' } });
  check('邮箱格式校验', badEmail.status === 400 && errOf(badEmail) === '邮箱格式不正确', errOf(badEmail));
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: { new_email: EMAIL_A } });
  check('新邮箱发码 200', r.status === 200 && r.data.data.challenge_id, JSON.stringify(r.data).slice(0, 120));
  flow = r.data.data;
  const codeA = latestCode(EMAIL_A);
  check('验证码已留存(6位)', /^\d{6}$/.test(codeA), codeA);
  const spoolA = latestSpool(EMAIL_A);
  check('SMTP 未配置时落盘邮件', Boolean(spoolA) && spoolA.html.includes(codeA), spoolA ? spoolA.subject : 'no spool');
  check('masked_target 脱敏', typeof r.data.data.masked_target === 'string' && !r.data.data.masked_target.includes(EMAIL_A), r.data.data.masked_target);

  const wrongCode = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { code: '000000' } });
  check('错误验证码被拒', wrongCode.status === 400 && errOf(wrongCode).includes('验证码不正确'), errOf(wrongCode));
  const staleChallenge = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { code: codeA, challenge_id: 'stale' } });
  check('过期 challenge_id 被拒', staleChallenge.status === 400 && errOf(staleChallenge).includes('已失效'), errOf(staleChallenge));
  r = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { code: codeA, challenge_id: flow.challenge_id } });
  check('绑定邮箱成功', r.status === 200 && r.data.data.email === EMAIL_A, JSON.stringify(r.data));
  const me1 = await call('/api/auth/me');
  check('me 返回已绑定邮箱', me1.data.user.email === EMAIL_A);
  check('recovery_channels 含 email', me1.data.user.recovery_channels.includes('email'));
  check('验证码用后即删', latestCode(EMAIL_A) === '');

  /* --- 3. password change with a recovery channel: three steps --- */
  flow = await openFlow('password_change');
  check('有渠道时 nextStep=recovery', flow.step === 'identity' && flow.recovery_channels.includes('email'));
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASS_B } });
  flow = r.data.data;
  check('身份验证后进入 recovery', flow.step === 'recovery', flow.step);
  check('channel=email', flow.channel === 'email', String(flow.channel));

  const earlyVerify = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: '123456' } });
  check('未发码就验证被拒', earlyVerify.status === 400 && errOf(earlyVerify) === '请先发送验证码', errOf(earlyVerify));
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: {} });
  check('恢复渠道发码 200', r.status === 200 && Boolean(r.data?.data?.challenge_id), `${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
  flow = r.data.data;
  const codeB = latestCode(EMAIL_A);
  check('旧邮箱收到验证码', /^\d{6}$/.test(codeB), codeB);
  const earlyComplete = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { new_password: 'E2ePass789!' } });
  check('未完成恢复验证不能改密', earlyComplete.status === 400 && earlyComplete.data.error_code === 'SECURITY_OPERATION_STEP_INVALID', earlyComplete.data.error_code);
  r = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: codeB, challenge_id: flow.challenge_id } });
  check('验证码通过进入 action', r.status === 200 && r.data.data.step === 'action', r.data?.data?.step);
  flow = r.data.data;
  r = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { new_password: 'E2ePass789!' } });
  check('三步改密成功', r.status === 200, JSON.stringify(r.data));
  const relogin2 = await login(USERNAME, 'E2ePass789!');
  check('再次登录使用最新密码', relogin2.status === 200);
  token = relogin2.cookieToken;
  check('改密后 NotifyLog 有审计', Number(q1('select count(*) as c from NotifyLog where userId = ? and template = ?', userId, 'security_code').c) >= 1);

  /* --- 4. rebind to a second address: old channel then new address --- */
  flow = await openFlow('recovery_channel_change');
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: 'E2ePass789!' } });
  check('换绑身份验证后进入 recovery', r.data.data.step === 'recovery', r.data?.data?.step);
  flow = r.data.data;
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: {} });
  check('换绑第一步验证旧邮箱发码', r.status === 200, errOf(r));
  const codeOld = latestCode(EMAIL_A);
  r = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: codeOld } });
  check('旧邮箱验证通过进入 action', r.status === 200 && r.data?.data?.step === 'action', `${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
  flow = r.data.data;
  const sameEmail = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: { new_email: EMAIL_A } });
  check('新邮箱不能与当前相同', sameEmail.status === 400 && errOf(sameEmail).includes('不能与当前邮箱相同'), errOf(sameEmail));
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: { new_email: EMAIL_B } });
  check('新邮箱发码 200', r.status === 200, errOf(r));
  flow = r.data.data;
  const codeNew = latestCode(EMAIL_B);
  check('新地址收到验证码', /^\d{6}$/.test(codeNew), codeNew);
  r = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { code: codeNew, challenge_id: flow.challenge_id } });
  check('换绑邮箱成功', r.status === 200 && r.data.data.email === EMAIL_B, JSON.stringify(r.data));
  check('me 邮箱已更新', (await call('/api/auth/me')).data.user.email === EMAIL_B);

  /* --- 5. TOTP lifecycle (standalone dialog: recovery code + login proof) --- */
  // Upstream's authenticator-challenges pins the purpose server-side, so the
  // body only carries the channel.
  const initChallenge = await standaloneCode({ endpoint: 'authenticator-challenges' });
  check('绑定动态码专用发码成功', initChallenge.channel === 'email', JSON.stringify(initChallenge));
  const proofFor = (challenge, over = {}) => ({
    password: 'E2ePass789!',
    recovery_challenge_id: challenge.challenge_id,
    recovery_channel: 'email',
    recovery_code: latestCode(EMAIL_B),
    ...over,
  });

  // Identity is checked first, so a bare body reports the missing password;
  // the recovery code only comes into play once the password is right.
  const initNoProof = await call('/api/user/totp/initiate', { method: 'POST', body: {} });
  check('initiate 空请求被拒', initNoProof.status === 400 && errOf(initNoProof) === '请输入当前密码或使用 Passkey 验证', errOf(initNoProof));
  const initNoCode = await call('/api/user/totp/initiate', {
    method: 'POST',
    body: { password: 'E2ePass789!' },
  });
  check('initiate 缺验证码被拒', initNoCode.status === 400 && errOf(initNoCode) === '请先发送验证码', errOf(initNoCode));
  const initBadCode = await call('/api/user/totp/initiate', {
    method: 'POST',
    body: proofFor(initChallenge, { recovery_code: '000000' }),
  });
  check('initiate 验证码错误被拒', initBadCode.status === 400 && errOf(initBadCode) === '验证码不正确', errOf(initBadCode));
  const initNoPass = await call('/api/user/totp/initiate', {
    method: 'POST',
    body: proofFor(initChallenge, { password: '' }),
  });
  check('initiate 缺密码被拒', initNoPass.status === 400 && errOf(initNoPass) === '请输入当前密码或使用 Passkey 验证', errOf(initNoPass));
  const initBadPass = await call('/api/user/totp/initiate', {
    method: 'POST',
    body: proofFor(initChallenge, { password: 'nope' }),
  });
  check('initiate 密码错误被拒', initBadPass.status === 400 && errOf(initBadPass) === '当前密码不正确', errOf(initBadPass));
  check(
    '失败尝试不消耗验证码',
    q1('select id from SecurityChallenge where id = ? and consumedAt is null', initChallenge.challenge_id) !== undefined,
  );

  const init = await call('/api/user/totp/initiate', { method: 'POST', body: proofFor(initChallenge) });
  check(
    'initiate 返回 secret/qr_url',
    init.status === 200 && /^[A-Z2-7]{16,}$/.test(init.data.data.secret) && String(init.data.data.qr_url).startsWith('data:image'),
    JSON.stringify(init.data).slice(0, 120),
  );
  const secret = init.data.data.secret;
  check('待绑定阶段 totp_enabled 仍为 false', (await call('/api/auth/me')).data.user.totp_enabled === false);
  const badVerify = await call('/api/user/totp/verify', { method: 'POST', body: { code: '000000' } });
  check('错误动态码绑定失败', badVerify.status === 400, errOf(badVerify));
  const goodVerify = await call('/api/user/totp/verify', { method: 'POST', body: { code: totpCode(secret) } });
  check('正确动态码启用成功', goodVerify.status === 200 && goodVerify.data.data.totp_enabled === true, JSON.stringify(goodVerify.data));
  check('me 显示 TOTP 已启用', (await call('/api/auth/me')).data.user.totp_enabled === true);

  const noCodeLogin = await login(USERNAME, 'E2ePass789!');
  check('启用后登录必须带动态码', noCodeLogin.status === 400 && errOf(noCodeLogin) === '请输入 6 位动态验证码', `${noCodeLogin.status} ${errOf(noCodeLogin)}`);
  const badCodeLogin = await login(USERNAME, 'E2ePass789!', { totpCode: '000000' });
  check('动态码错误登录 401', badCodeLogin.status === 401, errOf(badCodeLogin));
  const goodLogin = await login(USERNAME, 'E2ePass789!', { totpCode: totpCode(secret) });
  check('动态码正确登录 200', goodLogin.status === 200);
  token = goodLogin.cookieToken;

  const dupChallenge = await standaloneCode({ endpoint: 'authenticator-challenges' });
  const dupInit = await call('/api/user/totp/initiate', {
    method: 'POST',
    body: { ...proofFor(dupChallenge), totp_code: totpCode(secret) },
  });
  check('已启用不能重复绑定', dupInit.status === 400 && errOf(dupInit).includes('已启用'), errOf(dupInit));

  flow = await openFlow('password_change');
  check('启用 TOTP 后 requires_totp=true', flow.requires_totp === true);
  const noTotpIdentity = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: 'E2ePass789!' } });
  check('改密身份验证需动态码', noTotpIdentity.status === 400 && errOf(noTotpIdentity) === '动态验证码不正确', errOf(noTotpIdentity));
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: 'E2ePass789!', totp_code: totpCode(secret) } });
  check('密码+动态码通过身份验证', r.status === 200 && r.data.data.step === 'recovery', r.data?.data?.step);

  // Removing the authenticator proves password + recovery code, deliberately
  // *not* a live TOTP code: losing the phone must not trap the user.
  const unbindChallenge = await standaloneCode({ purpose: 'totp_unbind' });
  const unbindProof = (over = {}) => proofFor(unbindChallenge, over);
  const unbindBadPass = await call('/api/user/totp/unbind', { method: 'POST', body: unbindProof({ password: 'nope' }) });
  check('unbind 密码错误被拒', unbindBadPass.status === 400 && errOf(unbindBadPass) === '当前密码不正确', errOf(unbindBadPass));
  const unbindBadCode = await call('/api/user/totp/unbind', { method: 'POST', body: unbindProof({ recovery_code: '000000' }) });
  check('unbind 验证码错误被拒', unbindBadCode.status === 400 && errOf(unbindBadCode) === '验证码不正确', errOf(unbindBadCode));
  const unbindWrongPurpose = await call('/api/user/totp/unbind', {
    method: 'POST',
    body: unbindProof({ recovery_challenge_id: dupChallenge.challenge_id }),
  });
  check(
    'unbind 跨用途验证码被拒',
    unbindWrongPurpose.status === 400 && errOf(unbindWrongPurpose) === '验证码已失效，请重新发送',
    errOf(unbindWrongPurpose),
  );
  const unbind = await call('/api/user/totp/unbind', { method: 'POST', body: unbindProof() });
  check('unbind 成功', unbind.status === 200 && unbind.data.data.totp_enabled === false, JSON.stringify(unbind.data));
  check('会话撤销后重签，当前仍登录', (await call('/api/auth/me')).status === 200);
  check('me 显示 TOTP 已移除', (await call('/api/auth/me')).data.user.totp_enabled === false);
  const afterUnbind = await login(USERNAME, 'E2ePass789!');
  check('移除后登录无需动态码', afterUnbind.status === 200);
  token = afterUnbind.cookieToken;
  const dupUnbindChallenge = await standaloneCode({ purpose: 'totp_unbind' });
  const dupUnbind = await call('/api/user/totp/unbind', { method: 'POST', body: proofFor(dupUnbindChallenge) });
  check('重复移除被拒', dupUnbind.status === 400 && errOf(dupUnbind) === '尚未启用动态验证码', errOf(dupUnbind));

  /* --- 6. expiry + brute-force limits --- */
  flow = await openFlow('password_change');
  run("update SecurityFlow set expiresAt = (strftime('%s','now')*1000 - 60000) where id = ?", flow.flow_id);
  const expired = await call(flowPath(flow.flow_id));
  check('过期流程返回 SECURITY_OPERATION_EXPIRED', expired.status === 400 && expired.data.error_code === 'SECURITY_OPERATION_EXPIRED', `${expired.status} ${expired.data.error_code}`);
  check('过期流程已从库中清除', q1('select id from SecurityFlow where id = ?', flow.flow_id) === undefined);

  flow = await openFlow('password_change');
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: 'E2ePass789!' } });
  flow = r.data.data;
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: {} });
  flow = r.data.data;
  let lastErr = '';
  for (let i = 0; i < 5; i += 1) {
    const attempt = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: '000000' } });
    lastErr = errOf(attempt);
    check(`第 ${i + 1} 次错误码被拒`, attempt.status === 400, lastErr);
  }
  check('尝试次数递减提示', lastErr.includes('还可尝试') === false, lastErr);
  const locked = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: latestCode(EMAIL_B) } });
  check('超限后流程作废', locked.status === 400 && locked.data.error_code === 'SECURITY_OPERATION_EXPIRED', `${locked.status} ${locked.data.error_code}`);
  check('作废流程不可再改密', (await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { new_password: 'E2ePass000!' } })).data.error_code === 'SECURITY_OPERATION_EXPIRED');

  const reopened = await call(flowBase, { method: 'POST', body: { purpose: 'password_change' } });
  check('可重新开启新流程', reopened.status === 200 && reopened.data.data.step === 'identity');
  check(
    '同 purpose 旧流程被替换',
    Number(q1("select count(*) as c from SecurityFlow where userId = ? and purpose = 'password_change'", userId).c) === 1,
  );

  /* --- 7. cross-account isolation --- */
  run(
    `insert into User (username, email, password, role, balance, commissionBalance, autoRenew, createdAt, updatedAt)
     values ('zz-sec-other', null, ?, 'user', 0, 0, 0, strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    await bcrypt.hash('OtherPass1!', 8),
  );
  const otherToken = (await login('zz-sec-other', 'OtherPass1!')).cookieToken;
  const mine = token;
  const foreignFlow = (await call(flowBase, { method: 'POST', body: { purpose: 'password_change' } })).data.data.flow_id;
  token = otherToken;
  const stolen = await call(flowPath(foreignFlow));
  check('他人 flow_id 不可用', stolen.status === 404 && stolen.data.error_code === 'SECURITY_OPERATION_EXPIRED', `${stolen.status} ${stolen.data.error_code}`);
  const stolenVerify = await call(flowPath(foreignFlow) + '/verify-identity', { method: 'POST', body: { password: 'OtherPass1!' } });
  check('他人 flow 不能验证身份', stolenVerify.status === 404, `${stolenVerify.status} ${errOf(stolenVerify)}`);
  token = mine;

  console.log(`\n${checks - failures}/${checks} passed${failures ? ` (${failures} FAILED)` : ''}`);
}

main()
  .catch((error) => { console.error(error); failures += 1; })
  .finally(() => {
    run('delete from SecurityFlow where userId in (select id from User where username like ?)', 'zz-sec-%');
    run("delete from InviteCode where ownerId in (select id from User where username like 'zz-sec-%')");
    run("delete from NotifyLog where userId in (select id from User where username like 'zz-sec-%')");
    run("delete from User where username like 'zz-sec-%'");
    run('delete from VerificationCode where email like ?', 'zz-sec-%');
    cleanup();
    console.log('cleanup done');
    process.exit(failures ? 1 : 0);
  });
