#!/usr/bin/env python3
"""Archive orphan media-request handling rows and repair a NEW SQLite backup.

This tool never writes to --db. Inspect the archive before promoting a repaired
copy; replacing a live database requires a separate, scheduled restore procedure.
"""
import argparse
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
from urllib.parse import quote


@dataclass(frozen=True)
class Violation:
    table: str
    rowid: int
    parent: str
    fk_index: int


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def check_database(connection):
    integrity = connection.execute('PRAGMA integrity_check').fetchone()[0]
    if integrity != 'ok':
        raise ValueError('Source SQLite integrity check failed')
    violations = [Violation(*row) for row in connection.execute('PRAGMA foreign_key_check')]
    if any(row.table != 'MediaRequestHandlingRecord' or row.parent != 'MediaRequestItem'
           for row in violations):
        raise ValueError('Unrecognized foreign-key violation; refusing automatic repair')
    return violations


def repair(source_path, output_path, archive_path):
    source_path = source_path.resolve(strict=True)
    output_path = output_path.absolute()
    archive_path = archive_path.absolute()
    if len({source_path, output_path.resolve(), archive_path.resolve()}) != 3:
        raise ValueError('Source, output and archive must be distinct paths')
    if output_path.exists() or archive_path.exists():
        raise ValueError('Refusing to overwrite an existing output or archive')
    source = sqlite3.connect('file:' + quote(str(source_path), safe='/') + '?mode=ro', uri=True)
    output = None
    try:
        violations = check_database(source)
        if not violations:
            raise ValueError('No orphan records found; leaving the source unchanged')
        source.row_factory = sqlite3.Row
        rowids = sorted({row.rowid for row in violations})
        rows = []
        for rowid in rowids:
            record = source.execute('SELECT * FROM MediaRequestHandlingRecord WHERE rowid=?',
                                    (rowid,)).fetchone()
            if record is None:
                raise ValueError('An orphan record disappeared; retry from a stable backup')
            rows.append(dict(record))
        if any(source.execute('SELECT 1 FROM MediaRequestItem WHERE id=?',
                              (row['itemId'],)).fetchone() for row in rows):
            raise ValueError('A previously orphaned item now has a parent; retry from a stable backup')
        source_digest = sha256(source_path)
        output = sqlite3.connect(str(output_path))
        os.chmod(output_path, 0o600)
        source.backup(output)
        # The archive is committed before deletion; private user text is not printed.
        fd = os.open(archive_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                json.dump({'sourceSha256': source_digest, 'table': 'MediaRequestHandlingRecord',
                           'records': rows}, stream, ensure_ascii=False, indent=2, default=str)
                stream.write('\n')
                stream.flush()
                os.fsync(stream.fileno())
        except Exception:
            archive_path.unlink(missing_ok=True)
            raise
        output.execute('PRAGMA foreign_keys=ON')
        output.execute('BEGIN IMMEDIATE')
        for rowid in rowids:
            deleted = output.execute(
                'DELETE FROM MediaRequestHandlingRecord WHERE rowid=? AND '
                'NOT EXISTS (SELECT 1 FROM MediaRequestItem WHERE '
                'MediaRequestItem.id=MediaRequestHandlingRecord.itemId)', (rowid,))
            if deleted.rowcount != 1:
                raise ValueError('Unexpected database change while repairing orphan row')
        if output.execute('PRAGMA foreign_key_check').fetchall():
            raise ValueError('Foreign-key violations remain in repaired copy')
        output.commit()
        if output.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('Repaired copy failed SQLite integrity check')
        output.close()
        output = None
        if sha256(source_path) != source_digest:
            raise ValueError('Input changed during the operation; discard the copy and retry')
        return {'source': str(source_path), 'output': str(output_path),
                'archive': str(archive_path), 'archivedRecords': len(rows),
                'sourceSha256': source_digest, 'outputSha256': sha256(output_path),
                'state': 'REPAIRED_COPY_READY_FOR_REVIEW'}
    except Exception:
        if output is not None:
            output.close()
        output_path.unlink(missing_ok=True)
        raise
    finally:
        source.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', required=True, type=Path, help='consistent source backup (read-only)')
    parser.add_argument('--output-db', required=True, type=Path, help='new repaired backup')
    parser.add_argument('--archive', required=True, type=Path, help='new private JSON evidence archive')
    args = parser.parse_args()
    if any(not path.is_absolute() for path in (args.db, args.output_db, args.archive)):
        parser.error('all paths must be absolute')
    try:
        print(json.dumps(repair(args.db, args.output_db, args.archive), ensure_ascii=False))
    except (OSError, sqlite3.Error, ValueError) as error:
        print(json.dumps({'state': 'BLOCKED', 'error': str(error)}, ensure_ascii=False), file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
