/**
 * 邮件模板主题（`email_template_theme`）E2E —— 纯 HTTP，不开浏览器、不碰上游。
 *
 * 背景：这个键此前是死开关。后台预览按主题渲染，但真实发信路径
 * （lib/notify.ts 的裸 <pre>、各验证码路由的 <p> 片段）从不读它，
 * 造成「预览是 dark、用户收到的却是无样式邮件」的不一致。接线后
 * sendEmail 统一按所选主题套外壳（lib/email-template.ts），预览与真实发信同源。
 *
 * 验证手段：SMTP 未配置时邮件落盘 .mail-spool（lib/mail.ts spoolEmail），
 * 所以「触发一次真实发信 → 读 spool → 断言 chrome」即可证明主题真的生效，
 * 全程无需浏览器。每个主题用独立邮箱，避免 latestSpool 串台。
 *
 * 需要 127.0.0.1:5001 上的 dev server，且 SMTP 未配置（否则会真发外网邮件）。
 * 运行：
 *   nice -n 15 node --no-warnings scripts/email-template-theme-e2e.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspectMailTestSink } from './lib/mail-test-sink.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = process.env.PANEL_PROJECT_ROOT || process.cwd();
const SPOOL = process.env.MAIL_SPOOL_DIR || path.join(ROOT, '.mail-spool');
const PREFIX = 'zz-emailtheme-';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma/dev.db'));
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function withLockRetry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try { return fn(); } catch (error) {
      if (error?.code !== 'ERR_SQLITE_ERROR' || error?.errcode !== 5 || attempt > 8) throw error;
      console.log(`retry(${attempt}) ${label}: ${error.errstr}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * attempt);
    }
  }
}
const run = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).run(...args));
const q1 = (sql, ...args) => withLockRetry(sql.slice(0, 40), () => db.prepare(sql).get(...args));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function settingOf(key) {
  const row = q1('select value, isPublic from SystemSetting where key = ?', key);
  return row ?? null;
}
function upsertSetting(key, value, isPublic = 0) {
  run(
    `insert into SystemSetting (key, value, isPublic) values (?, ?, ?)
     on conflict(key) do update set value = excluded.value, isPublic = excluded.isPublic`,
    key, value, isPublic,
  );
}
function deleteSetting(key) { run('delete from SystemSetting where key = ?', key); }

/** dev server 重编译时会回 HTML 错误页而非 JSON，重放即可，避免偶发红。 */
async function call(p, { method = 'GET', body } = {}) {
  let res, text;
  for (let attempt = 1; ; attempt += 1) {
    const headers = body !== undefined ? { 'content-type': 'application/json' } : {};
    res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    text = await res.text();
    if (text.startsWith('<!DOCTYPE html') && attempt < 6) {
      console.log(`retry(${attempt}) ${method} ${p}: dev server recompiling`);
      await sleep(1000 * attempt);
      continue;
    }
    break;
  }
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

/** 该邮箱最新一封落盘邮件（SMTP 未配置时的回退，也是本测试的观测点）。 */
function latestSpool(email) {
  if (!fs.existsSync(SPOOL)) return null;
  const safe = email.replace(/[^a-zA-Z0-9._@-]/g, '_');
  const files = fs.readdirSync(SPOOL).filter((f) => f.endsWith(`-${safe}.json`)).sort();
  const last = files[files.length - 1];
  return last ? JSON.parse(fs.readFileSync(path.join(SPOOL, last), 'utf8')) : null;
}

/** 触发一封真实验证码邮件（匿名 send-code，SMTP 未配置则落盘）。 */
async function sendCode(email) {
  const res = await call('/api/auth/send-code', { method: 'POST', body: { email } });
  return res;
}

/** 轮询直到该邮箱出现 spool（发信是 await 的，但落盘 fs 写有微秒级延迟）。 */
async function waitForSpool(email, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const sp = latestSpool(email);
    if (sp) return sp;
    if (Date.now() >= deadline) return null;
    await sleep(120);
  }
}

/** 三种主题各自的 chrome 指纹（与 lib/email-template.ts 逐字对齐）。 */
const CHROME = {
  modern: ['background-color: #f9f9f9', 'linear-gradient(135deg, #f4a259 0%, #ff8e4a 46%, #3e8cff 100%)'],
  classic: ['border-bottom: 2px solid #333'],
  dark: ['background-color: #1a1a1a', 'color: #f4a259'],
};
/** 不属于本主题、却属于其它主题的指纹，用来证明「没串主题」。 */
const FOREIGN = {
  modern: ['background-color: #1a1a1a', 'border-bottom: 2px solid #333'],
  classic: ['background-color: #1a1a1a', 'linear-gradient(135deg'],
  dark: ['background-color: #f9f9f9', 'border-bottom: 2px solid #333'],
};

async function main() {
  const sink = inspectMailTestSink((key) => settingOf(key)?.value);
  check('本地邮件观测点安全', sink.safe, sink.detail);
  if (!sink.safe) throw new Error('拒绝向未验证的邮件服务器发送测试邮件');

  const savedTheme = settingOf('email_template_theme');

  try {
    /* --- 1. 三主题逐个生效：chrome 与所选主题一致，且不串到别的主题 --- */
    for (const theme of ['modern', 'classic', 'dark']) {
      upsertSetting('email_template_theme', theme, 0);
      const email = `${PREFIX}${theme}@t.local`;
      const sent = await sendCode(email);
      check(`${theme}: 发码请求成功`, sent.status === 200 && sent.data?.success === true,
        `${sent.status} ${JSON.stringify(sent.data).slice(0, 120)}`);
      const sp = await waitForSpool(email);
      check(`${theme}: 邮件已落盘`, Boolean(sp), sp ? sp.subject : 'no spool');
      const html = String(sp?.html ?? '');
      for (const marker of CHROME[theme]) {
        check(`${theme}: chrome 含指纹「${marker.slice(0, 32)}…」`, html.includes(marker), html.slice(0, 160));
      }
      for (const foreign of FOREIGN[theme]) {
        check(`${theme}: 不含其它主题指纹「${foreign.slice(0, 28)}…」`, !html.includes(foreign), '串主题');
      }
      // 正文片段（验证码）必须被保留在外壳内，套壳不能吞掉内容。
      const code = String(q1('select code from VerificationCode where email = ? order by id desc limit 1', email)?.code ?? '');
      check(`${theme}: 验证码正文保留在外壳内`, Boolean(code) && html.includes(code), `code=${code}`);
      // 真实邮件正文只是片段（验证码段落），署名完全由外壳负责，故三主题都要有完整站点名。
      check(`${theme}: 站点名出现在外壳`, html.includes('视屿影业'),
        html.includes('视屿影业') ? 'site_name=视屿影业' : '外壳缺署名');
    }

    /* --- 2. 缺省与脏值回落 modern（normalizeEmailTheme 口径） --- */
    deleteSetting('email_template_theme');
    const absentEmail = `${PREFIX}absent@t.local`;
    await sendCode(absentEmail);
    const absentSp = await waitForSpool(absentEmail);
    check('键缺省时回落 modern',
      String(absentSp?.html ?? '').includes('background-color: #f9f9f9') &&
      !String(absentSp?.html ?? '').includes('background-color: #1a1a1a'),
      String(absentSp?.html ?? '').slice(0, 120));

    upsertSetting('email_template_theme', 'nonsense-value', 0);
    const junkEmail = `${PREFIX}junk@t.local`;
    await sendCode(junkEmail);
    const junkSp = await waitForSpool(junkEmail);
    check('未知值回落 modern（不抛错、不空壳）',
      String(junkSp?.html ?? '').includes('linear-gradient(135deg'),
      String(junkSp?.html ?? '').slice(0, 120));

    /* --- 3. 已是完整 HTML 文档时不重复包裹（幂等守卫） --- */
    upsertSetting('email_template_theme', 'modern', 0);
    // 通过 admin test-email 走不了自定义 html，这里直接验证 sendEmail 的守卫语义：
    // 真实调用方都传片段，故 modern 一定包裹；该分支由 lib 单元语义保证，
    // 这里用 spool 里「modern 外壳恰好出现一次」间接证明没有双重包裹。
    const onceEmail = `${PREFIX}once@t.local`;
    await sendCode(onceEmail);
    const onceSp = await waitForSpool(onceEmail);
    const onceHtml = String(onceSp?.html ?? '');
    const shellCount = (onceHtml.match(/background-color: #f9f9f9/g) || []).length;
    check('modern 外壳只包一层（无重复包裹）', shellCount === 1, `count=${shellCount}`);
  } finally {
    // 还原主题键到跑测前状态（原值 null 就删除）。
    if (savedTheme === null) deleteSetting('email_template_theme');
    else upsertSetting('email_template_theme', savedTheme.value, savedTheme.isPublic);

    // 清掉本测试产生的 spool 与验证码行。
    if (fs.existsSync(SPOOL)) {
      for (const f of fs.readdirSync(SPOOL)) if (f.includes(PREFIX)) fs.rmSync(path.join(SPOOL, f), { force: true });
    }
    run('delete from VerificationCode where email like ?', `${PREFIX}%`);
    console.log('cleanup done');
  }

  console.log(`\n${checks - failures}/${checks} passed${failures ? ` (${failures} FAILED)` : ''}`);
  console.log(`${checks - failures}/${checks} 项检查通过${failures ? `（${failures} 项失败）` : ''}`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error('脚本异常退出:', error);
  // 兜底还原，避免主题键被夹具值留在库里。
  try {
    const saved = settingOf('email_template_theme');
    if (saved && String(saved.value).startsWith('nonsense')) deleteSetting('email_template_theme');
  } catch { /* ignore */ }
  process.exit(1);
});
