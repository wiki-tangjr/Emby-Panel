/**
 * 工单线程化 E2E：走真实 HTTP handler，覆盖用户端与后台两套接口。
 *
 * 建单 -> 追问 -> 限流 -> 后台回复 -> 双侧未读 -> 读详情清未读 -> 关单 ->
 * 关单后发言被拒 -> 重开 -> 筛选/分页/统计 -> 归属与权限 -> 参数校验，
 * 外加「裸 INSERT 种子工单」的线程自愈（迁移之后仍可能有这类行）。
 *
 * 纯 API，没有 page.goto，因此不需要上游闸门；收尾仍会检查 dev 日志有没有
 * 触达上游的痕迹。清理时**先删 TicketMessage 再删 Ticket**：脚本的 sqlite
 * 连接默认不启用外键，级联删不可靠。
 *
 * Requires: dev server on 127.0.0.1:5001, PANEL_TOKEN 或 PANEL_ADMIN_USER+PASS。
 */
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';

import { checkUpstreamIsolation, logMark } from './lib/upstream-guard.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || '/Users/tangjr/Desktop/Emby/emby-panel/prisma/dev.db');

const PREFIX = 'zz-ticket';
const USER_A = `${PREFIX}-a`;
const USER_B = `${PREFIX}-b`;
const PASS = 'TicketPass123';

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

/** 发言接口有 1s 最小间隔，测试里需要显式等过窗口再发下一条。 */
const settle = (ms = 1150) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(path, { method = 'GET', token, body, raw } = {}) {
  const headers = {};
  if (token) headers.cookie = `token=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const payload = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
}

async function loginAdmin() {
  if (process.env.PANEL_TOKEN) return process.env.PANEL_TOKEN;
  const user = process.env.PANEL_ADMIN_USER;
  const pass = process.env.PANEL_ADMIN_PASS;
  if (!user || !pass) throw new Error('set PANEL_TOKEN, or PANEL_ADMIN_USER + PANEL_ADMIN_PASS');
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

async function loginUser(username) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASS }),
  });
  for (const entry of res.headers.getSetCookie?.() || []) {
    const [pair] = entry.split(';');
    if (pair.trim().startsWith('token=')) return pair.split('=').slice(1).join('=');
  }
  throw new Error(`user login failed for ${username}: ${res.status}`);
}

function seedUser(username) {
  const hash = bcrypt.hashSync(PASS, 8);
  run(
    `insert into User (username,email,password,role,balance,commissionBalance,createdAt,updatedAt)
     values (?,?,?, 'user', 0, 0, datetime('now'), datetime('now'))`,
    username, `${username}@t.local`, hash,
  );
  return lastId();
}

/** 与 `load-failure-check.mjs` 同款：裸 SQL 造工单，没有 TicketMessage 行。 */
function seedBareTicket(userId, title, content, reply) {
  const createdAt = new Date(Date.now() - 3600_000).toISOString();
  run(
    `insert into Ticket (userId, title, content, status, reply, createdAt, updatedAt)
     values (?,?,?, 'open', ?, ?, ?)`,
    userId, title, content, reply, createdAt, createdAt,
  );
  return lastId();
}

function ticketRow(id) {
  return q1('select id,userId,title,status,reply,userUnread,adminUnread,closedAt,lastMessageAt from Ticket where id=?', id);
}
function messagesOf(id) {
  return qall('select authorRole,authorName,content from TicketMessage where ticketId=? order by createdAt asc, id asc', id);
}

async function main() {
  const logStart = logMark();
  const adminToken = await loginAdmin();
  const uidA = seedUser(USER_A);
  const uidB = seedUser(USER_B);
  const tokA = await loginUser(USER_A);
  const tokB = await loginUser(USER_B);

  /* ---- 1. 未登录 / 越权 ---- */
  const anonList = await fetchJson('/api/support/tickets');
  check('未登录列表 401', anonList.status === 401, `status=${anonList.status}`);
  const anonCreate = await fetchJson('/api/support/tickets', { method: 'POST', body: { title: '匿名标题', content: '匿名内容内容' } });
  check('未登录建单 401', anonCreate.status === 401, `status=${anonCreate.status}`);
  const anonDetail = await fetchJson('/api/support/tickets/1');
  check('未登录详情 401', anonDetail.status === 401, `status=${anonDetail.status}`);
  const userToAdminList = await fetchJson('/api/admin/tickets', { token: tokA });
  check('普通用户读后台列表 403', userToAdminList.status === 403, `status=${userToAdminList.status}`);
  const userToAdminDetail = await fetchJson('/api/admin/tickets/1', { token: tokA });
  check('普通用户读后台详情 403', userToAdminDetail.status === 403, `status=${userToAdminDetail.status}`);

  /* ---- 2. 建单校验 ---- */
  const badTitle = await fetchJson('/api/support/tickets', { method: 'POST', token: tokA, body: { title: 'x', content: '内容足够长了' } });
  check('标题过短 400', badTitle.status === 400, `status=${badTitle.status} ${badTitle.data?.error || ''}`);
  const badContent = await fetchJson('/api/support/tickets', { method: 'POST', token: tokA, body: { title: '正常标题在这里', content: 'abc' } });
  check('内容过短 400', badContent.status === 400, `status=${badContent.status} ${badContent.data?.error || ''}`);
  const badBody = await fetchJson('/api/support/tickets', { method: 'POST', token: tokA, raw: 'not-json' });
  check('坏 JSON 400', badBody.status === 400, `status=${badBody.status}`);

  /* ---- 3. 建单：工单行与首帖同生 ---- */
  const title = `${PREFIX}-播放卡顿`;
  const content = '播放时经常缓冲，请帮忙看一下线路状态。';
  const created = await fetchJson('/api/support/tickets', { method: 'POST', token: tokA, body: { title, content } });
  check('建单 200', created.status === 200, `status=${created.status} ${JSON.stringify(created.data).slice(0, 140)}`);
  const tid = created.data?.id;
  check('建单返回 id', Number.isInteger(tid) && tid > 0, `id=${tid}`);
  const row0 = ticketRow(tid);
  check('建单落库 status=open', row0?.status === 'open', `status=${row0?.status}`);
  check('建单 adminUnread=1', Number(row0?.adminUnread) === 1, `adminUnread=${row0?.adminUnread}`);
  check('建单 userUnread=0', Number(row0?.userUnread) === 0, `userUnread=${row0?.userUnread}`);
  check('建单 lastMessageAt 有值', Boolean(row0?.lastMessageAt), `${row0?.lastMessageAt}`);
  const msgs0 = messagesOf(tid);
  check('建单同时写入首帖', msgs0.length === 1 && msgs0[0].authorRole === 'user', JSON.stringify(msgs0));
  check('首帖作者名取用户名快照', msgs0[0]?.authorName === USER_A, `${msgs0[0]?.authorName}`);
  check('首帖内容等于工单正文', msgs0[0]?.content === content, `${msgs0[0]?.content?.slice(0, 40)}`);

  /* ---- 4. 用户端列表信封 ---- */
  const listA = await fetchJson('/api/support/tickets', { token: tokA });
  check('用户列表 200', listA.status === 200, `status=${listA.status}`);
  const env = listA.data || {};
  check('列表是信封而非裸数组', Array.isArray(env.list) && typeof env.total === 'number', JSON.stringify(env).slice(0, 160));
  check('列表含刚建的单', env.list?.some((t) => t.id === tid), `total=${env.total}`);
  check('列表项带 statusLabel', env.list?.find((t) => t.id === tid)?.statusLabel === '处理中', `${env.list?.find((t) => t.id === tid)?.statusLabel}`);
  check('列表项带 messageCount=1', env.list?.find((t) => t.id === tid)?.messageCount === 1, `${env.list?.find((t) => t.id === tid)?.messageCount}`);
  check('stats.unread 用户侧为 0', env.stats?.unread === 0, `unread=${env.stats?.unread}`);
  check('stats.open 计数为 1', env.stats?.open === 1, `open=${env.stats?.open}`);

  /* ---- 5. 追问与限流 ---- */
  const tooFast = await fetchJson(`/api/support/tickets/${tid}`, { method: 'POST', token: tokA, body: { content: '紧接着再发一条追问内容' } });
  check('1 秒内连发被限流 429', tooFast.status === 429, `status=${tooFast.status} ${tooFast.data?.error || ''}`);
  await settle();
  const followup = await fetchJson(`/api/support/tickets/${tid}`, { method: 'POST', token: tokA, body: { content: '补充一下：只有晚间高峰会卡顿。' } });
  check('追问 200', followup.status === 200, `status=${followup.status} ${JSON.stringify(followup.data).slice(0, 120)}`);
  check('追问后仍是 open（不是 replied）', followup.data?.status === 'open', `${followup.data?.status}`);
  check('追问返回完整线程 2 条', followup.data?.messages?.length === 2, `len=${followup.data?.messages?.length}`);
  check('追问后 adminUnread 仍为 1', Number(ticketRow(tid)?.adminUnread) === 1);
  const shortFollow = await fetchJson(`/api/support/tickets/${tid}`, { method: 'POST', token: tokA, body: { content: '短' } });
  check('追问过短 400', shortFollow.status === 400, `status=${shortFollow.status}`);

  /* ---- 6. 归属：别人的工单一律 404 ---- */
  const crossGet = await fetchJson(`/api/support/tickets/${tid}`, { token: tokB });
  check('他人详情 404（不泄露存在性）', crossGet.status === 404, `status=${crossGet.status}`);
  const crossPost = await fetchJson(`/api/support/tickets/${tid}`, { method: 'POST', token: tokB, body: { content: '我想插一句话进去' } });
  check('他人追问 404', crossPost.status === 404, `status=${crossPost.status}`);
  const crossPut = await fetchJson(`/api/support/tickets/${tid}`, { method: 'PUT', token: tokB, body: { status: 'closed' } });
  check('他人关单 404', crossPut.status === 404, `status=${crossPut.status}`);
  check('越权尝试没改动工单状态', ticketRow(tid)?.status === 'open', `${ticketRow(tid)?.status}`);
  const missing = await fetchJson('/api/support/tickets/99999999', { token: tokA });
  check('不存在的工单 404', missing.status === 404, `status=${missing.status}`);
  const badId = await fetchJson('/api/support/tickets/abc', { token: tokA });
  check('非法 id 400', badId.status === 400, `status=${badId.status}`);

  /* ---- 7. 后台列表：筛选 / 排序 / 统计 ---- */
  const adminList = await fetchJson('/api/admin/tickets?page=1&pageSize=5', { token: adminToken });
  check('后台列表 200', adminList.status === 200, `status=${adminList.status}`);
  const aenv = adminList.data || {};
  check('后台列表是信封', Array.isArray(aenv.list) && typeof aenv.total === 'number' && typeof aenv.page === 'number', JSON.stringify(aenv).slice(0, 160));
  check('后台列表项带用户名', aenv.list?.find((t) => t.id === tid)?.user?.username === USER_A, JSON.stringify(aenv.list?.find((t) => t.id === tid)?.user));
  check('未读单排在后台列表首位', aenv.list?.[0]?.id === tid, `first=${aenv.list?.[0]?.id}`);
  check('后台 stats.unread 计入本单', aenv.stats?.unread >= 1, `unread=${aenv.stats?.unread}`);
  check('lastMessage 预览存在', Boolean(aenv.list?.[0]?.lastMessage?.content), JSON.stringify(aenv.list?.[0]?.lastMessage).slice(0, 100));

  const byQuery = await fetchJson(`/api/admin/tickets?query=${encodeURIComponent(title)}`, { token: adminToken });
  check('按标题搜索命中', byQuery.data?.total === 1 && byQuery.data.list[0].id === tid, `total=${byQuery.data?.total}`);
  const byUser = await fetchJson(`/api/admin/tickets?query=${encodeURIComponent(USER_B)}`, { token: adminToken });
  check('按用户名搜索不串单', byUser.data?.total === 0, `total=${byUser.data?.total}`);
  const unreadOnly = await fetchJson('/api/admin/tickets?unread=true', { token: adminToken });
  check('unread=true 全部未读', unreadOnly.data?.list?.every((t) => t.unread === true), `total=${unreadOnly.data?.total}`);
  const readOnly = await fetchJson('/api/admin/tickets?unread=false', { token: adminToken });
  check('unread=false 全部已读', readOnly.data?.list?.every((t) => t.unread === false), `total=${readOnly.data?.total}`);
  const closedOnly = await fetchJson('/api/admin/tickets?status=closed', { token: adminToken });
  check('status=closed 筛选成立', closedOnly.data?.list?.every((t) => t.status === 'closed'), `total=${closedOnly.data?.total}`);
  const bogusStatus = await fetchJson('/api/admin/tickets?status=nonsense', { token: adminToken });
  check('未知状态值按 all 处理（不 500）', bogusStatus.status === 200 && bogusStatus.data?.total === aenv.total, `status=${bogusStatus.status} total=${bogusStatus.data?.total}`);
  const page2 = await fetchJson('/api/admin/tickets?page=1&pageSize=1', { token: adminToken });
  check('pageSize 生效', page2.data?.list?.length === 1 && page2.data?.pageSize === 1, `len=${page2.data?.list?.length}`);

  /* ---- 8. 后台读详情：清客服侧未读，不动用户侧 ---- */
  const detail = await fetchJson(`/api/admin/tickets/${tid}`, { token: adminToken });
  check('后台详情 200', detail.status === 200, `status=${detail.status}`);
  check('详情线程含首帖与追问', detail.data?.messages?.length === 2, `len=${detail.data?.messages?.length}`);
  check('详情按时间正序', detail.data?.messages?.[0]?.content === content, `${detail.data?.messages?.[0]?.content?.slice(0, 30)}`);
  const afterRead = ticketRow(tid);
  check('后台读详情清 adminUnread', Number(afterRead?.adminUnread) === 0, `${afterRead?.adminUnread}`);
  check('后台读详情不动 userUnread', Number(afterRead?.userUnread) === 0, `${afterRead?.userUnread}`);
  const adminMissing = await fetchJson('/api/admin/tickets/99999999', { token: adminToken });
  check('后台详情不存在 404', adminMissing.status === 404, `status=${adminMissing.status}`);

  /* ---- 9. 后台回复：状态推 replied，未读交给用户 ---- */
  await settle();
  const replyText = '已为您切换线路，请重新播放试试。';
  const replied = await fetchJson(`/api/admin/tickets/${tid}`, { method: 'POST', token: adminToken, body: { content: replyText } });
  check('后台回复 200', replied.status === 200, `status=${replied.status} ${JSON.stringify(replied.data).slice(0, 120)}`);
  check('回复后状态 replied', replied.data?.status === 'replied', `${replied.data?.status}`);
  check('回复后 statusLabel=已回复', replied.data?.statusLabel === '已回复', `${replied.data?.statusLabel}`);
  const afterReply = ticketRow(tid);
  check('reply 字段镜像最后一条客服回复', afterReply?.reply === replyText, `${afterReply?.reply}`);
  check('回复后 userUnread=1', Number(afterReply?.userUnread) === 1, `${afterReply?.userUnread}`);
  check('回复后 adminUnread=0', Number(afterReply?.adminUnread) === 0, `${afterReply?.adminUnread}`);
  check('回复落一条 admin 发言', messagesOf(tid).filter((m) => m.authorRole === 'admin').length === 1, JSON.stringify(messagesOf(tid)).slice(0, 160));

  const legacyField = await fetchJson(`/api/admin/tickets/${tid}`, { method: 'POST', token: adminToken, raw: JSON.stringify({ reply: '旧字段名的回复也要收' }) });
  check('后台兼容旧 reply 字段', legacyField.status === 429 || legacyField.status === 200, `status=${legacyField.status}`);
  await settle();
  const legacy2 = await fetchJson(`/api/admin/tickets/${tid}`, { method: 'POST', token: adminToken, body: { reply: '旧字段名的回复也要收' } });
  check('旧 reply 字段可正常回复', legacy2.status === 200 && legacy2.data?.messages?.at(-1)?.content === '旧字段名的回复也要收', `status=${legacy2.status}`);

  const listAfterReply = await fetchJson('/api/support/tickets', { token: tokA });
  check('用户侧未读统计变 1', listAfterReply.data?.stats?.unread === 1, `unread=${listAfterReply.data?.stats?.unread}`);
  check('用户侧列表项 unread=true', listAfterReply.data?.list?.find((t) => t.id === tid)?.unread === true);

  const userDetail = await fetchJson(`/api/support/tickets/${tid}`, { token: tokA });
  check('用户读详情 200', userDetail.status === 200, `status=${userDetail.status}`);
  check('用户读详情清 userUnread', Number(ticketRow(tid)?.userUnread) === 0);
  check('用户读详情不清 adminUnread 之外的状态', ticketRow(tid)?.status === 'replied', `${ticketRow(tid)?.status}`);

  /* ---- 10. 关单 / 关单后发言 / 重开 ---- */
  const closed = await fetchJson(`/api/support/tickets/${tid}`, { method: 'PUT', token: tokA, body: { status: 'closed' } });
  check('用户关单 200', closed.status === 200, `status=${closed.status} ${JSON.stringify(closed.data).slice(0, 120)}`);
  check('关单后 status=closed', closed.data?.status === 'closed', `${closed.data?.status}`);
  check('关单写入 closedAt', Boolean(ticketRow(tid)?.closedAt), `${ticketRow(tid)?.closedAt}`);
  check('关单清两侧未读', Number(ticketRow(tid)?.userUnread) === 0 && Number(ticketRow(tid)?.adminUnread) === 0);
  const dupe = await fetchJson(`/api/support/tickets/${tid}`, { method: 'PUT', token: tokA, body: { status: 'closed' } });
  check('重复关单 409', dupe.status === 409, `status=${dupe.status}`);
  const badStatus = await fetchJson(`/api/support/tickets/${tid}`, { method: 'PUT', token: tokA, body: { status: 'replied' } });
  check('用户不能直接置 replied（400）', badStatus.status === 400, `status=${badStatus.status}`);
  await settle();
  const afterClose = await fetchJson(`/api/support/tickets/${tid}`, { method: 'POST', token: tokA, body: { content: '关单之后我还想再问一句' } });
  check('关单后发言 409', afterClose.status === 409, `status=${afterClose.status} ${afterClose.data?.error || ''}`);
  const adminAfterClose = await fetchJson(`/api/admin/tickets/${tid}`, { method: 'POST', token: adminToken, body: { content: '客服也不能在关单后发言' } });
  check('关单后客服发言也 409', adminAfterClose.status === 409, `status=${adminAfterClose.status}`);

  const reopened = await fetchJson(`/api/support/tickets/${tid}`, { method: 'PUT', token: tokA, body: { status: 'open' } });
  check('重开 200', reopened.status === 200, `status=${reopened.status}`);
  check('重开回到 open（而非 replied）', reopened.data?.status === 'open', `${reopened.data?.status}`);
  check('重开清空 closedAt', ticketRow(tid)?.closedAt === null, `${ticketRow(tid)?.closedAt}`);
  check('用户重开把未读交给客服', Number(ticketRow(tid)?.adminUnread) === 1 && Number(ticketRow(tid)?.userUnread) === 0);

  /* ---- 11. 后台代关 ---- */
  const adminClose = await fetchJson(`/api/admin/tickets/${tid}`, { method: 'PUT', token: adminToken, body: { status: 'closed' } });
  check('后台关单 200', adminClose.status === 200, `status=${adminClose.status}`);
  const adminReopen = await fetchJson(`/api/admin/tickets/${tid}`, { method: 'PUT', token: adminToken, body: { status: 'open' } });
  check('后台重开把未读交给用户', adminReopen.status === 200 && Number(ticketRow(tid)?.userUnread) === 1, `userUnread=${ticketRow(tid)?.userUnread}`);
  const adminBadStatus = await fetchJson(`/api/admin/tickets/${tid}`, { method: 'PUT', token: adminToken, body: { status: 'whatever' } });
  check('后台非法状态 400', adminBadStatus.status === 400, `status=${adminBadStatus.status}`);

  /* ---- 12. 裸 INSERT 种子：线程合成 + 追加时首帖自愈 ---- */
  const bareContent = '裸种子工单正文，迁移前风格的行。';
  const bareReply = '裸种子工单的客服回复。';
  const bareId = seedBareTicket(uidB, `${PREFIX}-bare-seed`, bareContent, bareReply);
  const bareDetail = await fetchJson(`/api/support/tickets/${bareId}`, { token: tokB });
  check('裸种子详情 200', bareDetail.status === 200, `status=${bareDetail.status}`);
  check('裸种子合成 2 条时间线', bareDetail.data?.messages?.length === 2, `len=${bareDetail.data?.messages?.length}`);
  check('裸种子合成首帖=正文', bareDetail.data?.messages?.[0]?.content === bareContent, `${bareDetail.data?.messages?.[0]?.content}`);
  check('裸种子合成回复=reply', bareDetail.data?.messages?.[1]?.content === bareReply, `${bareDetail.data?.messages?.[1]?.content}`);
  check('裸种子合成行标记 synthetic', bareDetail.data?.messages?.[0]?.synthetic === true, JSON.stringify(bareDetail.data?.messages?.[0]).slice(0, 120));
  check('裸种子仍渲染 reply 兼容字段', bareDetail.data?.reply === bareReply, `${bareDetail.data?.reply}`);
  const bareList = await fetchJson(`/api/admin/tickets?query=bare-seed`, { token: adminToken });
  const bareSummary = bareList.data?.list?.find((t) => t.id === bareId);
  check('裸种子在列表里也有预览（不是空行）', bareSummary?.lastMessage?.content === bareReply, JSON.stringify(bareSummary?.lastMessage).slice(0, 120));
  check('列表条数与详情时间线一致', bareSummary?.messageCount === bareDetail.data?.messages?.length, `list=${bareSummary?.messageCount} detail=${bareDetail.data?.messages?.length}`);

  await settle();
  const healed = await fetchJson(`/api/support/tickets/${bareId}`, { method: 'POST', token: tokB, body: { content: '裸种子工单下的第一条真实追问。' } });
  check('裸种子追问 200', healed.status === 200, `status=${healed.status} ${JSON.stringify(healed.data).slice(0, 120)}`);
  const healedMsgs = healed.data?.messages || [];
  check('追问后首帖没有消失（自愈）', healedMsgs.length === 3 && healedMsgs[0].content === bareContent, `len=${healedMsgs.length} first=${healedMsgs[0]?.content?.slice(0, 24)}`);
  check('旧客服回复也被自愈成真实发言', healedMsgs[1]?.authorRole === 'admin' && healedMsgs[1]?.content === bareReply, JSON.stringify(healedMsgs[1]).slice(0, 120));
  check('自愈顺序：首帖 -> 历史回复 -> 本次追问', healedMsgs[2]?.content === '裸种子工单下的第一条真实追问。', `${healedMsgs[2]?.content}`);
  check('自愈后不再有 synthetic 行', healedMsgs.every((m) => m.synthetic !== true), JSON.stringify(healedMsgs).slice(0, 160));
  check('自愈把旧 reply 也保留在库里', ticketRow(bareId)?.reply === bareReply, `${ticketRow(bareId)?.reply}`);

  /* ---- 13. 预览截断 ---- */
  const longContent = '这是一段非常长的工单正文用来验证列表预览截断行为。'.repeat(6);
  const longTicket = await fetchJson('/api/support/tickets', { method: 'POST', token: tokA, body: { title: `${PREFIX}-long-preview`, content: longContent } });
  const longId = longTicket.data?.id;
  const adminListLong = await fetchJson('/api/admin/tickets?query=long-preview', { token: adminToken });
  const preview = adminListLong.data?.list?.find((t) => t.id === longId)?.lastMessage?.content;
  check('长正文在列表里被截断', typeof preview === 'string' && preview.length <= 121 && preview.endsWith('…'), `len=${preview?.length}`);

  /* ---- 14. 分页参数健壮性 ---- */
  const weirdPage = await fetchJson('/api/support/tickets?page=0&pageSize=9999', { token: tokA });
  check('非法分页参数被夹到安全范围', weirdPage.status === 200 && weirdPage.data?.page === 1 && weirdPage.data?.pageSize === 100, `page=${weirdPage.data?.page} pageSize=${weirdPage.data?.pageSize}`);

  checkUpstreamIsolation({ logStart, check, requireTrace: false });
}

function doCleanup() {
  run(`delete from TicketMessage where ticketId in (select id from Ticket where userId in (select id from User where username like '${PREFIX}%'))`);
  run(`delete from Ticket where userId in (select id from User where username like '${PREFIX}%')`);
  run(`delete from User where username like '${PREFIX}%'`);
}

main()
  .catch((e) => { console.error('E2E crashed:', e); failures += 1; })
  .finally(() => {
    try { doCleanup(); } catch (e) { console.error('cleanup err', e); }
    db.close();
    console.log(`${checks - failures}/${checks} 通过`);
    console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURES`);
    process.exit(failures ? 1 : 0);
  });
