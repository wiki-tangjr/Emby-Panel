#!/usr/bin/env python3
"""Offline audit for production backup, monitoring and request-throttling controls."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--repo', type=Path, default=Path.cwd())
    parser.add_argument('--output', type=Path, default=None)
    args = parser.parse_args()
    repo = args.repo.resolve()
    output = (args.output or repo / 'artifacts' / 'release-production-controls-audit').resolve()
    checks: list[dict[str, object]] = []

    def check(name: str, passed: bool, detail: str) -> None:
        checks.append({'name': name, 'passed': bool(passed), 'detail': detail})

    def read(relative: str) -> str:
        try:
            return (repo / relative).read_text(encoding='utf-8')
        except OSError:
            return ''

    required = [
        'scripts/production-backup.mjs',
        'scripts/production-healthcheck.mjs',
        'deploy/emby-panel-backup.service',
        'deploy/emby-panel-backup.timer',
        'deploy/emby-panel-healthcheck.service',
        'deploy/emby-panel-healthcheck.timer',
        'deploy/emby-panel-health-alert@.service',
    ]
    for relative in required:
        path = repo / relative
        check(f'file:{relative}', path.is_file(), 'present' if path.is_file() else 'missing')

    backup = read('scripts/production-backup.mjs')
    health = read('scripts/production-healthcheck.mjs')
    backup_service = read('deploy/emby-panel-backup.service')
    backup_timer = read('deploy/emby-panel-backup.timer')
    health_service = read('deploy/emby-panel-healthcheck.service')
    health_timer = read('deploy/emby-panel-healthcheck.timer')
    alert_service = read('deploy/emby-panel-health-alert@.service')
    caddy = read('deploy/Caddyfile.example')
    env = read('deploy/emby-panel.env.example')
    docs = read('deploy/README.md')
    login = read('app/api/auth/login/route.ts')
    register = read('app/api/auth/register/route.ts')
    throttle = read('lib/auth-throttle.ts')

    check('backup:online-snapshot', '.backup' in backup and 'onlineBackup' in backup, 'SQLite online backup path present')
    check('backup:integrity', 'PRAGMA integrity_check' in backup and 'integrity: \'ok\'' in backup, 'snapshot integrity is checked before promotion')
    check('backup:checksum', 'sha256' in backup and 'createHash' in backup, 'SHA-256 metadata is written')
    check('backup:retention', 'maxBackups' in backup and 'cleanup(config.maxBackups)' in backup, 'retention cleanup is executable')
    check('backup:permissions', '0o600' in backup and '0o700' in backup, 'database, metadata and audit files are restricted')
    check('backup:lock', '.production-backup.lock' in backup and 'lock-held' in backup, 'duplicate timer runs are serialized')
    check('backup:failure-safe', 'BACKUP_FAILED' in backup and 'action: \'create_failed\'' in backup, 'failure emits a safe audit event and non-zero exit')
    check('backup:service-hardening', 'User=emby-panel' in backup_service and 'ProtectSystem=full' in backup_service and 'PrivateNetwork=true' in backup_service, 'backup service has no network and limited write access')
    check('backup:timer-persistent', 'Persistent=true' in backup_timer and 'OnUnitActiveSec=15min' in backup_timer, 'backup timer survives downtime and polls configured due time')
    check('health:local-only', '127.0.0.1' in health and 'endpoint must be a local' in health, 'health checker cannot be redirected to a remote endpoint')
    check('health:payload', 'payload?.ok !== true' in health and "payload?.service !== 'emby-panel'" in health, 'health checker validates the JSON contract')
    check('health:timeout', 'AbortController' in health and 'HEALTHCHECK_TIMEOUT_SECONDS' in health, 'health checker has a bounded timeout')
    check('health:service-alert', 'OnFailure=emby-panel-health-alert@%n.service' in health_service and '/usr/bin/logger' in alert_service, 'failed checks reach journald')
    check('health:timer-persistent', 'Persistent=true' in health_timer and 'OnUnitActiveSec=5min' in health_timer, 'health checks run every five minutes and catch missed boots')
    check('proxy:body-limit', 'max_size 100MB' in caddy and 'reverse_proxy 127.0.0.1:5001' in caddy, 'proxy caps upload bodies and only forwards to loopback')
    check('auth:login-throttle', 'checkLoginThrottle' in login and 'recordLoginFailure' in login and '429' in login, 'login route uses persistent account/IP throttling')
    check('auth:register-throttle', 'checkRegisterThrottle' in register and 'recordRegistration' in register and '429' in register, 'registration route uses persistent IP throttling')
    check('auth:database-counters', 'prisma.authThrottle' in throttle and 'readLoginThrottleSettings' in throttle, 'throttle counters and settings are database-backed')
    check('runtime:monitor-config', 'PANEL_BACKUP_ENABLED=true' in env and 'HEALTHCHECK_URL=http://127.0.0.1:5001/api/healthz' in env, 'production monitor environment is declared')
    check('docs:timer-install', 'emby-panel-backup.timer' in docs and 'emby-panel-healthcheck.timer' in docs, 'operator installation commands are documented')
    check('docs:rate-limit', 'enable_login_attempt_limit' in docs and 'enable_ip_register_limit' in docs, 'operator rate-limit settings and boundary are documented')

    passed = sum(1 for item in checks if item['passed'])
    total = len(checks)
    report = {
        'generatedAt': datetime.now(timezone.utc).isoformat(),
        'repo': str(repo),
        'passed': passed,
        'total': total,
        'ok': passed == total,
        'checks': checks,
    }
    output.mkdir(parents=True, exist_ok=True)
    (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = [f'RELEASE_PRODUCTION_CONTROLS_AUDIT {passed}/{total} passed', f'REPO={repo}']
    lines.extend(f"{'PASS' if item['passed'] else 'FAIL'} {item['name']} :: {item['detail']}" for item in checks)
    (output / 'report.txt').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print('\n'.join(lines))
    return 0 if passed == total else 1


if __name__ == '__main__':
    sys.exit(main())
