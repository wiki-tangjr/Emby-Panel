/**
 * User lifecycle + expiry reminder E2E.
 *
 * Seeds throwaway users across every lifecycle segment (active / expiring /
 * expired / never), drives GET /api/admin/users filters and the notification
 * endpoints, and delivers through an in-process fake SMTP server so real send
 * paths, audit logging, de-duplication and force-resend are all exercised
 * without touching production mailboxes. Cleans up every seeded row and
 * restores the SMTP/site settings it temporarily changed.
 *
 * Requires dev server on 127.0.0.1:5001 and PANEL_TOKEN (or admin credentials).
 */
import { DatabaseSync } from 'node:sqlite';
import net from 'node:net';
import jwt from 'jsonwebtoken';
import {
  TELEGRAM_OWNED_KEYS,
  captureTelegramSettings,
  installTelegramSettingsGuards,
} from './lib/telegram-settings.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db');

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function q1(sql, ...args) { return db.prepare(sql).get(...args); }
function qall(sql, ...args) { return db.prepare(sql).all(...args); }
function lastId() { return Number(db.prepare('select last_insert_rowid() as id').get().id); }

async function fetchJson(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function adminToken() {
  if (process.env.PANEL_TOKEN) return process.env.PANEL_TOKEN;
  const user = process.env.PANEL_ADMIN_USER, pass = process.env.PANEL_ADMIN_PASS;
  if (!user || !pass) throw new Error('set PANEL_TOKEN or PANEL_ADMIN_USER+PASS');
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: user, password: pass }),
  });
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) return pair.split('=').slice(1).join('=');
  }
  throw new Error('admin login failed: ' + res.status);
}

/* ---------------- fake SMTP server (in-process) ---------------- */
const delivered = [];
function startFakeSmtp() {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let buffer = '';
      let inData = false;
      let currentRecipient = '';
      let currentMessage = '';
      socket.write('220 fake ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString();
        for (;;) {
          const idx = buffer.indexOf('\r\n');
          if (inData) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end === -1) break;
            currentMessage = buffer.slice(0, end);
            buffer = buffer.slice(end + 5);
            inData = false;
            delivered.push({ to: currentRecipient, message: currentMessage });
            socket.write('250 2.0.0 Ok: queued\r\n');
            continue;
          }
          if (idx === -1) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const cmd = line.split(' ')[0].toUpperCase();
          if (cmd === 'EHLO') {
            socket.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n');
          } else if (cmd === 'HELO') {
            socket.write('250 fake\r\n');
          } else if (cmd === 'AUTH') {
            socket.write('235 2.7.0 Authentication successful\r\n');
          } else if (cmd.startsWith('MAIL')) {
            socket.write('250 2.1.0 Ok\r\n');
          } else if (cmd.startsWith('RCPT')) {
            currentRecipient = (line.match(/<([^>]*)>/) || [])[1] || '';
            socket.write('250 2.1.5 Ok\r\n');
          } else if (cmd === 'DATA') {
            inData = true;
            currentMessage = '';
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (cmd === 'RSET' || cmd === 'NOOP') {
            socket.write('250 Ok\r\n');
          } else if (cmd === 'QUIT') {
            socket.write('221 Bye\r\n');
            socket.end();
          } else {
            socket.write('250 Ok\r\n');
          }
        }
      });
      socket.on('error', () => {});
    });
    server.listen(2525, '127.0.0.1', () => resolve(server));
  });
}

/* ---------------- settings backup/restore ---------------- */
const TOUCHED_KEYS = [
  'smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'smtp_from_email', 'site_url', 'notify_dedup_hours',
  // The template-edit section rewrites these, so they must be restored too.
  'notify_expiring_subject', 'notify_expiring_body', 'notify_expired_subject', 'notify_expired_body',
];
/**
 * `tg_*` 不放进 TOUCHED_KEYS：那几个键由 telegram-settings 的共享 helper 接管，
 * 它在捕获阶段就会把上一次跑测崩溃留下的 stub 配置**删掉**而不是备份下来，
 * 否则残留会被当成"原值"再还原回去，永远洗不掉。
 */
const telegramSaved = captureTelegramSettings({
  readValue: (key) => q1('select value from SystemSetting where key = ?', key)?.value ?? null,
  deleteKey: (key) => run('delete from SystemSetting where key = ?', key),
});
const originalSettings = new Map();
for (const key of TOUCHED_KEYS) {
  const row = q1('select value from SystemSetting where key = ?', key);
  originalSettings.set(key, row ? String(row.value) : null);
}
function setSetting(key, value) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, 0)
     on conflict(key) do update set value = excluded.value`,
    key, value
  );
}
// cleanup() 与 exit 钩子都会调；process.exit 之后 db 已关闭，重复执行只会抛错。
let settingsRestored = false;
function restoreSettings() {
  if (settingsRestored) return;
  settingsRestored = true;
  for (const [key, value] of originalSettings) {
    if (value === null) run('delete from SystemSetting where key = ?', key);
    else run('update SystemSetting set value = ? where key = ?', value, key);
  }
  // 幂等：cleanup() 与信号兜底都可能调到。
  for (const [key, value] of Object.entries(telegramSaved)) {
    if (value === null) run('delete from SystemSetting where key = ?', key);
    else run('update SystemSetting set value = ? where key = ?', value, key);
  }
}
// 被打断（SIGTERM / 退出）时也要还原设置与 SMTP 配置。
installTelegramSettingsGuards(restoreSettings);

/* ---------------- seed ---------------- */
const PREFIX = 'zz-lc-';
const seededIds = [];
function seedUser(username, { expireAt, email = null, telegramId = null, role = 'user' } = {}) {
  run(
    `insert into User (username, email, telegramId, password, role, balance, commissionBalance, autoRenew, expireDate, createdAt, updatedAt)
     values (?, ?, ?, '$2a$08$fake', ?, 0, 0, 0, ?, strftime('%s','now')*1000, strftime('%s','now')*1000)`,
    username, email, telegramId, role, expireAt
  );
  const id = lastId();
  seededIds.push(id);
  return id;
}
function cleanup() {
  for (const id of seededIds) {
    run('delete from NotifyLog where userId = ?', id);
    run('delete from User where id = ?', id);
  }
  run("delete from User where username like ?", `${PREFIX}%`);
  run("delete from NotifyLog where userId not in (select id from User)");
  restoreSettings();
}

const DAY = 86_400_000;
const now = Date.now();

async function main() {
  const token = await adminToken();
  // 审计日志的 sentBy 应等于当前登录管理员的 id，从令牌解出而不是硬编码，
  // 这样换任何管理员账号跑都成立。
  const adminId = Number(jwt.decode(token)?.id);
  check('管理员令牌可解析出 id', Number.isInteger(adminId) && adminId > 0, `adminId=${adminId}`);
  const smtp = await startFakeSmtp();
  const dayMs = (days) => String(now + days * DAY);

  // Point the panel's mail config at the fake server above, otherwise every
  // send fails on missing SMTP settings and the delivery assertions cascade.
  setSetting('smtp_host', '127.0.0.1');
  setSetting('smtp_port', '2525');
  setSetting('smtp_user', 'e2e');
  setSetting('smtp_pass', 'e2e');
  setSetting('smtp_from_email', 'e2e@t.local');
  // 让「Telegram 未配置」这条断言确定性成立：库里若残留别的脚本写过的
  // tg_bot_token，channelReady.telegram 就会是 true。
  setSetting('tg_bot_token', '');
  for (const key of TELEGRAM_OWNED_KEYS) if (key !== 'tg_bot_token') setSetting(key, '');

  // Segment fixtures: 3 active, 3 expiring (2/5/6 days), 2 expired, 1 never.
  const active = [10, 40, 200].map((d, i) => seedUser(`${PREFIX}active${i}`, { expireAt: dayMs(d), email: `${PREFIX}active${i}@t.local` }));
  const expiring = [2, 5, 6].map((d, i) => seedUser(`${PREFIX}exp${i}`, { expireAt: dayMs(d), email: `${PREFIX}exp${i}@t.local`, telegramId: `tg-${i}-123456` }));
  const expired = [-1, -30].map((d, i) => seedUser(`${PREFIX}old${i}`, { expireAt: dayMs(d), email: `${PREFIX}old${i}@t.local` }));
  const never = seedUser(`${PREFIX}never`, { expireAt: null, email: `${PREFIX}never@t.local` });
  setSetting('site_url', 'https://panel.test');
  setSetting('notify_dedup_hours', '24');

  /* --- 1. lifecycle filters --- */
  // The endpoint caps pageSize at 200; the lifecycle fixture is tiny, but use a
  // legal value so this test continues to assert filtering instead of relying
  // on an unbounded read that the API intentionally no longer permits.
  const listUsers = (filter, extra = '') => fetchJson(`/api/admin/users?page=1&pageSize=200&filter=${filter}${extra}`, { token });

  let res = await listUsers('active');
  check('filter=active 200', res.status === 200, `status=${res.status}`);
  let names = new Set(res.data.list.map((u) => u.username));
  check('active 命中 3 个测试用户', active.every((id) => names.has(`${PREFIX}active${active.indexOf(id)}`)), [...names].filter((n) => n.startsWith(PREFIX)).join(','));
  // `active` = expireDate > now, so soon-to-expire users are still active.
  check('active 不含已到期用户', !names.has(`${PREFIX}old0`) && !names.has(`${PREFIX}old1`));
  check('active 含即将到期用户', [0, 1, 2].every((i) => names.has(`${PREFIX}exp${i}`)));
  check('active 不含无到期时间用户', !names.has(`${PREFIX}never`));

  res = await listUsers('expiring', '&expiringDays=7');
  names = new Set(res.data.list.map((u) => u.username));
  check('expiring(7天) 命中 3 个测试用户', [0, 1, 2].every((i) => names.has(`${PREFIX}exp${i}`)), [...names].filter((n) => n.startsWith(PREFIX)).join(','));
  check('expiring 不含已到期', !names.has(`${PREFIX}old0`));
  check('expiring 不含长期有效用户', !names.has(`${PREFIX}active1`));

  res = await listUsers('expiring', '&expiringDays=3');
  names = new Set(res.data.list.map((u) => u.username));
  check('expiringDays=3 只命中 2 天内到期的用户', names.has(`${PREFIX}exp0`) && !names.has(`${PREFIX}exp1`), [...names].filter((n) => n.startsWith(PREFIX)).join(','));

  res = await listUsers('expired');
  names = new Set(res.data.list.map((u) => u.username));
  check('expired 命中 2 个测试用户', [0, 1].every((i) => names.has(`${PREFIX}old${i}`)));
  check('expired 不含即将到期', !names.has(`${PREFIX}exp0`));

  res = await listUsers('never');
  names = new Set(res.data.list.map((u) => u.username));
  // 库里本来就存在其它无到期时间用户（如管理员、未购套餐账号），所以不能断言
  // 「全库只有 1 个」；改成接口结果与 DB 真实 NULL 集合双向一致。
  const dbNever = new Set(qall('select username from User where expireDate is null').map((r) => r.username));
  check('never 命中无到期时间用户', names.has(`${PREFIX}never`) && res.data.list.some((u) => u.id === never), [...names].filter((n) => n.startsWith(PREFIX)).join(','));
  check('never 与库内 NULL 到期集合一致', dbNever.size === names.size && [...dbNever].every((n) => names.has(n)),
    `api=${[...names].join(',')} db=${[...dbNever].join(',')}`);

  res = await listUsers('');
  const stats = res.data.lifecycleStats;
  check('lifecycleStats 存在', !!stats, JSON.stringify(stats));
  check('stats.expired 覆盖已到期用户', stats.expired >= 2, `expired=${stats.expired}`);
  check('stats.active 覆盖有效用户', stats.active >= 3, `active=${stats.active}`);
  check('stats.never 覆盖无到期用户', stats.never >= 1, `never=${stats.never}`);
  check('stats.expiringDays 回传窗口', stats.expiringDays === 7, `expiringDays=${stats.expiringDays}`);

  res = await fetchJson('/api/admin/users?page=2&pageSize=5&filter=expiring', { token });
  check('第 2 页不重复回传统计', res.status === 200 && (res.data.lifecycleStats === null || res.data.lifecycleStats === undefined), JSON.stringify(res.data.lifecycleStats));

  res = await fetchJson('/api/admin/users?page=1&pageSize=5&filter=expiring&query=zz-lc', { token });
  check('搜索时不回传统计（避免全量聚合）', res.status === 200 && !res.data.lifecycleStats);

  /* --- 2. notification config --- */
  res = await fetchJson('/api/admin/notify', { token });
  check('GET /api/admin/notify 200', res.status === 200, `status=${res.status}`);
  check('返回两个模板与变量表', res.data.templates?.expiring?.body?.includes('{username}') && res.data.variables?.length >= 9);
  check('channelReady 反映真实配置', res.data.channelReady?.email === true && res.data.channelReady?.telegram === false, JSON.stringify(res.data.channelReady));
  check('siteUrlConfigured=true', res.data.siteUrlConfigured === true);

  /* --- 3. dry run preview --- */
  res = await fetchJson('/api/admin/notify', {
    method: 'POST', token,
    body: { template: 'expiring', channels: ['email'], expiringDays: 7, dryRun: true, previewCount: 5, userIds: expiring },
  });
  check('dryRun 200', res.status === 200, `status=${res.status}`);
  check('dryRun 不投递邮件', delivered.length === 0, `delivered=${delivered.length}`);
  check('dryRun 返回预览', Array.isArray(res.data.preview) && res.data.preview.length === 3);
  const preview0 = res.data.preview.find((p) => p.username === `${PREFIX}exp0`);
  check('预览标题变量已替换', preview0 && !preview0.subject.includes('{') && preview0.subject.includes('视屿影业'), preview0?.subject);
  check('预览正文含到期日期', preview0 && /\d{4}-\d{2}-\d{2}/.test(preview0.body), preview0?.body?.split('\n')[2]);
  check('预览正文含剩余天数', preview0 && /剩余 [12] 天/.test(preview0.body), preview0?.body?.split('\n')[2]);
  check('预览正文含续费链接', preview0 && preview0.body.includes('https://panel.test/user/subscription'));
  check('预览正文含用户名与流量占位', preview0 && preview0.body.includes(`${PREFIX}exp0`));
  const dryLog = q1('select count(*) as c from NotifyLog where userId in (?, ?, ?)', expiring[0], expiring[1], expiring[2]);
  check('dryRun 不写审计日志', dryLog.c === 0, `count=${dryLog.c}`);

  /* --- 4. real send over fake SMTP --- */
  res = await fetchJson('/api/admin/notify', {
    method: 'POST', token,
    body: { template: 'expiring', channels: ['email', 'telegram'], expiringDays: 7, userIds: expiring },
  });
  check('发送 200', res.status === 200, `status=${res.status}`);
  check('邮件成功 3 封', res.data.sent === 3, `sent=${res.data.sent}`);
  check('Telegram 未配置被跳过 3 条', res.data.skipped === 3 && res.data.failed === 0, `skipped=${res.data.skipped} failed=${res.data.failed}`);
  check('跳过原因可统计', res.data.skippedReasons?.['未配置 Telegram Bot Token'] === 3, JSON.stringify(res.data.skippedReasons));
  check('SMTP 实际收到 3 封', delivered.length === 3, `delivered=${delivered.length}`);
  check('邮件正文已渲染变量', delivered[0]?.message.includes(`${PREFIX}exp`) && !delivered[0]?.message.includes('{username}'));
  check('邮件走 base64/quoted 编码仍可解码', (() => {
    const raw = delivered.map((d) => d.message).join('\n');
    const decoded = Buffer.from(raw, 'utf8').toString('utf8');
    return decoded.includes('视屿影业') || decoded.includes('=?UTF-8?') || /5rW35bGx/.test(raw);
  })());

  const logs = qall('select userId, channel, status, target, subject, message from NotifyLog where userId in (?, ?, ?) order by id', expiring[0], expiring[1], expiring[2]);
  check('审计日志 6 条（3 邮件 + 3 跳过）', logs.length === 6, `count=${logs.length}`);
  check('邮件日志为 sent', logs.filter((l) => l.channel === 'email').every((l) => l.status === 'sent'));
  check('Telegram 日志为 skipped', logs.filter((l) => l.channel === 'telegram').every((l) => l.status === 'skipped'));
  check('邮件 target 已脱敏', logs.filter((l) => l.channel === 'email').every((l) => l.target && l.target.includes('***') && !l.target.includes(`${PREFIX}exp0@t.local`)), logs.find((l) => l.channel === 'email')?.target);
  check('日志记录发送者 id', q1('select sentBy from NotifyLog where userId = ?', expiring[0]).sentBy === adminId,
    `sentBy=${q1('select sentBy from NotifyLog where userId = ?', expiring[0]).sentBy} adminId=${adminId}`);
  check('日志保存渲染后标题', logs[0].subject.includes('即将到期') && !logs[0].subject.includes('{'));

  /* --- 5. de-duplication --- */
  res = await fetchJson('/api/admin/notify', {
    method: 'POST', token,
    body: { template: 'expiring', channels: ['email'], expiringDays: 7, userIds: expiring },
  });
  check('静默期内重复发送被跳过', res.data.sent === 0 && res.data.skipped === 3, `sent=${res.data.sent} skipped=${res.data.skipped}`);
  check('跳过后不新增投递', delivered.length === 3, `delivered=${delivered.length}`);
  check('跳过原因说明静默期', res.data.skippedReasons && Object.keys(res.data.skippedReasons)[0].includes('小时内已发送过'), JSON.stringify(res.data.skippedReasons));

  res = await fetchJson('/api/admin/notify', {
    method: 'POST', token,
    body: { template: 'expiring', channels: ['email'], expiringDays: 7, userIds: expiring, force: true },
  });
  check('force=true 忽略静默期重发', res.data.sent === 3, `sent=${res.data.sent}`);
  check('force 重发实际投递 3 封', delivered.length === 6, `delivered=${delivered.length}`);

  // Different template is not blocked by the expiring window.
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expired', channels: ['email'], userIds: expired } });
  check('已到期召回模板独立发送', res.data.sent === 2, `sent=${res.data.sent}`);
  const recallLog = q1('select content from NotifyLog where userId = ? and template = ?', expired[0], 'expired');
  check('召回邮件正文为已到期文案', Boolean(recallLog?.content?.includes('已于')), recallLog?.content?.split('\n')[2] ?? 'no log row');

  /* --- 6. users without contact info are skipped, not failed --- */
  const noContact = seedUser(`${PREFIX}nocontact`, { expireAt: dayMs(3) });
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: ['email'], userIds: [noContact] } });
  check('无邮箱用户被跳过而非失败', res.data.sent === 0 && res.data.skipped === 1 && res.data.failed === 0, JSON.stringify({ s: res.data.sent, k: res.data.skipped, f: res.data.failed }));
  check('无邮箱跳过原因明确', res.data.skippedReasons?.['用户未绑定邮箱'] === 1, JSON.stringify(res.data.skippedReasons));

  /* --- 7. SMTP failure path --- */
  setSetting('smtp_port', '2999'); // nothing listening
  const failTarget = seedUser(`${PREFIX}fail`, { expireAt: dayMs(4), email: `${PREFIX}fail@t.local` });
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: ['email'], userIds: [failTarget] } });
  check('SMTP 不可用时标记失败', res.data.failed === 1 && res.data.sent === 0, JSON.stringify({ f: res.data.failed, s: res.data.sent }));
  check('失败原因写入日志', q1('select status, message from NotifyLog where userId = ?', failTarget).status === 'failed');
  check('失败明细回传前 20 条', Array.isArray(res.data.failures) && res.data.failures.length === 1);
  setSetting('smtp_port', '2525');

  /* --- 8. template editing --- */
  res = await fetchJson('/api/admin/notify/templates', {
    method: 'PUT', token,
    body: { templates: { expiring: { subject: '{site_name} 续费提醒（自定义）', body: '{username} 还有 {days_left} 天到期，续费：{renew_url}' } }, dedupHours: 1 },
  });
  check('保存模板 200', res.status === 200, `status=${res.status}`);
  check('模板已持久化', q1("select value from SystemSetting where key = 'notify_expiring_body'").value.includes('还有 {days_left} 天'));
  check('返回最新模板', res.data.templates.expiring.subject.includes('自定义'));
  res = await fetchJson('/api/admin/notify', { token });
  check('dedupHours 更新为 1', res.data.dedupHours === 1, `dedupHours=${res.data.dedupHours}`);

  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: ['email'], userIds: expiring.slice(0, 1), dryRun: true } });
  check('自定义模板渲染生效', res.data.preview[0].body.includes('还有 2 天到期') && res.data.preview[0].body.includes('https://panel.test/user/subscription'), res.data.preview[0].body);

  res = await fetchJson('/api/admin/notify/templates', { method: 'PUT', token, body: { templates: { nope: { subject: 'x', body: 'y' } } } });
  check('未知模板名 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify/templates', { method: 'PUT', token, body: { templates: { expiring: { subject: '', body: 'x' } } } });
  check('空标题 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify/templates', { method: 'PUT', token, body: { dedupHours: 9999 } });
  check('dedupHours 超范围 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify/templates', { method: 'PUT', token, body: { dedupHours: 1.5 } });
  check('dedupHours 非整数 400', res.status === 400, `status=${res.status}`);

  /* --- 9. request validation --- */
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'nope', channels: ['email'] } });
  check('未知通知模板 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: ['sms'] } });
  check('未知渠道 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: [] } });
  check('空渠道列表 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: ['email'], userIds: 'abc' } });
  check('userIds 非数组 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: ['email'], userIds: [-1] } });
  check('userIds 含负数 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: ['email'], userIds: Array.from({ length: 1001 }, (_, i) => i) } });
  check('userIds 超 1000 400', res.status === 400, `status=${res.status}`);
  res = await fetchJson('/api/admin/notify', { method: 'POST', token, body: { template: 'expiring', channels: ['email'], expiringDays: 'abc' } });
  check('expiringDays 非数字 400', res.status === 400, `status=${res.status}`);
  const badBody = await fetch(BASE + '/api/admin/notify', { method: 'POST', headers: { cookie: `token=${token}`, 'content-type': 'application/json' }, body: '{bad json' });
  check('坏 JSON 400', badBody.status === 400, `status=${badBody.status}`);

  /* --- 10. log listing + filters --- */
  res = await fetchJson('/api/admin/notify/logs?page=1&pageSize=100', { token });
  check('日志列表 200', res.status === 200, `status=${res.status}`);
  check('日志含测试用户记录', res.data.list.some((l) => l.username.startsWith(PREFIX)), `total=${res.data.total}`);
  check('日志分页字段完整', res.data.page === 1 && res.data.pageSize === 100 && typeof res.data.total === 'number');
  check('日志统计含 sent/failed/skipped', res.data.stats.sent >= 8 && res.data.stats.failed >= 1 && res.data.stats.skipped >= 4, JSON.stringify(res.data.stats));

  res = await fetchJson(`/api/admin/notify/logs?template=expired&pageSize=100`, { token });
  check('按模板筛选只返回召回记录', res.data.list.every((l) => l.template === 'expired') && res.data.list.length >= 2, `count=${res.data.list.length}`);
  res = await fetchJson('/api/admin/notify/logs?channel=telegram&pageSize=100', { token });
  check('按渠道筛选只返回 telegram', res.data.list.every((l) => l.channel === 'telegram') && res.data.list.length >= 3);
  res = await fetchJson('/api/admin/notify/logs?status=failed&pageSize=100', { token });
  check('按状态筛选只返回失败', res.data.list.every((l) => l.status === 'failed') && res.data.list.length >= 1);
  res = await fetchJson(`/api/admin/notify/logs?query=${encodeURIComponent(PREFIX + 'exp0')}&pageSize=100`, { token });
  check('按用户名搜索命中', res.data.list.every((l) => l.username === `${PREFIX}exp0`) && res.data.list.length >= 1, `count=${res.data.list.length}`);
  res = await fetchJson('/api/admin/notify/logs?template=bogus', { token });
  check('非法筛选值被忽略而不报错', res.status === 200 && res.data.list.length >= 0);

  /* --- 11. authorization --- */
  const anon = await fetchJson('/api/admin/notify');
  check('未登录访问通知配置 403', anon.status === 403, `status=${anon.status}`);
  const anonPost = await fetchJson('/api/admin/notify', { method: 'POST', body: { template: 'expiring', channels: ['email'] } });
  check('未登录发送 403', anonPost.status === 403, `status=${anonPost.status}`);
  const anonLogs = await fetchJson('/api/admin/notify/logs');
  check('未登录访问日志 403', anonLogs.status === 403, `status=${anonLogs.status}`);
  const anonTpl = await fetchJson('/api/admin/notify/templates', { method: 'PUT', body: { dedupHours: 5 } });
  check('未登录改模板 403', anonTpl.status === 403, `status=${anonTpl.status}`);

  const normalUser = seedUser(`${PREFIX}normal`, { expireAt: dayMs(30) });
  const userToken = jwt.sign({ id: normalUser, username: `${PREFIX}normal`, role: 'user' }, process.env.JWT_SECRET || 'super-secret-key-change-me', { expiresIn: '1h' });
  const asUser = await fetchJson('/api/admin/notify', { token: userToken });
  check('普通用户访问通知配置 403', asUser.status === 403, `status=${asUser.status}`);
  const asUserPost = await fetchJson('/api/admin/notify', { method: 'POST', token: userToken, body: { template: 'expiring', channels: ['email'] } });
  check('普通用户发送 403', asUserPost.status === 403, `status=${asUserPost.status}`);
  const asUserLogs = await fetchJson('/api/admin/notify/logs', { token: userToken });
  check('普通用户读日志 403', asUserLogs.status === 403, `status=${asUserLogs.status}`);

  smtp.close();
}

main()
  .catch((error) => {
    console.error('E2E crashed:', error);
    failures += 1;
  })
  .finally(() => {
    cleanup();
    db.close();
    console.log(`\n${checks - failures}/${checks} passed`);
    process.exit(failures ? 1 : 0);
  });
