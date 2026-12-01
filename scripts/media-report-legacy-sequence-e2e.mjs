/**
 * Legacy playback report ordering regression.
 *
 * A client that predates `report_seq` cannot tell the server when a request was
 * sent. Its first report remains supported, but a late unsequenced report must
 * not undo an ordered `finished` report or a clear-history tombstone.
 *
 * Run: nice -n 15 node scripts/media-report-legacy-sequence-e2e.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = randomBytes(5).toString('hex');
const USERNAME = `zz-report-legacy-${RUN}`;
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
    'SELECT played, positionTicks, progressPct, cleared, CAST(reportSeq AS TEXT) AS reportSeq FROM MediaPlaybackState WHERE userId = ? AND itemType = ? AND itemId = ?',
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
  ).run(`report-legacy-${RUN}`, 'monthly', '[]', now, now).lastInsertRowid);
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
    if (planId !== null) db.prepare('DELETE FROM Plan WHERE id = ? AND name = ?').run(planId, `report-legacy-${RUN}`);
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
  const earlyTicks = Math.max(1, Math.round(duration * 0.2) * 1e7);
  const laterTicks = Math.max(1, Math.round(duration * 0.4) * 1e7);

  const finished = await api('POST', '/api/stream/playback/finished', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: endTicks, report_seq: '300',
  });
  check('有序 finished 成功并标记已观看', finished.status === 200 && finished.body?.ok === true && row()?.played === 1 && String(row()?.reportSeq) === '300', JSON.stringify({ response: finished, row: row() }));

  const lateLegacyStopped = await api('POST', '/api/stream/playback/stopped', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: earlyTicks,
  });
  check('迟到无序 stopped 被确认但不覆盖 finished', lateLegacyStopped.status === 200 && lateLegacyStopped.body?.ok === true && row()?.played === 1 && row()?.progressPct === 100 && String(row()?.reportSeq) === '300', JSON.stringify({ response: lateLegacyStopped, row: row() }));

  const lateLegacyProgress = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: laterTicks,
  });
  check('迟到无序 progress 被确认但不覆盖 finished', lateLegacyProgress.status === 200 && lateLegacyProgress.body?.ok === true && row()?.played === 1 && row()?.progressPct === 100 && String(row()?.reportSeq) === '300', JSON.stringify({ response: lateLegacyProgress, row: row() }));

  // Legacy clients still work when there is no ordered state yet. Keep the
  // row at reportSeq=0 so another legacy heartbeat can update that old row.
  db.prepare('DELETE FROM MediaPlaybackState WHERE userId = ?').run(userId);
  const legacyFirst = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: earlyTicks,
  });
  const firstRow = row();
  check('无序旧客户端可以初始化播放记录', legacyFirst.status === 200 && legacyFirst.body?.ok === true && firstRow?.played === 0 && firstRow?.positionTicks === earlyTicks && String(firstRow?.reportSeq) === '0', JSON.stringify({ response: legacyFirst, row: firstRow }));
  const legacySecond = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: laterTicks,
  });
  const secondRow = row();
  check('无序旧客户端可继续更新未排序旧记录', legacySecond.status === 200 && legacySecond.body?.ok === true && secondRow?.positionTicks === laterTicks && String(secondRow?.reportSeq) === '0', JSON.stringify({ response: legacySecond, row: secondRow }));

  const cleared = await api('DELETE', `/api/stream/me/played/movie/${MOVIE}`);
  const clearedRow = row();
  const clearedSequence = clearedRow?.reportSeq === undefined || clearedRow?.reportSeq === null
    ? BigInt(0)
    : BigInt(String(clearedRow.reportSeq));
  check('清除历史创建有序墓碑', cleared.status === 200 && cleared.body?.ok === true && clearedRow?.cleared === 1 && clearedSequence > BigInt(0), JSON.stringify({ response: cleared, row: clearedRow }));
  const lateAfterClear = await api('POST', '/api/stream/playback/progress', {
    item_type: 'movie', item_id: MOVIE, asset_id: 'demo-bbb-720', position_ticks: laterTicks,
  });
  const afterClear = row();
  check('迟到无序 progress 不复活清除墓碑', lateAfterClear.status === 200 && lateAfterClear.body?.ok === true && afterClear?.cleared === 1 && afterClear?.positionTicks === 0, JSON.stringify({ response: lateAfterClear, row: afterClear }));
}

try {
  await main();
} catch (error) {
  check('无序播放上报回归完整执行', false, String(error.stack || error));
} finally {
  try { await api('POST', '/api/auth/logout'); } catch { /* cleanup below is authoritative */ }
  try { cleanup(); } catch (error) { check('清理临时无序播放夹具', false, String(error.stack || error)); }
  db.close();
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}
