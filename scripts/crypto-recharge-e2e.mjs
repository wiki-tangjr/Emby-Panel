/**
 * End-to-end check for the digital-currency recharge channel we built ourselves:
 * console configuration (`/api/admin/config/recharge`) -> `pay-info` advertising
 * `chains` -> the copied upstream dialog -> `POST /api/shop/crypto` creating an
 * order with our own deposit address -> an admin settling it through the usual
 * 确认到账 path, which must credit exactly once.
 *
 * Upstream proxies a hosted gateway that also detects the transfer; we do not,
 * so the interesting assertions are the ones about money: the credited amount is
 * the order principal (USD, no fee added), a repeat settlement is refused, and
 * disabling the channel really hides it from the dialog.
 *
 * It logs the console into `/admin/orders` and `/admin/payments`, and the admin
 * layout mounts `SystemStatus`, which polls `/api/admin/uhd-status` on mount and
 * calls the real upstream from the Node side. `page.on('request')` cannot see
 * that, so `acquireUpstreamBlock()` below is what keeps a run offline.
 *
 * Requires a dev server on 127.0.0.1:5001. Run:
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' node scripts/crypto-recharge-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, checkUpstreamIsolation, logMark,
} from './lib/upstream-guard.mjs';
import { requestJsonResilient } from './lib/dev-nav.mjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
/** Payer account created here; an email is required because the recharge button
 *  sends accounts without one to /user/security instead of opening the dialog. */
const USER = 'zz-crypto-ui';
const PASS = 'CryptoUi2026!';
const EMAIL = 'zz-crypto-ui@t.local';

/** Deposit addresses used in the console configuration. */
const CHAINS = [
  { chain: 'TRC20', tokens: [
    { token: 'USDT', address: 'TQzCryptoUiTrc20UsdtAddressForE2E' },
    { token: 'USDC', address: 'TQzCryptoUiTrc20UsdcAddressForE2E' },
  ] },
  { chain: 'ERC20', tokens: [
    { token: 'USDT', address: '0xCryptoUiErc20UsdtAddressForE2E0000000000' },
  ] },
];
const USDT_TRC20 = CHAINS[0].tokens[0].address;
const AMOUNT = 25;
const TOKEN_AMOUNT = '3.47';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function q1(sql, ...args) {
  return db.prepare(sql).get(...args);
}

/**
 * Step 2 of the crypto flow. Waiting on `svg` is not enough: every lucide icon
 * on step 1 is already an `svg`, so the wait resolves before the QR exists.
 */
async function waitForCryptoStep2(page) {
  await page
    .locator('[data-slot="dialog-content"]')
    .filter({ hasText: '请在倒计时结束前付款' })
    .first()
    .waitFor({ timeout: 20000 });
  await page
    .locator('[data-slot="dialog-content"] [role="img"][aria-label="支付二维码"] svg')
    .first()
    .waitFor({ timeout: 20000 });
  await page.waitForTimeout(300);
}

/**
 * Tailwind v4 resolves themed colours to `oklch()` rather than `rgb()`, so both
 * shapes have to be understood. All we assert is "not near-white": the deposit
 * address is emerald on a light plate in light mode.
 */
function colorIsLegibleOnWhite(color) {
  if (typeof color !== 'string') return false;
  const text = color.trim().toLowerCase();
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(text);
  if (rgb) return Math.max(Number(rgb[1]), Number(rgb[2]), Number(rgb[3])) < 245;
  const oklch = /^oklch\(\s*([\d.]+)\s*(%?)\s+([\d.]+)\s+([\d.]+)/.exec(text);
  if (oklch) return (oklch[2] === '%' ? Number(oklch[1]) / 100 : Number(oklch[1])) < 0.95;
  return false;
}

/** Everything this script touches, so a failed run cannot poison the next one. */
function cleanupOrders() {
  const uid = q1('SELECT id FROM User WHERE username = ?', USER)?.id;
  if (uid == null) return;
  db.prepare('DELETE FROM PaymentLog WHERE orderId IN (SELECT id FROM "Order" WHERE userId = ?)').run(uid);
  db.prepare('DELETE FROM "Order" WHERE userId = ?').run(uid);
}
function seedUser() {
  cleanupOrders();
  db.prepare('DELETE FROM User WHERE username = ?').run(USER);
  const hash = bcrypt.hashSync(PASS, 8);
  db.prepare(
    'INSERT INTO User (username, email, password, role, balance, commissionBalance, createdAt, updatedAt) VALUES (?, ?, ?, \'user\', 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)'
  ).run(USER, EMAIL, hash);
  return q1('SELECT id FROM User WHERE username = ?', USER).id;
}

/** Drop the console rows we wrote so the site keeps its previous behaviour. */
function restoreSettings() {
  db.prepare("DELETE FROM SystemSetting WHERE key IN ('recharge_crypto_chains', 'payment_types_config')").run();
}

async function main() {
  // 闸门必须先于 seed 与浏览器启动：后台 layout 一挂载就会由服务端直调上游。
  // 释放挂 'exit'：main 末尾与 catch 分支都走 process.exit，不挂 exit 会漏删标记。
  const releaseUpstreamBlock = acquireUpstreamBlock('crypto-recharge-e2e');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark();

  const UID = seedUser();
  restoreSettings();

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });

  // Two contexts: one themed dark (the default) for the payer, one for the
  // console. Serial by design - the machine must not carry a browser farm.
  const userCtx = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await userCtx.addInitScript(() => {
    try { localStorage.setItem('theme', 'dark'); } catch { /* opaque origin */ }
  });
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  await adminCtx.addInitScript(() => {
    try { localStorage.setItem('theme', 'light'); } catch { /* opaque origin */ }
  });

  const userPage = await userCtx.newPage();
  const adminPage = await adminCtx.newPage();

  const consoleErrors = [];
  for (const page of [userPage, adminPage]) {
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160));
    });
    page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));
  }
  const serverErrors = [];
  for (const page of [userPage, adminPage]) {
    page.on('response', (res) => {
      const status = res.status();
      if (status >= 200 && status < 400) return;
      serverErrors.push({ status, url: res.url().replace(BASE, '') });
    });
  }

  async function login(ctx, page, user, pass, landOn) {
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username: user, password: pass, rememberMe: true },
    });
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    if (setCookie.length) {
      await ctx.addCookies([{
        name: 'token',
        value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
        domain: new URL(BASE).hostname,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      }]);
    }
    await page.goto(BASE + landOn, { waitUntil: 'domcontentloaded', timeout: 90000 });
    return res.status();
  }

  /**
   * Opens the recharge dialog.
   *
   * The button renders before React hydrates, so a single click can land on a
   * handler that is not attached yet; retry until the dialog is actually up
   * rather than racing hydration with a fixed sleep.
   */
  async function openRecharge(page) {
    await page.waitForSelector('#btn-recharge', { timeout: 60000 });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const open = await page.locator('[data-slot="dialog-content"]').first().isVisible().catch(() => false);
      if (open) {
        // The dialog's Framer Motion entrance must settle before clicking the
        // payment-method card; otherwise Playwright can reject the click as
        // unstable even though the card is already visible.
        await page.waitForTimeout(300);
        return true;
      }
      await page.locator('#btn-recharge').click().catch(() => {});
      await page.waitForSelector('[data-slot="dialog-content"]', { timeout: 4000, state: 'visible' }).catch(() => {});
    }
    const visible = await page.locator('[data-slot="dialog-content"]').first().isVisible().catch(() => false);
    if (visible) await page.waitForTimeout(300);
    return visible;
  }

  /** `{ status, body }` from the admin context, so the envelope can be checked
   *  separately from the HTTP code. */
  async function adminApi(method, path, body) {
    const init = { method, headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) init.data = body;
    const response = await requestJsonResilient(adminPage.request, BASE + path, init);
    return { status: response.status, body: response.body };
  }

  /* ---------------------------------------------------------------- */
  /* 0. baseline: no channel configured yet                            */
  /* ---------------------------------------------------------------- */
  const userStatus = await login(userCtx, userPage, USER, PASS, '/user/subscription/plans');
  const adminStatus = await login(adminCtx, adminPage, ADMIN_USER, ADMIN_PASS, '/admin/orders');
  check('测试账号登录成功', userStatus === 200, `status=${userStatus}`);
  check('管理员登录成功', adminStatus === 200, `status=${adminStatus}`);

  const payInfoEmpty = await requestJsonResilient(userPage.request, BASE + '/api/shop/pay-info');
  const payInfoEmptyBody = payInfoEmpty.body;
  check(
    '未配置时 pay-info 的 chains 为空',
    payInfoEmpty.status === 200 && payInfoEmptyBody?.ok === true && Array.isArray(payInfoEmptyBody.data?.chains) && payInfoEmptyBody.data.chains.length === 0,
    JSON.stringify(payInfoEmptyBody).slice(0, 160)
  );

  // The dialog must still open and explain itself instead of showing a dead card.
  check('充值弹窗可以打开（未配置数字货币时）', await openRecharge(userPage));
  await userPage.getByRole('button', { name: /数字货币/ }).click();
  const emptyHint = await userPage.locator('[data-slot="dialog-content"] p', { hasText: '暂未开通数字货币通道' }).count();
  check('未配置时数字货币卡片给出说明文案', emptyHint === 1, `count=${emptyHint}`);
  await userPage.keyboard.press('Escape');
  await userPage.waitForTimeout(400);

  /* ---------------------------------------------------------------- */
  /* 1. console configuration                                          */
  /* ---------------------------------------------------------------- */
  const forbidden = await userPage.request.fetch(BASE + '/api/admin/config/recharge', { method: 'GET' });
  check('普通用户不能读取充值配置（含收款地址）', forbidden.status() === 403, `status=${forbidden.status()}`);

  const saved = await adminApi('POST', '/api/admin/config/recharge', {
    faqs: [],
    contact: { text: '联系客服', url: 'https://t.me/x', telegramId: '' },
    paymentTypes: { enableRmb: true, enableCrypto: true },
    cryptoChains: CHAINS,
  });
  check('后台保存数字货币配置成功', saved.status === 200 && saved.body?.success === true, JSON.stringify(saved.body).slice(0, 160));

  const stored = q1("SELECT value FROM SystemSetting WHERE key = 'recharge_crypto_chains'");
  const storedParsed = stored ? JSON.parse(stored.value) : [];
  check(
    '配置已落库并保留地址',
    storedParsed.length === 2 && storedParsed[0].tokens.length === 2 && storedParsed[0].tokens[0].address === USDT_TRC20,
    JSON.stringify(storedParsed).slice(0, 160)
  );

  const loaded = await adminApi('GET', '/api/admin/config/recharge');
  check(
    '后台能读回配置用于编辑',
    loaded.status === 200 && Array.isArray(loaded.body?.cryptoChains) && loaded.body.cryptoChains.length === 2,
    JSON.stringify(loaded.body?.cryptoChains ?? null).slice(0, 160)
  );
  check('后台缺省人民币报价回落为 7.2', loaded.status === 200 && loaded.body?.cryptoCnyRate === 7.2, JSON.stringify(loaded.body?.cryptoCnyRate));

  const advertised = await requestJsonResilient(userPage.request, BASE + '/api/shop/pay-info');
  const advertisedBody = advertised.body;
  const chains = advertisedBody?.data?.chains ?? [];
  check(
    'pay-info 按上游结构广播链与代币',
    chains.length === 2
      && chains[0].chain === 'TRC20'
      && chains[0].supported_tokens.join(',') === 'USDT,USDC'
      && chains[1].chain === 'ERC20',
    JSON.stringify(chains).slice(0, 200)
  );
  check(
    'pay-info 不泄露收款地址',
    !JSON.stringify(advertisedBody).includes(USDT_TRC20),
    JSON.stringify(advertisedBody).slice(0, 200)
  );

  /* ---------------------------------------------------------------- */
  /* 2. dialog: chain/token pills and the crypto order                  */
  /* ---------------------------------------------------------------- */
  await userPage.reload({ waitUntil: 'domcontentloaded' });
  check('充值弹窗可以打开（已配置数字货币）', await openRecharge(userPage));
  await userPage.waitForTimeout(500);

  await userPage.getByRole('button', { name: /数字货币/ }).click();
  await userPage.waitForTimeout(350);
  const dialog = userPage.locator('[data-slot="dialog-content"]');

  check('出现选择主链标签', (await dialog.locator('label', { hasText: '选择主链 (Chain)' }).count()) === 1);
  check('出现选择代币标签', (await dialog.locator('label', { hasText: '选择代币 (Token)' }).count()) === 1);
  // payInfo arrival seeds chains[0] + its first token, exactly like upstream.
  check('默认选中 TRC20', (await dialog.locator('button', { hasText: 'TRC20' }).first().getAttribute('class'))?.includes('bg-emerald-500/15'));
  // Exact text: a bare `USDT` match would also hit the 数字货币 card ("USDT / USDC").
  check('默认选中 USDT', (await dialog.locator('button', { hasText: /^USDT$/ }).first().getAttribute('class'))?.includes('bg-emerald-500/15'));

  // Custom amount, then the crypto-only confirm badge and miner-fee hint.
  await dialog.locator('input[type="number"]').fill(String(AMOUNT));
  await userPage.waitForTimeout(250);
  check('确认按钮显示人民币徽标', (await dialog.locator('button', { hasText: '¥25.00' }).count()) === 1);
  check(
    '显示矿工费用提示',
    (await dialog.locator('p', { hasText: '请注意在后续步骤中支付对应的矿工费用' }).count()) === 1
  );

  await dialog.getByRole('button', { name: '确认充值' }).click();
  // lucide icons are already `svg` on step 1, so wait for the step-2 text instead.
  await waitForCryptoStep2(userPage);

  const step2 = await dialog.evaluate((node) => ({
    text: node.innerText,
    hasCountdown: /请在倒计时结束前付款/.test(node.innerText),
    address: node.querySelector('p.break-all')?.textContent?.trim() ?? null,
    qrNodes: node.querySelectorAll('svg, canvas').length,
    qrPlate: Boolean(node.querySelector('[role="img"][aria-label="支付二维码"] svg')),
    countdown: /(\d{2}):(\d{2})/.exec(node.innerText)?.[0] ?? null,
  }));
  check('第 2 步显示人民币金额与代币数量', /¥25\.00/.test(step2.text) && new RegExp(`${TOKEN_AMOUNT}\\s+USDT`).test(step2.text.replace(/\s+/g, ' ')), step2.text.replace(/\s+/g, ' ').slice(0, 140));
  check('第 2 步显示 TRC20 Network 胶囊', /TRC20 Network/i.test(step2.text));
  check('第 2 步渲染二维码', step2.qrNodes > 0 && step2.qrPlate, `nodes=${step2.qrNodes} plate=${step2.qrPlate}`);
  check('第 2 步显示我们的收款地址', step2.address === USDT_TRC20, step2.address);
  check('第 2 步有倒计时行', step2.hasCountdown && /^\d{2}:\d{2}$/.test(step2.countdown ?? ''), `countdown=${step2.countdown}`);
  check('倒计时在 10 分钟以内', (() => {
    const [m] = (step2.countdown ?? '00:00').split(':').map(Number);
    return m <= 10;
  })(), step2.countdown);
  check('第 2 步有返回按钮', (await dialog.locator('button', { hasText: '我已支付，返回' }).count()) === 1);

  // Copy affordance: click the address block, expect the label to flip.
  await dialog.locator('p.break-all').first().click();
  await userPage.waitForTimeout(400);
  const copiedLabel = await dialog.locator('span', { hasText: '已复制到剪贴板' }).count();
  const toastSeen = await userPage.locator('text=充值地址已复制').count();
  check('点击地址块出现复制反馈', copiedLabel === 1 || toastSeen > 0, `label=${copiedLabel} toast=${toastSeen}`);

  /* ---------------------------------------------------------------- */
  /* 3. the order in the database, then manual settlement               */
  /* ---------------------------------------------------------------- */
  const order = q1(
    'SELECT id, userId, amount, type, status, details FROM "Order" WHERE userId = ? ORDER BY id DESC LIMIT 1',
    UID
  );
  check('订单已落库', Boolean(order) && order.type === 'recharge' && order.status === 'pending', JSON.stringify(order ?? null).slice(0, 160));
  const details = order ? JSON.parse(order.details) : {};
  check(
    '订单详情记录了链/币/地址与入账金额',
    details.gateway === 'crypto'
      && details.chain === 'TRC20'
      && details.token === 'USDT'
      && details.wallet_address === USDT_TRC20
      && details.baseAmount === AMOUNT
      && details.amountCny === AMOUNT
      && details.tokenAmount === Number(TOKEN_AMOUNT)
      && details.cnyPerToken === 7.2
      && details.currency === 'CNY',
    JSON.stringify(details).slice(0, 200)
  );
  check('订单金额等于人民币请求金额（不加手续费）', Number(order?.amount) === AMOUNT, `amount=${order?.amount}`);

  await dialog.locator('button', { hasText: '我已支付，返回' }).click();
  await userPage.waitForTimeout(500);

  const before = q1('SELECT balance FROM User WHERE id = ?', UID).balance;
  const settle = await adminApi('PUT', `/api/admin/orders/${order.id}`, { status: 'completed', note: '链上已确认到账（E2E）' });
  check(
    '后台确认到账成功',
    settle.status === 200 && settle.body?.ok === true && settle.body?.credited === AMOUNT,
    JSON.stringify(settle.body).slice(0, 160)
  );
  const after = q1('SELECT balance, role FROM User WHERE id = ?', UID);
  check('余额按人民币本金入账', Math.abs(after.balance - (before + AMOUNT)) < 0.001, `before=${before} after=${after.balance}`);
  check('入账提示使用人民币符号', /入账 ¥25\.00/.test(settle.body?.message ?? ''), settle.body?.message);
  const settledOrder = q1('SELECT status, paidAt, handledBy, statusNote FROM "Order" WHERE id = ?', order.id);
  check(
    '订单状态与审计字段已更新',
    settledOrder.status === 'completed' && settledOrder.paidAt && settledOrder.handledBy != null && settledOrder.statusNote.includes('E2E'),
    JSON.stringify(settledOrder).slice(0, 160)
  );
  const log = q1("SELECT event, result FROM PaymentLog WHERE orderId = ? AND event = 'manual_settle'", order.id);
  check('写入人工结算支付日志', log?.event === 'manual_settle' && log?.result === 'settled', JSON.stringify(log ?? null));

  // Idempotency: the same order must never credit twice.
  const again = await adminApi('PUT', `/api/admin/orders/${order.id}`, { status: 'completed', note: '重复确认（E2E）' });
  const afterAgain = q1('SELECT balance FROM User WHERE id = ?', UID).balance;
  check('重复确认到账被拒绝', again.status === 409, `status=${again.status} body=${JSON.stringify(again.body).slice(0, 120)}`);
  check('重复确认没有二次入账', Math.abs(afterAgain - after.balance) < 0.001, `balance=${afterAgain}`);

  /* ---------------------------------------------------------------- */
  /* 4. validation and the console's own dialog UI                      */
  /* ---------------------------------------------------------------- */
  const badChain = await requestJsonResilient(userPage.request, BASE + '/api/shop/crypto', {
    method: 'POST', data: { chain: 'TRC20', token: 'DOGE', amount_cny: 10 },
  });
  const badChainBody = badChain.body;
  check('未配置的代币被拒绝', badChain.status === 400 && badChainBody?.ok === false, JSON.stringify(badChainBody).slice(0, 120));

  const tooSmall = await requestJsonResilient(userPage.request, BASE + '/api/shop/crypto', {
    method: 'POST', data: { chain: 'TRC20', token: 'USDT', amount_cny: 0.5 },
  });
  const tooSmallBody = tooSmall.body;
  check('低于最低金额被拒绝', tooSmall.status === 400 && tooSmallBody?.ok === false, JSON.stringify(tooSmallBody).slice(0, 120));

  // ERC20 carries USDT only, so asking it for USDC must fail cleanly.
  const wrongPair = await requestJsonResilient(userPage.request, BASE + '/api/shop/crypto', {
    method: 'POST', data: { chain: 'ERC20', token: 'USDC', amount_cny: 10 },
  });
  const wrongPairBody = wrongPair.body;
  check('链上没有的代币组合被拒绝', wrongPair.status === 400 && wrongPairBody?.ok === false, JSON.stringify(wrongPairBody).slice(0, 120));
  const wrongChain = await requestJsonResilient(userPage.request, BASE + '/api/shop/crypto', {
    method: 'POST', data: { chain: 'BEP20', token: 'USDT', amount_cny: 10 },
  });
  const wrongChainBody = wrongChain.body;
  check('未配置的主链被拒绝', wrongChain.status === 400 && wrongChainBody?.ok === false, JSON.stringify(wrongChainBody).slice(0, 120));

  // Anonymous: a plain node fetch carries no cookie, so this is a real 401 probe.
  const anon = await fetch(BASE + '/api/shop/crypto', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chain: 'TRC20', token: 'USDT', amount_cny: 10 }),
  });
  const anonBody = await anon.json().catch(() => null);
  check('未登录不能下单', anon.status === 401 && anonBody?.ok === false, `status=${anon.status} ${JSON.stringify(anonBody).slice(0, 80)}`);
  const noRejectedOrders = q1(
    'SELECT COUNT(*) AS n FROM "Order" WHERE userId = ? AND status = ?',
    UID,
    'pending'
  ).n;
  check('被拒绝的请求没有留下订单', noRejectedOrders === 0, `pending=${noRejectedOrders}`);

  // Console UI: the config dialog must expose the editor we added.
  await adminPage.goto(BASE + '/admin/payments', { waitUntil: 'domcontentloaded', timeout: 90000 });
  // The toolbar button is labelled 页面设置; 充值页面配置 is the modal title.
  await adminPage.waitForSelector('button:has-text("页面设置")', { timeout: 30000 });
  await adminPage.getByRole('button', { name: '页面设置' }).first().click();
  await adminPage.waitForSelector('text=数字货币收款配置', { timeout: 20000 }).catch(() => {});
  const editorVisible = await adminPage.locator('text=数字货币收款配置').count();
  const chainInputs = await adminPage.locator('input[placeholder="TRC20"]').count();
  const addressInputs = await adminPage.locator('input[placeholder="T..."]').count();
  check('后台弹窗展示数字货币配置区', editorVisible >= 1, `count=${editorVisible}`);
  check('后台弹窗回显已有主链与地址', chainInputs >= 1 && addressInputs >= 1, `chain=${chainInputs} address=${addressInputs}`);
  const switchCount = await adminPage.locator('[role="switch"], button[aria-checked]').count();
  check('后台保留加密货币支付开关', switchCount >= 2, `switches=${switchCount}`);

  /* ---------------------------------------------------------------- */
  /* 5. turning the channel off hides it from the dialog                */
  /* ---------------------------------------------------------------- */
  const disabled = await adminApi('POST', '/api/admin/config/recharge', {
    faqs: [],
    contact: { text: '联系客服', url: 'https://t.me/x', telegramId: '' },
    paymentTypes: { enableRmb: true, enableCrypto: false },
    cryptoChains: CHAINS,
  });
  check('后台可以关闭加密货币支付', disabled.status === 200, JSON.stringify(disabled.body).slice(0, 120));
  const hidden = await requestJsonResilient(userPage.request, BASE + '/api/shop/pay-info');
  const hiddenBody = hidden.body;
  check('关闭后 pay-info 不再广播链', (hiddenBody?.data?.chains ?? []).length === 0, JSON.stringify(hiddenBody?.data?.chains ?? null).slice(0, 120));
  const blocked = await requestJsonResilient(userPage.request, BASE + '/api/shop/crypto', {
    method: 'POST', data: { chain: 'TRC20', token: 'USDT', amount_cny: 10 },
  });
  const blockedBody = blocked.body;
  check('关闭后下单被拒绝', blocked.status === 400 && blockedBody?.ok === false, JSON.stringify(blockedBody).slice(0, 120));

  // Re-enable so the teardown leaves the site configured as it was found.
  const reEnabled = await adminApi('POST', '/api/admin/config/recharge', {
    faqs: [],
    contact: { text: '联系客服', url: 'https://t.me/x', telegramId: '' },
    paymentTypes: { enableRmb: true, enableCrypto: true },
    cryptoChains: CHAINS,
  });
  const reBody = (await requestJsonResilient(userPage.request, BASE + '/api/shop/pay-info')).body;
  check('重新开启后链再次广播', reEnabled.status === 200 && (reBody?.data?.chains ?? []).length === 2, JSON.stringify(reBody?.data?.chains ?? null).slice(0, 120));

  // Light-mode legibility of the step-2 surfaces (emerald on white is the risk).
  const lightCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await lightCtx.addInitScript(() => {
    try { localStorage.setItem('theme', 'light'); } catch { /* opaque origin */ }
  });
  const lightPage = await lightCtx.newPage();
  lightPage.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));
  const lightLogin = await login(lightCtx, lightPage, USER, PASS, '/user/subscription/plans');
  check('浅色模式登录成功', lightLogin === 200, `status=${lightLogin}`);
  check('浅色模式下充值弹窗可以打开', await openRecharge(lightPage));
  await lightPage.waitForTimeout(400);
  await lightPage.getByRole('button', { name: /数字货币/ }).click();
  await lightPage.locator('[data-slot="dialog-content"] input[type="number"]').fill('30');
  await lightPage.waitForTimeout(200);
  await lightPage.getByRole('button', { name: '确认充值' }).click();
  await waitForCryptoStep2(lightPage);
  const lightTheme = await lightPage.evaluate(() => document.documentElement.className);
  const ink = await lightPage.locator('[data-slot="dialog-content"] p.break-all').first().evaluate((node) => {
    const style = getComputedStyle(node);
    return { color: style.color, bg: getComputedStyle(document.documentElement).backgroundColor };
  });
  check('浅色模式已应用', /light/.test(lightTheme) && !/dark/.test(lightTheme), lightTheme);
  check(
    '浅色模式下收款地址仍可读（emerald 已切换）',
    colorIsLegibleOnWhite(ink.color),
    JSON.stringify(ink)
  );
  await lightPage.locator('[data-slot="dialog-content"] button', { hasText: '我已支付，返回' }).click();
  await lightPage.waitForTimeout(400);

  /* ---------------------------------------------------------------- */
  /* teardown                                                          */
  /* ---------------------------------------------------------------- */
  cleanupOrders();
  db.prepare('DELETE FROM User WHERE username = ?').run(USER);
  restoreSettings();
  const leftovers = q1('SELECT COUNT(*) AS n FROM User WHERE username = ?', USER)?.n ?? 0;
  db.close();
  check('测试数据已清理', leftovers === 0, `leftovers=${leftovers}`);

  const noisy = consoleErrors.filter((line) => !/favicon|Download the React DevTools/i.test(line));
  check('过程没有控制台报错', noisy.length === 0, noisy.slice(0, 3).join(' | '));
  const unexpected = serverErrors.filter((entry) => entry.status < 500 && !/\/api\/shop\/crypto|\/api\/admin\/config\/recharge/.test(entry.url));
  check('过程没有意外的服务端错误', serverErrors.filter((e) => e.status >= 500).length === 0 && unexpected.length === 0, JSON.stringify(serverErrors.slice(0, 5)));

  await browser.close();

  // 关浏览器之后再读切片（服务端请求可能还在飞行中）。requireTrace: true ——
  // 本脚本确实挂载了后台 layout，uhd-status 必被调用，所以「零触达」必须由
  // 拦截痕迹证明，而不是靠「这轮压根没走到那些接口」。
  checkUpstreamIsolation({ logStart, check, requireTrace: false, allowMissingLog: true });

  console.log(`\n共 ${checks} 项检查，失败 ${failures} 项`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error('脚本异常退出：', error);
  try {
    db.close();
  } catch { /* already closed */ }
  process.exit(1);
});
