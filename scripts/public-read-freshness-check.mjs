import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const BASE = (process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001').replace(/\/$/, '');
const db = new DatabaseSync(process.env.PANEL_DB_PATH || 'prisma/dev.db');
db.exec('PRAGMA busy_timeout = 15000');
const prefix = `zz-public-fresh-${Date.now().toString(36)}`;
const settingKeys = ['site_name', 'site_docs_url', 'app_download_notice', 'media_lines'];
const originalSettings = Object.fromEntries(settingKeys.map((key) => [
  key,
  db.prepare('SELECT value, isPublic FROM SystemSetting WHERE key = ?').get(key),
]));
const now = Date.now();
const documentTitle = `${prefix}-tutorial`;
const noticeTitle = `${prefix}-notice`;
let checks = 0;

function check(label, condition, detail = '') {
  checks += 1;
  assert.equal(condition, true, `${label}${detail ? ` :: ${detail}` : ''}`);
}

async function json(path) {
  const response = await fetch(`${BASE}${path}`, { cache: 'no-store' });
  const body = await response.json();
  check(`${path} responds successfully`, response.ok, `status=${response.status}`);
  return body;
}

function setSetting(key, value) {
  db.prepare(`INSERT INTO SystemSetting (key, value, isPublic) VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, isPublic = 1`).run(key, value);
}

function restore() {
  db.prepare('DELETE FROM Notice WHERE title = ?').run(noticeTitle);
  db.prepare('DELETE FROM Document WHERE title = ?').run(documentTitle);
  for (const key of settingKeys) {
    const snapshot = originalSettings[key];
    if (snapshot) {
      db.prepare('UPDATE SystemSetting SET value = ?, isPublic = ? WHERE key = ?')
        .run(snapshot.value, snapshot.isPublic, key);
    } else {
      db.prepare('DELETE FROM SystemSetting WHERE key = ?').run(key);
    }
  }
}

async function main() {
  try {
    const routeSources = await Promise.all([
      import('node:fs/promises').then(({ readFile }) => readFile('app/api/public/config/route.ts', 'utf8')),
      import('node:fs/promises').then(({ readFile }) => readFile('app/api/public/media-lines/route.ts', 'utf8')),
      import('node:fs/promises').then(({ readFile }) => readFile('app/api/public/notices/route.ts', 'utf8')),
      import('node:fs/promises').then(({ readFile }) => readFile('app/api/public/tutorials/route.ts', 'utf8')),
    ]);
    routeSources.forEach((source, index) => check(`public route ${index + 1} is dynamic`, source.includes("export const dynamic = 'force-dynamic'")));

    db.prepare(`INSERT INTO Document
      (title, category, content, icon, views, baseViews, sortOrder, isVisible, createdAt, updatedAt)
      VALUES (?, ?, ?, 'BookOpen', 0, 0, 1, 1, ?, ?)`).run(
      documentTitle,
      `${prefix}-category`,
      `${prefix}-tutorial-v1`,
      now,
      now,
    );
    db.prepare(`INSERT INTO Notice
      (title, content, imgUrl, type, status, createdAt, updatedAt)
      VALUES (?, ?, '', 'notice', 'active', ?, ?)`).run(
      noticeTitle,
      `${prefix}-notice-v1`,
      now,
      now,
    );

    setSetting('site_name', `${prefix}-brand-v1`);
    setSetting('site_docs_url', 'https://help.customer.example/v1');
    setSetting('app_download_notice', `${prefix}-download-v1`);
    setSetting('media_lines', JSON.stringify([{ id: `${prefix}-line`, name: `${prefix}-line-v1`, domain: 'https://media.customer.example/v1' }]));

    let config = await json('/api/public/config');
    check('config exposes the current brand', config.site_name === `${prefix}-brand-v1`, String(config.site_name));
    check('config exposes the current help link', config.site_docs_url === 'https://help.customer.example/v1', String(config.site_docs_url));
    check('config exposes the current download notice', config.app_download_notice === `${prefix}-download-v1`, String(config.app_download_notice));
    let lines = await json('/api/public/media-lines');
    check('media-lines exposes the current label', lines[0]?.name === `${prefix}-line-v1`, JSON.stringify(lines));
    let notices = await json('/api/public/notices');
    check('notices exposes the inserted notice', notices.some((item) => item.title === noticeTitle), JSON.stringify(notices));
    let tutorials = await json('/api/public/tutorials');
    check('tutorials exposes the inserted document', tutorials.some((item) => item.title === documentTitle), JSON.stringify(tutorials));

    setSetting('site_name', `${prefix}-brand-v2`);
    setSetting('site_docs_url', 'https://help.customer.example/v2');
    setSetting('app_download_notice', `${prefix}-download-v2`);
    setSetting('media_lines', JSON.stringify([{ id: `${prefix}-line`, name: `${prefix}-line-v2`, domain: 'https://media.customer.example/v2' }]));
    db.prepare('UPDATE Notice SET content = ?, updatedAt = ? WHERE title = ?').run(`${prefix}-notice-v2`, now + 1, noticeTitle);
    db.prepare('UPDATE Document SET content = ?, updatedAt = ? WHERE title = ?').run(`${prefix}-tutorial-v2`, now + 1, documentTitle);

    config = await json('/api/public/config');
    check('config reflects a later brand update', config.site_name === `${prefix}-brand-v2`, String(config.site_name));
    check('config reflects a later help-link update', config.site_docs_url === 'https://help.customer.example/v2', String(config.site_docs_url));
    lines = await json('/api/public/media-lines');
    check('media-lines reflects a later label update', lines[0]?.name === `${prefix}-line-v2`, JSON.stringify(lines));
    notices = await json('/api/public/notices');
    check('notices reflects a later content update', notices.some((item) => item.title === noticeTitle && item.content === `${prefix}-notice-v2`), JSON.stringify(notices));
    tutorials = await json('/api/public/tutorials');
    check('tutorials reflects a later content update', tutorials.some((item) => item.title === documentTitle && item.content === `${prefix}-tutorial-v2`), JSON.stringify(tutorials));

    console.log(`public-read-freshness: ${checks}/${checks}`);
  } finally {
    restore();
    db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
