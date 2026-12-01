/**
 * Browser check for 后台 → 数据备份 (/admin/backup) - the retention module the
 * user asked for explicitly, because upstream does NOT keep customer data for us.
 * Our local SQLite is the authoritative copy, so "backup exists" is not enough:
 * the round trip has to actually give data back.
 *
 * What this pins down:
 *   真实往返 - marker row -> UI 立即备份 -> marker deleted -> UI 恢复 -> marker returns.
 *   删除流程 - UI 删除 removes the file and writes a `deleted` audit line.
 *   设置往返 - config POST is persisted and read back by GET.
 *   留存健康 - the 5 health tiles render (the endpoint is mocked, see below).
 *   负向    - unauthenticated 403, bad filename 400, unknown backup 404.
 *
 * Two hard safety rules:
 *   1. `/api/admin/health` really does call upstream (checkUpstream /
 *      checkTeamTraffic / checkCustomerMirror), so it is intercepted with a mock.
 *      Nothing else on this page may reach uhdnow.com - asserted twice, once from
 *      the browser (`upstreamHits`) and once from the dev server log, because the
 *      scheduler's `performBackup({syncFirst:true})` syncs server-side where a
 *      browser listener would never see it.
 *   2. The config round trip only ever POSTs `enabled:false`. Re-enabling through
 *      the API runs `reloadBackupService()`, which triggers a catch-up sync (and
 *      therefore a real upstream login) when the schedule looks missed. Re-enabling
 *      is guarded by `restoreConfig()` below.
 *
 * Requires a dev server on 127.0.0.1:5001. Run:
 *   nice -n 15 PANEL_ADMIN_USER=zz-admin-ui PANEL_ADMIN_PASS='AdminUi2026!' node scripts/backup-retention-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium, resolveChromiumExecutable, workspaceRoot } from './lib/browser-runtime.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, logMark, readLogDelta, UPSTREAM_BLOCK_MARKER,
} from './lib/upstream-guard.mjs';
import { requestJsonResilient } from './lib/dev-nav.mjs';

const ROOT = process.env.PANEL_PROJECT_ROOT?.trim() || workspaceRoot(import.meta.url);
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE = resolveChromiumExecutable();
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), 'backup-retention-shots');
const DEV_LOG = process.env.DEV_LOG_PATH || path.join(os.tmpdir(), 'panel-dev.log');
const BACKUP_DIR = path.join(ROOT, 'backups');
const CONFIG_PATH = path.join(ROOT, 'config', 'backup.json');
const AUDIT_PATH = path.join(BACKUP_DIR, 'audit.jsonl');

const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
/** Throwaway SystemSetting row: survives only inside the backup under test. */
const PROBE_KEY = 'zz-backup-probe';
const PROBE_VALUE = `probe-${Date.now()}`;

let checks = 0;
let failures = 0;
function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

/**
 * Open a short-lived SQLite handle per query.
 *
 * A module-level handle would be fatal here: the restore replaces `dev.db` by
 * inode, so a handle opened before the restore silently keeps reading the old,
 * already-unlinked file - and worse, holding it open can block the rename. Every
 * read/write therefore opens, queries and closes, which also guarantees no lock
 * is held while the browser triggers a restore.
 */
function withDb(fn) {
  const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma', 'dev.db'));
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    return fn(db);
  } finally {
    db.close();
  }
}
const q1 = (sql, ...args) => withDb((db) => db.prepare(sql).get(...args));
const run = (sql, ...args) => withDb((db) => db.prepare(sql).run(...args));

const listBackupFiles = () =>
  fs.readdirSync(BACKUP_DIR).filter((n) => n.endsWith('.db')).sort();
const auditLines = () =>
  fs.readFileSync(AUDIT_PATH, 'utf8').split('\n').filter(Boolean);

/** Exact bytes of the user's live config; restored verbatim at the end. */
const originalConfigRaw = fs.readFileSync(CONFIG_PATH, 'utf8');
const originalConfig = JSON.parse(originalConfigRaw);

/** Backups this run created, so cleanup removes exactly those and nothing else. */
const createdBackups = [];
let activeBrowser = null;
let configRestored = false;

/**
 * Put the user's config back the way it was.
 *
 * Re-enabling via the API calls `reloadBackupService()`, whose catch-up branch
 * (`now - lastBackup > interval`) runs `performBackup({syncFirst:true})` and that
 * really logs into upstream. With comfortable headroom the original values are
 * POSTed unchanged; when the schedule is close to being missed, `lastBackup` is
 * advanced to now first so the catch-up cannot fire, and that is reported.
 */
async function restoreConfig(request, note) {
  const MIN_HEADROOM_MS = 20 * 60 * 1000;
  const intervalMs = originalConfig.intervalHours * 3600 * 1000;
  const age = Date.now() - new Date(originalConfig.lastBackup).getTime();
  const headroom = intervalMs - age;
  const bumped = headroom < MIN_HEADROOM_MS;
  const payload = bumped
    ? { ...originalConfig, lastBackup: new Date().toISOString() }
    : { enabled: originalConfig.enabled, intervalHours: originalConfig.intervalHours, maxBackups: originalConfig.maxBackups };

  const res = await request.post(BASE + '/api/admin/backup/config', { data: payload });
  const onDisk = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const matches = !bumped
    ? onDisk.enabled === originalConfig.enabled &&
      onDisk.intervalHours === originalConfig.intervalHours &&
      onDisk.maxBackups === originalConfig.maxBackups
    : onDisk.enabled === originalConfig.enabled;
  if (!matches) {
    // Last resort: the file must not be left in a test state.
    fs.writeFileSync(CONFIG_PATH, originalConfigRaw, 'utf8');
  }
  configRestored = true;
  if (bumped) note.push(`lastBackup 已前移以避免调度器补跑真实上游同步（余量仅 ${(headroom / 60000).toFixed(0)} 分钟）`);
  return res.status();
}

function cleanup(notes) {
  try { run(`delete from SystemSetting where key = ?`, PROBE_KEY); } catch { /* db may be mid-restore */ }
  for (const name of createdBackups) {
    for (const file of [name, `${name}.json`]) {
      const p = path.join(BACKUP_DIR, file);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }
  if (!configRestored) {
    try { fs.writeFileSync(CONFIG_PATH, originalConfigRaw, 'utf8'); } catch { /* read-only fs */ }
  }
  if (notes.length) console.log(`\nnotes: ${notes.join(' | ')}`);
}

async function main() {
  const notes = [];
  fs.mkdirSync(SHOTS, { recursive: true });
  // `/admin/backup` mounts inside app/admin/layout.tsx, which polls
  // `/api/admin/uhd-status`; that endpoint probes upstream from Node, so a
  // browser-side `page.route` never sees it. The structural breaker is what
  // actually keeps this run offline - acquire it before marking the log offset.
  // Released on 'exit', not in cleanup(): cleanup() runs again mid-run.
  const releaseUpstreamBlock = acquireUpstreamBlock('backup-retention-check');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();
  const logStart = logMark(DEV_LOG);
  const backupsBefore = new Set(listBackupFiles());
  const auditBefore = auditLines().length;

  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  activeBrowser = browser;
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 160)));

  const upstreamHits = [];
  page.on('request', (r) => { if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url()); });

  const serverErrors = [];
  let expectedFailures = 0;
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 200 && status < 400) return;
    serverErrors.push({ status, url: res.url().replace(BASE, '') });
    if (expectedFailures > 0) expectedFailures -= 1;
  });
  const expectFailures = (n) => { expectedFailures += n; };

  /**
   * `/api/admin/health` is the one endpoint on this page that talks to upstream for
   * real. Fulfilling it keeps the retention panel testable (and keeps the run
   * offline) while still asserting that all five tiles render.
   */
  const HEALTH_MOCK = {
    ok: true,
    generatedAt: new Date().toISOString(),
    failures: [],
    warnings: [],
    checks: {
      database: { status: 'ok', detail: 'database reachable (12 users, 3 orders, 1 tickets)' },
      upstream: { status: 'ok', detail: 'upstream reachable (login 210ms, member list 180ms)' },
      teamTraffic: { status: 'ok', detail: 'team traffic aggregated from 4 members' },
      backups: { status: 'ok', detail: '9 backups retained, newest 2h ago' },
      customerMirror: { status: 'ok', detail: 'local mirror in sync with upstream' },
    },
  };
  await page.route('**/api/admin/health', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(HEALTH_MOCK) }),
  );

  async function login(user, pass) {
    const res = await page.request.post(BASE + '/api/auth/login', {
      data: { username: user, password: pass, rememberMe: true },
    });
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    if (setCookie.length) {
      await context.addCookies([{
        name: 'token',
        value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
        domain: new URL(BASE).hostname,
        path: '/', httpOnly: true, sameSite: 'Lax',
      }]);
    }
    return res.status();
  }
  check('管理员登录 200', (await login(ADMIN_USER, ADMIN_PASS)) === 200);

  /** react-hot-toast stacks newest first, so match by text. */
  const toast = (text) => page.locator(`[role=status]:has-text("${text}")`).first();
  async function toastShown(text, timeoutMs = 45000) {
    return toast(text).waitFor({ timeout: timeoutMs }).then(() => true).catch(() => false);
  }

  async function openBackupPage() {
    await page.goto(`${BASE}/admin/backup`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    // Two `h1`s match "数据备份": the admin header and the page title. Scope to the
    // page one (`text-2xl`) so the wait is unambiguous.
    await page.locator('h1.text-2xl:has-text("数据备份")').waitFor({ timeout: 60000 });
    // The list, the config and the (mocked) health report all load on mount.
    await page.locator('table:visible tbody tr').first().waitFor({ timeout: 60000 });
    await page.waitForTimeout(700);
  }

  /* ---------------- 1. health panel renders all five tiles ---------------- */
  await openBackupPage();
  const HEALTH_TITLES = ['本地数据库', '上游连通性', '代理流量聚合', '备份留存', '客户数据镜像'];
  for (const title of HEALTH_TITLES) {
    check(`留存健康渲染「${title}」`, (await page.locator(`ul li:has-text("${title}")`).count()) > 0);
  }
  check('留存健康汇总为全部正常', (await page.locator('span:text-is("全部正常")').count()) > 0);
  await page.screenshot({ path: `${SHOTS}/01-health.png`, fullPage: false });

  /* ---------------- 2. real round trip: backup -> lose data -> restore ---------------- */
  run(
    `insert into SystemSetting (key, value, description, isPublic) values (?, ?, 'backup retention probe', 0)
     on conflict(key) do update set value = excluded.value`,
    PROBE_KEY, PROBE_VALUE,
  );
  check('标记行已写入 SystemSetting', q1('select value from SystemSetting where key = ?', PROBE_KEY)?.value === PROBE_VALUE);

  await page.locator('button:text-is("立即备份")').click();
  check('立即备份成功 toast', await toastShown('备份创建成功'));
  await page.waitForTimeout(1200);

  const created = listBackupFiles().filter((n) => !backupsBefore.has(n));
  createdBackups.push(...created);
  const testBackup = created.find((n) => n.startsWith('emby-'));
  check('立即备份生成了新的 emby-*.db 文件', Boolean(testBackup), created.join(','));

  if (testBackup) {
    const metaPath = path.join(BACKUP_DIR, `${testBackup}.json`);
    const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : null;
    check('备份元数据完整（reason=manual / integrity=ok / sha256）',
      Boolean(meta && meta.reason === 'manual' && meta.integrity === 'ok' && /^[a-f0-9]{64}$/.test(meta.sha256 || '')),
      meta ? JSON.stringify({ reason: meta.reason, integrity: meta.integrity }) : 'missing');
    const audit = auditLines().slice(auditBefore).map((l) => JSON.parse(l));
    check('审计日志记录了 created', audit.some((e) => e.action === 'created' && e.backup === testBackup));

    // Simulate the data loss the retention module exists for.
    run('delete from SystemSetting where key = ?', PROBE_KEY);
    check('标记行已删除（模拟数据丢失）', !q1('select id from SystemSetting where key = ?', PROBE_KEY));

    const row = page.locator(`table:visible tbody tr:has-text("${testBackup}")`).first();
    await row.waitFor({ timeout: 30000 });
    await row.locator('button[title="恢复此备份"]').click();
    await page.locator('[aria-labelledby="backup-restore-dialog-title"]').waitFor({ timeout: 20000 });
    check('恢复确认弹窗展示目标文件名',
      (await page.locator('[aria-labelledby="backup-restore-dialog-title"] p.font-mono').innerText()).includes(testBackup));
    await page.screenshot({ path: `${SHOTS}/02-restore-dialog.png` });

    await page.locator('[aria-labelledby="backup-restore-dialog-title"] button:text-is("确认恢复")').click();
    check('数据库恢复成功 toast', await toastShown('数据库恢复成功', 90000));
    await page.waitForTimeout(1500);

    // Fresh handle: the restore replaced dev.db by inode.
    const restored = q1('select value from SystemSetting where key = ?', PROBE_KEY);
    check('恢复后标记行回来了（真实数据往返）', restored?.value === PROBE_VALUE, String(restored?.value));

    const safety = listBackupFiles().filter((n) => !backupsBefore.has(n) && n.startsWith('pre-restore-'));
    createdBackups.push(...safety.filter((n) => !createdBackups.includes(n)));
    check('恢复前自动生成了 pre-restore 安全快照', safety.length > 0, safety.join(','));

    const sessionStillValid = await page.request.get(BASE + '/api/admin/backup').then((r) => r.status());
    check('恢复后管理员会话仍然有效', sessionStillValid === 200, String(sessionStillValid));

    /* ---------------- 3. delete flow ---------------- */
    const delRow = page.locator(`table:visible tbody tr:has-text("${testBackup}")`).first();
    await delRow.waitFor({ timeout: 30000 });
    await delRow.locator('button[title="删除备份"]').click();
    await page.locator('[aria-labelledby="backup-delete-dialog-title"]').waitFor({ timeout: 20000 });
    await page.screenshot({ path: `${SHOTS}/03-delete-dialog.png` });
    const auditBeforeDelete = auditLines().length;
    await page.locator('[aria-labelledby="backup-delete-dialog-title"] button:text-is("确认删除")').click();
    check('备份删除成功 toast', await toastShown('备份删除成功'));
    await page.waitForTimeout(1000);
    check('删除后 .db 文件已消失', !fs.existsSync(path.join(BACKUP_DIR, testBackup)));
    check('删除后元数据 .json 也已消失', !fs.existsSync(path.join(BACKUP_DIR, `${testBackup}.json`)));
    const delAudit = auditLines().slice(auditBeforeDelete).map((l) => JSON.parse(l));
    check('审计日志记录了 deleted', delAudit.some((e) => e.action === 'deleted' && e.backup === testBackup));
    check('列表中不再出现该备份', (await page.locator(`table:visible tbody tr:has-text("${testBackup}")`).count()) === 0);
  }

  /* ---------------- 4. config round trip (never re-enables upstream sync) ---------------- */
  await page.locator('button:text-is("设置")').click();
  const dialog = page.locator('[aria-labelledby="backup-config-dialog-title"]');
  await dialog.waitFor({ timeout: 20000 });
  check('设置弹窗回显当前 intervalHours',
    (await dialog.locator('input[type=number]').first().inputValue()) === String(originalConfig.intervalHours));
  // Toggle off: `enabled:false` makes reloadBackupService() clear the timer instead
  // of arming the catch-up sync.
  await dialog.locator('label:has(input[type=checkbox])').click();
  const nums = dialog.locator('input[type=number]');
  await nums.nth(0).fill('6');
  await nums.nth(1).fill('5');
  await page.screenshot({ path: `${SHOTS}/04-config-dialog.png` });
  await dialog.locator('button:text-is("保存设置")').click();
  check('备份设置已保存 toast', await toastShown('备份设置已保存'));
  await page.waitForTimeout(800);

  const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  check('设置已落盘（enabled=false / interval=6 / max=5）',
    saved.enabled === false && saved.intervalHours === 6 && saved.maxBackups === 5, JSON.stringify(saved));
  const getBack = await requestJsonResilient(page.request, BASE + '/api/admin/backup/config');
  const getJson = getBack.body;
  check('GET /api/admin/backup/config 读回一致',
    getBack.status === 200 && getJson.enabled === false && getJson.intervalHours === 6 && getJson.maxBackups === 5);

  // Re-open the dialog: the UI must show persisted values, not stale state.
  await page.locator('button:text-is("刷新")').click();
  await page.waitForTimeout(900);
  await page.locator('button:text-is("设置")').click();
  await dialog.waitFor({ timeout: 20000 });
  check('弹窗重新打开后回显已保存的值',
    (await dialog.locator('input[type=number]').first().inputValue()) === '6' &&
    (await dialog.locator('input[type=number]').nth(1).inputValue()) === '5');
  await page.locator('[aria-label="关闭自动备份设置弹窗"]').click();
  await dialog.waitFor({ state: 'detached', timeout: 20000 }).catch(() => {});

  check('恢复用户原始备份配置 200', (await restoreConfig(page.request, notes)) === 200);
  const restoredCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  check('原始配置已还原',
    restoredCfg.enabled === originalConfig.enabled &&
    restoredCfg.intervalHours === originalConfig.intervalHours &&
    restoredCfg.maxBackups === originalConfig.maxBackups,
    JSON.stringify(restoredCfg));

  /* ---------------- 5. negative paths ---------------- */
  expectFailures(4);
  const traversal = await page.request.delete(BASE + '/api/admin/backup?filename=' + encodeURIComponent('../../etc/passwd'));
  check('目录穿越文件名 → 400（而非 500）', traversal.status() === 400, String(traversal.status()));
  const badRestore = await page.request.post(BASE + '/api/admin/backup/restore', { data: { filename: 'zz-not-a-backup.db' } });
  check('非法文件名恢复 → 400（而非 500）', badRestore.status() === 400, String(badRestore.status()));
  const missingName = 'emby-2020-01-01T00-00-00-000Z.db';
  const missingDelete = await page.request.delete(BASE + `/api/admin/backup?filename=${missingName}`);
  check('不存在的备份删除 → 404', missingDelete.status() === 404, String(missingDelete.status()));
  const missingRestore = await page.request.post(BASE + '/api/admin/backup/restore', { data: { filename: missingName } });
  check('不存在的备份恢复 → 404', missingRestore.status() === 404, String(missingRestore.status()));

  const anonContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const anonPage = await anonContext.newPage();
  const anonList = await anonPage.request.get(BASE + '/api/admin/backup');
  const anonBackup = await anonPage.request.post(BASE + '/api/admin/backup');
  const anonRestore = await anonPage.request.post(BASE + '/api/admin/backup/restore', { data: { filename: missingName } });
  const anonConfig = await anonPage.request.get(BASE + '/api/admin/backup/config');
  check('未登录访问 4 个备份端点全部 401',
    [anonList.status(), anonBackup.status(), anonRestore.status(), anonConfig.status()].every((s) => s === 401),
    [anonList.status(), anonBackup.status(), anonRestore.status(), anonConfig.status()].join(','));
  await anonContext.close();

  /* ---------------- gates ---------------- */
  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));

  // Server-side gate: the scheduler syncs upstream from Node, invisible to the browser.
  // Byte-offset slicing, not character slicing (see upstream-guard.readLogDelta).
  // Lines the breaker already stopped still read like a sync attempt
  // (`Pre-backup sync failed: Upstream blocked by ...`), so drop exactly those
  // before testing. A sync that really reached upstream leaves no marker and
  // still fails this check.
  const newLog = readLogDelta(logStart, DEV_LOG)
    .split('\n')
    .filter((line) => !line.includes(UPSTREAM_BLOCK_MARKER))
    .join('\n');
  const syncLeak = /Pre-backup sync|Missed schedule|uhdnow\.com|\/owner\/member/.exec(newLog);
  check('dev 日志中没有触发上游同步/补跑', !syncLeak, syncLeak ? syncLeak[0] : '');

  const DELIBERATE = [
    (e) => e.url.startsWith('/api/admin/backup') && [400, 401, 403, 404].includes(e.status),
    (e) => e.url.startsWith('/api/auth/login') && [400, 401].includes(e.status),
  ];
  const unexpected = serverErrors.filter((e) => !DELIBERATE.some((t) => t(e)));
  check('没有意外失败的服务端响应', unexpected.length === 0,
    unexpected.slice(0, 5).map((e) => `${e.status} ${e.url}`).join(' | '));
  const noise = consoleErrors.filter((e) => !/Failed to load resource|favicon|net::ERR|hydrat/i.test(e));
  check('浏览器控制台无未预期错误', noise.length === 0, noise.slice(0, 3).join(' | '));

  await page.screenshot({ path: `${SHOTS}/05-final.png`, fullPage: true });
  await browser.close();
  activeBrowser = null;
  console.log(`\n${checks - failures}/${checks} passed  (screenshots: ${SHOTS})`);
  cleanup(notes);
  return failures === 0 ? 0 : 1;
}

/**
 * `process.exit()` skips pending `.finally()` callbacks, so the browser must be
 * closed before exiting or a crash mid-run leaks a headless Chrome.
 */
async function finish(code, notes = []) {
  try {
    if (activeBrowser) await activeBrowser.close();
  } catch { /* already gone */ }
  cleanup(notes);
  process.exit(code);
}

main()
  .then((code) => finish(code))
  .catch((error) => { console.error('backup-retention check crashed:', error); finish(1); });
