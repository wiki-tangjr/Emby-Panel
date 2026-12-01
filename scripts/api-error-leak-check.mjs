#!/usr/bin/env node

/**
 * Real HTTP regression for server-error response hygiene.
 *
 * Each fixture deliberately writes malformed DATETIME values into disposable
 * local rows, so Prisma raises the same "Inconsistent column data" family that
 * previously leaked SQL/schema details through route-level `error.message`.
 * No browser and no upstream traffic are used.
 *
 * Run: nice -n 15 node scripts/api-error-leak-check.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {
  acquireUpstreamBlock,
  checkUpstreamIsolation,
  logMark,
} from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const DB_PATH = process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db');
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-key-change-me';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`.toLowerCase();
const PREFIX = `zz-error-leak-${RUN}`;
const COUPON_CODE = `${PREFIX}-coupon`.toUpperCase();
const LEAK_RE = /Prisma|Inconsistent column data|SQLite|SQLITE_|SELECT|INSERT|UPDATE|DELETE FROM|dev\.db|\/Users\/|Invalid `prisma\.|at .*\.ts:|SyntaxError|TypeError|ReferenceError/i;

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
const userIds = [];
let couponId = null;
let redeemCodeId = null;
const recoveryChallengeIds = [];
const securityChallengeIds = [];
const paymentMethodIds = [];
const orderIds = [];
const webAuthnCeremonyIds = [];
const ticketIds = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function source(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

function withLockRetry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      const busy = error?.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(error?.errcode);
      if (!busy || attempt > 8) throw error;
      console.log(`retry(${attempt}) ${label}: ${error.errstr || error.message}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * attempt);
    }
  }
}

const run = (sql, ...args) => withLockRetry(sql.slice(0, 48), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => withLockRetry(sql.slice(0, 48), () => db.prepare(sql).get(...args));

function seedUser({
  username,
  role = 'user',
  expireDate = null,
  balance = 20,
  passwordHash = '$2a$08$error-leak-fixture',
  email = `${username}@t.local`,
} = {}) {
  const now = Date.now();
  run(
    `insert into User
       (username, email, password, role, balance, commissionBalance, expireDate,
        trafficLimit, trafficUsed, createdAt, updatedAt)
     values (?, ?, ?, ?, ?, 0, ?, 100, 0, ?, ?)`,
    username,
    email,
    passwordHash,
    role,
    balance,
    expireDate,
    now,
    now,
  );
  const id = Number(q1('select id from User where username = ?', username).id);
  userIds.push(id);
  return { id, username };
}

function seedRecoveryChallenge({ id, username, email, userId, expiresAt = 'not-a-date' } = {}) {
  run(
    `insert into RecoveryChallenge
       (id, username, email, userId, codeHash, expiresAt, attempts, consumedAt, createdAt)
     values (?, ?, ?, ?, ?, ?, 0, null, ?)`,
    id,
    username,
    email,
    userId,
    'fixture-code-hash',
    expiresAt,
    Date.now(),
  );
  recoveryChallengeIds.push(id);
  return id;
}

function seedSecurityChallenge({ id, userId, purpose = 'recovery_channel_change', channel = 'email', target } = {}) {
  run(
    `insert into SecurityChallenge
       (id, userId, channel, purpose, target, codeHash, expiresAt, attempts, consumedAt, createdAt)
     values (?, ?, ?, ?, ?, ?, 'not-a-date', 0, null, ?)`,
    id,
    userId,
    channel,
    purpose,
    target,
    'fixture-code-hash',
    Date.now(),
  );
  securityChallengeIds.push(id);
  return id;
}

function seedPaymentMethod({ name, gateway = 'epay', config = '{}', createdAt = 'not-a-date', sortOrder = -1000 } = {}) {
  const now = Date.now();
  run(
    `insert into PaymentMethod
       (name, notifyDomain, feePercent, feeFixed, gateway, config, status, sortOrder, createdAt, updatedAt)
     values (?, null, 0, 0, ?, ?, 'active', ?, ?, ?)`,
    name,
    gateway,
    config,
    sortOrder,
    createdAt,
    now,
  );
  const id = Number(q1('select id from PaymentMethod where name = ?', name).id);
  paymentMethodIds.push(id);
  return id;
}

function seedRechargeOrder({ userId, paymentMethodId, amount = 72 } = {}) {
  const details = JSON.stringify({
    payment_method_id: paymentMethodId,
    paymentMethodId,
    gateway: 'epay',
    baseAmount: 10,
    currency: 'USD',
    totalAmount: amount,
    amountCny: amount,
  });
  run(
    `insert into "Order" (userId, amount, type, status, details, createdAt)
     values (?, ?, 'recharge', 'pending', ?, ?)`,
    userId,
    amount,
    details,
    Date.now(),
  );
  const id = Number(q1('select id from "Order" where userId = ? and details = ? order by id desc limit 1', userId, details).id);
  orderIds.push(id);
  return { id, details };
}

function seedWebAuthnRegistrationCeremony({ id, userId, challenge = 'fixture-challenge' } = {}) {
  run(
    `insert into WebAuthnCeremony
       (id, userId, kind, challenge, purpose, passkeyId, payload, expiresAt, consumedAt, createdAt)
     values (?, ?, 'registration', ?, 'authenticator_bind', null, ?, ?, null, ?)`,
    id,
    userId,
    challenge,
    JSON.stringify({ rpID: '127.0.0.1', origin: 'http://127.0.0.1:5001' }),
    Date.now() + 5 * 60 * 1000,
    Date.now(),
  );
  webAuthnCeremonyIds.push(id);
  return id;
}

function seedTicket({ key, userId, status = 'open', brokenMessage = true } = {}) {
  const now = Date.now();
  run(
    `insert into Ticket
       (userId, title, content, status, createdAt, reply, updatedAt, lastMessageAt, userUnread, adminUnread, closedAt)
     values (?, ?, ?, ?, ?, null, ?, ?, 0, 1, ?)`,
    userId,
    `zz-error-leak-${key} ticket`,
    'fixture ticket content',
    status,
    now,
    now,
    now,
    status === 'closed' ? now : null,
  );
  const id = Number(q1('select id from Ticket where title = ?', `zz-error-leak-${key} ticket`).id);
  ticketIds.push(id);
  if (brokenMessage) {
    run(
      `insert into TicketMessage (ticketId, authorRole, authorName, content, createdAt)
       values (?, 'user', ?, 'fixture message', 'not-a-date')`,
      id,
      `zz-error-leak-${key}`,
    );
  }
  return id;
}

function seedCoupon() {
  const now = Date.now();
  run(
    `insert into Coupon
       (code, discountPercent, totalCount, usedCount, isActive, applicablePlanIds, createdAt, updatedAt)
     values (?, 20, 10, 0, 1, '[]', ?, ?)`,
    COUPON_CODE,
    now,
    now,
  );
  couponId = Number(q1('select id from Coupon where code = ?', COUPON_CODE).id);
  run('update Coupon set createdAt = ?, updatedAt = ? where id = ?', 'not-a-date', 'not-a-date', couponId);
  return COUPON_CODE;
}

function seedRedeemCode() {
  const code = `${PREFIX}-redeem`.toUpperCase();
  const now = Date.now();
  run(
    `insert into RedeemCode (code, type, value, isUsed, isDisabled, createdAt)
     values (?, 'balance', 5, 0, 0, ?)`,
    code,
    now,
  );
  redeemCodeId = Number(q1('select id from RedeemCode where code = ?', code).id);
  return code;
}

function tokenFor(user) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.username.startsWith(`${PREFIX}-admin`) ? 'admin' : 'user' },
    JWT_SECRET,
    { expiresIn: '1h' },
  );
}

async function call(pathname, { token, method = 'POST', body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.cookie = `token=${token}`;

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await fetch(BASE + pathname, {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (typeof text === 'string' && /^\s*</.test(text) && attempt < 5) {
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      continue;
    }
    return { status: response.status, data, text };
  }
  throw new Error(`request did not complete: ${pathname}`);
}

function assertGeneric500(name, response, expectedMessage) {
  const serialized = JSON.stringify(response.data ?? response.text ?? '');
  check(`${name} returns HTTP 500`, response.status === 500, `${response.status} ${response.text.slice(0, 240)}`);
  check(`${name} uses generic message`, serialized.includes(expectedMessage), serialized.slice(0, 240));
  check(`${name} leaks no internal detail`, !LEAK_RE.test(serialized), serialized.slice(0, 240));
}

function cleanup() {
  if (redeemCodeId) run('delete from RedeemCode where id = ?', redeemCodeId);
  if (webAuthnCeremonyIds.length) {
    const marks = webAuthnCeremonyIds.map(() => '?').join(',');
    run(`delete from WebAuthnCeremony where id in (${marks})`, ...webAuthnCeremonyIds);
  }
  if (orderIds.length) {
    const marks = orderIds.map(() => '?').join(',');
    run(`delete from PaymentLog where orderId in (${marks})`, ...orderIds);
  }
  if (ticketIds.length) {
    const marks = ticketIds.map(() => '?').join(',');
    run(`delete from TicketMessage where ticketId in (${marks})`, ...ticketIds);
    run(`delete from Ticket where id in (${marks})`, ...ticketIds);
  }
  if (recoveryChallengeIds.length) {
    const marks = recoveryChallengeIds.map(() => '?').join(',');
    run(`delete from RecoveryChallenge where id in (${marks})`, ...recoveryChallengeIds);
  }
  if (securityChallengeIds.length) {
    const marks = securityChallengeIds.map(() => '?').join(',');
    run(`delete from SecurityChallenge where id in (${marks})`, ...securityChallengeIds);
  }
  if (paymentMethodIds.length) {
    const marks = paymentMethodIds.map(() => '?').join(',');
    run(`delete from PaymentMethod where id in (${marks})`, ...paymentMethodIds);
  }
  if (userIds.length) {
    const marks = userIds.map(() => '?').join(',');
    run(`delete from CouponUsage where userId in (${marks})`, ...userIds);
    run(`delete from CommissionLog where inviterId in (${marks}) or inviteeId in (${marks})`, ...userIds, ...userIds);
    run(`delete from NotifyLog where userId in (${marks})`, ...userIds);
    run(`delete from Session where userId in (${marks})`, ...userIds);
    run(`delete from SecurityEvent where userId in (${marks})`, ...userIds);
    run(`delete from RedeemCode where usedBy in (${marks})`, ...userIds);
    run(`delete from "Order" where id in (${orderIds.length ? orderIds.map(() => '?').join(',') : '-1'})`, ...orderIds);
    run(`delete from "Order" where userId in (${marks})`, ...userIds);
    run(`delete from User where id in (${marks})`, ...userIds);
  }
  if (couponId) {
    run('delete from CouponUsage where couponId = ?', couponId);
    run('delete from Coupon where id = ?', couponId);
  }
}

async function main() {
  const logStart = logMark();
  const releaseUpstream = await acquireUpstreamBlock('api-error-leak-check');
  try {
    const activePlan = q1('select id from Plan where isActive = 1 order by id limit 1');
    if (!activePlan) throw new Error('没有可用于故障回归的启用套餐');

    const broken = seedUser({ username: `${PREFIX}-broken`, expireDate: 'not-a-date' });
    const brokenToken = tokenFor(broken);
    const healthy = seedUser({ username: `${PREFIX}-healthy`, balance: 0 });
    const healthyToken = tokenFor(healthy);
    const admin = seedUser({ username: `${PREFIX}-admin`, role: 'admin' });
    const adminToken = tokenFor(admin);
    const coupon = seedCoupon();
    const redeem = seedRedeemCode();
    const recoveryPassword = 'BetterPass2026!';
    const brokenRecoveryChallengeId = seedRecoveryChallenge({
      id: `${PREFIX}-recovery-broken`,
      username: healthy.username,
      email: `${healthy.username}@t.local`,
      userId: healthy.id,
    });
    const totpRecoveryChallengeId = seedRecoveryChallenge({
      id: `${PREFIX}-totp-recovery-broken`,
      username: healthy.username,
      email: `${healthy.username}@t.local`,
      userId: healthy.id,
    });

    const recoveryBroken = await call('/api/auth/reset-password', {
      body: {
        challenge_id: brokenRecoveryChallengeId,
        username: healthy.username,
        email: `${healthy.username}@t.local`,
        code: 'ABC123',
        new_password: recoveryPassword,
      },
    });
    assertGeneric500('auth/reset-password malformed challenge', recoveryBroken, '密码重置失败');

    const recoveryInvalid = await call('/api/auth/reset-password', {
      body: {
        challenge_id: `${PREFIX}-missing-recovery`,
        username: healthy.username,
        email: `${healthy.username}@t.local`,
        code: 'ABC123',
        new_password: recoveryPassword,
      },
    });
    check(
      'auth/reset-password invalid challenge stays business 400',
      recoveryInvalid.status === 400 && recoveryInvalid.data?.error === '验证码无效或已过期',
      `${recoveryInvalid.status} ${recoveryInvalid.text.slice(0, 200)}`,
    );

    const totpRecoveryBroken = await call('/api/auth/totp-recovery', {
      body: {
        challenge_id: totpRecoveryChallengeId,
        username: healthy.username,
        email: `${healthy.username}@t.local`,
        code: 'ABC123',
        new_password: recoveryPassword,
      },
    });
    assertGeneric500('auth/totp-recovery malformed challenge', totpRecoveryBroken, '动态验证码恢复失败');

    const totpRecoveryInvalid = await call('/api/auth/totp-recovery', {
      body: {
        challenge_id: `${PREFIX}-missing-totp-recovery`,
        username: healthy.username,
        email: `${healthy.username}@t.local`,
        code: 'ABC123',
        new_password: recoveryPassword,
      },
    });
    check(
      'auth/totp-recovery invalid challenge stays business 400',
      totpRecoveryInvalid.status === 400 && totpRecoveryInvalid.data?.error === '验证码无效或已过期',
      `${totpRecoveryInvalid.status} ${totpRecoveryInvalid.text.slice(0, 200)}`,
    );

    const totpVerifyInvalid = await call('/api/user/totp/verify', {
      token: healthyToken,
      body: { code: 'abc' },
    });
    check(
      'user/totp/verify invalid code stays business 400',
      totpVerifyInvalid.status === 400 && totpVerifyInvalid.data?.error === '请输入 6 位动态验证码',
      `${totpVerifyInvalid.status} ${totpVerifyInvalid.text.slice(0, 200)}`,
    );

    const authMe = await call('/api/auth/me', { token: brokenToken, method: 'GET' });
    assertGeneric500('auth/me', authMe, 'Internal Server Error');

    const redeemResponse = await call('/api/redeem', { token: brokenToken, body: { code: redeem } });
    assertGeneric500('redeem', redeemResponse, '兑换失败');

    const generate = await call('/api/redeem/generate', { token: brokenToken, body: { amount: 1 } });
    assertGeneric500('redeem/generate', generate, '生成卡密失败');

    const purchase = await call('/api/shop/purchase', {
      token: brokenToken,
      body: { planId: activePlan.id, months: 1, commit: false, coupon_code: coupon },
    });
    assertGeneric500('shop/purchase', purchase, '购买失败');

    const switchResponse = await call('/api/shop/switch', {
      token: brokenToken,
      body: { planId: activePlan.id, months: 1, commit: false, coupon_code: coupon },
    });
    assertGeneric500('shop/switch', switchResponse, '切换失败');

    const recharge = await call('/api/shop/recharge', {
      token: brokenToken,
      body: { method: 'balance', traffic_gb: 100, commit: false },
    });
    assertGeneric500('shop/recharge', recharge, '流量包处理失败');

    const couponResponse = await call('/api/shop/coupon', {
      token: brokenToken,
      body: { code: coupon, planId: activePlan.id },
    });
    assertGeneric500('shop/coupon', couponResponse, '优惠码校验失败');

    const settlement = await call('/api/team/settlement', {
      token: brokenToken,
      body: {
        order_type: 'global',
        team_traffic_gb: 10_000,
        months: 1,
        active_video_delivery_limit: 0,
      },
    });
    assertGeneric500('team/settlement', settlement, '订购失败');

    const notify = await call('/api/admin/notify', {
      token: adminToken,
      body: {
        template: 'expiring',
        channels: ['email'],
        userIds: [broken.id],
        dryRun: true,
      },
    });
    assertGeneric500('admin/notify', notify, '通知发送失败');

    const brokenPaymentMethodId = seedPaymentMethod({ name: `${PREFIX}-payment-broken` });
    const rechargeOrderFailure = await call('/api/recharge', {
      token: healthyToken,
      body: { amount_usd: 10, pay_type: 'alipay' },
    });
    assertGeneric500('recharge malformed payment method', rechargeOrderFailure, '充值订单创建失败');

    run('delete from PaymentMethod where id = ?', brokenPaymentMethodId);
    paymentMethodIds.splice(paymentMethodIds.indexOf(brokenPaymentMethodId), 1);

    seedPaymentMethod({
      name: `${PREFIX}-payment-config-broken`,
      config: '{',
      createdAt: Date.now(),
      sortOrder: -999,
    });
    const rechargeGatewayFailure = await call('/api/recharge', {
      token: healthyToken,
      body: { amount_usd: 10, pay_type: 'alipay' },
    });
    check(
      'recharge malformed gateway config stays explicit 502',
      rechargeGatewayFailure.status === 502
        && rechargeGatewayFailure.data?.error === '支付网关创建失败',
      `${rechargeGatewayFailure.status} ${rechargeGatewayFailure.text.slice(0, 200)}`,
    );

    const callbackPaymentMethodId = seedPaymentMethod({
      name: `${PREFIX}-payment-callback-broken`,
      config: '{',
      createdAt: Date.now(),
      sortOrder: -998,
    });
    const callbackOrder = seedRechargeOrder({
      userId: healthy.id,
      paymentMethodId: callbackPaymentMethodId,
    });
    const callbackParams = new URLSearchParams({
      trade_status: 'TRADE_SUCCESS',
      out_trade_no: String(callbackOrder.id),
    });
    const paymentCallbackFailure = await call(`/api/payment/notify/epay?${callbackParams}`, {
      method: 'GET',
    });
    const paymentLog = q1(
      'select message, payload from PaymentLog where orderId = ? order by id desc limit 1',
      callbackOrder.id,
    );
    check(
      'payment callback malformed config returns generic failure',
      paymentCallbackFailure.status === 500 && paymentCallbackFailure.text === 'fail',
      `${paymentCallbackFailure.status} ${paymentCallbackFailure.text.slice(0, 200)}`,
    );
    check(
      'payment callback audit log stores generic message only',
      paymentLog?.message === '支付回调处理失败'
        && !LEAK_RE.test(`${paymentLog.message}\n${paymentLog.payload}`),
      JSON.stringify(paymentLog ?? null).slice(0, 240),
    );

    const passkeyPassword = 'FixturePass2026!';
    const passkeyUser = seedUser({
      username: `${PREFIX}-passkey`,
      passwordHash: await bcrypt.hash(passkeyPassword, 8),
    });
    const passkeyCeremonyId = seedWebAuthnRegistrationCeremony({
      id: `${PREFIX}-passkey-ceremony`,
      userId: passkeyUser.id,
    });
    const passkeyFailure = await call('/api/user/passkeys/registration/verify', {
      token: tokenFor(passkeyUser),
      body: {
        flow_id: `${PREFIX}-passkey-flow`,
        ceremony_id: passkeyCeremonyId,
        name: 'Regression passkey',
        credential: {
          id: 'fixture-invalid-credential',
          rawId: 'fixture-invalid-credential',
          type: 'public-key',
          response: {
            clientDataJSON: 'not-valid-base64url',
            attestationObject: 'not-valid-base64url',
          },
          clientExtensionResults: {},
        },
      },
    });
    const passkeyEvent = q1(
      `select detail, status from SecurityEvent
       where userId = ? and action = 'passkey_add'
       order by createdAt desc, rowid desc limit 1`,
      passkeyUser.id,
    );
    check(
      'passkey verify malformed credential stays safe business failure',
      passkeyFailure.status === 400
        && passkeyFailure.data?.error === 'Passkey 注册失败'
        && !LEAK_RE.test(JSON.stringify(passkeyFailure.data)),
      `${passkeyFailure.status} ${passkeyFailure.text.slice(0, 200)}`,
    );
    check(
      'passkey verify audit log stores fixed failure reason',
      passkeyEvent?.status === 'failed'
        && passkeyEvent?.detail === 'reason=passkey_registration_failed',
      JSON.stringify(passkeyEvent ?? null).slice(0, 240),
    );

    const brokenTicketId = seedTicket({ key: 'broken-ticket', userId: healthy.id });
    const ticketReplyFailure = await call(`/api/support/tickets/${brokenTicketId}`, {
      token: healthyToken,
      body: { content: '这是一条回归测试回复' },
    });
    assertGeneric500('support/tickets malformed message', ticketReplyFailure, '发言失败，请稍后重试');

    const adminTicketReplyFailure = await call(`/api/admin/tickets/${brokenTicketId}`, {
      token: adminToken,
      body: { content: '这是一条后台回归测试回复' },
    });
    assertGeneric500(
      'admin/tickets malformed message',
      adminTicketReplyFailure,
      '回复失败，请稍后重试',
    );

    const closedTicketId = seedTicket({
      key: 'closed-ticket',
      userId: healthy.id,
      status: 'closed',
      brokenMessage: false,
    });
    const closedTicketReply = await call(`/api/support/tickets/${closedTicketId}`, {
      token: healthyToken,
      body: { content: '关闭状态下不应该允许回复' },
    });
    check(
      'support/tickets closed reply stays business 409',
      closedTicketReply.status === 409
        && closedTicketReply.data?.error === '工单已关闭，请重新开启后再继续沟通',
      `${closedTicketReply.status} ${closedTicketReply.text.slice(0, 200)}`,
    );

    const telegramPassword = 'FixturePass2026!';
    const telegramUser = seedUser({
      username: `${PREFIX}-telegram`,
      passwordHash: await bcrypt.hash(telegramPassword, 8),
    });
    const telegramToken = tokenFor(telegramUser);
    const telegramChallengeId = seedSecurityChallenge({
      id: `${PREFIX}-telegram-challenge`,
      userId: telegramUser.id,
      target: `${telegramUser.username}@t.local`,
    });
    const telegramBroken = await call('/api/user/telegram/bind-link', {
      token: telegramToken,
      body: {
        password: telegramPassword,
        current_challenge_id: telegramChallengeId,
        current_channel: 'email',
        current_code: '123456',
      },
    });
    assertGeneric500('user/telegram/bind-link malformed challenge', telegramBroken, 'Telegram 绑定链接生成失败');

    const badTeamOwner = seedUser({
      username: `${PREFIX}-team-owner`,
      expireDate: 'not-a-date',
    });
    const teamFailure = await call('/api/team/members', {
      token: tokenFor(badTeamOwner),
      method: 'GET',
    });
    assertGeneric500('team/members malformed owner date', teamFailure, 'Failed to fetch team members');

    const invalidOption = await call('/api/shop/recharge', {
      token: healthyToken,
      body: { method: 'time', option: 'invalid', commit: false },
    });
    check(
      'shop/recharge invalid option stays business 400',
      invalidOption.status === 400 && invalidOption.data?.error === '请选择有效的时间换流量包',
      `${invalidOption.status} ${invalidOption.text.slice(0, 200)}`,
    );

    const malformedTraffic = await call('/api/shop/recharge', {
      token: healthyToken,
      body: { method: 'balance', traffic_gb: 'not-a-number', commit: false },
    });
    check(
      'shop/recharge non-finite traffic input stays business 400',
      malformedTraffic.status === 400 && malformedTraffic.data?.error === '请选择有效的流量包',
      `${malformedTraffic.status} ${malformedTraffic.text.slice(0, 200)}`,
    );

    const insufficient = await call('/api/shop/recharge', {
      token: healthyToken,
      body: { method: 'balance', traffic_gb: 100, commit: true },
    });
    check(
      'shop/recharge balance failure stays business 400',
      insufficient.status === 400 && insufficient.data?.error === '余额不足，无法购买流量包',
      `${insufficient.status} ${insufficient.text.slice(0, 200)}`,
    );

    const notifySource = source('lib/notify.ts');
    const telegramNotifySource = source('lib/telegram-notify.ts');
    const autoRenewSource = source('lib/auto-renew.ts');
    const adminMembersSource = source('app/api/admin/members/route.ts');
    check(
      'notification delivery failures never persist arbitrary Error.message',
      notifySource.includes("attempt.message = '邮件发送失败'")
        && notifySource.includes("attempt.message = 'Telegram 发送失败'")
        && !notifySource.includes("String(error?.message || error).slice(0, 300)"),
      'lib/notify.ts',
    );
    check(
      'Telegram event failures never persist arbitrary Error.message',
      telegramNotifySource.includes("const message = 'Telegram 发送失败'")
        && !telegramNotifySource.includes("String(error?.message || error).slice(0, 300)"),
      'lib/telegram-notify.ts',
    );
    check(
      'auto-renew failures use the PublicError boundary',
      autoRenewSource.includes("safeErrorDetail(error, '自动续费失败')")
        && !autoRenewSource.includes('error instanceof Error ? error.message : String(error)'),
      'lib/auto-renew.ts',
    );
    check(
      'admin member create only forwards explicit upstream business messages',
      adminMembersSource.includes('failure.upstreamOk === false')
        && adminMembersSource.includes("toUpstreamFailureMessage(error) || '上游成员创建失败'")
        && !adminMembersSource.includes('const upstreamMessage = error.response?.data?.msg'),
      'app/api/admin/members/route.ts',
    );

    checkUpstreamIsolation({ logStart, check, requireTrace: false });
  } finally {
    await releaseUpstream();
    cleanup();
  }
}

main()
  .catch((error) => {
    console.error('API error leak check crashed:', error);
    failures += 1;
  })
  .finally(() => {
    try {
      db.close();
    } catch (error) {
      console.error('database close failed:', error);
      failures += 1;
    } finally {
      console.log(failures === 0 ? `\nALL GREEN (${checks} checks)` : `\n${failures}/${checks} FAILURES`);
      process.exit(failures === 0 ? 0 : 1);
    }
  });
