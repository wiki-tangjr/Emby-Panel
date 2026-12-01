#!/usr/bin/env python3
"""Audit the repeatable production release/deployment contract.

This is intentionally offline: it reads source/templates and an already-built
candidate. It never loads credentials, opens a listening socket, or contacts
the upstream provider.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--candidate", type=Path, default=None)
    parser.add_argument("--output", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    repo = args.repo.resolve()
    candidate = (args.candidate or repo / ".next").resolve()
    output = (args.output or repo / "artifacts" / "release-deployment-audit").resolve()
    checks: list[dict[str, object]] = []

    def check(name: str, passed: bool, detail: str) -> None:
        checks.append({"name": name, "passed": bool(passed), "detail": detail})

    def read(rel: str) -> str:
        path = repo / rel
        try:
            return path.read_text(encoding="utf-8")
        except OSError:
            return ""

    required = [
        "app/api/healthz/route.ts",
        "app/favicon.ico/route.ts",
        "deploy/README.md",
        "deploy/Caddyfile.example",
        "deploy/emby-panel.env.example",
        "deploy/emby-panel.service",
        "deploy/emby-panel-backup.service",
        "deploy/emby-panel-backup.timer",
        "deploy/emby-panel-healthcheck.service",
        "deploy/emby-panel-healthcheck.timer",
        "deploy/emby-panel-health-alert@.service",
        "scripts/release-db-preflight.py",
        "scripts/production-backup.mjs",
        "scripts/production-healthcheck.mjs",
        "scripts/production-environment-preflight.py",
        "scripts/prepare-local-production.mjs",
        "scripts/release-production-controls-audit.py",
    ]
    for rel in required:
        path = repo / rel
        check(f"file:{rel}", path.is_file(), "present" if path.is_file() else "missing")

    package = read("package.json")
    next_config = read("next.config.ts")
    health = read("app/api/healthz/route.ts")
    favicon = read("app/favicon.ico/route.ts")
    service = read("deploy/emby-panel.service")
    backup_service = read("deploy/emby-panel-backup.service")
    backup_timer = read("deploy/emby-panel-backup.timer")
    health_service = read("deploy/emby-panel-healthcheck.service")
    health_timer = read("deploy/emby-panel-healthcheck.timer")
    backup_runner = read("scripts/production-backup.mjs")
    health_runner = read("scripts/production-healthcheck.mjs")
    environment_preflight = read("scripts/production-environment-preflight.py")
    local_preparer = read("scripts/prepare-local-production.mjs")
    caddy = read("deploy/Caddyfile.example")
    env_example = read("deploy/emby-panel.env.example")
    cookie_policy = read("lib/cookie-policy.ts")
    jwt_secret = read("lib/jwt-secret.ts")
    credential_vault = read("lib/credential-vault.ts")

    check("package:release-script", '"check:release-deployment"' in package and '"check:release-controls"' in package, "release commands declared")
    check("candidate:build-id", (candidate / "BUILD_ID").is_file(), str(candidate))
    check("candidate:static", (candidate / "static").is_dir(), str(candidate / "static"))
    check("health:json-no-store", "cache-control" in health and "no-store" in health, "liveness probe is non-cacheable")
    check("health:lightweight", "resolveSuperAdminActor" not in health and "prisma" not in health, "probe has no privileged/database dependency")
    check("favicon:white-label", "site_logo" in favicon and "existingLocalImageOrEmpty" in favicon and "redirect" in favicon.lower(), "favicon fallback follows validated local logo")
    check("next:powered-by-disabled", "poweredByHeader: false" in next_config, "Next response header disabled")
    check("runtime:production-jwt-fail-closed", "NODE_ENV === 'production'" in jwt_secret and "required" in jwt_secret.lower(), "production JWT secret guard present")
    check("runtime:production-credential-fail-closed", "NODE_ENV === 'production'" in credential_vault and "CREDENTIAL_ENCRYPTION_KEY" in credential_vault, "production credential key guard present")
    check("runtime:forwarded-https-cookie", "x-forwarded-proto" in cookie_policy and "secure:" in cookie_policy, "HTTPS reverse-proxy cookie policy present")
    check("service:loopback", "--hostname 127.0.0.1" in service and "127.0.0.1" in service, "application is loopback-only")
    check("service:external-runtime", "PANEL_CONFIG_DIR" in env_example and "/var/lib/emby-panel" in env_example, "runtime data is outside checkout")
    check("service:hardening", "NoNewPrivileges=true" in service and "ProtectHome=true" in service and "UMask=0077" in service, "systemd hardening present")
    check("backup:runner", "onlineBackup" in backup_runner and "PRAGMA integrity_check" in backup_runner and "sha256" in backup_runner, "online backup, integrity and checksum present")
    check("backup:timer", "Persistent=true" in backup_timer and "OnUnitActiveSec=15min" in backup_timer, "persistent backup timer present")
    check("backup:service", "User=emby-panel" in backup_service and "PrivateNetwork=true" in backup_service and "ReadWritePaths=/var/lib/emby-panel" in backup_service, "backup service is isolated")
    check("health:runner", "AbortController" in health_runner and "payload?.ok !== true" in health_runner and "127.0.0.1" in health_runner, "bounded local health checker present")
    check("health:timer", "Persistent=true" in health_timer and "OnUnitActiveSec=5min" in health_timer, "persistent health timer present")
    check("health:failure-hook", "OnFailure=emby-panel-health-alert@%n.service" in health_service, "health failure hook present")
    check("auth:throttle-contract", "enable_login_attempt_limit" in read("lib/auth-throttle.ts") and "checkLoginThrottle" in read("app/api/auth/login/route.ts") and "checkRegisterThrottle" in read("app/api/auth/register/route.ts"), "database-backed login and registration throttles present")
    check("runtime:environment-preflight", "JWT_SECRET" in environment_preflight and "foreign_key_check" in environment_preflight and "PANEL_DOMAIN" in environment_preflight, "fail-closed production environment/database preflight present")
    check("runtime:local-profile", "--profile" in environment_preflight and "PANEL_PUBLIC_ACCESS" in environment_preflight and "randomBytes" in local_preparer and "repaired database" in local_preparer and "--persistent" in local_preparer, "explicit loopback-only local production profile present")
    check("proxy:loopback-upstream", "reverse_proxy 127.0.0.1:5001" in caddy, "Caddy proxies only to local Next")
    check("proxy:domain-tls", "{$PANEL_DOMAIN}" in caddy and "Strict-Transport-Security" in caddy, "real-domain HTTPS/HSTS contract present")
    check("proxy:request-limit", "max_size 100MB" in caddy, "upload request limit declared")
    for name in ("DATABASE_URL", "PANEL_PROJECT_ROOT", "PANEL_CONFIG_DIR", "JWT_SECRET", "CREDENTIAL_ENCRYPTION_KEY"):
        check(f"env:{name}", re.search(rf"(?m)^{re.escape(name)}=", env_example) is not None, "declared")
    docs = read("deploy/README.md")
    check("docs:rollback", "回滚" in docs and "systemctl restart emby-panel" in docs, "operator rollback documented")

    passed = sum(1 for item in checks if item["passed"])
    total = len(checks)
    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "repo": str(repo),
        "candidate": str(candidate),
        "passed": passed,
        "total": total,
        "ok": passed == total,
        "checks": checks,
    }
    output.mkdir(parents=True, exist_ok=True)
    (output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [f"RELEASE_DEPLOYMENT_AUDIT {passed}/{total} passed", f"REPO={repo}", f"CANDIDATE={candidate}"]
    lines.extend(f"{'PASS' if item['passed'] else 'FAIL'} {item['name']} :: {item['detail']}" for item in checks)
    (output / "report.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
