/**
 * Focused regression for subscription delivery identity durability.
 *
 * The harness evaluates the real `lib/upstream-delivery.ts` functions with a
 * small in-memory Prisma/upstream double. It forces the worker's terminal
 * transaction to fail after the provider create has returned. The baseline
 * source leaves both identities empty and reconciliation is unresolved; the
 * fixed source retains the remote ID, reconciles the absolute snapshot, and
 * never issues a second create.
 *
 * Usage:
 *   MODE=baseline SOURCE_FILE=/tmp/original-upstream-delivery.ts \
 *     node scripts/subscription-delivery-identity-check.mjs
 *   MODE=modified node scripts/subscription-delivery-identity-check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const DEFAULT_SOURCE = path.join(ROOT, 'lib', 'upstream-delivery.ts');
const SOURCE_FILE = process.env.SOURCE_FILE || DEFAULT_SOURCE;
const MODE = process.env.MODE || 'modified';
const REMOTE_ID = 'fixture-subscription-created';
const USER_ID = 17;
const TASK_ID = 'fixture-subscription-task';
const EXPIRE_DATE = '2030-01-02T03:04:05.000Z';

if (MODE !== 'baseline' && MODE !== 'modified') {
  throw new Error('MODE must be baseline or modified');
}

function clone(value) {
  if (value == null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
}

function makeHarness() {
  const state = {
    task: {
      id: TASK_ID,
      orderId: 31,
      userId: USER_ID,
      kind: 'subscription.purchase',
      payload: JSON.stringify({
        action: 'new',
        planId: 9,
        planName: 'Fixture Plan',
        trafficLimit: 100,
        days: 30,
        expireDate: EXPIRE_DATE,
        upstreamMemberId: null,
      }),
      idempotencyKey: 'fixture-subscription:31',
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date(0),
      lastAttemptAt: null,
      lastError: null,
      upstreamMemberId: null,
      completedAt: null,
    },
    user: {
      id: USER_ID,
      username: 'fixture-subscription-user',
      plainPassword: 'encrypted-fixture-password',
      uhdMemberId: null,
    },
    transactionCount: 0,
    createCalls: 0,
    remoteMember: {
      id: REMOTE_ID,
      trafficLimit: 100,
      expireAt: EXPIRE_DATE,
    },
  };

  const userApi = {
    findUnique: async () => clone(state.user),
    updateMany: async ({ where, data }) => {
      if (where?.id !== USER_ID) return { count: 0 };
      if (where?.uhdMemberId === null && state.user.uhdMemberId !== null) return { count: 0 };
      if (data?.uhdMemberId !== undefined) state.user.uhdMemberId = data.uhdMemberId;
      return { count: 1 };
    },
  };

  const taskApi = {
    findUnique: async () => clone(state.task),
    updateMany: async ({ where, data }) => {
      if (where?.id !== TASK_ID) return { count: 0 };
      if (where?.status !== undefined && state.task.status !== where.status) return { count: 0 };
      if (where?.lastAttemptAt?.lte && state.task.lastAttemptAt > where.lastAttemptAt.lte) return { count: 0 };
      if (data?.status !== undefined) state.task.status = data.status;
      if (data?.attempts?.increment !== undefined) state.task.attempts += data.attempts.increment;
      if (data?.lastAttemptAt !== undefined) state.task.lastAttemptAt = data.lastAttemptAt;
      if (data?.lastError !== undefined) state.task.lastError = data.lastError;
      if (data?.completedAt !== undefined) state.task.completedAt = data.completedAt;
      if (data?.upstreamMemberId !== undefined) state.task.upstreamMemberId = data.upstreamMemberId;
      return { count: 1 };
    },
    update: async ({ where, data }) => {
      if (where?.id !== TASK_ID) throw new Error('fixture task missing');
      Object.entries(data || {}).forEach(([key, value]) => {
        if (value !== undefined) state.task[key] = value;
      });
      return clone(state.task);
    },
  };

  const db = {
    user: userApi,
    upstreamDeliveryTask: taskApi,
    $transaction: async (callback) => {
      state.transactionCount += 1;
      const terminalTransaction = MODE === 'baseline'
        ? state.transactionCount === 1
        : state.transactionCount === 2;
      if (terminalTransaction) throw new Error('fixture terminal transaction failure');
      return callback({ user: userApi, upstreamDeliveryTask: taskApi });
    },
  };

  const upstream = {
    createMember: async () => {
      state.createCalls += 1;
      return { ok: true, data: { id: REMOTE_ID } };
    },
    getMembers: async () => ({ ok: true, data: { list: [clone(state.remoteMember)], total: 1 } }),
    updateMember: async () => ({ ok: true }),
  };

  return { state, db, upstream };
}

function loadFunctions(sourceFile, deps) {
  let source = fs.readFileSync(sourceFile, 'utf8');
  source = source.replace(/^import type .*?;\s*$/m, '');
  source = source.replace(/^import \{ prisma \} from ['"]@\/lib\/prisma['"];\s*$/m, 'const { prisma } = __deps;');
  source = source.replace(/^import \{ uhdClient \} from ['"]@\/lib\/uhd['"];\s*$/m, 'const { uhdClient } = __deps;');
  source = source.replace(/^import \{ decryptCredential \} from ['"]@\/lib\/credential-vault['"];\s*$/m, 'const { decryptCredential } = __deps;');
  source += '\nmodule.exports.__test = { deliverUpstreamDeliveryTask, reconcileUpstreamDeliveryTask };\n';
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: sourceFile,
  }).outputText;
  const compiledModule = { exports: {} };
  const context = vm.createContext({
    module: compiledModule,
    exports: compiledModule.exports,
    require,
    __deps: { prisma: deps.prisma, uhdClient: deps.uhdClient, decryptCredential: () => 'fixture-password' },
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
    Buffer,
    URL,
  });
  new vm.Script(output, { filename: sourceFile }).runInContext(context);
  return compiledModule.exports.__test;
}

function check(condition, message, details = '') {
  if (!condition) throw new Error(`${message}${details ? ` :: ${details}` : ''}`);
  console.log(`ok  ${message}${details ? ` :: ${details}` : ''}`);
}

async function main() {
  const { state, db, upstream } = makeHarness();
  const functions = loadFunctions(SOURCE_FILE, { prisma: db, uhdClient: upstream });
  const delivered = await functions.deliverUpstreamDeliveryTask(TASK_ID);

  check(state.createCalls === 1, 'provider create called once', JSON.stringify({ createCalls: state.createCalls }));
  check(state.task.status === 'needs_reconcile', 'forced terminal failure parks task for reconciliation', JSON.stringify({ status: state.task.status }));

  const expectedIdentityPersisted = MODE === 'modified';
  check((state.task.upstreamMemberId === REMOTE_ID) === expectedIdentityPersisted,
    expectedIdentityPersisted ? 'post-create task identity is durable' : 'baseline task identity is absent',
    JSON.stringify({ taskUpstreamMemberId: state.task.upstreamMemberId }));
  check((state.user.uhdMemberId === REMOTE_ID) === expectedIdentityPersisted,
    expectedIdentityPersisted ? 'post-create user identity is durable' : 'baseline user identity is absent',
    JSON.stringify({ userUhdMemberId: state.user.uhdMemberId }));

  const reconciled = await functions.reconcileUpstreamDeliveryTask(TASK_ID);
  const expectedReconcile = MODE === 'modified' ? 'matched' : 'unresolved';
  check(reconciled?.state === expectedReconcile,
    MODE === 'modified' ? 'reconcile matches the created member snapshot' : 'baseline reconciliation cannot locate the created member',
    JSON.stringify({ state: reconciled?.state, message: reconciled?.message }));

  if (MODE === 'modified') {
    check(state.task.status === 'succeeded', 'matched reconciliation terminalizes the task', JSON.stringify({ status: state.task.status }));
    const replay = await functions.deliverUpstreamDeliveryTask(TASK_ID);
    check(replay === null && state.createCalls === 1, 'reconciliation prevents a duplicate provider create', JSON.stringify({ replay, createCalls: state.createCalls }));
  } else {
    check(state.task.status === 'needs_reconcile', 'unresolved baseline remains parked', JSON.stringify({ status: state.task.status }));
  }

  console.log(JSON.stringify({
    mode: MODE,
    source: path.resolve(SOURCE_FILE),
    deliveredStatus: delivered?.status ?? null,
    taskUpstreamMemberId: state.task.upstreamMemberId,
    userUhdMemberId: state.user.uhdMemberId,
    reconcileState: reconciled?.state ?? null,
    finalTaskStatus: state.task.status,
    createCalls: state.createCalls,
  }));
}

main().catch((error) => {
  console.error(String(error?.stack || error));
  process.exitCode = 1;
});
