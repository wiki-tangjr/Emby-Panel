#!/usr/bin/env python3
"""Fail-closed production environment and database preflight.

The command reads only deployment metadata and SQLite health. It never prints
secret values, contacts the upstream provider, or modifies the database.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sqlite3
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse


def load_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        values[key.strip()] = value
    return values


def database_path(database_url: str, root: Path) -> Path | None:
    if not database_url.startswith('file:'):
        return None
    raw = unquote(database_url[5:].split('?', 1)[0])
    if not raw:
        return None
    path = Path(raw)
    return path if path.is_absolute() else (root / path).resolve()


def valid_secret(value: str | None, *, credential: bool = False) -> bool:
    if not value or 'CHANGE_ME' in value or len(value.encode()) < 32:
        return False
    if not credential:
        return True
    if re.fullmatch(r'[0-9a-fA-F]{64}', value):
        return True
    try:
        return len(base64.b64decode(value, validate=True)) == 32
    except Exception:
        return False


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--repo', type=Path, default=Path.cwd())
    parser.add_argument('--env-file', type=Path, default=None)
    parser.add_argument('--domain', default=None)
    parser.add_argument(
        '--profile',
        choices=('production', 'local'),
        default='production',
        help='production requires a real DNS domain; local permits an empty domain but remains loopback-only',
    )
    args = parser.parse_args()
    repo = args.repo.resolve()
    configured = load_env_file(args.env_file.resolve()) if args.env_file else {}
    env = {**configured, **os.environ}
    checks: list[dict[str, object]] = []

    def check(name: str, passed: bool, detail: str) -> None:
        checks.append({'name': name, 'passed': bool(passed), 'detail': detail})

    check('runtime:production', env.get('NODE_ENV') == 'production', 'NODE_ENV=production required')
    database = database_path(env.get('DATABASE_URL', ''), repo)
    check('database:file-url', database is not None, 'absolute SQLite file URL required')
    check('database:outside-checkout', database is not None and repo not in database.parents, 'database must live outside release checkout')
    check('database:not-dev-db', database is not None and database.name != 'dev.db', 'production must not point at dev.db')
    check('database:present', database is not None and database.is_file(), 'database file exists')
    check('secret:jwt', valid_secret(env.get('JWT_SECRET')), 'JWT_SECRET is present and at least 32 bytes')
    check('secret:credential-vault', valid_secret(env.get('CREDENTIAL_ENCRYPTION_KEY'), credential=True), 'credential key is a valid 32-byte value')

    config_dir_raw = env.get('PANEL_CONFIG_DIR', '')
    config_dir = Path(config_dir_raw).expanduser().resolve() if config_dir_raw else None
    check('runtime:config-dir', config_dir is not None and config_dir.is_absolute() and config_dir.is_dir(), 'PANEL_CONFIG_DIR exists')
    if config_dir and config_dir.exists():
        check('runtime:config-permissions', (config_dir.stat().st_mode & 0o077) == 0, 'config directory is private')
        key_file = config_dir / '.credential-vault-key'
        if key_file.exists():
            check('secret:key-file-permissions', (key_file.stat().st_mode & 0o077) == 0, 'credential key file is private')
    else:
        check('secret:key-file-permissions', False, 'config directory is unavailable')

    domain = (args.domain or env.get('PANEL_DOMAIN', '')).strip().lower()
    parsed = urlparse(f'https://{domain}') if domain else None
    valid_domain = bool(parsed and parsed.hostname and parsed.hostname == domain and '.' in domain)
    valid_domain = valid_domain and not domain.endswith(('.example', '.example.com', '.example.invalid', '.invalid', '.localhost'))
    valid_domain = valid_domain and domain not in {'127.0.0.1', 'localhost', '::1'}
    public_access = env.get('PANEL_PUBLIC_ACCESS', '').strip().lower() in {'1', 'true', 'yes', 'on'}
    if args.profile == 'local' and not domain:
        valid_domain = not public_access
        domain_detail = 'deferred; local profile is loopback-only until PANEL_DOMAIN is filled'
    else:
        domain_detail = 'PANEL_DOMAIN must be a real DNS hostname, not a placeholder or loopback'
    check('proxy:real-domain', valid_domain, domain_detail)

    caddy = (repo / 'deploy/Caddyfile.example').read_text(encoding='utf-8') if (repo / 'deploy/Caddyfile.example').is_file() else ''
    service = (repo / 'deploy/emby-panel.service').read_text(encoding='utf-8') if (repo / 'deploy/emby-panel.service').is_file() else ''
    check('proxy:caddy-contract', '{$PANEL_DOMAIN}' in caddy and 'Strict-Transport-Security' in caddy and 'reverse_proxy 127.0.0.1:5001' in caddy, 'HTTPS/HSTS and loopback proxy contract present')
    check('service:loopback', '--hostname 127.0.0.1' in service and 'User=emby-panel' in service, 'application service is loopback-only')

    if database and database.is_file():
        try:
            connection = sqlite3.connect(f'file:{database}?mode=ro', uri=True)
            integrity = connection.execute('PRAGMA integrity_check').fetchone()[0]
            violations = connection.execute('PRAGMA foreign_key_check').fetchall()
            connection.close()
            check('database:integrity', integrity == 'ok', 'SQLite integrity_check=ok' if integrity == 'ok' else 'SQLite integrity check failed')
            check('database:foreign-keys', not violations, 'foreign_key_check=0' if not violations else 'foreign-key violations remain')
        except sqlite3.Error:
            check('database:integrity', False, 'SQLite could not be opened read-only')
            check('database:foreign-keys', False, 'SQLite could not be opened read-only')
    else:
        check('database:integrity', False, 'database file unavailable')
        check('database:foreign-keys', False, 'database file unavailable')

    passed = sum(1 for item in checks if item['passed'])
    total = len(checks)
    report = {
        'repo': str(repo),
        'profile': args.profile,
        'passed': passed,
        'total': total,
        'ok': passed == total,
        'checks': checks,
    }
    print(json.dumps(report, ensure_ascii=False))
    return 0 if passed == total else 1


if __name__ == '__main__':
    sys.exit(main())
