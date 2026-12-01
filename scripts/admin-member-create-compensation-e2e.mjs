/**
 * Admin member creation compensation regression.
 *
 * The handler creates a provider member before retaining the local mirror. This
 * harness evaluates the real POST handler with in-memory dependencies and
 * forces local retention to fail after the provider create. The baseline leaves
 * an orphaned provider row; the fixed handler deletes it, treats a 404 as
 * already-clean, and returns a neutral 502 when cleanup is unknown.
 *
 * Usage:
 *   MODE=baseline SOURCE_FILE=/tmp/original-admin-members-route.ts \
 *     node scripts/admin-member-create-compensation-e2e.mjs
 *   MODE=modified DELETE_MODE=cleaned node scripts/admin-member-create-compensation-e2e.mjs
 *   MODE=modified DELETE_MODE=unknown node scripts/admin-member-create-compensation-e2e.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const DEFAULT_SOURCE = path.join(ROOT, 'app', 'api', 'admin', 'members', 'route.ts');
const SOURCE_FILE = process.env.SOURCE_FILE || DEFAULT_SOURCE;
const MODE = process.env.MODE || 'modified';
const DELETE_MODE = process.env.DELETE_MODE || 'cleaned';
const REMOTE_ID = 'fixture-admin-created-member';

if (!['baseline', 'modified'].includes(MODE)) throw new Error('MODE must be baseline or modified');
if (!['cleaned', 'unknown', 'not-found'].includes(DELETE_MODE)) {
  throw new Error('DELETE_MODE must be cleaned, unknown, or not-found');
}

function makeHarness() {
  const state = { createCalls: 0, deleteCalls: 0 };
  const prisma = {
    user: {
      findUnique: async () => null,
      create: async () => {
        throw new Error('fixture local retention failure');
      },
    },
  };
  const uhdClient = {
    createMember: async () => {
      state.createCalls += 1;
      return { ok: true, data: { id: REMOTE_ID } };
    },
    deleteMember: async () => {
      state.deleteCalls += 1;
      if (DELETE_MODE === 'unknown') {
        const error = new Error('fixture delete timeout');
        error.response = { status: 503 };
        throw error;
      }
      if (DELETE_MODE === 'not-found') {
        const error = new Error('fixture member already deleted');
        error.response = { status: 404 };
        throw error;
      }
      return { ok: true };
    },
  };
  const deps = {
    NextResponse: {
      json(body, init = {}) {
        const response = {
          status: init.status ?? 200,
          body,
          async json() { return body; },
        };
        return response;
      },
    },
    resolveSuperAdminActor: async () => ({ actor: { id: 9001 }, response: null }),
    generateInviteCode: async () => 'FIXTURE1',
    prisma,
    uhdClient,
    encryptCredential: () => 'v1:fixture',
    parseUpstreamSessionCount: () => null,
    bcrypt: { hash: async () => 'bcrypt-fixture' },
  };
  return { state, deps };
}

function loadPost(sourceFile, deps) {
  let source = fs.readFileSync(sourceFile, 'utf8');
  source = source.replace(/^import type .*?;\s*$/gm, '');
  source = source.replace(/^import \{ NextResponse \} from ['"]next\/server['"];\s*$/m, 'const { NextResponse } = __deps;');
  source = source.replace(/^import \{ resolveSuperAdminActor \} from ['"]@\/lib\/admin-security['"];\s*$/m, 'const { resolveSuperAdminActor } = __deps;');
  source = source.replace(/^import \{ generateInviteCode \} from ['"]@\/lib\/invite['"];\s*$/m, 'const { generateInviteCode } = __deps;');
  source = source.replace(/^import \{ prisma \} from ['"]@\/lib\/prisma['"];\s*$/m, 'const { prisma } = __deps;');
  source = source.replace(/^import \{ uhdClient \} from ['"]@\/lib\/uhd['"];\s*$/m, 'const { uhdClient } = __deps;');
  source = source.replace(/^import \{ encryptCredential \} from ['"]@\/lib\/credential-vault['"];\s*$/m, 'const { encryptCredential } = __deps;');
  source = source.replace(/^import \{ parseUpstreamSessionCount \} from ['"]@\/lib\/upstream-session-count['"];\s*$/m, 'const { parseUpstreamSessionCount } = __deps;');
  source = source.replace(/^import bcrypt from ['"]bcryptjs['"];\s*$/m, 'const { bcrypt } = __deps;');
  source += '\nmodule.exports.__test = { POST };\n';
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: sourceFile,
  }).outputText;
  const compiled = { exports: {} };
  const context = vm.createContext({
    module: compiled,
    exports: compiled.exports,
    __deps: deps,
    console,
    Date,
    Error,
    JSON,
    Math,
    Number,
    Object,
    Promise,
    Set,
    String,
    Array,
    URL,
  });
  new vm.Script(output, { filename: sourceFile }).runInContext(context);
  return compiled.exports.__test;
}

function check(condition, message, details = '') {
  if (!condition) throw new Error(`${message}${details ? ` :: ${details}` : ''}`);
  console.log(`ok  ${message}${details ? ` :: ${details}` : ''}`);
}

async function main() {
  const { state, deps } = makeHarness();
  const handler = loadPost(SOURCE_FILE, deps);
  const result = await handler.POST({
    json: async () => ({ name: 'fixture-admin', password: 'AdminPass123!', trafficLimit: 100, days: 30 }),
  });
  const body = await result.json();
  const baseline = MODE === 'baseline';
  const expectedDeleteCalls = baseline ? 0 : 1;
  check(state.createCalls === 1, 'provider create called once', JSON.stringify(state));
  check(state.deleteCalls === expectedDeleteCalls, baseline
    ? 'baseline leaves provider member without compensation'
    : 'local failure triggers provider compensation exactly once', JSON.stringify(state));
  if (baseline || DELETE_MODE === 'cleaned' || DELETE_MODE === 'not-found') {
    const expectedError = baseline ? '上游成员已创建，但本地留存失败，请在成员列表中执行一次同步。' : '创建成员失败';
    check(result.status === 500 && body.error === expectedError,
      baseline ? 'baseline reports orphan-retention fallback' : 'cleanup success returns neutral local-failure status',
      JSON.stringify({ status: result.status, body }));
  } else {
    check(result.status === 502 && body.error === '上游成员已创建，但本地保存失败且清理结果未知，请联系管理员',
      'unknown cleanup returns neutral 502', JSON.stringify({ status: result.status, body }));
    check(body.upstreamMemberId === REMOTE_ID, 'unknown cleanup retains remote id for reconciliation', JSON.stringify(body));
  }
  console.log(JSON.stringify({
    mode: MODE,
    deleteMode: DELETE_MODE,
    source: path.resolve(SOURCE_FILE),
    status: result.status,
    createCalls: state.createCalls,
    deleteCalls: state.deleteCalls,
    body,
  }));
}

main().catch((error) => {
  console.error(String(error?.stack || error));
  process.exitCode = 1;
});
