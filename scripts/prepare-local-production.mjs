#!/usr/bin/env node

/**
 * Prepare a disposable, loopback-only production-like runtime.
 *
 * This deliberately generates the two security keys and requires a repaired
 * database copy. Optional upstream, Telegram and SMTP values stay unset so
 * the panel can be exercised without external services; production must still
 * provide its own persistent keys and credentials before public exposure.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function usage(message) {
  if (message) console.error(`ERROR ${message}`);
  console.error('Usage: node scripts/prepare-local-production.mjs --runtime-dir /tmp/panel-runtime --database-source /absolute/repaired.db [--port 5511]');
  process.exit(2);
}

const argv = process.argv.slice(2);
const valueFor = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};

const runtimeRaw = valueFor('--runtime-dir');
const databaseSourceRaw = valueFor('--database-source');
const port = valueFor('--port') || '5511';
const persistent = argv.includes('--persistent');
if (!runtimeRaw || !databaseSourceRaw) usage('runtime directory and repaired database source are required');
if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535) usage('port must be between 1024 and 65535');

const runtimeDir = path.resolve(runtimeRaw);
const databaseSource = path.resolve(databaseSourceRaw);
const envValue = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const tmpRoots = new Set([path.resolve('/tmp'), path.resolve('/private/tmp')]);
const repoRoot = path.resolve(process.cwd());
const insideRepo = runtimeDir === repoRoot || runtimeDir.startsWith(`${repoRoot}${path.sep}`);
if (!persistent && (!tmpRoots.has(path.dirname(runtimeDir)) || !path.basename(runtimeDir).startsWith('emby-panel-'))) {
  usage('runtime directory must be a new /tmp/emby-panel-* directory unless --persistent is set');
}
if (persistent && insideRepo) {
  usage('persistent runtime directory must be outside the repository');
}
if (!path.isAbsolute(databaseSource) || !fs.existsSync(databaseSource) || !fs.statSync(databaseSource).isFile()) {
  usage('database source must be an existing absolute file');
}
if (path.basename(databaseSource) === 'dev.db') usage('refusing to prepare from dev.db; use the repaired release candidate');
if (fs.existsSync(runtimeDir)) usage(`runtime directory already exists: ${runtimeDir}`);

fs.mkdirSync(path.join(runtimeDir, 'config'), { recursive: true, mode: 0o700 });
fs.chmodSync(runtimeDir, 0o700);
fs.chmodSync(path.join(runtimeDir, 'config'), 0o700);
const database = path.join(runtimeDir, 'panel.db');
fs.copyFileSync(databaseSource, database);
fs.chmodSync(database, 0o600);

const env = [
  'NODE_ENV=production',
  `PORT=${port}`,
  'HOSTNAME=127.0.0.1',
  `DATABASE_URL=${envValue(`file:${database}`)}`,
  `PANEL_PROJECT_ROOT=${envValue(process.cwd())}`,
  `PANEL_CONFIG_DIR=${envValue(path.join(runtimeDir, 'config'))}`,
  `JWT_SECRET=${crypto.randomBytes(32).toString('hex')}`,
  `CREDENTIAL_ENCRYPTION_KEY=${crypto.randomBytes(32).toString('hex')}`,
  `PANEL_DOMAIN=${envValue('')}`,
  'PANEL_PUBLIC_ACCESS=false',
  'PANEL_BACKUP_ENABLED=true',
  `HEALTHCHECK_URL=${envValue(`http://127.0.0.1:${port}/api/healthz`)}`,
  'UPSTREAM_DELIVERY_WORKER_ENABLED=false',
  '# Optional integrations intentionally remain unset until the operator fills them.',
  'UHD_API_URL=',
  'UHD_USERNAME=',
  'UHD_PASSWORD=',
  'SMTP_HOST=',
  'SMTP_USER=',
  'SMTP_PASS=',
].join('\n') + '\n';
const envPath = path.join(runtimeDir, 'env');
fs.writeFileSync(envPath, env, { encoding: 'utf8', mode: 0o600 });
fs.chmodSync(envPath, 0o600);

console.log(`LOCAL_PRODUCTION_READY runtime=${runtimeDir}`);
console.log(`LOCAL_PRODUCTION_ENV=${envPath}`);
console.log(`LOCAL_PRODUCTION_DATABASE=${database}`);
console.log('LOCAL_PRODUCTION_DOMAIN=deferred');
console.log('LOCAL_PRODUCTION_OPTIONAL_INTEGRATIONS=unset');
console.log(`LOCAL_PRODUCTION_PERSISTENT=${persistent}`);
