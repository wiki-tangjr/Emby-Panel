import { prisma } from '@/lib/prisma';

/**
 * Agent permissions are deliberately named after business actions instead of
 * pages. The same list is used by the API and the agent UI, so hiding a menu
 * item can never become the only protection.
 */
export const AGENT_PERMISSION_KEYS = [
  'dashboard.read',
  'users.read',
  'users.create',
  'users.update',
  'users.disable',
  'users.delete',
  'finance.read',
  'finance.recharge',
  'traffic.read',
  'traffic.allocate',
  'orders.read',
  'reports.export',
  'agents.read',
  'agents.create',
  'agents.manage',
  'support.manage',
] as const;

export type AgentPermission = (typeof AGENT_PERMISSION_KEYS)[number];

export type AgentGrantView = {
  agentId: number;
  permissions: AgentPermission[];
  maxDepth: number;
  status: string;
  parentAgentId: number | null;
};

type AgentChainRow = { id: number; role: string; inviterId: number | null };

/**
 * Keep action permissions composable while making the UI/API contract
 * predictable. Managing a child agent necessarily includes being able to see
 * that child in the agent list, but it does not grant permission to create
 * another child.
 */
export function normalizeAgentPermissions(permissions: readonly string[]) {
  const valid = new Set(permissions.filter((item) =>
    (AGENT_PERMISSION_KEYS as readonly string[]).includes(item),
  ));
  if (valid.has('agents.manage')) valid.add('agents.read');
  return AGENT_PERMISSION_KEYS.filter((item) => valid.has(item)) as AgentPermission[];
}

function parsePermissions(value: string | null | undefined): AgentPermission[] {
  try {
    const parsed = JSON.parse(value || '[]');
    if (!Array.isArray(parsed)) return [];
    return normalizeAgentPermissions(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return [];
  }
}

export function serializePermissions(permissions: readonly string[]) {
  return JSON.stringify(normalizeAgentPermissions(permissions));
}

export function clipAgentPermissions(
  requested: readonly string[],
  parent: readonly string[] | null,
) {
  const valid = new Set(normalizeAgentPermissions(requested));
  if (!parent) return normalizeAgentPermissions([...valid]);
  const allowed = new Set(normalizeAgentPermissions(parent));
  return normalizeAgentPermissions([...valid].filter((item) => allowed.has(item)));
}

export function permissionLabel(permission: AgentPermission) {
  return {
    'dashboard.read': '代理首页',
    'users.read': '查看下级用户',
    'users.create': '创建下级用户',
    'users.update': '修改下级资料',
    'users.disable': '封禁/解封用户',
    'users.delete': '删除下级用户',
    'finance.read': '查看财务流水',
    'finance.recharge': '代理充值/进货',
    'traffic.read': '查看流量池',
    'traffic.allocate': '分配流量池',
    'orders.read': '查看订单',
    'reports.export': '导出业务数据',
    'agents.read': '查看下级代理',
    'agents.create': '发展下级代理',
    'agents.manage': '管理下级代理权限',
    'support.manage': '处理下级工单',
  }[permission];
}

export async function getAgentGrant(agentId: number): Promise<AgentGrantView | null> {
  const row = await prisma.agentPermissionGrant.findUnique({
    where: { agentId },
    select: { agentId: true, permissions: true, maxDepth: true, status: true, parentAgentId: true },
  });
  // An agent without an explicit administrator grant is not authorized. The
  // old compatibility fallback silently gave legacy accounts access to the
  // console and made a missing grant impossible to distinguish from an active
  // one, which defeated permission templates and immediate revocation.
  if (!row) return null;
  return { ...row, permissions: parsePermissions(row.permissions) };
}

/**
 * Resolve the permissions that are usable right now.
 *
 * A grant is stored as a downward-clipped snapshot so an admin can inspect
 * exactly what was issued. That snapshot must not become an escape hatch when
 * a parent agent is revoked later, though. Every request therefore walks the
 * inviter chain and intersects active grants again. The walk is deliberately
 * bounded and cycle-safe because this is an authorization boundary.
 */
export async function getEffectiveAgentGrant(agentId: number): Promise<AgentGrantView | null> {
  const rows = await prisma.user.findMany({
    where: { id: agentId },
    select: { id: true, role: true, inviterId: true },
  });
  const first = rows[0] as AgentChainRow | undefined;
  if (!first || first.role !== 'agent') return null;

  const chain: AgentChainRow[] = [first];
  const seen = new Set<number>([agentId]);
  let current = first;
  let reachedNonAgentRoot = current.inviterId == null;
  for (let depth = 0; depth < 20 && current.inviterId != null; depth += 1) {
    if (seen.has(current.inviterId)) return null;
    const parent = await prisma.user.findUnique({
      where: { id: current.inviterId },
      select: { id: true, role: true, inviterId: true },
    }) as AgentChainRow | null;
    if (!parent || parent.role !== 'agent') {
      reachedNonAgentRoot = true;
      break;
    }
    chain.push(parent);
    seen.add(parent.id);
    current = parent;
  }
  if (!reachedNonAgentRoot && current.inviterId != null) return null;

  let effective: AgentGrantView | null = null;
  for (const member of chain) {
    const direct = await getAgentGrant(member.id);
    if (!direct || direct.status !== 'active') {
      return {
        agentId,
        permissions: [],
        maxDepth: 0,
        status: 'revoked',
        parentAgentId: first.inviterId,
      };
    }
    if (!effective) {
      effective = { ...direct, agentId };
      continue;
    }
    effective = {
      ...effective,
      permissions: clipAgentPermissions(effective.permissions, direct.permissions),
      maxDepth: Math.max(0, Math.min(effective.maxDepth, direct.maxDepth - 1)),
    };
  }

  return effective;
}

export async function agentHasPermission(agentId: number, permission: AgentPermission) {
  const grant = await getEffectiveAgentGrant(agentId);
  return Boolean(grant && grant.status === 'active' && grant.permissions.includes(permission));
}

/**
 * Build a complete descendant scope from inviterId. This covers old direct
 * referrals and the new multi-level agent tree with the same isolation rule.
 */
export async function getAgentScopeIds(agentId: number) {
  const rows = await prisma.user.findMany({
    where: { OR: [{ id: agentId }, { inviterId: { not: null } }] },
    select: { id: true, inviterId: true, role: true },
  });
  const children = new Map<number, number[]>();
  for (const row of rows) {
    if (row.inviterId == null) continue;
    const list = children.get(row.inviterId) || [];
    list.push(row.id);
    children.set(row.inviterId, list);
  }
  const ids = new Set<number>([agentId]);
  const queue = [agentId];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of children.get(current) || []) {
      if (ids.has(child)) continue;
      ids.add(child);
      queue.push(child);
    }
  }
  return [...ids];
}

export async function assertAgentOwner(agentId: number, targetId: number) {
  const ids = await getAgentScopeIds(agentId);
  return ids.includes(targetId) && targetId !== agentId;
}

export async function getAgentDepth(agentId: number) {
  const rows = await prisma.user.findMany({
    select: { id: true, inviterId: true },
  });
  const parent = new Map(rows.map((row) => [row.id, row.inviterId]));
  let depth = 0;
  let current = agentId;
  const seen = new Set<number>();
  while (parent.get(current) != null && !seen.has(current)) {
    seen.add(current);
    const next = parent.get(current);
    if (next == null) break;
    const row = rows.find((item) => item.id === next);
    if (!row) break;
    depth += 1;
    current = next;
  }
  return depth;
}

export function agentCanManageDepth(grant: AgentGrantView, currentDepth: number) {
  return grant.maxDepth > 0 && currentDepth < grant.maxDepth;
}
