import { createRequire } from 'module';
import { createHash } from 'crypto';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import { GENERIC_BACKUP_INTEGRITY_ERROR, GENERIC_SQLITE_COMMAND_ERROR } from '@/lib/safe-error';


const nodeRequire = createRequire(import.meta.url);
type NodeSqliteDatabase = {
  exec(sql: string): void;
  prepare(sql: string): { get(...params: unknown[]): unknown };
  close(): void;
};

type NodeSqliteApi = {
  DatabaseSync: new (location: string, options?: { readOnly?: boolean }) => NodeSqliteDatabase;
  backup(source: NodeSqliteDatabase, destination: string): Promise<number>;
};

function getNodeSqliteApi(): NodeSqliteApi {
  try {
    return nodeRequire('node:sqlite') as NodeSqliteApi;
  } catch {
    throw new Error(GENERIC_SQLITE_COMMAND_ERROR);
  }
}

const RUNTIME_DATA_DIR = process.env.PANEL_CONFIG_DIR
  ? path.resolve(process.env.PANEL_CONFIG_DIR)
  : process.cwd();
const BACKUP_DIR = path.join(RUNTIME_DATA_DIR, 'backups');
/**
 * Keep the backup/restore file target aligned with Prisma's configured SQLite
 * file, even when a production process is started from a disposable build
 * directory. Restore must update that authoritative file in place: replacing
 * its inode leaves other open SQLite connections (including the admin proxy)
 * reading an obsolete database and rejecting newly issued sessions.
 */
function resolveDatabasePath() {
  const configured = process.env.DATABASE_URL?.trim();
  if (!configured?.startsWith('file:')) return path.join(process.cwd(), 'prisma', 'dev.db');

  const withoutScheme = configured.slice('file:'.length).split('?')[0] || './prisma/dev.db';
  let decoded = withoutScheme;
  try {
    decoded = decodeURIComponent(withoutScheme);
  } catch {
    // Keep the raw path when a deployment supplied a malformed escape.
  }
  return path.isAbsolute(decoded)
    ? path.normalize(decoded)
    : path.resolve(process.cwd(), decoded);
}

const DB_PATH = resolveDatabasePath();
const AUDIT_PATH = path.join(BACKUP_DIR, 'audit.jsonl');

/**
 * Backup failures an admin caused (bad filename, missing file, corrupt file) are
 * client errors, not server faults. Carrying the status here keeps the route
 * handlers from collapsing every throw into a 500.
 */
export class BackupError extends Error {
  /** HTTP status the API layer should answer with. */
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'BackupError';
    this.status = status;
  }
}

export type BackupReason = 'manual' | 'scheduled' | 'pre-restore';

export type BackupMetadata = {
  version: 1;
  name: string;
  reason: BackupReason;
  createdAt: string;
  size: number;
  sha256: string;
  integrity: 'ok';
};

type AuditEvent = {
  at: string;
  action: 'created' | 'deleted' | 'restored' | 'restore_failed';
  backup: string;
  actorId?: number;
};

function ensureBackupDirectory() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  // Existing deployments may have created this directory under a permissive umask.
  fs.chmodSync(BACKUP_DIR, 0o700);
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function assertBackupName(name: string) {
  if (!/^(?:emby|dev|pre-restore)-\d{4}-\d{2}-\d{2}T[\d-]+Z\.db$/.test(name)) {
    throw new BackupError('Invalid backup filename', 400);
  }
}

/**
 * Public filename gate. Restore disconnects Prisma before touching the database,
 * so routes validate first and only then pay for the disconnect.
 */
export function assertValidBackupFilename(name: string) {
  assertBackupName(name);
}

/** Temporary staging files may have sidecars; never unlink the live database's
 * journals while another SQLite connection still has the database open. */
function removeJournalSidecars(databasePath: string) {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${databasePath}${suffix}`;
    if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
  }
}

function backupPath(name: string) {
  assertBackupName(name);
  return path.join(BACKUP_DIR, name);
}

function metadataPath(name: string) {
  return `${backupPath(name)}.json`;
}

function quoteSqlitePath(filePath: string) {
  return filePath.replace(/'/g, "''");
}

function runNodeSqlite(databasePath: string, command: string) {
  let db: NodeSqliteDatabase | undefined;
  try {
    const { DatabaseSync } = getNodeSqliteApi();
    const readOnly = !/^PRAGMA\s+wal_checkpoint/i.test(command);
    db = new DatabaseSync(databasePath, { readOnly });

    if (/^PRAGMA\s+integrity_check/i.test(command)) {
      const row = db.prepare('PRAGMA integrity_check;').get() as { integrity_check?: unknown } | undefined;
      return String(row?.integrity_check ?? '').trim();
    }
    if (/^PRAGMA\s+wal_checkpoint\(TRUNCATE\)/i.test(command)) {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      return '';
    }
    throw new Error(GENERIC_SQLITE_COMMAND_ERROR);
  } catch (error) {
    if (error instanceof Error && error.message === GENERIC_SQLITE_COMMAND_ERROR) throw error;
    throw new Error(GENERIC_SQLITE_COMMAND_ERROR);
  } finally {
    db?.close();
  }
}

function runSqlite(databasePath: string, command: string) {
  const result = spawnSync('sqlite3', [databasePath, command], {
    encoding: 'utf8',
    timeout: 30_000,
  });

  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    return runNodeSqlite(databasePath, command);
  }
  if (result.error || result.status !== 0) {
    throw new Error(GENERIC_SQLITE_COMMAND_ERROR);
  }
  return result.stdout.trim();
}

async function backupSqliteDatabase(databasePath: string, destinationPath: string) {
  const backupCommand = ".backup '" + quoteSqlitePath(destinationPath) + "'";
  const result = spawnSync('sqlite3', [databasePath, backupCommand], {
    encoding: 'utf8',
    timeout: 30_000,
  });

  if (!result.error) {
    if (result.status !== 0) throw new Error(GENERIC_SQLITE_COMMAND_ERROR);
    fs.chmodSync(destinationPath, 0o600);
    return;
  }
  if ((result.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
    throw new Error(GENERIC_SQLITE_COMMAND_ERROR);
  }

  let db: NodeSqliteDatabase | undefined;
  try {
    const { DatabaseSync, backup } = getNodeSqliteApi();
    db = new DatabaseSync(databasePath);
    await backup(db, destinationPath);
    fs.chmodSync(destinationPath, 0o600);
  } catch {
    throw new Error(GENERIC_SQLITE_COMMAND_ERROR);
  } finally {
    db?.close();
  }
}

function verifySqliteDatabase(filePath: string) {
  const result = runSqlite(filePath, 'PRAGMA integrity_check;');
  if (result !== 'ok') {
    throw new Error(GENERIC_BACKUP_INTEGRITY_ERROR);
  }
}

function checksum(filePath: string) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function writeMetadata(metadata: BackupMetadata) {
  const destination = metadataPath(metadata.name);
  fs.writeFileSync(destination, `${JSON.stringify(metadata, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(destination, 0o600);
}

function appendAudit(event: AuditEvent) {
  ensureBackupDirectory();
  // appendFileSync's mode applies only on creation; tighten a legacy file first.
  if (fs.existsSync(AUDIT_PATH)) fs.chmodSync(AUDIT_PATH, 0o600);
  fs.appendFileSync(AUDIT_PATH, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
}

function readMetadata(name: string): BackupMetadata | null {
  try {
    const data = JSON.parse(fs.readFileSync(metadataPath(name), 'utf8'));
    if (data?.version === 1 && data?.name === name) return data as BackupMetadata;
  } catch {
    // Backups created before metadata support remain restorable after verification.
  }
  return null;
}

export async function createDatabaseBackup(reason: BackupReason, actorId?: number): Promise<BackupMetadata> {
  ensureBackupDirectory();
  if (!fs.existsSync(DB_PATH)) throw new Error('Database file not found');

  const name = `${reason === 'pre-restore' ? 'pre-restore' : 'emby'}-${timestamp()}.db`;
  const destination = backupPath(name);
  const temporaryDestination = `${destination}.partial`;

  try {
    // SQLite's online backup API includes committed WAL data, unlike a raw file copy.
    await backupSqliteDatabase(DB_PATH, temporaryDestination);
    verifySqliteDatabase(temporaryDestination);
    fs.renameSync(temporaryDestination, destination);
    const metadata: BackupMetadata = {
      version: 1,
      name,
      reason,
      createdAt: new Date().toISOString(),
      size: fs.statSync(destination).size,
      sha256: checksum(destination),
      integrity: 'ok',
    };
    writeMetadata(metadata);
    appendAudit({ at: metadata.createdAt, action: 'created', backup: name, actorId });
    return metadata;
  } finally {
    if (fs.existsSync(temporaryDestination)) fs.unlinkSync(temporaryDestination);
  }
}

export function listDatabaseBackups() {
  ensureBackupDirectory();
  return fs.readdirSync(BACKUP_DIR)
    .filter((name) => name.endsWith('.db'))
    .flatMap((name) => {
      try {
        assertBackupName(name);
        const stats = fs.statSync(backupPath(name));
        const metadata = readMetadata(name);
        return [{
          name,
          size: stats.size,
          createdAt: metadata?.createdAt || stats.birthtime.toISOString(),
          checksum: metadata?.sha256 || null,
          integrity: metadata?.integrity || null,
          reason: metadata?.reason || 'legacy',
        }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function deleteDatabaseBackup(name: string, actorId?: number) {
  const filePath = backupPath(name);
  if (!fs.existsSync(filePath)) throw new BackupError('Backup file not found', 404);
  fs.unlinkSync(filePath);
  const metadata = `${filePath}.json`;
  if (fs.existsSync(metadata)) fs.unlinkSync(metadata);
  appendAudit({ at: new Date().toISOString(), action: 'deleted', backup: name, actorId });
}

export async function restoreDatabaseBackup(name: string, actorId?: number) {
  const source = backupPath(name);
  if (!fs.existsSync(source)) throw new BackupError('Backup file not found', 404);

  const metadata = readMetadata(name);
  if (metadata && checksum(source) !== metadata.sha256) {
    throw new BackupError('Backup checksum does not match its metadata', 409);
  }
  verifySqliteDatabase(source);

  const safetyBackup = await createDatabaseBackup('pre-restore', actorId);
  // Validate the source in a private staging directory before touching the live database.
  const stagedDir = fs.mkdtempSync(path.join(path.dirname(DB_PATH), '.db-restore-'));
  const stagedPath = path.join(stagedDir, 'restored.db');
  try {
    // Re-export through SQLite so the staged file is self-contained and validated.
    await backupSqliteDatabase(source, stagedPath);
    verifySqliteDatabase(stagedPath);
    // SQLite's online backup API replaces the contents transactionally without
    // changing the destination inode. Other Prisma/proxy connections keep seeing
    // the authoritative file, and SQLite manages WAL sidecars under its own lock.
    await backupSqliteDatabase(stagedPath, DB_PATH);
    verifySqliteDatabase(DB_PATH);
    appendAudit({ at: new Date().toISOString(), action: 'restored', backup: name, actorId });
    return { safetyBackup, restoredBackup: name };
  } catch (error) {
    appendAudit({ at: new Date().toISOString(), action: 'restore_failed', backup: name, actorId });
    throw error;
  } finally {
    if (fs.existsSync(stagedPath)) fs.unlinkSync(stagedPath);
    removeJournalSidecars(stagedPath);
    fs.rmdirSync(stagedDir);
  }
}
