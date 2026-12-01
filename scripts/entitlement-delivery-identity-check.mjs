/**
 * Focused regression for entitlement-delivery identity durability.
 *
 * The entitlement worker creates a remote member when a local user has no
 * upstream ID. This harness forces the local identity transaction to fail
 * after that remote create. The fixed source carries the remote ID into the
 * parked task, allowing read-only reconciliation to finish without a second
 * remote create; the baseline loses the ID and remains unresolved.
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
const REMOTE_ID = 'fixture-entitlement-created';
const USER_ID = 19;
const TASK_ID = 'fixture-entitlement-task';
const EXPIRE_DATE = '2030-02-03T04:05:06.000Z';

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
      orderId: 37,
      userId: USER_ID,
      kind: 'traffic.recharge',
      payload: JSON.stringify({
        action: 'traffic_recharge',
        trafficLimit: 100,
        trafficUsedMB: 0,
        expireDate: EXPIRE_DATE,
        upstreamMemberId: null,
      }),
      idempotencyKey: 'fixture-entitlement:37',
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
      username: 'fixture-entitlement-user',
      plainPassword: 'encrypted-fixture-password',
      uhdMemberId: null,
    },
    transactionCount: 0,
    createCalls: 0,
    remoteMember: {
      id: REMOTE_ID,
      trafficLimit: 100,
      trafficUsed: 0,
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
      if (state.transactionCount === 1) {
        throw new Error('fixture identity transaction failure');
      }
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
  check(state.task.status === 'needs_reconcile', 'identity failure parks task for reconciliation', JSON.stringify({ status: state.task.status }));

  const expectedTaskIdentity = MODE === 'modified';
  check((state.task.upstreamMemberId === REMOTE_ID) === expectedTaskIdentity,
    expectedTaskIdentity ? 'remote ID is retained on failed identity write' : 'baseline task identity is absent',
    JSON.stringify({ taskUpstreamMemberId: state.task.upstreamMemberId }));
  check(state.user.uhdMemberId === null, 'user pointer waits for reconciliation', JSON.stringify({ userUhdMemberId: state.user.uhdMemberId }));

  const reconciled = await functions.reconcileUpstreamDeliveryTask(TASK_ID);
  const expectedReconcile = MODE === 'modified' ? 'matched' : 'unresolved';
  check(reconciled?.state === expectedReconcile,
    expectedReconcile === 'matched'
      ? 'reconcile matches the created entitlement member'
      : 'baseline reconciliation cannot locate the created member',
    JSON.stringify({ state: reconciled?.state, message: reconciled?.message }));

  if (MODE === 'modified') {
    check(state.task.status === 'succeeded', 'matched reconciliation terminalizes the task', JSON.stringify({ status: state.task.status }));
    check(state.user.uhdMemberId === REMOTE_ID, 'reconciliation fills the local user identity', JSON.stringify({ userUhdMemberId: state.user.uhdMemberId }));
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
