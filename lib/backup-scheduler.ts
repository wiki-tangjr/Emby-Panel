
import { getBackupConfig, saveBackupConfig } from './backup-config';
import { createDatabaseBackup, listDatabaseBackups, deleteDatabaseBackup } from './database-backup';
import { isBackupDue } from './backup-schedule';

// Singleton instance
let backupInterval: NodeJS.Timeout | null = null;
let backupInFlight = false;

/**
 * Refresh the local mirror of upstream members before snapshotting the database.
 * Upstream does not retain customer data, so a stale mirror would make every
 * backup stale too. Sync failures must never block the backup itself.
 */
async function syncMembersBeforeBackup() {
    try {
        const { syncUpstreamMembers } = await import('./user-sync');
        const result = await syncUpstreamMembers();
        console.log(
            `[BackupService] Pre-backup sync: created=${result.created} updated=${result.updated} ` +
            `localOnly=${result.missingUpstream} upstreamTotal=${result.totalUpstreamMembers}`
        );
    } catch (e) {
        console.error('[BackupService] Pre-backup sync failed, continuing with backup:', e);
    }
}

export function performBackup(options?: { syncFirst?: boolean }) {
    if (backupInFlight) {
        console.warn('[BackupService] Backup already running, skipping duplicate run');
        return;
    }
    backupInFlight = true;
    console.log('[BackupService] Starting automated backup...');
    const run = async () => {
        try {
            if (options?.syncFirst) {
                await syncMembersBeforeBackup();
            }
            const backup = await createDatabaseBackup('scheduled');
            console.log(`[BackupService] Backup created: ${backup.name}`);
            saveBackupConfig({ lastBackup: backup.createdAt });
            cleanupBackups();
        } catch (e) {
            console.error('[BackupService] Backup failed:', e);
        } finally {
            backupInFlight = false;
        }
    };

    // Keep the sync/async boundary contained so callers can stay fire-and-forget.
    void run();
}

function cleanupBackups() {
    try {
        const config = getBackupConfig();
        const maxBackups = config.maxBackups;
        
        if (maxBackups <= 0) return;

        const files = listDatabaseBackups();

        if (files.length > maxBackups) {
            const toDelete = files.slice(maxBackups);
            toDelete.forEach(file => {
                try {
                    deleteDatabaseBackup(file.name);
                    console.log(`[BackupService] Deleted old backup: ${file.name}`);
                } catch (e) {
                    console.error(`[BackupService] Failed to delete ${file.name}:`, e);
                }
            });
        }
    } catch (e) {
        console.error('[BackupService] Cleanup failed:', e);
    }
}

export function initBackupService() {
    // Clear existing interval
    if (backupInterval) {
        clearInterval(backupInterval);
        backupInterval = null;
    }

    const config = getBackupConfig();
    console.log('[BackupService] Initializing with config:', config);

    if (config.enabled && config.intervalHours > 0) {
        const intervalMs = config.intervalHours * 60 * 60 * 1000;

        // A configured service with no usable checkpoint has never produced a
        // snapshot. Treat that like a missed schedule so a fresh install does not
        // wait a full interval before the first retention point exists.
        if (isBackupDue(config.lastBackup, config.intervalHours)) {
            console.log(config.lastBackup
                ? '[BackupService] Missed schedule, backing up now...'
                : '[BackupService] No previous backup, backing up now...');
            performBackup({ syncFirst: true });
        }

        backupInterval = setInterval(() => performBackup({ syncFirst: true }), intervalMs);
        // Don't keep one-off build or short-lived processes alive solely because
        // the backup timer exists. Long-running servers will still execute it.
        backupInterval.unref?.();
        console.log(`[BackupService] Scheduled every ${config.intervalHours} hours`);
    } else {
        console.log('[BackupService] Disabled');
    }
}

// Re-init when config changes
export function reloadBackupService() {
    initBackupService();
}

