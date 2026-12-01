#!/usr/bin/env python3
"""Read-only SQLite/Prisma release preflight. Never resolves or applies migrations.

Run on a consistent backup while writers are stopped. In particular, a database
that was previously updated with `prisma db push` must not blindly run the next
migration: its tables may already exist while _prisma_migrations is behind.
"""
import argparse
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
MIGRATION = '20261003120000_sync_agent_telegram_schema'
AUTO_INDEX = {
    'DROP INDEX "sqlite_autoindex_MediaIngestBinding_2"',
    'CREATE UNIQUE INDEX "MediaIngestBinding_sourceKey_remoteType_remoteId_key" ON "MediaIngestBinding"("sourceKey", "remoteType", "remoteId")',
}
EXTRA_LEGACY_INDEX = 'DROP INDEX "User_isDisabled_idx"'


def schema_diff(db):
    cli = ROOT / 'node_modules/.bin/prisma'
    if not cli.is_file():
        raise RuntimeError('Local Prisma CLI is missing; install locked dependencies first')
    env = {**os.environ, 'DATABASE_URL': f'file:{db}'}
    result = subprocess.run(
        [str(cli), 'migrate', 'diff', '--from-url', env['DATABASE_URL'],
         '--to-schema-datamodel', str(ROOT / 'prisma/schema.prisma'), '--script'],
        cwd=ROOT, env=env, text=True, capture_output=True, check=False,
    )
    if result.returncode:
        raise RuntimeError('Prisma schema diff failed (exit %s): %s' %
                           (result.returncode, result.stderr.strip()[:500]))
    sql = '\n'.join(line for line in result.stdout.splitlines()
                    if line.strip() and not line.lstrip().startswith('--'))
    return {re.sub(r'\s+', ' ', statement.strip()) for statement in sql.split(';')
            if statement.strip()}


def inspect(db):
    uri = 'file:' + quote(str(db), safe='/') + '?mode=ro'
    connection = sqlite3.connect(uri, uri=True, timeout=10)
    try:
        integrity = connection.execute('PRAGMA integrity_check').fetchone()[0]
        fk_violations = connection.execute('PRAGMA foreign_key_check').fetchall()
        fk_tables = sorted({row[0] for row in fk_violations})
        rows = connection.execute(
            'SELECT finished_at, rolled_back_at FROM _prisma_migrations '
            'WHERE migration_name=? ORDER BY started_at DESC', (MIGRATION,)).fetchall()
        unfinished = connection.execute(
            'SELECT count(*) FROM _prisma_migrations '
            'WHERE finished_at IS NULL AND rolled_back_at IS NULL').fetchone()[0]
    finally:
        connection.close()
    statements = schema_diff(db)
    permitted = (not statements or statements == AUTO_INDEX or
                 statements == AUTO_INDEX | {EXTRA_LEGACY_INDEX})
    latest_applied = bool(rows and rows[0][0])
    if integrity != 'ok' or fk_violations or unfinished:
        state = 'BLOCKED_INTEGRITY_OR_FAILED_MIGRATION'
    elif not permitted:
        state = 'SCHEMA_DIFF_REQUIRES_REVIEW'
    elif not latest_applied:
        state = 'SCHEMA_PRESENT_BUT_MIGRATION_UNRECORDED'
    else:
        state = 'READY_FOR_NEXT_RELEASE_GATE'
    return {
        'readOnly': True,
        'database': str(db),
        'state': state,
        'integrity': integrity,
        'foreignKeyViolations': len(fk_violations),
        'foreignKeyTables': fk_tables,
        'unfinishedMigrations': unfinished,
        'targetMigrationRecorded': latest_applied,
        'schemaDiffOnlyKnownIndexes': permitted,
        'schemaDiffStatements': len(statements),
        'action': {
            'BLOCKED_INTEGRITY_OR_FAILED_MIGRATION': 'Back up and repair on a copy; do not resolve or deploy.',
            'SCHEMA_DIFF_REQUIRES_REVIEW': 'Compare schemas and test migrate deploy on a copy.',
            'SCHEMA_PRESENT_BUT_MIGRATION_UNRECORDED': 'After a verified backup, test prisma migrate resolve --applied on a copy.',
            'READY_FOR_NEXT_RELEASE_GATE': 'Run the remaining browser, API, upstream and deployment gates.',
        }[state],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', required=True, type=Path, help='Absolute path to a consistent SQLite backup')
    args = parser.parse_args()
    if not args.db.is_absolute() or not args.db.is_file():
        parser.error('--db must name an existing absolute SQLite database path')
    try:
        result = inspect(args.db.resolve())
    except (RuntimeError, sqlite3.Error) as error:
        print(json.dumps({'readOnly': True, 'state': 'ERROR', 'error': str(error)}, ensure_ascii=False))
        return 2
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0 if result['state'] == 'READY_FOR_NEXT_RELEASE_GATE' else 2


if __name__ == '__main__':
    sys.exit(main())
