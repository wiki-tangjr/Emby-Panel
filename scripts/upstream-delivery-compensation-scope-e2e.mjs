/**
 * Compensation scope regression for every local entitlement family.
 *
 * This is a local HTTP harness. It writes failed/eligible outbox rows with the
 * same snapshots produced by the purchase, switch, team and redemption routes,
 * then calls the real admin compensation endpoint. No upstream request is
 * needed because compensation is intentionally a local compare-and-set flow.
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const RUN = crypto.randomBytes(5).toString('hex');
const PREFIX = `zz-comp-scope-${RUN}-`;
const ADMIN = `${PREFIX}admin`;
const ADMIN_PASSWORD = `Admin-${RUN}-Pass!`;
const USER_PASSWORD = `User-${RUN}-Pass!`;
const db = new DatabaseSync(process.env.PANEL_DB_PATH || path.join(ROOT, 'prisma', 'dev.db'));
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 15000');

let adminId = 0;
let adminCookie = '';
let checks = 0;
let failures = 0;
const createdUsers = [];
const createdOrders = [];
const createdTasks = [];
const createdCodes = [];
const createdPlans = [];

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(sql, ...args) { return db.prepare(sql).run(...args); }
function one(sql, ...args) { return db.prepare(sql).get(...args); }

async function api(method, pathname, body, cookie = '') {
  const headers = { accept: 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  const cookies = response.headers.getSetCookie?.() || [];
  const token = cookies.map((value) => value.split(';')[0]).find((value) => value.startsWith('token='));
  return { status: response.status, data, cookie: token || cookie };
}

async function login(username, password) {
  const result = await api('POST', '/api/auth/login', { username, password, rememberMe: true });
  check(`${username} login`, result.status === 200 && result.cookie.startsWith('token='), `status=${result.status}`);
  return result.cookie;
}

function plan(name, price = 10, traffic = 100) {
  const now = Date.now();
  const id = Number(run(
    `INSERT INTO Plan (name,price,cycle,duration,traffic,features,isActive,createdAt,updatedAt)
     VALUES (?,?,?,?,?,?,1,?,?)`,
    name, price, 'monthly', 30, traffic, '[]', now, now,
  ).lastInsertRowid);
  createdPlans.push(id);
  return id;
}

function user(name, state, inviterId = null) {
  const now = Date.now();
  const hash = bcrypt.hashSync(USER_PASSWORD, 8);
  const id = Number(run(
    `INSERT INTO User
      (username,email,password,role,planId,uhdMemberId,balance,trafficUsed,trafficLimit,expireDate,cancelledAt,teamName,activeVideoDeliveryLimit,inviterId,createdAt,updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    name, `${name}@local.invalid`, hash, 'user', state.planId, state.uhdMemberId,
    state.balance, state.trafficUsed, state.trafficLimit, state.expireDate,
    state.cancelledAt, state.teamName, state.activeVideoDeliveryLimit, inviterId, now, now,
  ).lastInsertRowid);
  createdUsers.push(id);
  return id;
}

function state(id, values) {
  return {
    id,
    balance: values.balance,
    planId: values.planId,
    uhdMemberId: values.uhdMemberId,
    trafficUsed: values.trafficUsed,
    trafficLimit: values.trafficLimit,
    expireDate: values.expireDate,
    cancelledAt: values.cancelledAt,
    teamName: values.teamName,
    activeVideoDeliveryLimit: values.activeVideoDeliveryLimit,
  };
}

function order(userId, type, amount) {
  const id = Number(run(
    `INSERT INTO "Order" (userId,amount,type,status,createdAt,details)
     VALUES (?,?,?,?,?,?)`,
    userId, amount, type, 'success', Date.now(), JSON.stringify({ compensationScope: true }),
  ).lastInsertRowid);
  createdOrders.push(id);
  return id;
}

function task({ userId, orderId, kind, payload }) {
  const id = crypto.randomUUID();
  run(
    `INSERT INTO UpstreamDeliveryTask
      (id,orderId,userId,kind,payload,idempotencyKey,status,compensationStatus,attempts,nextAttemptAt,completedAt,createdAt,updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, orderId, userId, kind, JSON.stringify(payload), `${PREFIX}${kind}-${id}`,
    'failed', 'eligible', 1, Date.now(), Date.now(), Date.now(), Date.now(),
  );
  createdTasks.push(id);
  return id;
}

function code(codeValue, userId, orderId, usedAt) {
  const id = Number(run(
    `INSERT INTO RedeemCode (code,type,value,isUsed,isDisabled,usedBy,usedAt,orderId,createdAt)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    codeValue, 'traffic', 50, 1, 0, userId, usedAt, orderId, Date.now(),
  ).lastInsertRowid);
  createdCodes.push(id);
  return id;
}

async function compensate(name, fixture) {
  const result = await api('POST', '/api/admin/upstream-deliveries', {
    taskId: fixture.taskId,
    action: 'compensate',
    note: `范围回归：${name}`,
  }, adminCookie);
  const row = one(
    `SELECT u.balance,u.planId,u.uhdMemberId,u.trafficUsed,u.trafficLimit,u.expireDate,u.cancelledAt,u.teamName,u.activeVideoDeliveryLimit,
            o.status AS orderStatus,t.status AS taskStatus,t.compensationStatus
       FROM User u JOIN "Order" o ON o.id=? JOIN UpstreamDeliveryTask t ON t.id=?
      WHERE u.id=?`,
    fixture.orderId, fixture.taskId, fixture.userId,
  );
  const expected = fixture.before;
  const equal = row
    && Number(row.balance) === expected.balance
    && Number(row.planId) === expected.planId
    && row.uhdMemberId === expected.uhdMemberId
    && Number(row.trafficUsed) === expected.trafficUsed
    && Number(row.trafficLimit) === expected.trafficLimit
    && new Date(row.expireDate).getTime() === new Date(expected.expireDate).getTime()
    && (row.cancelledAt == null ? null : new Date(row.cancelledAt).getTime())
      === (expected.cancelledAt == null ? null : new Date(expected.cancelledAt).getTime())
    && row.teamName === expected.teamName
    && Number(row.activeVideoDeliveryLimit) === expected.activeVideoDeliveryLimit
    && row.orderStatus === 'failed'
    && row.taskStatus === 'failed'
    && row.compensationStatus === 'applied';
  check(`${name} restores user/order/task atomically`, result.status === 200 && result.data?.state === 'applied' && equal,
    JSON.stringify({ status: result.status, state: result.data?.state, row }));
  if (fixture.codeId) {
    const restored = one('SELECT isUsed,usedBy,usedAt,orderId FROM RedeemCode WHERE id=?', fixture.codeId);
    check(`${name} restores redemption state`, restored?.isUsed === 0 && restored?.usedBy == null
      && restored?.usedAt == null && restored?.orderId == null, JSON.stringify(restored));
  }
  if (fixture.memberIds?.length) {
    const members = db.prepare(
      `SELECT id,activeVideoDeliveryLimit,trafficLimit,trafficUsed,teamName FROM User WHERE id IN (${fixture.memberIds.map(() => '?').join(',')}) ORDER BY id`,
    ).all(...fixture.memberIds);
    check(`${name} restores all subordinate members`, members.every((member, index) => {
      const before = fixture.memberBefore[index];
      return Number(member.activeVideoDeliveryLimit) === before.activeVideoDeliveryLimit
        && Number(member.trafficLimit) === before.trafficLimit
        && Number(member.trafficUsed) === before.trafficUsed
        && member.teamName === before.teamName;
    }), JSON.stringify(members));
  }
}

function insertFixture({ name, orderType, kind, action, before, after, payloadExtra = {}, members = [], codeId = null }) {
  const userId = user(`${PREFIX}${name}`, after);
  // The insert uses the post-order state. The local snapshot describes the
  // exact pre-order state to which compensation must return.
  const memberIds = [];
  const memberBefore = [];
  const memberAfter = [];
  for (const member of members) {
    const id = user(`${PREFIX}${member.name}`, member.after, userId);
    memberIds.push(id);
    memberBefore.push({ ...member.before, id });
    memberAfter.push({ ...member.after, id });
  }
  const orderId = order(userId, orderType, 12);
  let actualCodeId = codeId;
  let codeBefore;
  let codeAfter;
  if (codeId) {
    const usedAt = new Date().toISOString();
    const codeValue = `${PREFIX}${name}-code`;
    actualCodeId = code(codeValue, userId, orderId, usedAt);
    codeBefore = { id: actualCodeId, isUsed: false, usedBy: null, usedAt: null, orderId: null };
    codeAfter = { id: actualCodeId, isUsed: true, usedBy: userId, usedAt, orderId };
  }
  const localSnapshot = {
    version: 1,
    orderType,
    userBefore: state(userId, before),
    userAfter: state(userId, after),
    ...(members.length ? { membersBefore: memberBefore, membersAfter: memberAfter } : {}),
    ...(codeBefore ? { redeemCodeBefore: codeBefore, redeemCodeAfter: codeAfter } : {}),
  };
  const orderIdValue = orderId;
  const taskId = task({
    userId,
    orderId: orderIdValue,
    kind,
    payload: {
      action,
      planId: after.planId,
      planName: `${PREFIX}${name}`,
      trafficLimit: after.trafficLimit,
      days: 30,
      expireDate: after.expireDate,
      upstreamMemberId: after.uhdMemberId,
      trafficUsedMB: after.trafficUsed,
      changesExpiry: kind === 'traffic.recharge' || action === 'days_redeem',
      activeVideoDeliveryLimit: after.activeVideoDeliveryLimit,
      memberUpstreamIds: members.map((member) => member.after.uhdMemberId),
      localSnapshot,
      ...payloadExtra,
    },
  });
  return { userId, orderId: orderIdValue, taskId, before, memberIds, memberBefore, codeId: actualCodeId };
}

function cleanup() {
  for (const id of createdTasks) run('DELETE FROM UpstreamDeliveryTask WHERE id=?', id);
  for (const id of createdOrders) run('DELETE FROM PaymentLog WHERE orderId=?', id);
  for (const id of createdOrders) run('DELETE FROM "Order" WHERE id=?', id);
  for (const id of createdCodes) run('DELETE FROM RedeemCode WHERE id=?', id);
  for (const id of createdUsers.slice().reverse()) {
    run('DELETE FROM User WHERE id=?', id);
  }
  for (const id of createdPlans) run('DELETE FROM Plan WHERE id=?', id);
}

async function main() {
  const now = Date.now();
  const beforeExpiry = new Date(now + 10 * 86400000).toISOString();
  const afterExpiry = new Date(now + 40 * 86400000).toISOString();
  const oldPlan = plan(`${PREFIX}old`, 10, 100);
  const newPlan = plan(`${PREFIX}new`, 12, 200);
  const teamPlan = plan(`${PREFIX}team`, 20, 500);
  adminId = Number(run(
    `INSERT INTO User (username,email,password,role,adminRole,createdAt,updatedAt)
     VALUES (?,?,?,?,?,?,?)`,
    ADMIN, `${ADMIN}@local.invalid`, bcrypt.hashSync(ADMIN_PASSWORD, 8), 'admin', 'super', now, now,
  ).lastInsertRowid);
  adminCookie = await login(ADMIN, ADMIN_PASSWORD);

  const team = insertFixture({
    name: 'team', orderType: 'team_settlement', kind: 'team.settlement', action: 'team_settlement',
    before: state(0, { balance: 100, planId: oldPlan, uhdMemberId: `${PREFIX}owner`, trafficUsed: 25, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: '旧团队', activeVideoDeliveryLimit: 1 }),
    after: state(0, { balance: 88, planId: teamPlan, uhdMemberId: `${PREFIX}owner`, trafficUsed: 0, trafficLimit: 500, expireDate: afterExpiry, cancelledAt: null, teamName: '新团队', activeVideoDeliveryLimit: 4 }),
    payloadExtra: { activeVideoDeliveryLimit: 4 },
    members: [
      {
        name: 'team-member-a',
        before: { balance: 0, planId: null, uhdMemberId: `${PREFIX}member-a`, trafficUsed: 15, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 1 },
        after: { balance: 0, planId: null, uhdMemberId: `${PREFIX}member-a`, trafficUsed: 15, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 4 },
      },
      {
        name: 'team-member-b',
        before: { balance: 0, planId: null, uhdMemberId: `${PREFIX}member-b`, trafficUsed: 20, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 1 },
        after: { balance: 0, planId: null, uhdMemberId: `${PREFIX}member-b`, trafficUsed: 20, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 4 },
      },
    ],
  });
  // The helper receives placeholder id 0 in snapshots; replace only the owner
  // id after insertion, keeping the source fixture readable and exact.
  const teamTaskPayload = JSON.parse(one('SELECT payload FROM UpstreamDeliveryTask WHERE id=?', team.taskId).payload);
  teamTaskPayload.localSnapshot.userBefore.id = team.userId;
  teamTaskPayload.localSnapshot.userAfter.id = team.userId;
  run('UPDATE UpstreamDeliveryTask SET payload=? WHERE id=?', JSON.stringify(teamTaskPayload), team.taskId);
  await compensate('team settlement', team);

  const traffic = insertFixture({
    name: 'traffic', orderType: 'traffic', kind: 'traffic.recharge', action: 'traffic_recharge',
    before: state(0, { balance: 50, planId: newPlan, uhdMemberId: `${PREFIX}traffic`, trafficUsed: 1024, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 0 }),
    after: state(0, { balance: 38, planId: newPlan, uhdMemberId: `${PREFIX}traffic`, trafficUsed: 1024, trafficLimit: 200, expireDate: afterExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 0 }),
  });
  const trafficPayload = JSON.parse(one('SELECT payload FROM UpstreamDeliveryTask WHERE id=?', traffic.taskId).payload);
  trafficPayload.localSnapshot.userBefore.id = traffic.userId;
  trafficPayload.localSnapshot.userAfter.id = traffic.userId;
  run('UPDATE UpstreamDeliveryTask SET payload=? WHERE id=?', JSON.stringify(trafficPayload), traffic.taskId);
  await compensate('traffic recharge', traffic);

  const redeemedTraffic = insertFixture({
    name: 'redeem-traffic', orderType: 'activation', kind: 'redeem.traffic', action: 'traffic_redeem',
    before: state(0, { balance: 10, planId: newPlan, uhdMemberId: `${PREFIX}redeem-traffic`, trafficUsed: 2048, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 0 }),
    after: state(0, { balance: 10, planId: newPlan, uhdMemberId: `${PREFIX}redeem-traffic`, trafficUsed: 2048, trafficLimit: 150, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 0 }),
    codeId: true,
  });
  const redeemedTrafficPayload = JSON.parse(one('SELECT payload FROM UpstreamDeliveryTask WHERE id=?', redeemedTraffic.taskId).payload);
  redeemedTrafficPayload.localSnapshot.userBefore.id = redeemedTraffic.userId;
  redeemedTrafficPayload.localSnapshot.userAfter.id = redeemedTraffic.userId;
  run('UPDATE UpstreamDeliveryTask SET payload=? WHERE id=?', JSON.stringify(redeemedTrafficPayload), redeemedTraffic.taskId);
  await compensate('traffic redemption', redeemedTraffic);

  const redeemedDays = insertFixture({
    name: 'redeem-days', orderType: 'activation', kind: 'redeem.days', action: 'days_redeem',
    before: state(0, { balance: 10, planId: newPlan, uhdMemberId: `${PREFIX}redeem-days`, trafficUsed: 2048, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 0 }),
    after: state(0, { balance: 10, planId: newPlan, uhdMemberId: `${PREFIX}redeem-days`, trafficUsed: 2048, trafficLimit: 100, expireDate: afterExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 0 }),
    codeId: true,
  });
  const redeemedDaysPayload = JSON.parse(one('SELECT payload FROM UpstreamDeliveryTask WHERE id=?', redeemedDays.taskId).payload);
  redeemedDaysPayload.localSnapshot.userBefore.id = redeemedDays.userId;
  redeemedDaysPayload.localSnapshot.userAfter.id = redeemedDays.userId;
  run('UPDATE UpstreamDeliveryTask SET payload=? WHERE id=?', JSON.stringify(redeemedDaysPayload), redeemedDays.taskId);
  await compensate('days redemption', redeemedDays);

  const switched = insertFixture({
    name: 'plan-switch', orderType: 'plan_switch', kind: 'subscription.switch', action: 'switch',
    before: state(0, { balance: 60, planId: oldPlan, uhdMemberId: `${PREFIX}switch`, trafficUsed: 4096, trafficLimit: 100, expireDate: beforeExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 0 }),
    after: state(0, { balance: 48, planId: newPlan, uhdMemberId: `${PREFIX}switch`, trafficUsed: 0, trafficLimit: 200, expireDate: afterExpiry, cancelledAt: null, teamName: null, activeVideoDeliveryLimit: 0 }),
  });
  const switchedPayload = JSON.parse(one('SELECT payload FROM UpstreamDeliveryTask WHERE id=?', switched.taskId).payload);
  switchedPayload.localSnapshot.userBefore.id = switched.userId;
  switchedPayload.localSnapshot.userAfter.id = switched.userId;
  run('UPDATE UpstreamDeliveryTask SET payload=? WHERE id=?', JSON.stringify(switchedPayload), switched.taskId);
  await compensate('plan switch', switched);
}

try {
  await main();
} catch (error) {
  check('compensation scope completed', false, String(error?.stack || error));
} finally {
  try { cleanup(); } catch (error) { check('compensation scope cleanup', false, String(error?.stack || error)); }
  if (adminId) {
    run('DELETE FROM Session WHERE userId=?', adminId);
    run('DELETE FROM User WHERE id=?', adminId);
  }
  db.close();
  console.log(`${checks} checks, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
}
