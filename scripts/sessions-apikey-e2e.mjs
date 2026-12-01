/**
 * Active sessions + platform API key E2E.
 *
 * Seeds one throwaway account (email + TOTP bound, because the API-key gate
 * demands both), then drives every real endpoint over HTTP: login (which now
 * registers a revocable Session row), device list / rename / lock / revoke,
 * the three-step `api_key_create` flow, key creation, key-based auth on
 * `/api/auth/me`, plan device-limit eviction, and the negative paths.
 * Every seeded row is removed at the end.
 *
 * Requires a dev server on 127.0.0.1:5001. No browser, no admin token.
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { fetchJsonResilient } from './lib/dev-nav.mjs';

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
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
// The dev server writes concurrently; without a busy timeout SQLite throws
// `database is locked` instead of waiting, which made runs flaky.
db.exec('PRAGMA busy_timeout = 15000');

const USERNAME = 'zz-sess-e2e';
const PASSWORD = 'SessPass123!';
const EMAIL = 'zz-sess-e2e@t.local';
const UA_CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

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
const run = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args));
const all = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).all(...args));

/* ---------------- http helpers ---------------- */
let token = '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function call(p, { method = 'GET', body, auth, apiKey, ua } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (auth !== undefined) headers.authorization = auth;
  if (apiKey !== undefined) headers['x-api-key'] = apiKey;
  if (ua) headers['user-agent'] = ua;
  if (body !== undefined) headers['content-type'] = 'application/json';
  // A dev server caught mid-recompile answers an HTML error page instead of
  // JSON, and the handler never runs - so replaying the request is safe.
  let res;
  let text;
  for (let attempt = 1; ; attempt += 1) {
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
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) token = pair.split('=').slice(1).join('=');
  }
  return { status: res.status, data };
}
async function login(username, password, extra = {}, ua = UA_CHROME_MAC) {
  const headers = { 'content-type': 'application/json' };
  if (ua) headers['user-agent'] = ua;
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers, body: JSON.stringify({ username, password, ...extra }),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  let cookieToken = '';
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) cookieToken = pair.split('=').slice(1).join('=');
  }
  return { status: res.status, data, cookieToken };
}
const errOf = (res) => res.data?.error || res.data?.msg || '';
const flowBase = '/api/user/security/flows';
const flowPath = (id) => `${flowBase}/${id}`;
const devices = () => call('/api/user/devices');

/** Newest emailed code - the standalone dialogs mint one outside any wizard. */
function latestCode(email = EMAIL) {
  const row = q1('select code from VerificationCode where email = ? order by id desc limit 1', email);
  return row ? String(row.code) : '';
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

/** Inline proof body shared by `totp/initiate` and `totp/unbind`. */
function inlineProof(challenge, over = {}) {
  return {
    password: PASSWORD,
    recovery_challenge_id: challenge.challenge_id,
    recovery_channel: 'email',
    recovery_code: latestCode(),
    ...over,
  };
}

/** Row id of the caller's own session, straight out of the list payload. */
function currentId(rows) {
  return (rows.find((r) => r.is_current) || {}).id || '';
}

/* ---------------- seed / cleanup ---------------- */
function cleanup() {
  for (const name of [USERNAME, 'zz-sess-e2e-b']) {
    const row = q1('select id from User where username = ?', name);
    if (row) {
      run('delete from Session where userId = ?', row.id);
      run('delete from SecurityFlow where userId = ?', row.id);
      run('delete from SecurityChallenge where userId = ?', row.id);
      run('delete from SecurityEvent where userId = ?', row.id);
      run('delete from NotifyLog where userId = ?', row.id);
      run('delete from InviteCode where ownerId = ?', row.id);
      run('delete from User where id = ?', row.id);
    }
  }
  run('delete from VerificationCode where email = ?', EMAIL);
  run("delete from Session where userId not in (select id from User)");
}

async function seedUser(name, { email, planId = null, password = PASSWORD } = {}) {
  run(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, planId, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, 0, ?, strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    name, email ?? null, await bcrypt.hash(password, 8), password, planId,
  );
  return Number(q1('select id from User where username = ?', name).id);
}

/** Insert a Session row directly, the way a second device would look. */
function seedSession(userId, { id, type = 'platform', locked = false, ageMs = 0, ttlMs = 86400000, name = 'seeded' }) {
  const now = Date.now() - ageMs;
  run(
    `insert into Session (id, userId, credentialType, deviceName, ip, locked, lastActiveAt, expiresAt, createdAt)
     values (?, ?, ?, ?, '127.0.0.1', ?, ?, ?, ?)`,
    id, userId, type, name, locked ? 1 : 0, now, now + ttlMs, now,
  );
}

async function main() {
  cleanup();
  const userId = await seedUser(USERNAME, { email: EMAIL });
  check('种子用户已建（含邮箱）', Boolean(userId), `id=${userId}`);

  /* --- 0. authz: every new endpoint refuses an anonymous caller --- */
  for (const [label, path, method, body] of [
    ['会话列表', '/api/user/devices', 'GET'],
    ['重命名', '/api/user/devices/whatever', 'PATCH', { name: 'x' }],
    ['锁定', '/api/user/devices/whatever/lock', 'PATCH', { locked: true }],
    ['撤销', '/api/user/devices/whatever', 'DELETE'],
    ['创建 Key', '/api/user/api-keys', 'POST', { name: 'x' }],
  ]) {
    const res = await fetch(BASE + path, {
      method, headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    check(`${label} 未登录 401`, res.status === 401, `status=${res.status}`);
  }

  /* --- 1. login registers a revocable session row --- */
  const ok = await login(USERNAME, PASSWORD);
  check('登录成功', ok.status === 200 && ok.cookieToken, `status=${ok.status} ${errOf(ok)}`);
  token = ok.cookieToken;

  const rowsDb = all('select * from Session where userId = ?', userId);
  check('登录后库中恰有 1 行会话', rowsDb.length === 1, `n=${rowsDb.length}`);
  check('会话类型为 platform', rowsDb[0]?.credentialType === 'platform');
  check('设备名由 UA 推导', rowsDb[0]?.deviceName === 'Chrome · macOS', String(rowsDb[0]?.deviceName));
  check('客户端 IP 已记录', rowsDb[0]?.ip === '127.0.0.1', String(rowsDb[0]?.ip));
  check('令牌 jti 与会话行 id 一致', rowsDb[0]?.id === JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString()).jti);

  let list = await devices();
  check('会话列表 200', list.status === 200 && list.data.ok === true, `status=${list.status}`);
  check('列表返回 1 条', list.data.data.length === 1, `n=${list.data.data.length}`);
  const row = list.data.data[0];
  check('上游字段名齐全', ['id', 'credential_type', 'device_name', 'ip', 'locked', 'last_active_at', 'expires_at', 'is_current']
    .every((k) => k in row), Object.keys(row).join(','));
  check('is_current 命中当前 cookie', row.is_current === true);
  check('locked 默认 false', row.locked === false);
  check('到期时间为 ISO 串', typeof row.expires_at === 'string' && !Number.isNaN(Date.parse(row.expires_at)), row.expires_at);

  /* --- 2. rename --- */
  const id = row.id;
  const emptyName = await call(`/api/user/devices/${id}`, { method: 'PATCH', body: { name: '   ' } });
  check('空名称重命名 400', emptyName.status === 400 && errOf(emptyName) === '请输入会话名称', errOf(emptyName));
  const renamed = await call(`/api/user/devices/${id}`, { method: 'PATCH', body: { name: '家庭服务器' } });
  check('重命名成功', renamed.status === 200 && renamed.data.data.device_name === '家庭服务器', JSON.stringify(renamed.data).slice(0, 120));
  check('重命名已落库', q1('select deviceName from Session where id = ?', id).deviceName === '家庭服务器');
  const missing = await call('/api/user/devices/nope-not-real', { method: 'PATCH', body: { name: 'x' } });
  check('不存在的会话 404', missing.status === 404 && errOf(missing) === '会话不存在', errOf(missing));

  /* --- 3. lock / unlock --- */
  const badLock = await call(`/api/user/devices/${id}/lock`, { method: 'PATCH', body: { locked: 'yes' } });
  check('非布尔 locked 400', badLock.status === 400 && errOf(badLock) === '无效参数', errOf(badLock));
  const lockOn = await call(`/api/user/devices/${id}/lock`, { method: 'PATCH', body: { locked: true } });
  check('锁定成功', lockOn.status === 200 && lockOn.data.data.locked === true, JSON.stringify(lockOn.data).slice(0, 120));
  check('锁定已落库', Number(q1('select locked from Session where id = ?', id).locked) === 1);
  const lockOff = await call(`/api/user/devices/${id}/lock`, { method: 'PATCH', body: { locked: false } });
  check('解锁成功', lockOff.status === 200 && lockOff.data.data.locked === false);

  /* --- 4. cross-user isolation --- */
  const otherId = await seedUser('zz-sess-e2e-b', { email: null });
  seedSession(otherId, { id: 'other-user-session' });
  for (const [label, path, method, body] of [
    ['重命名', `/api/user/devices/other-user-session`, 'PATCH', { name: 'hijack' }],
    ['锁定', `/api/user/devices/other-user-session/lock`, 'PATCH', { locked: true }],
    ['撤销', `/api/user/devices/other-user-session`, 'DELETE'],
  ]) {
    const res = await call(path, { method, body });
    check(`${label} 他人会话 404`, res.status === 404, `status=${res.status}`);
  }
  check('他人会话未被改动', Number(q1('select locked from Session where id = ?', 'other-user-session').locked) === 0);

  /* --- 5. API key gate: needs email + TOTP --- */
  const noFlow = await call('/api/user/api-keys', { method: 'POST', body: { name: 'x' } });
  check('缺 flow_id 被拒', noFlow.status === 400 && errOf(noFlow) === '请先完成安全验证', errOf(noFlow));

  const noTotpFlow = await call(flowBase, { method: 'POST', body: { purpose: 'api_key_create' } });
  check('开 api_key_create 流程 200', noTotpFlow.status === 200 && noTotpFlow.data.data.flow_id, `status=${noTotpFlow.status}`);
  check('purpose 白名单已含 api_key_create', noTotpFlow.data.data.purpose === 'api_key_create', String(noTotpFlow.data?.data?.purpose));
  let r = await call(flowPath(noTotpFlow.data.data.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASSWORD } });
  check('身份验证通过', r.status === 200, errOf(r));
  let flow = r.data.data;
  check('有邮箱时进入 recovery', flow.step === 'recovery', flow.step);
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: {} });
  check('恢复渠道发码 200', r.status === 200 && r.data.data.challenge_id, errOf(r));
  const code1 = String(q1('select code from VerificationCode where email = ? order by id desc limit 1', EMAIL)?.code || '');
  r = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: code1, challenge_id: r.data.data.challenge_id } });
  check('验证码通过进入 action', r.status === 200 && r.data.data.step === 'action', `${r.status} ${errOf(r)}`);
  const gated = await call('/api/user/api-keys', { method: 'POST', body: { flow_id: flow.flow_id, name: '家庭自动化' } });
  check('未绑 TOTP 时被门禁拦住', gated.status === 400 && errOf(gated) === '请先绑定动态验证码或 Passkey，再创建 API Key。', errOf(gated));
  check('被拦后 Key 未入库', all('select id from Session where userId = ? and credentialType = ?', userId, 'platform_api_key').length === 0);

  // completeFlow must not be a back door for keys.
  const backDoor = await call(flowPath(flow.flow_id) + '/complete', { method: 'POST', body: { code: '123456' } });
  check('complete 不能代替 Key 接口', backDoor.status === 400 && errOf(backDoor) === '请使用 API Key 创建接口完成本次操作', errOf(backDoor));

  /* --- 6. bind TOTP, then create the key --- */
  // The binding dialog proves password + an emailed code inline (no wizard).
  const bindChallenge = await standaloneCode({ endpoint: 'authenticator-challenges' });
  const init = await call('/api/user/totp/initiate', { method: 'POST', body: inlineProof(bindChallenge) });
  check('TOTP initiate 返回 secret', init.status === 200 && /^[A-Z2-7]{16,}$/.test(init.data.data?.secret), `status=${init.status}`);
  const secret = init.data.data.secret;
  const bound = await call('/api/user/totp/verify', { method: 'POST', body: { code: totpCode(secret) } });
  check('TOTP 绑定成功', bound.status === 200 && bound.data.data.totp_enabled === true, JSON.stringify(bound.data));

  flow = (await call(flowBase, { method: 'POST', body: { purpose: 'api_key_create' } })).data.data;
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASSWORD } });
  check('缺动态码时身份验证被拒', r.status === 400 && errOf(r) === '动态验证码不正确', errOf(r));
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASSWORD, totp_code: totpCode(secret) } });
  check('密码+动态码通过', r.status === 200 && r.data.data.step === 'recovery', `${r.status} ${errOf(r)}`);
  flow = r.data.data;
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: {} });
  flow = r.data.data;
  const code2 = String(q1('select code from VerificationCode where email = ? order by id desc limit 1', EMAIL)?.code || '');
  r = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: code2, challenge_id: flow.challenge_id } });
  check('恢复验证进入 action', r.status === 200 && r.data.data.step === 'action', `${r.status} ${errOf(r)}`);
  flow = r.data.data;

  const blankName = await call('/api/user/api-keys', { method: 'POST', body: { flow_id: flow.flow_id, name: '  ' } });
  check('空 Key 名称被拒', blankName.status === 400 && errOf(blankName) === '请输入 API Key 名称', errOf(blankName));
  const wrongFlow = await call('/api/user/api-keys', { method: 'POST', body: { flow_id: 'not-a-flow', name: 'x' } });
  check('伪造 flow_id 被拒', wrongFlow.status === 404, `status=${wrongFlow.status}`);

  const created = await call('/api/user/api-keys', { method: 'POST', body: { flow_id: flow.flow_id, name: '家庭自动化' } });
  check('创建 API Key 成功', created.status === 200 && created.data.ok === true, `${created.status} ${errOf(created)}`);
  const key = created.data.data;
  check('返回 sy_ 前缀明文 Key', typeof key.token === 'string' && key.token.startsWith('sy_'), String(key.token).slice(0, 12));
  check('返回 id/name', key.name === '家庭自动化' && typeof key.id === 'string' && key.id.length > 0);
  const ttlDays = (Date.parse(key.expires_at) - Date.now()) / 86400000;
  check('一年后自动失效', ttlDays > 364 && ttlDays < 366, `${ttlDays.toFixed(1)}d`);
  const keyRow = q1('select * from Session where id = ?', key.id);
  check('库中类型为 platform_api_key', keyRow.credentialType === 'platform_api_key');
  check('库中只存 SHA-256 摘要', keyRow.tokenHash !== key.token && /^[0-9a-f]{64}$/.test(String(keyRow.tokenHash)), String(keyRow.tokenHash).slice(0, 16));
  check('明文摘要与 Key 匹配', crypto.createHash('sha256').update(key.token).digest('hex') === keyRow.tokenHash);
  check('流程已置为 done', q1('select step from SecurityFlow where id = ?', flow.flow_id).step === 'done');
  const reused = await call('/api/user/api-keys', { method: 'POST', body: { flow_id: flow.flow_id, name: 'again' } });
  check('同一流程不能重复出 Key', reused.status === 400 && reused.data.error_code === 'SECURITY_OPERATION_STEP_INVALID', `${reused.status} ${reused.data.error_code}`);

  list = await devices();
  check('列表出现 Key 行', list.data.data.length === 2, `n=${list.data.data.length}`);
  const keyListRow = list.data.data.find((x) => x.credential_type === 'platform_api_key');
  check('Key 行不带明文', !JSON.stringify(keyListRow).includes(key.token.slice(8)));
  check('Key 行 device_name 为名称', keyListRow.device_name === '家庭自动化');

  /* --- 7. the key authenticates machine calls --- */
  // Deliberately bypasses `call`: a cookie would otherwise ride along.
  const anon = await fetch(BASE + '/api/auth/me');
  check('无凭据 me 401', anon.status === 401, `status=${anon.status}`);
  const viaAuthData = await fetchJsonResilient(BASE + '/api/auth/me', { init: { headers: { authorization: key.token } } });
  check('Authorization 原值可用（无 Bearer）', viaAuthData.user.username === USERNAME);
  const viaBearer = await fetch(BASE + '/api/auth/me', { headers: { authorization: `Bearer ${key.token}` } });
  check('Bearer 前缀也可用', viaBearer.status === 200);
  const viaHeader = await fetch(BASE + '/api/auth/me', { headers: { 'x-api-key': key.token } });
  check('x-api-key 头可用', viaHeader.status === 200);
  const bogus = await fetch(BASE + '/api/auth/me', { headers: { authorization: 'sy_not-a-real-key' } });
  check('伪造 Key 401', bogus.status === 401, `status=${bogus.status}`);
  const truncated = await fetch(BASE + '/api/auth/me', { headers: { authorization: key.token.slice(0, -4) } });
  check('截断 Key 401', truncated.status === 401);
  check('Key 调用后 lastActiveAt 被触碰',
    Number(q1('select lastActiveAt from Session where id = ?', key.id).lastActiveAt) >= Number(keyRow.lastActiveAt));

  /* --- 8. revoking the key kills it immediately --- */
  const revokeKey = await call(`/api/user/devices/${key.id}`, { method: 'DELETE' });
  check('撤销 Key 成功', revokeKey.status === 200 && revokeKey.data.ok === true);
  check('Key 行已删除', q1('select id from Session where id = ?', key.id) === undefined);
  const afterRevoke = await fetch(BASE + '/api/auth/me', { headers: { authorization: key.token } });
  check('撤销后 Key 立即失效', afterRevoke.status === 401, `status=${afterRevoke.status}`);

  /* --- 9. plan device limit evicts oldest unlocked, never locked --- */
  // Select the column too: `q1` only returns what the projection asks for.
  const planRow = q1('select id, loginDeviceLimit from Plan where loginDeviceLimit > 0 order by id limit 1');
  const limit = Number(planRow.loginDeviceLimit);
  if (!Number.isFinite(limit) || limit <= 0) throw new Error(`no usable plan row: ${JSON.stringify(planRow)}`);
  run('update User set planId = ? where id = ?', planRow.id, userId);
  seedSession(userId, { id: 'locked-keep', locked: true, ageMs: 500000, name: '锁定的老设备' });
  for (let i = 0; i < limit + 2; i += 1) {
    seedSession(userId, { id: `evict-${i}`, ageMs: 400000 - i * 1000, name: `设备 ${i}` });
  }
  const before = all('select id from Session where userId = ? and credentialType in (?, ?)', userId, 'platform', 'stream').length;
  check('超限前会话行数 > 配额', before > limit, `before=${before} limit=${limit}`);
  const rel = await login(USERNAME, PASSWORD, { totpCode: totpCode(secret) });
  check('超限后仍可登录', rel.status === 200, `status=${rel.status} ${errOf(rel)}`);
  token = rel.cookieToken;
  const after = all('select id from Session where userId = ? and credentialType in (?, ?)', userId, 'platform', 'stream').length;
  check('登录后被压回配额上限', after === limit, `after=${after} limit=${limit}`);
  check('锁定的老设备幸存', q1('select id from Session where id = ?', 'locked-keep') !== undefined);
  check('当前会话幸存', (await devices()).data.data.some((x) => x.is_current));
  check('最旧的未锁定会话被淘汰', q1('select id from Session where id = ?', 'evict-0') === undefined);

  /* --- 10. revoking the current session ends that cookie --- */
  list = await devices();
  const liveId = currentId(list.data.data);
  check('列表能识别当前会话', Boolean(liveId), liveId);
  const gone = await call(`/api/user/devices/${liveId}`, { method: 'DELETE' });
  check('撤销当前会话成功', gone.status === 200 && gone.data.ok === true);
  check('会话行已删除', q1('select id from Session where id = ?', liveId) === undefined);
  const stale = await devices();
  check('旧 cookie 立即 401', stale.status === 401, `status=${stale.status}`);
  const staleMe = await call('/api/auth/me');
  check('旧 cookie 读 me 也 401', staleMe.status === 401);
  const relogin = await login(USERNAME, PASSWORD, { totpCode: totpCode(secret) });
  check('重新登录可用', relogin.status === 200, errOf(relogin));
  token = relogin.cookieToken;

  /* --- 11. expired rows are pruned and never listed --- */
  const fresh = currentId((await devices()).data.data);
  seedSession(userId, { id: 'expired-one', ageMs: 0, ttlMs: -60000, name: '已过期' });
  list = await devices();
  check('过期会话不出现在列表', !list.data.data.some((x) => x.id === 'expired-one'));
  check('列表接口顺手清理过期行', q1('select id from Session where id = ?', 'expired-one') === undefined);
  const revoked = await call(`/api/user/devices/${fresh}`, { method: 'DELETE' });
  check('清理后仍可撤销真实会话', revoked.status === 200, errOf(revoked));

  /* --- 12. global revoke keeps locked API keys --- */
  const relogin2 = await login(USERNAME, PASSWORD, { totpCode: totpCode(secret) });
  token = relogin2.cookieToken;
  flow = (await call(flowBase, { method: 'POST', body: { purpose: 'api_key_create' } })).data.data;
  r = await call(flowPath(flow.flow_id) + '/verify-identity', { method: 'POST', body: { password: PASSWORD, totp_code: totpCode(secret) } });
  flow = r.data.data;
  r = await call(flowPath(flow.flow_id) + '/send-code', { method: 'POST', body: {} });
  flow = r.data.data;
  const code3 = String(q1('select code from VerificationCode where email = ? order by id desc limit 1', EMAIL)?.code || '');
  r = await call(flowPath(flow.flow_id) + '/verify-code', { method: 'POST', body: { code: code3, challenge_id: flow.challenge_id } });
  flow = r.data.data;
  const key2 = (await call('/api/user/api-keys', { method: 'POST', body: { flow_id: flow.flow_id, name: '备份脚本' } })).data.data;
  check('第二把 Key 创建成功', Boolean(key2?.token), JSON.stringify(key2 || {}).slice(0, 80));
  await call(`/api/user/devices/${key2.id}/lock`, { method: 'PATCH', body: { locked: true } });
  // Removal proves password + a recovery code, deliberately *not* a live TOTP
  // code: losing the phone must not trap the user.
  const unbindChallenge = await standaloneCode({ purpose: 'totp_unbind' });
  const unbind = await call('/api/user/totp/unbind', { method: 'POST', body: inlineProof(unbindChallenge) });
  check('TOTP 解绑触发全局撤销', unbind.status === 200 && unbind.data.data.totp_enabled === false, errOf(unbind));
  check('全局撤销后 cookie 仍被重签（不掉线）', (await call('/api/auth/me')).status === 200);
  check('API Key 行不在全局撤销范围内', q1('select id from Session where id = ?', key2.id) !== undefined);
  const keyStillWorks = await fetch(BASE + '/api/auth/me', { headers: { authorization: key2.token } });
  check('幸存 Key 仍可鉴权', keyStillWorks.status === 200, `status=${keyStillWorks.status}`);
  check('platform 行已被全局撤销清空',
    all('select id from Session where userId = ? and credentialType = ? and locked = 0', userId, 'platform').length <= 1);

  console.log(`\n${checks - failures}/${checks} passed`);
  return failures === 0 ? 0 : 1;
}

main()
  .then((code) => { cleanup(); process.exit(code); })
  .catch((error) => {
    console.error('E2E crashed:', error);
    cleanup();
    process.exit(1);
  });
