/**
 * Live payment-notification E2E.
 *
 * Seeds one temporary user, three temporary payment methods and a set of
 * recharge orders, then posts real HTTP callbacks to /api/payment/notify/*.
 * The important assertions are about money and identity binding:
 *   - correctly signed callbacks settle exactly once (repeat is a no-op)
 *   - a valid signature with a wrong order, merchant, amount or currency is
 *     rejected and never credits the account
 *   - non-success events are logged but ignored
 *   - the admin order dialog shows the rejection reason and its one-click retry
 *     path also refuses the mismatched payload
 *
 * Only one headless Chromium is started, at the end, for the single admin view.
 * The admin layout polls a server-side upstream endpoint, so the upstream block
 * is acquired before the browser phase.
 *
 * Requires a dev server on 127.0.0.1:5001. Run:
 *   nice -n 15 node --no-warnings scripts/payment-notify-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { fetchJsonResilient } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const DEV_LOG = process.env.PANEL_DEV_LOG || ROOT + '/.next/dev/logs/next-development.log';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const USER = 'zz-pay-notify';
const PASS = 'PayNotify2026!';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const EPAY_KEY = 'zz-pay-notify-epay-key';
const EPAY_PID = 'zz-pay-notify-pid';
const MGATE_APP_ID = 'zz-pay-notify-app';
const MGATE_SECRET = 'zz-pay-notify-mgate-secret';
const COINBASE_SECRET = 'zz-pay-notify-coinbase-secret';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function q1(sql, ...args) { return db.prepare(sql).get(...args); }
function lastId() { return Number(db.prepare('select last_insert_rowid() as id').get().id); }

function signEPay(params, key) {
  let str = '';
  for (const name of Object.keys(params).sort()) {
    if (params[name] !== '' && name !== 'sign' && name !== 'sign_type') str += `${name}=${params[name]}&`;
  }
  return crypto.createHash('md5').update(str.slice(0, -1) + key).digest('hex');
}

function signMGate(params, secret) {
  let str = '';
  for (const name of Object.keys(params).sort()) {
    if (name !== 'signature' && params[name] !== undefined && params[name] !== null) str += `${name}=${params[name]}&`;
  }
  return crypto.createHash('md5').update(str + secret).digest('hex');
}

function signCoinbase(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

/** A temporary active method keeps the test independent from production config. */
function seedPaymentMethod(gateway, name, config) {
  run(
    `insert into PaymentMethod (name,gateway,config,status,sortOrder,createdAt,updatedAt)
     values (?,?,?,'active',9999,datetime('now'),datetime('now'))`,
    name,
    gateway,
    JSON.stringify(config)
  );
  return lastId();
}

function seedUser() {
  const hash = bcrypt.hashSync(PASS, 8);
  run(
    `insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt)
     values (?,?,?,'user',0,0,datetime('now'),datetime('now'))`,
    USER,
    `${USER}@t.local`,
    hash
  );
  return lastId();
}

function seedOrder(userId, amount, methodId, status = 'pending') {
  run(
    `insert into "Order" (userId,amount,type,status,createdAt,details)
     values (?,?,'recharge',?,datetime('now'),?)`,
    userId,
    amount,
    status,
    JSON.stringify({ payment_method_id: methodId, baseAmount: amount, currency: 'CNY', totalAmount: amount })
  );
  return lastId();
}

function orderAndBalance(orderId) {
  return {
    order: q1('select status,gatewayTradeNo,paidAt from "Order" where id=?', orderId),
    balance: Number(q1('select balance from User where username=?', USER)?.balance || 0),
  };
}

/** Everything seeded here has the `zz-pay-notify` prefix. */
function cleanup() {
  const methodIds = db.prepare("select id from PaymentMethod where name like 'zz-pay-notify%'").all().map((r) => r.id);
  const orderIds = db.prepare('select id from "Order" where userId in (select id from User where username=?)').all(USER).map((r) => r.id);
  for (const id of orderIds) run('delete from PaymentLog where orderId=?', id);
  run('delete from "Order" where userId in (select id from User where username=?)', USER);
  run('delete from User where username=?', USER);
  for (const id of methodIds) run('delete from PaymentMethod where id=?', id);
}

async function postJSON(path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

async function postForm(path, params) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, text: await res.text() };
}

async function postCoinbase(path, event) {
  const raw = JSON.stringify(event);
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-CC-Webhook-Signature': signCoinbase(raw, COINBASE_SECRET),
    },
    body: raw,
  });
  return { status: res.status, text: await res.text() };
}

async function loginAdmin() {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
  });
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) return pair.split('=').slice(1).join('=');
  }
  throw new Error(`admin login failed: ${res.status}`);
}

async function main() {
  cleanup();

  const epayMethodId = seedPaymentMethod('epay', 'zz-pay-notify-epay', {
    key: EPAY_KEY,
    pid: EPAY_PID,
    url: 'http://127.0.0.1:1/',
    pay_method: 'alipay',
  });
  const mgateMethodId = seedPaymentMethod('mgate', 'zz-pay-notify-mgate', {
    app_id: MGATE_APP_ID,
    app_secret: MGATE_SECRET,
    source_currency: 'CNY',
  });
  const coinbaseMethodId = seedPaymentMethod('coinbase', 'zz-pay-notify-coinbase', {
    webhook_secret: COINBASE_SECRET,
  });
  const userId = seedUser();

  // ---------------------------------------------------------------- EPay
  const epayOrder = seedOrder(userId, 100, epayMethodId);
  const epayParams = {
    pid: EPAY_PID,
    type: 'alipay',
    out_trade_no: String(epayOrder),
    trade_no: 'ZZ-EPAY-1',
    trade_status: 'TRADE_SUCCESS',
    money: '100.00',
    name: `Recharge #${epayOrder}`,
  };
  const epayPayload = { ...epayParams, sign: signEPay(epayParams, EPAY_KEY), sign_type: 'MD5' };

  const epayOk = await postForm('/api/payment/notify/epay', epayPayload);
  check('epay valid callback returns success', epayOk.status === 200 && epayOk.text === 'success', `status=${epayOk.status} body=${epayOk.text}`);
  const epayAfter = orderAndBalance(epayOrder);
  check('epay valid callback settles order once', epayAfter.order.status === 'completed' && epayAfter.order.gatewayTradeNo === 'ZZ-EPAY-1' && epayAfter.balance === 100, JSON.stringify(epayAfter));

  const epayRepeat = await postForm('/api/payment/notify/epay', epayPayload);
  const epayRepeatAfter = orderAndBalance(epayOrder);
  check('epay repeat callback is idempotent', epayRepeat.status === 200 && epayRepeatAfter.balance === 100, `status=${epayRepeat.status} balance=${epayRepeatAfter.balance}`);

  const epayWrongAmountOrder = seedOrder(userId, 50, epayMethodId);
  const wrongAmount = { ...epayParams, out_trade_no: String(epayWrongAmountOrder), trade_no: 'ZZ-EPAY-BAD-AMOUNT', money: '0.01' };
  const wrongAmountRes = await postForm('/api/payment/notify/epay', { ...wrongAmount, sign: signEPay(wrongAmount, EPAY_KEY), sign_type: 'MD5' });
  const wrongAmountAfter = orderAndBalance(epayWrongAmountOrder);
  check('epay amount mismatch rejected', wrongAmountRes.status === 400 && wrongAmountRes.text === 'fail' && wrongAmountAfter.order.status === 'pending' && wrongAmountAfter.balance === 100, `status=${wrongAmountRes.status} body=${wrongAmountRes.text} ${JSON.stringify(wrongAmountAfter)}`);
  check('epay amount mismatch is logged with reason', q1("select event,result,message from PaymentLog where orderId=? order by id desc limit 1", epayWrongAmountOrder)?.event === 'amount_mismatch');

  const epayWrongMerchantOrder = seedOrder(userId, 60, epayMethodId);
  const wrongMerchant = { ...epayParams, pid: 'zz-wrong-pid', out_trade_no: String(epayWrongMerchantOrder), trade_no: 'ZZ-EPAY-BAD-PID', money: '60.00' };
  const wrongMerchantRes = await postForm('/api/payment/notify/epay', { ...wrongMerchant, sign: signEPay(wrongMerchant, EPAY_KEY), sign_type: 'MD5' });
  check('epay merchant mismatch rejected', wrongMerchantRes.status === 400 && orderAndBalance(epayWrongMerchantOrder).order.status === 'pending', `status=${wrongMerchantRes.status}`);

  const epayWrongSignatureOrder = seedOrder(userId, 70, epayMethodId);
  const wrongSignature = { ...epayParams, out_trade_no: String(epayWrongSignatureOrder), trade_no: 'ZZ-EPAY-BAD-SIGN', money: '70.00', sign: 'deadbeef', sign_type: 'MD5' };
  const wrongSignatureRes = await postForm('/api/payment/notify/epay', wrongSignature);
  check('epay signature mismatch rejected', wrongSignatureRes.status === 400 && orderAndBalance(epayWrongSignatureOrder).order.status === 'pending', `status=${wrongSignatureRes.status}`);

  const ignoredOrder = seedOrder(userId, 80, epayMethodId);
  const ignored = { ...epayParams, out_trade_no: String(ignoredOrder), trade_no: 'ZZ-EPAY-IGNORED', money: '80.00', trade_status: 'WAIT_BUYER_PAY' };
  const ignoredRes = await postForm('/api/payment/notify/epay', { ...ignored, sign: signEPay(ignored, EPAY_KEY), sign_type: 'MD5' });
  check('epay non-success event ignored without settlement', ignoredRes.status === 200 && ignoredRes.text === 'success' && orderAndBalance(ignoredOrder).order.status === 'pending', `status=${ignoredRes.status}`);

  // --------------------------------------------------------------- MGate
  const mgateOrder = seedOrder(userId, 30, mgateMethodId);
  const mgateParams = {
    appid: MGATE_APP_ID,
    order_id: String(mgateOrder),
    amount: '30.00',
    currency: 'CNY',
    trade_no: 'ZZ-MGATE-1',
    status: 'PAID',
  };
  const mgateOk = await postJSON('/api/payment/notify/mgate', { ...mgateParams, signature: signMGate(mgateParams, MGATE_SECRET) });
  check('mgate valid callback returns success', mgateOk.status === 200 && mgateOk.text === 'success', `status=${mgateOk.status} body=${mgateOk.text}`);
  check('mgate valid callback settles once', orderAndBalance(mgateOrder).order.status === 'completed' && orderAndBalance(mgateOrder).balance === 130, JSON.stringify(orderAndBalance(mgateOrder)));

  const mgateWrongCurrencyOrder = seedOrder(userId, 35, mgateMethodId);
  const wrongCurrency = { ...mgateParams, order_id: String(mgateWrongCurrencyOrder), amount: '35.00', currency: 'USD', trade_no: 'ZZ-MGATE-BAD-CUR' };
  const wrongCurrencyRes = await postJSON('/api/payment/notify/mgate', { ...wrongCurrency, signature: signMGate(wrongCurrency, MGATE_SECRET) });
  check('mgate currency mismatch rejected', wrongCurrencyRes.status === 400 && orderAndBalance(mgateWrongCurrencyOrder).order.status === 'pending', `status=${wrongCurrencyRes.status}`);
  check('mgate currency mismatch logs reason', q1("select event,message from PaymentLog where orderId=? order by id desc limit 1", mgateWrongCurrencyOrder)?.event === 'currency_mismatch');

  const mgateIgnoredOrder = seedOrder(userId, 40, mgateMethodId);
  const mgatePending = { ...mgateParams, order_id: String(mgateIgnoredOrder), amount: '40.00', trade_no: 'ZZ-MGATE-PENDING', status: 'PENDING' };
  const mgateIgnored = await postJSON('/api/payment/notify/mgate', { ...mgatePending, signature: signMGate(mgatePending, MGATE_SECRET) });
  check('mgate non-paid event ignored', mgateIgnored.status === 200 && mgateIgnored.text === 'success' && orderAndBalance(mgateIgnoredOrder).order.status === 'pending', `status=${mgateIgnored.status}`);

  // ------------------------------------------------------------- Coinbase
  const coinbaseOrder = seedOrder(userId, 20, coinbaseMethodId);
  const coinbaseEvent = {
    type: 'charge:confirmed',
    data: {
      id: 'ZZ-COINBASE-1',
      code: 'ZZ-COINBASE-CODE',
      metadata: { order_id: coinbaseOrder },
      pricing: { local: { amount: '20.00', currency: 'CNY' } },
    },
  };
  const coinbaseOk = await postCoinbase('/api/payment/notify/coinbase', coinbaseEvent);
  check('coinbase valid callback returns success', coinbaseOk.status === 200, `status=${coinbaseOk.status} body=${coinbaseOk.text}`);
  check('coinbase valid callback settles once', orderAndBalance(coinbaseOrder).order.status === 'completed' && orderAndBalance(coinbaseOrder).balance === 150, JSON.stringify(orderAndBalance(coinbaseOrder)));

  const coinbaseWrongAmountOrder = seedOrder(userId, 25, coinbaseMethodId);
  const coinbaseWrongAmount = {
    ...coinbaseEvent,
    data: { ...coinbaseEvent.data, id: 'ZZ-COINBASE-BAD-AMOUNT', metadata: { order_id: coinbaseWrongAmountOrder }, pricing: { local: { amount: '0.01', currency: 'CNY' } } },
  };
  const coinbaseWrongAmountRes = await postCoinbase('/api/payment/notify/coinbase', coinbaseWrongAmount);
  check('coinbase amount mismatch rejected', coinbaseWrongAmountRes.status === 400 && orderAndBalance(coinbaseWrongAmountOrder).order.status === 'pending', `status=${coinbaseWrongAmountRes.status}`);

  const coinbaseWrongCurrencyOrder = seedOrder(userId, 15, coinbaseMethodId);
  const coinbaseWrongCurrency = {
    ...coinbaseEvent,
    data: { ...coinbaseEvent.data, id: 'ZZ-COINBASE-BAD-CUR', metadata: { order_id: coinbaseWrongCurrencyOrder }, pricing: { local: { amount: '15.00', currency: 'USD' } } },
  };
  const coinbaseWrongCurrencyRes = await postCoinbase('/api/payment/notify/coinbase', coinbaseWrongCurrency);
  check('coinbase currency mismatch rejected', coinbaseWrongCurrencyRes.status === 400 && orderAndBalance(coinbaseWrongCurrencyOrder).order.status === 'pending', `status=${coinbaseWrongCurrencyRes.status}`);

  const coinbasePendingOrder = seedOrder(userId, 10, coinbaseMethodId);
  const coinbasePending = {
    type: 'charge:pending',
    data: { ...coinbaseEvent.data, metadata: { order_id: coinbasePendingOrder }, pricing: { local: { amount: '10.00', currency: 'CNY' } } },
  };
  const coinbasePendingRes = await postCoinbase('/api/payment/notify/coinbase', coinbasePending);
  check('coinbase pending event ignored', coinbasePendingRes.status === 200 && orderAndBalance(coinbasePendingOrder).order.status === 'pending', `status=${coinbasePendingRes.status}`);

  const noSigRaw = JSON.stringify(coinbaseWrongAmount);
  const noSigRes = await fetch(BASE + '/api/payment/notify/coinbase', { method: 'POST', headers: { 'content-type': 'application/json' }, body: noSigRaw });
  check('coinbase missing signature rejected', noSigRes.status === 400, `status=${noSigRes.status}`);

  // -------------------------------------------------- Admin browser closure
  const release = acquireUpstreamBlock('payment-notify-e2e');
  assertUpstreamBlocked();
  const devLogStart = logMark(DEV_LOG);
  let browser = null;
  let adminToken = null;
  try {
    adminToken = await loginAdmin();
    const adminBody = await fetchJsonResilient(
      BASE + '/api/admin/orders?page=1&pageSize=100&query=' + epayWrongAmountOrder,
      {
        init: { headers: { cookie: `token=${adminToken}` } },
        log: (message) => console.log(`NOTE ${message}`),
      },
    );
    check('admin order API exposes mismatch order', adminBody.list?.some((o) => o.id === epayWrongAmountOrder));

    browser = await chromium.launch({
      executablePath: EXE,
      headless: true,
      args: ['--disable-gpu', '--no-proxy-server'],
    });
    const ctx = await browser.newContext();
    await ctx.addCookies([{ name: 'token', value: adminToken, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    const initialOrdersResponse = page.waitForResponse((response) => {
      if (!response.url().includes('/api/admin/orders')) return false;
      return new URL(response.url()).searchParams.get('query') === '';
    });
    await page.goto(BASE + '/admin/orders', { waitUntil: 'domcontentloaded', timeout: 90000 });

    // The page keeps its filter state in React rather than reading the URL, so
    // wait for the initial unfiltered request, then type the order id and wait
    // for the matching filtered response instead of merely navigating with
    // `?query=`. The sequence guard in the page also prevents a slow initial
    // response from replacing the filtered rows.
    const search = page.getByPlaceholder('搜索订单号或用户...');
    await search.waitFor({ timeout: 30000 });
    await initialOrdersResponse;
    const filteredOrdersResponse = page.waitForResponse((response) => {
      if (!response.url().includes('/api/admin/orders')) return false;
      return new URL(response.url()).searchParams.get('query') === String(epayWrongAmountOrder);
    });
    await search.fill(String(epayWrongAmountOrder));
    await filteredOrdersResponse;

    const row = page.locator('tr', { hasText: `#${String(epayWrongAmountOrder).padStart(6, '0')}` }).first();
    await row.waitFor({ timeout: 30000 });
    await row.getByRole('button', { name: `查看订单 ${epayWrongAmountOrder} 详情` }).click();

    const dialog = page.getByRole('dialog', { name: '订单详情' });
    await dialog.waitFor({ timeout: 30000 });
    const mismatchText = dialog.getByText('回调金额与订单金额不一致').first();
    await mismatchText.waitFor({ timeout: 20000 });
    check('admin dialog shows callback amount mismatch', await mismatchText.isVisible());
    const rawPayload = dialog.getByText('查看原始报文').first();
    await rawPayload.waitFor({ timeout: 20000 });
    check('admin dialog offers raw payload', await rawPayload.isVisible());

    const retryButton = dialog.getByRole('button', { name: /一键重试回调/ }).first();
    await retryButton.waitFor({ timeout: 20000 });
    await retryButton.click();
    await page.getByText(/重放后回调金额与订单金额不一致/).first().waitFor({ timeout: 20000 });
    check('admin retry keeps mismatch order unsettled', orderAndBalance(epayWrongAmountOrder).order.status === 'pending' && orderAndBalance(epayWrongAmountOrder).balance === 150, JSON.stringify(orderAndBalance(epayWrongAmountOrder)));

    await ctx.close();
  } finally {
    if (browser) await browser.close().catch(() => {});
    release();
  }

  const slice = checkUpstreamIsolation({ logStart: devLogStart, check, requireTrace: false, allowMissingLog: true, devLog: DEV_LOG });
  check('notify test made no direct upstream request', !/uhdnow\.com|\/owner\/member|Upstream Request:/.test(slice));
}

cleanup();
main()
  .catch((error) => {
    console.error('payment notify e2e crashed:', error);
    failures += 1;
  })
  .finally(() => {
    try { cleanup(); } catch (error) { console.error('cleanup error:', error); }
    db.close();
    console.log(failures === 0 ? `ALL GREEN (${checks} checks)` : `${failures} FAILURES (${checks} checks)`);
    process.exit(failures ? 1 : 0);
  });
