#!/usr/bin/env node

/**
 * One-browser API regression for the media URL SSRF boundary.
 * Run: nice -n 15 node scripts/media-url-safety-api-e2e.mjs
 */
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const STAMP = Date.now().toString(36);
const ASSET_NAME = `zz-media-url-safety-${STAMP}`;
const MEMBER_NAME = `zz-media-proxy-${STAMP}`;
const MEMBER_PASSWORD = `ProxySafety-${STAMP}!`;
const PLAY_PATH = `/assets/demo/bbb-720-10s.mp4?url-safety=${STAMP}`;

let passed = 0;
let failed = 0;
let browser = null;
let assetId = null;
let memberId = null;
let memberContext = null;

function check(name, value, detail = '') {
  const ok = Boolean(value);
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function body(ownerId, playPath) {
  return {
    owner_type: 'movie',
    owner_id: ownerId,
    name: ASSET_NAME,
    display_name: `ZZ URL safety ${STAMP}`,
    container: 'mp4',
    duration: 10,
    file_size: 1,
    bit_rate: 1,
    width: 1280,
    height: 720,
    resolution: '720p',
    encoding: 'h264',
    profile: '',
    video_bit_rate: 1,
    pix_fmt: '',
    frame_rate: '',
    color_space: '',
    color_transfer: '',
    color_primaries: '',
    bit_depth: 8,
    video_range: 'SDR',
    audio_tracks: [],
    subtitle_tracks: [],
    play_path: playPath,
    download_path: '',
    enabled: true,
    ord: 0,
    subtitles: [],
  };
}

async function json(request, path, options = {}) {
  const response = await request.fetch(`${BASE}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
  });
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = { raw: text.slice(0, 200) }; }
  return { status: response.status(), body: payload };
}

try {
  browser = await chromium.launch({
    executablePath: '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    headless: true,
    // Avoid inheriting the machine's system proxy; API request contexts otherwise
    // intermittently stall even though the local panel is reachable directly.
    args: ['--disable-gpu', '--no-proxy-server'],
  });
  const context = await browser.newContext();
  const request = context.request;
  const login = await json(request, '/api/auth/login', {
    method: 'POST',
    data: { username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true },
  });
  check('管理员登录成功', login.status === 200, `${login.status} ${JSON.stringify(login.body)}`);

  const owners = await json(request, '/api/admin/media-assets');
  const movie = owners.body?.owners?.find((owner) => owner.owner_type === 'movie' && owner.asset_count === 0);
  check('找到无素材电影作为测试夹具', Boolean(movie), JSON.stringify(owners.body?.owners?.slice(0, 2)));
  if (!movie) throw new Error('没有可用于安全回归的空素材电影');

  const blocked = [
    ['回环 IPv4', 'http://127.0.0.1:5001/private'],
    ['内网 IPv4', 'http://192.168.1.1/private'],
    ['云元数据', 'http://169.254.169.254/latest/meta-data'],
    ['localhost', 'http://localhost:5001/private'],
    ['协议相对地址', '//example.com/private'],
    ['非 HTTP 协议', 'file:///etc/passwd'],
  ];
  for (const [label, url] of blocked) {
    const response = await json(request, '/api/admin/media-assets', {
      method: 'POST',
      data: body(movie.owner_id, url),
    });
    check(`${label}被拒绝`, response.status === 400, `${response.status} ${JSON.stringify(response.body)}`);
  }

  const publicUrl = `https://cdn.example.com/movie.mp4?url-safety=${STAMP}`;
  const publicResponse = await json(request, '/api/admin/media-assets', {
    method: 'POST',
    data: body(movie.owner_id, publicUrl),
  });
  check('公网 HTTPS 地址可保存', publicResponse.status === 200, `${publicResponse.status} ${JSON.stringify(publicResponse.body)}`);
  assetId = publicResponse.body?.asset?.id ?? null;
  check('公网地址原样保留', publicResponse.body?.asset?.play_path === publicUrl, String(publicResponse.body?.asset?.play_path));

  // Admins may inspect their configured source, but a member must receive an
  // opaque same-origin capability. The provider URL and source marker never
  // belong in the browser-facing assets payload.
  const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
  const now = Date.now();
  db.prepare(`insert into User (username, password, role, uhdMemberId, trafficLimit, trafficUsed, expireDate, balance, commissionBalance, autoRenew, createdAt, updatedAt)
    values (?, ?, 'user', ?, 100, 0, ?, 0, 0, 0, ?, ?)`).run(
    MEMBER_NAME,
    bcrypt.hashSync(MEMBER_PASSWORD, 8),
    `proxy-${STAMP}`,
    new Date(now + 86400000).toISOString(),
    now,
    now,
  );
  memberId = db.prepare('select id from User where username = ?').get(MEMBER_NAME).id;
  db.close();
  memberContext = await browser.newContext();
  const memberRequest = memberContext.request;
  const memberLogin = await json(memberRequest, '/api/auth/login', {
    method: 'POST',
    data: { username: MEMBER_NAME, password: MEMBER_PASSWORD, rememberMe: true },
  });
  check('播放会员登录成功', memberLogin.status === 200, `${memberLogin.status} ${JSON.stringify(memberLogin.body)}`);
  const memberAssets = await json(memberRequest, `/api/stream/movies/${encodeURIComponent(movie.owner_id)}/assets`);
  const memberVideo = memberAssets.body?.data?.videos?.[0];
  check(
    '会员素材接口返回不透明的本地代理',
    memberAssets.status === 200
      && /^\/api\/media\/proxy\?token=/.test(memberVideo?.play_path || '')
      && !String(memberVideo?.play_path || '').includes('cdn.example.com'),
    JSON.stringify(memberVideo),
  );
  await memberContext.close();
  memberContext = null;

  if (assetId) {
    const removed = await json(request, `/api/admin/media-assets?id=${encodeURIComponent(assetId)}`, { method: 'DELETE' });
    check('测试素材已清理', removed.status === 200, `${removed.status} ${JSON.stringify(removed.body)}`);
    assetId = null;
  }

  const localResponse = await json(request, '/api/admin/media-assets', {
    method: 'POST',
    data: body(movie.owner_id, PLAY_PATH),
  });
  check('站内根路径仍可保存', localResponse.status === 200, `${localResponse.status} ${JSON.stringify(localResponse.body)}`);
  assetId = localResponse.body?.asset?.id ?? null;
} catch (error) {
  failed += 1;
  console.error('FAIL 运行异常 ::', error);
} finally {
  if (browser && assetId) {
    try {
      const context = browser.contexts()[0];
      await json(context.request, `/api/admin/media-assets?id=${encodeURIComponent(assetId)}`, { method: 'DELETE' });
      console.log('ok   异常路径测试素材已清理');
    } catch (error) {
      console.error('FAIL 清理测试素材失败 ::', error);
      failed += 1;
    }
  }
  await memberContext?.close().catch(() => undefined);
  if (memberId) {
    const db = new DatabaseSync(process.env.PANEL_DB_PATH || `${ROOT}/prisma/dev.db` );
    db.prepare('delete from Session where userId = ?').run(memberId);
    db.prepare('delete from User where id = ?').run(memberId);
    db.close();
  }
  await browser?.close();
}

console.log(`${passed}/${passed + failed} passed`);
if (failed) process.exitCode = 1;
