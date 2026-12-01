import assert from 'node:assert/strict';
import test from 'node:test';

import { isBackupDue } from '../lib/backup-schedule.ts';

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-09-22T08:00:00.000Z');

test('runs immediately when no checkpoint exists', () => {
    assert.equal(isBackupDue(undefined, 8, NOW), true);
    assert.equal(isBackupDue(null, 8, NOW), true);
    assert.equal(isBackupDue('', 8, NOW), true);
});

test('runs immediately when the checkpoint is malformed', () => {
    assert.equal(isBackupDue('not-a-date', 8, NOW), true);
});

test('does not rerun before the interval has elapsed', () => {
    const sixHoursAgo = new Date(NOW - 6 * HOUR).toISOString();
    assert.equal(isBackupDue(sixHoursAgo, 8, NOW), false);
});

test('runs when the interval has been exceeded', () => {
    const eightHoursAndOneSecondAgo = new Date(NOW - 8 * HOUR - 1000).toISOString();
    assert.equal(isBackupDue(eightHoursAndOneSecondAgo, 8, NOW), true);
});

test('does not run at the exact interval boundary', () => {
    const exactlyEightHoursAgo = new Date(NOW - 8 * HOUR).toISOString();
    assert.equal(isBackupDue(exactlyEightHoursAgo, 8, NOW), false);
});

test('rejects non-positive or invalid intervals', () => {
    assert.equal(isBackupDue(undefined, 0, NOW), false);
    assert.equal(isBackupDue(undefined, -1, NOW), false);
    assert.equal(isBackupDue(undefined, Number.NaN, NOW), false);
});
