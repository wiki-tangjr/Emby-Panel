/**
 * Playback report ordering regression.
 *
 * This is deliberately HTTP-only: it sends a newer `finished` report and then
 * a delayed older `stopped`/`progress` report to the three playback routes.
 * The latter must remain a successful no-op and may not bring a watched title
 * back into the continue-watching state.
 *
 * Run: nice -n 15 node scripts/media-report-sequence-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = randomBytes(5).toString('hex');
const USERNAME = `zz-report-seq-${RUN}`;
const PASSWORD = randomBytes(18).toString('base64url');
const MOVIE = 'm-0001';
const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 10000');

let userId = null;
let planId = null;
let cookie = '';
let checks = 0;
let failures = 0;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function row() {
  if (!userId) return null;
  return db.prepare(
    'SELECT played, positionTicks, progressPct, cleared, reportSeq FROM MediaPlaybackState WHERE userId = ? AND itemType = ? AND itemId = ?',
  ).get(userId, 'movie', MOVIE) ?? null;
}

async function api(method, path, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) {
    const token = /(?:^|,\s*)token=([^;]+)/.exec(setCookie)?.[1];
    if (token) cookie = `token=${token}`;
  }
  return { status: response.status, body: await response.json().catch(() => null) };
}

function createFixtures() {
  const now = Date.now();
  planId = Number(db.prepare(
    'INSERT INTO Plan (name, price, cycle, duration, traffic, features, createdAt, updatedAt) VALUES (?, 0, ?, 30, 100, ?, ?, ?)',
  ).run(`report-seq-${RUN}`, 'monthly', '[]', now, now).lastInsertRowid);
  userId = Number(db.prepare(
    'INSERT INTO User (username, password, role, planId, trafficUsed, trafficLimit, expireDate, createdAt, updatedAt) VALUES (?, ?, ?, ?, 0, 100, ?, ?, ?)',
  ).run(USERNAME, bcrypt.hashSync(PASSWORD, 10), 'user', planId, now + 30 * 86400000, now, now).lastInsertRowid);
}

function cleanup() {
  if (!userId) return;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { name } of tables) {
      const quoted = `"${name.replaceAll('"', '""')}"`;
      if (!db.prepare(`PRAGMA table_info(${quoted})`).all().some(({ name: column }) => column === 'userId')) continue;
      db.prepare(`DELETE FROM ${quoted} WHERE userId = ?`).run(userId);
    }
    db.prepare('DELETE FROM AuthThrottle WHERE id = ?').run(`login:${USERNAME}`);
    db.prepare('DELETE FROM User WHERE id = ? AND username = ?').run(userId, USERNAME);
    if (planId !== null) db.prepare('DELETE FROM Plan WHERE id = ? AND name = ?').run(planId, `report-seq-${RUN}`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function main() {
  createFixtures();
  const login = await api('POST', '/api/auth/login', { username: USERNAME, password: PASSWORD, rememberMe: true });
  check('临时账号登录成功', login.status === 200 && Boolean(cookie), `status=${login.status}`);
  if (login.status !== 200) return;

  const movie = await api('GET', `/api/stream/movies/${MOVIE}`);
  const duration = Number(movie.body?.data?.duration);
  check('读取测试影片时长', movie.status === 200 && movie.body?.ok === true && Number.isFinite(duration) && duration > 0, JSON.stringify(movie.body?.data));
  if (!(duration > 0)) return;
  const endTicks = Math.round(duration * 1e7);
  const partialTicks = Math.max(1, Math.round(duration * 0.25) * 1e7);

  const first = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: partialTicks, report_seq: '100',
  });
  check('较早 progress 成功写入', first.status === 200 && first.body?.ok === true && String(row()?.reportSeq) === '100' && row()?.played === 0, JSON.stringify({ response: first, row: row() }));

  const finished = await api('POST', '/api/stream/playback/finished', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: endTicks, report_seq: '300',
  });
  const finishedRow = row();
  check('较新的 finished 成功并标记已观看', finished.status === 200 && finished.body?.ok === true && finishedRow?.played === 1 && finishedRow?.progressPct === 100 && String(finishedRow?.reportSeq) === '300', JSON.stringify({ response: finished, row: finishedRow }));

  const delayedStopped = await api('POST', '/api/stream/playback/stopped', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: partialTicks, report_seq: '200',
  });
  const afterStopped = row();
  check('迟到旧 stopped 返回成功但不覆盖 finished', delayedStopped.status === 200 && delayedStopped.body?.ok === true && afterStopped?.played === 1 && afterStopped?.progressPct === 100 && String(afterStopped?.reportSeq) === '300', JSON.stringify({ response: delayedStopped, row: afterStopped }));

  const delayedProgress = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: partialTicks, report_seq: '250',
  });
  const afterProgress = row();
  check('迟到旧 progress 返回成功但不覆盖 finished', delayedProgress.status === 200 && delayedProgress.body?.ok === true && afterProgress?.played === 1 && afterProgress?.progressPct === 100 && String(afterProgress?.reportSeq) === '300', JSON.stringify({ response: delayedProgress, row: afterProgress }));

  const newerReplay = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: partialTicks, report_seq: '400',
  });
  const replayRow = row();
  check('更晚的新播放序号仍可重新开始观看', newerReplay.status === 200 && newerReplay.body?.ok === true && replayRow?.played === 0 && replayRow?.progressPct > 0 && String(replayRow?.reportSeq) === '400', JSON.stringify({ response: newerReplay, row: replayRow }));

  const invalid = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, position_ticks: partialTicks, report_seq: 'not-a-sequence',
  });
  check('非法 report_seq 被拒绝且不改状态', invalid.status === 200 && invalid.body?.ok === false && row()?.played === 0 && String(row()?.reportSeq) === '400', JSON.stringify(invalid.body));
  const outOfRange = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, position_ticks: partialTicks, report_seq: '9223372036854775808',
  });
  check('超出数据库范围的 report_seq 被拒绝', outOfRange.status === 200 && outOfRange.body?.ok === false && String(row()?.reportSeq) === '400', JSON.stringify(outOfRange.body));

  // Requests can complete in either order; the conditional write must leave
  // the greatest sequence as the authoritative final state.
  await Promise.all([
    api('POST', '/api/stream/playback/finished', { item_type: 'movie', item_id: MOVIE, position_ticks: endTicks, report_seq: '600' }),
    api('POST', '/api/stream/playback/stopped', { item_type: 'movie', item_id: MOVIE, position_ticks: partialTicks, report_seq: '500' }),
  ]);
  const concurrent = row();
  check('并发新旧终态最终由最大序号胜出', concurrent?.played === 1 && concurrent?.progressPct === 100 && String(concurrent?.reportSeq) === '600', JSON.stringify(concurrent));
}

try {
  await main();
} catch (error) {
  check('播放序号回归完整执行', false, String(error.stack || error));
} finally {
  try { await api('POST', '/api/auth/logout'); } catch { /* cleanup below is authoritative */ }
  try { cleanup(); } catch (error) { check('清理临时播放序号夹具', false, String(error.stack || error)); }
  db.close();
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}
