#!/usr/bin/env node

/**
 * Production-side SQLite backup runner.
 *
 * This process is intentionally independent from Next.js. The systemd timer
 * can keep taking consistent online snapshots while a release is being
 * replaced, and it never needs to import application code or credentials.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.env.PANEL_PROJECT_ROOT?.trim() || process.cwd();
const configDir = path.resolve(process.env.PANEL_CONFIG_DIR?.trim() || path.join(root, 'config'));
const backupDir = path.join(configDir, 'backups');
const configPath = path.join(configDir, 'backup.json');
const lockPath = path.join(configDir, '.production-backup.lock');

function databasePath() {
  const configured = process.env.DATABASE_URL?.trim();
  if (!configured?.startsWith('file:')) return path.join(root, 'prisma', 'dev.db');
  const raw = configured.slice('file:'.length).split('?')[0] || './prisma/dev.db';
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { /* use the supplied path */ }
  return path.isAbsolute(decoded) ? path.normalize(decoded) : path.resolve(root, decoded);
}

function ensureDirectory(directory, mode = 0o700) {
  fs.mkdirSync(directory, { recursive: true, mode });
  fs.chmodSync(directory, mode);
}

function readConfig() {
  const defaults = { enabled: true, intervalHours: 8, maxBackups: 9 };
  try {
    const value = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const intervalHours = Number(value?.intervalHours);
    const maxBackups = Number(value?.maxBackups);
    return {
      enabled: value?.enabled !== false,
      intervalHours: Number.isFinite(intervalHours) && intervalHours > 0 ? Math.min(intervalHours, 24 * 30) : defaults.intervalHours,
      maxBackups: Number.isFinite(maxBackups) && maxBackups > 0 ? Math.min(Math.floor(maxBackups), 365) : defaults.maxBackups,
      lastBackup: typeof value?.lastBackup === 'string' ? value.lastBackup : undefined,
    };
  } catch {
    return defaults;
  }
}

function isDue(lastBackup, intervalHours) {
  if (!lastBackup) return true;
  const last = Date.parse(lastBackup);
  return !Number.isFinite(last) || Date.now() - last > intervalHours * 60 * 60 * 1000;
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function backupName() {
  return `emby-${timestamp()}.db`;
}

function quoteSqlitePath(value) {
  return value.replaceAll("'", "''");
}

function sqliteCommand(file, command) {
  const result = spawnSync('sqlite3', [file, command], {
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
  });
  if (result.error) return { missing: result.error.code === 'ENOENT', stdout: '', stderr: '' };
  if (result.status !== 0) throw new Error('sqlite command failed');
  return { missing: false, stdout: String(result.stdout || '').trim(), stderr: String(result.stderr || '').trim() };
}

async function nodeSqliteBackup(source, destination) {
  const sqlite = await import('node:sqlite');
  const database = new sqlite.DatabaseSync(source);
  try {
    await sqlite.backup(database, destination);
  } finally {
    database.close();
  }
}

async function onlineBackup(source, destination) {
  // sqlite3 treats a multi-line string passed as its command-line argument as
  // one dot-command (and may still exit 0 without creating the destination).
  // Feed the two dot-commands through stdin, then verify the target exists.
  const result = spawnSync('sqlite3', [source], {
    input: `.timeout 5000\n.backup '${quoteSqlitePath(destination)}'\n`,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
  });
  if (!result.error && result.status === 0 && fs.existsSync(destination)) return;
  if (result.error && result.error.code !== 'ENOENT') throw new Error('sqlite online backup failed');
  if (!result.error && result.status !== 0 && !fs.existsSync(destination)) throw new Error('sqlite online backup failed');
  await nodeSqliteBackup(source, destination);
}

async function integrityCheck(file) {
  const result = sqliteCommand(file, 'PRAGMA integrity_check;');
  if (result.missing) {
    const sqlite = await import('node:sqlite');
    const database = new sqlite.DatabaseSync(file, { readOnly: true });
    try {
      const row = database.prepare('PRAGMA integrity_check;').get();
      if (row?.integrity_check !== 'ok') throw new Error('backup integrity check failed');
    } finally {
      database.close();
    }
    return;
  }
  if (result.stdout !== 'ok') throw new Error('backup integrity check failed');
}

function checksum(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function writeJsonAtomically(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, file);
}

function appendAudit(event) {
  const auditPath = path.join(backupDir, 'audit.jsonl');
  fs.appendFileSync(auditPath, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(auditPath, 0o600);
}

function acquireLock() {
  try {
    fs.mkdirSync(lockPath, { mode: 0o700 });
    fs.writeFileSync(path.join(lockPath, 'owner'), `${process.pid}\n`, { mode: 0o600 });
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

function releaseLock() {
  try { fs.rmSync(lockPath, { recursive: true, force: true }); } catch { /* best effort on shutdown */ }
}

function backupFiles() {
  return fs.readdirSync(backupDir)
    .filter((name) => /^emby-\d{4}-\d{2}-\d{2}T[\d-]+Z\.db$/.test(name))
    .map((name) => {
      const metadataPath = path.join(backupDir, `${name}.json`);
      let createdAt = '';
      try { createdAt = JSON.parse(fs.readFileSync(metadataPath, 'utf8')).createdAt || ''; } catch { /* mtime fallback */ }
      return { name, createdAt, mtime: fs.statSync(path.join(backupDir, name)).mtimeMs };
    })
    .sort((a, b) => (Date.parse(b.createdAt) || b.mtime) - (Date.parse(a.createdAt) || a.mtime));
}

function cleanup(maxBackups) {
  for (const item of backupFiles().slice(maxBackups)) {
    fs.rmSync(path.join(backupDir, item.name), { force: true });
    fs.rmSync(path.join(backupDir, `${item.name}.json`), { force: true });
    appendAudit({ at: new Date().toISOString(), action: 'deleted', backup: item.name, reason: 'retention' });
  }
}

async function createBackup(config) {
  const source = databasePath();
  if (!fs.existsSync(source)) throw new Error('database file not found');
  ensureDirectory(backupDir);
  const name = backupName();
  const destination = path.join(backupDir, name);
  const partial = `${destination}.partial`;
  try {
    await onlineBackup(source, partial);
    fs.chmodSync(partial, 0o600);
    await integrityCheck(partial);
    fs.renameSync(partial, destination);
    const metadata = {
      version: 1,
      name,
      reason: 'scheduled-systemd',
      createdAt: new Date().toISOString(),
      size: fs.statSync(destination).size,
      sha256: checksum(destination),
      integrity: 'ok',
    };
    writeJsonAtomically(`${destination}.json`, metadata);
    appendAudit({ at: metadata.createdAt, action: 'created', backup: name, reason: metadata.reason });
    writeJsonAtomically(configPath, { ...config, lastBackup: metadata.createdAt });
    cleanup(config.maxBackups);
    console.log(`BACKUP_CREATED name=${name} sha256=${metadata.sha256} retained=${backupFiles().length}`);
  } finally {
    fs.rmSync(partial, { force: true });
  }
}

async function main() {
  ensureDirectory(configDir);
  if (process.env.PANEL_BACKUP_ENABLED?.trim().toLowerCase() === 'false') {
    console.log('BACKUP_SKIPPED reason=environment-disabled');
    return;
  }
  const config = readConfig();
  if (!config.enabled) {
    console.log('BACKUP_SKIPPED reason=configuration-disabled');
    return;
  }
  if (!isDue(config.lastBackup, config.intervalHours)) {
    console.log(`BACKUP_SKIPPED reason=not-due intervalHours=${config.intervalHours}`);
    return;
  }
  if (!acquireLock()) {
    console.log('BACKUP_SKIPPED reason=lock-held');
    return;
  }
  try {
    await createBackup(config);
  } catch (error) {
    appendAudit({ at: new Date().toISOString(), action: 'create_failed', error: 'backup failed' });
    console.error(`BACKUP_FAILED ${error instanceof Error ? error.message : 'unknown error'}`);
    process.exitCode = 1;
  } finally {
    releaseLock();
  }
}

await main();
