/**
 * Whether a configured backup service has missed its checkpoint.
 *
 * Missing and malformed timestamps both mean there is no usable checkpoint, so
 * the first run should happen immediately instead of waiting a full interval.
 */
export function isBackupDue(
    lastBackup: string | null | undefined,
    intervalHours: number,
    nowMs = Date.now(),
): boolean {
    if (!Number.isFinite(intervalHours) || intervalHours <= 0) return false;

    const last = lastBackup ? Date.parse(lastBackup) : Number.NaN;
    if (!Number.isFinite(last)) return true;

    return nowMs - last > intervalHours * 60 * 60 * 1000;
}
