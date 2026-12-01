#!/usr/bin/env node
/** Full local Bot flow: registration, account, plans, balance purchase, playback,
 * contact and request submission. Outbound Bot API calls stay in a loopback stub. */
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import { acquireUpstreamBlock } from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/emby/emby-panel';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
const RUN = `zz-tg-full-${Date.now()}`;
const BOT_TOKEN = `999999:${RUN}`;
const REGISTER_CHAT = `-991${String(Date.now()).slice(-7)}`;
const BUY_CHAT = `-992${String(Date.now()).slice(-7)}`;
const settings = ['tg_bot_token', 'tg_bot_username', 'tg_api_base', 'site_url', 'tg_cmd_plans_enabled', 'tg_cmd_purchase_enabled', 'tg_cmd_playback_enabled', 'tg_cmd_request_enabled', 'tg_cmd_contact_enabled', 'tg_cmd_register_enabled', 'contact_wechat', 'contact_email', 'contact_other', 'tg_support_url'];
const saved = new Map();
const upsert = (key, value) => db.prepare('insert into SystemSetting (key,value,isPublic) values (?,?,?) on conflict(key) do update set value=excluded.value,isPublic=excluded.isPublic').run(key, value, 0);
const remove = (key) => db.prepare('delete from SystemSetting where key=?').run(key);
const row = (key) => db.prepare('select value from SystemSetting where key=?').get(key);
for (const key of settings) saved.set(key, row(key)?.value ?? null);

const sent = [];
const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST') { res.writeHead(404).end(); return; }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  if (req.url?.includes('/sendMessage')) sent.push(body);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
});

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`ok   ${name}${detail ? ` :: ${detail}` : ''}`); }
  else { failed += 1; console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`); }
}
async function update(chatId, text) {
  const before = sent.length;
  const response = await fetch(`${BASE}/api/telegram/webhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ update_id: Date.now(), message: { chat: { id: chatId }, text } }) });
  const body = await response.json();
  return { response, body, message: sent.slice(before).at(-1) };
}

const release = acquireUpstreamBlock('telegram-full-e2e');
let userIds = [];
let topicIds = [];
let seededPlaybackItem = false;
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  upsert('tg_bot_token', BOT_TOKEN);
  upsert('tg_bot_username', 'white_label_test_bot');
  upsert('tg_api_base', `http://127.0.0.1:${port}`);
  upsert('site_url', 'https://panel.example.test');
  for (const key of ['tg_cmd_plans_enabled', 'tg_cmd_purchase_enabled', 'tg_cmd_playback_enabled', 'tg_cmd_request_enabled', 'tg_cmd_contact_enabled', 'tg_cmd_register_enabled']) upsert(key, 'true');
  upsert('contact_wechat', 'white-label-wechat');
  upsert('contact_email', 'support@example.test');
  upsert('contact_other', 'WhatsApp white-label');
  upsert('tg_support_url', 'https://t.me/white_label_support');

  const plan = db.prepare('select id,name,price,duration,traffic from Plan where isActive=1 order by id limit 1').get();
  check('本地存在可售套餐', Boolean(plan), JSON.stringify(plan || null));

  let result = await update(REGISTER_CHAT, '/register');
  check('注册流程第一步返回 200', result.response.status === 200 && result.body.ok === true);
  check('注册流程提示用户名', result.message?.text?.includes('用户名'));
  result = await update(REGISTER_CHAT, `${RUN}-user`);
  check('注册流程进入密码步骤', result.message?.text?.includes('密码'));
  result = await update(REGISTER_CHAT, 'FullPass2026!');
  check('Telegram 注册成功并自动绑定', result.message?.text?.includes('注册成功'));
  const registered = db.prepare('select id,telegramId from User where username=?').get(`${RUN}-user`);
  if (registered) userIds.push(registered.id);
  check('注册账号绑定 chat id', registered?.telegramId === REGISTER_CHAT, JSON.stringify(registered || null));

  const buyUser = db.prepare('insert into User (username,password,plainPassword,telegramId,role,balance,commissionBalance,createdAt,updatedAt) values (?,?,?,?,?,?,?,?,?) returning id').get(`${RUN}-buyer`, bcrypt.hashSync('FullPass2026!', 8), null, BUY_CHAT, 'user', 100, 0, new Date().toISOString(), new Date().toISOString());
  userIds.push(buyUser.id);
  result = await update(BUY_CHAT, '/info');
  check('绑定用户可查询账户信息', result.message?.text?.includes(`${RUN}-buyer`));
  result = await update(BUY_CHAT, '/plans');
  check('Bot 返回套餐列表', result.message?.text?.includes(plan?.name || '套餐'));
  result = await update(BUY_CHAT, `/buy ${plan.id}`);
  check('Bot 余额购买成功', result.message?.text?.includes('购买成功'), result.message?.text || '');
  check('余额购买创建本地订单', Number(db.prepare("select count(*) as c from \"Order\" where userId=? and type='plan_purchase' and details like '%telegram%'").get(buyUser.id).c) >= 1);
  result = await update(BUY_CHAT, '/contact');
  check('Bot 返回白标联系方式', result.message?.text?.includes('white-label-wechat') && result.message?.text?.includes('support@example.test'));
  // The isolated release fixture starts with no catalogue. Keep this test
  // self-contained without replacing or deleting a real catalogue row.
  if (!db.prepare('select id from MediaItem where id=?').get('m-0001')) {
    const now = Date.now();
    db.prepare('insert into MediaItem (id,type,title,originTitle,description,releaseDate,releaseYear,posterPath,fanartPath,assetUpdatedAt,createdAt,updatedAt) values (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('m-0001', 'movie', '隔离验收片源', 'Smoke test media', '仅用于 Telegram 播放入口验证', '2026-10-04', 2026, '', '', new Date(now).toISOString(), now, now);
    seededPlaybackItem = true;
  }
  result = await update(BUY_CHAT, '/play m-0001');
  check('Bot 返回本站播放入口且不含上游', result.message?.text?.includes('/stream') && !/uhdnow|uhd/i.test(result.message?.text || ''), result.message?.text || '');
  result = await update(BUY_CHAT, '/request 测试片源');
  check('Bot 求片提交成功', result.message?.text?.includes('已提交求片'));
  const topic = db.prepare("select id from MediaRequestTopic where title='测试片源'").get();
  if (topic) topicIds.push(topic.id);
  check('求片写入本地记录', Boolean(topic));
} finally {
  if (seededPlaybackItem) db.prepare('delete from MediaItem where id=?').run('m-0001');
  for (const id of topicIds) db.prepare('delete from MediaRequestTopic where id=?').run(id);
  db.prepare('delete from TelegramBotSession where chatId in (?,?)').run(REGISTER_CHAT, BUY_CHAT);
  for (const id of userIds) {
    db.prepare('delete from InviteCode where ownerId=?').run(id);
    db.prepare('delete from UpstreamDeliveryTask where userId=?').run(id);
    db.prepare('delete from "Order" where userId=?').run(id);
    db.prepare('delete from User where id=?').run(id);
  }
  for (const key of settings) {
    const value = saved.get(key);
    if (value === null) remove(key); else upsert(key, value);
  }
  await new Promise((resolve) => server.close(resolve));
  release();
  db.close();
}
console.log(`${passed}/${passed + failed} passed`);
process.exitCode = failed ? 1 : 0;
