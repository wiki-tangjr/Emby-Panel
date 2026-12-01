import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import {
  agentHasPermission,
  assertAgentOwner,
  clipAgentPermissions,
  getEffectiveAgentGrant,
  getAgentScopeIds,
  normalizeAgentPermissions,
  serializePermissions,
} from '@/lib/agent-permissions';
import { prisma } from '@/lib/prisma';

export async function GET() {
  const session = await getSession() as { id?: number } | null;
  if (session?.id == null) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const agent = await prisma.user.findFirst({
    where: { id: session.id, role: 'agent' },
    select: { id: true, username: true, balance: true, agentTrafficPool: true, agentTrafficUsed: true },
  });
  if (!agent) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const grant = await getEffectiveAgentGrant(agent.id);
  if (!grant || grant.status !== 'active') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const canReadAgents = await agentHasPermission(agent.id, 'agents.read');
  const canManage = await agentHasPermission(agent.id, 'agents.manage');
  const scopeIds = canReadAgents ? (await getAgentScopeIds(agent.id)).filter((id) => id !== agent.id) : [];
  const children = canReadAgents
    ? await prisma.user.findMany({
      where: { id: { in: scopeIds }, role: 'agent' },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        username: true,
        inviterId: true,
        agentGrant: { select: { permissions: true, maxDepth: true, status: true, templateId: true } },
      },
    })
    : [];
  return NextResponse.json({
    agent,
    grant,
    canManage,
    children: children.map((child) => ({
      ...child,
      grant: child.agentGrant ? {
        ...child.agentGrant,
        permissions: normalizeAgentPermissions(JSON.parse(child.agentGrant.permissions || '[]')),
      } : {
        permissions: [],
        maxDepth: 0,
        status: 'revoked',
        templateId: null,
      },
    })),
  });
}

/**
 * A parent agent may trim permissions for one of its descendant agents. The
 * target is clipped against its own immediate parent again, so a manager
 * cannot use a deeper descendant to bypass a narrower intermediate grant.
 */
export async function PUT(request: Request) {
  const session = await getSession() as { id?: number } | null;
  if (session?.id == null) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const actor = await prisma.user.findFirst({ where: { id: session.id, role: 'agent' }, select: { id: true } });
  if (!actor) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (!(await agentHasPermission(actor.id, 'agents.manage'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const targetId = Number(body.agentId);
  if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === actor.id) {
    return NextResponse.json({ error: '无效的下级代理 ID' }, { status: 400 });
  }
  if (!(await assertAgentOwner(actor.id, targetId))) return NextResponse.json({ error: '只能管理自己名下的代理商' }, { status: 403 });

  const target = await prisma.user.findFirst({
    where: { id: targetId, role: 'agent' },
    select: { id: true, inviterId: true },
  });
  if (!target || target.inviterId == null) return NextResponse.json({ error: '代理商不存在' }, { status: 404 });

  const actorGrant = await getEffectiveAgentGrant(actor.id);
  const parentGrant = await getEffectiveAgentGrant(target.inviterId);
  if (!actorGrant || !parentGrant || parentGrant.status !== 'active') {
    return NextResponse.json({ error: '上级代理权限已失效' }, { status: 403 });
  }
  const requested = Array.isArray(body.permissions) ? body.permissions.map(String) : [];
  const permissions = clipAgentPermissions(requested, clipAgentPermissions(actorGrant.permissions, parentGrant.permissions));
  const requestedDepth = Number(body.maxDepth);
  const maxDepth = Number.isSafeInteger(requestedDepth)
    ? Math.max(0, Math.min(20, requestedDepth, Math.max(0, parentGrant.maxDepth - 1)))
    : Math.max(0, Math.min(20, Math.max(0, parentGrant.maxDepth - 1)));
  const status = body.status === 'revoked' ? 'revoked' : 'active';
  const updated = await prisma.agentPermissionGrant.upsert({
    where: { agentId: target.id },
    update: { permissions: serializePermissions(permissions), maxDepth, status, parentAgentId: target.inviterId },
    create: { agentId: target.id, parentAgentId: target.inviterId, permissions: serializePermissions(permissions), maxDepth, status },
    select: { agentId: true, permissions: true, maxDepth: true, status: true, parentAgentId: true },
  });
  return NextResponse.json({
    success: true,
    grant: { ...updated, permissions: JSON.parse(updated.permissions || '[]') },
  });
}
