/**
 * Tutorial API validation regression through a real Chromium page.
 *
 * The admin form already covers the happy path in tutorials-e2e.mjs. This
 * companion closes the server boundary that the form cannot exercise: malformed
 * JSON, invalid numeric/date fields, unknown writable fields, and fractional IDs
 * must be 400s with no Prisma error leakage or database mutation.
 */
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const EXE =
  '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const ADMIN_USER = process.env.PANEL_ADMIN_USER || 'zz-admin-ui';
const ADMIN_PASS = process.env.PANEL_ADMIN_PASS || 'AdminUi2026!';
const TITLE = `ZZTUT-VALIDATION-${Date.now()}`;
const db = new DatabaseSync(process.env.PANEL_DB_PATH || new URL('../prisma/dev.db', import.meta.url));
db.exec('PRAGMA busy_timeout = 15000');

let checks = 0;
let failures = 0;
function check(label, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` :: ${detail}` : ''}`);
}

function cleanup() {
  db.prepare('delete from Document where title like ?').run(`${TITLE}%`);
}

async function main() {
  cleanup();
  const browser = await chromium.launch({
    executablePath: EXE,
    headless: true,
    args: ['--disable-gpu', '--no-proxy-server', '--no-sandbox'],
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE}/api/ping`, { waitUntil: 'domcontentloaded' });

    async function api(path, init = {}) {
      return page.evaluate(async ({ path: requestPath, init: requestInit, base }) => {
        const response = await fetch(base + requestPath, {
          credentials: 'include',
          ...requestInit,
        });
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        return { status: response.status, data };
      }, { path, init, base: BASE });
    }

    let login;
    if (process.env.PANEL_TOKEN) {
      await context.addCookies([{ name: 'token', value: process.env.PANEL_TOKEN, url: BASE }]);
      login = await api('/api/auth/me');
    } else {
      login = await api('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS, rememberMe: true }),
      });
    }
    check('超级管理员登录成功', login.status === 200, JSON.stringify(login.data));

    const before = Number(db.prepare('select count(*) as n from Document').get().n);
    const json = (body) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    const malformed = await api('/api/admin/docs', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
    });
    check('教程创建拒绝 malformed JSON（400）', malformed.status === 400, JSON.stringify(malformed.data));
    check('malformed JSON 不泄露 Prisma 错误', !JSON.stringify(malformed.data).includes('Prisma'), JSON.stringify(malformed.data));

    for (const [label, body] of [
      ['空标题', { title: '   ', category: '验证', content: '正文' }],
      ['空正文', { title: TITLE, category: '验证', content: '   ' }],
      ['负基础阅读量', { title: TITLE, category: '验证', content: '正文', baseViews: -1 }],
      ['小数排序权重', { title: TITLE, category: '验证', content: '正文', sortOrder: 1.5 }],
      ['无效创建时间', { title: TITLE, category: '验证', content: '正文', createdAt: 'not-a-date' }],
      ['错误显示状态类型', { title: TITLE, category: '验证', content: '正文', isVisible: 'true' }],
      ['未允许的 views 字段', { title: TITLE, category: '验证', content: '正文', views: 99 }],
    ]) {
      const result = await api('/api/admin/docs', json(body));
      check(`教程创建拒绝${label}（400）`, result.status === 400, JSON.stringify(result.data));
      check(`${label} 不泄露 Prisma 错误`, !JSON.stringify(result.data).includes('Prisma'), JSON.stringify(result.data));
    }

    const malformedUpdate = await api('/api/admin/docs', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{',
    });
    check('教程更新拒绝 malformed JSON（400）', malformedUpdate.status === 400, JSON.stringify(malformedUpdate.data));
    const update = (body) => ({ ...json(body), method: 'PUT' });
    const badUpdateId = await api('/api/admin/docs', update({ id: '1.5', title: '非法 ID' }));
    check('教程更新拒绝小数 ID（400）', badUpdateId.status === 400, JSON.stringify(badUpdateId.data));
    const unknownUpdate = await api('/api/admin/docs', update({ id: 1, views: 42 }));
    check('教程更新拒绝 views 写入（400）', unknownUpdate.status === 400, JSON.stringify(unknownUpdate.data));
    const emptyUpdate = await api('/api/admin/docs', update({ id: 1 }));
    check('教程更新拒绝空更新（400）', emptyUpdate.status === 400, JSON.stringify(emptyUpdate.data));
    const missingUpdate = await api('/api/admin/docs', update({ id: 999999999, title: '不存在的教程' }));
    check('教程更新不存在 ID 返回 404', missingUpdate.status === 404, JSON.stringify(missingUpdate.data));
    const missingDelete = await api('/api/admin/docs?id=999999999', { method: 'DELETE' });
    check('教程删除不存在 ID 返回 404', missingDelete.status === 404, JSON.stringify(missingDelete.data));

    for (const id of ['abc', '1.5', '']) {
      const result = await api(`/api/public/tutorials?id=${encodeURIComponent(id)}`);
      check(`公开详情拒绝 id=${JSON.stringify(id)}（400）`, result.status === 400, JSON.stringify(result.data));
    }
    const badView = await api('/api/public/tutorials/view', json({ id: 1.5 }));
    check('公开浏览量上报拒绝小数 ID（400）', badView.status === 400, JSON.stringify(badView.data));

    const created = await api('/api/admin/docs', json({
      title: TITLE, category: '验证', content: '# 合法教程', icon: 'Monitor',
      baseViews: 3, sortOrder: 123, isVisible: true,
    }));
    const id = Number(created.data?.id);
    check('合法教程仍可创建（200）', created.status === 200 && Number.isSafeInteger(id), JSON.stringify(created.data));
    check('合法教程字段精确落库', created.data?.baseViews === 3 && created.data?.sortOrder === 123 && created.data?.icon === 'Monitor');

    const updated = await api('/api/admin/docs', update({ id, title: `${TITLE}-updated`, isVisible: false }));
    check('合法教程仍可部分更新（200）', updated.status === 200 && updated.data?.title === `${TITLE}-updated`, JSON.stringify(updated.data));
    const hidden = await api(`/api/public/tutorials?id=${id}`);
    check('停用教程公开详情返回 404', hidden.status === 404, JSON.stringify(hidden.data));

    const visible = await api('/api/admin/docs', update({ id, isVisible: true }));
    check('合法教程可重新启用（200）', visible.status === 200 && visible.data?.isVisible === true, JSON.stringify(visible.data));
    const publicDoc = await api(`/api/public/tutorials?id=${id}`);
    check('重新启用后公开详情返回正确教程', publicDoc.status === 200 && publicDoc.data?.id === id, JSON.stringify(publicDoc.data));

    const after = Number(db.prepare('select count(*) as n from Document').get().n);
    check('所有拒绝请求均未留下额外教程行', after === before + 1, `${before} -> ${after}`);
    await context.close();
  } finally {
    await browser.close();
    cleanup();
  }

  check('本轮测试教程已清理', Number(db.prepare('select count(*) as n from Document where title like ?').get(`${TITLE}%`).n) === 0);
  console.log(`\n${checks - failures}/${checks} passed`);
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  try { cleanup(); } catch { /* best effort */ }
  process.exitCode = 1;
});
