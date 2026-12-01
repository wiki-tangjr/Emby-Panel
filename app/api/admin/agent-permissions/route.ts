import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import {
  AGENT_PERMISSION_KEYS,
  clipAgentPermissions,
  getEffectiveAgentGrant,
  serializePermissions,
} from '@/lib/agent-permissions';
import { prisma } from '@/lib/prisma';

function numberId(value: unknown) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function boundedDepth(value: unknown, fallback = 0) {
  const depth = Number(value);
  return Number.isSafeInteger(depth) ? Math.max(0, Math.min(20, depth)) : fallback;
}

/** Admin-only source of truth for role templates and effective agent grants. */
export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const [templates, agents] = await Promise.all([
    prisma.agentPermissionTemplate.findMany({ orderBy: [{ active: 'desc' }, { createdAt: 'asc' }] }),
    prisma.user.findMany({
      where: { role: 'agent' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, username: true, email: true, balance: true,
        agentTrafficPool: true, agentTrafficUsed: true, inviterId: true,
        agentGrant: { select: { permissions: true, maxDepth: true, status: true, templateId: true } },
        _count: { select: { referrals: true } },
      },
    }),
  ]);

  return NextResponse.json({
    permissionKeys: AGENT_PERMISSION_KEYS,
    templates,
    agents: agents.map((agent) => ({
      ...agent,
      grant: agent.agentGrant ? {
        ...agent.agentGrant,
        permissions: JSON.parse(agent.agentGrant.permissions || '[]'),
      } : {
        permissions: null,
        maxDepth: 0,
        status: 'revoked',
        templateId: null,
      },
    })),
  });
}

export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action || 'template');

  if (action === 'template') {
    const name = String(body.name || '').trim().slice(0, 80);
    if (!name) return NextResponse.json({ error: '请输入权限模板名称' }, { status: 400 });
    const requested = Array.isArray(body.permissions) ? body.permissions.map(String) : [];
    const template = await prisma.agentPermissionTemplate.create({
      data: {
        name,
        description: String(body.description || '').trim().slice(0, 300) || null,
        permissions: serializePermissions(requested),
        maxDepth: boundedDepth(body.maxDepth),
      },
    });
    return NextResponse.json({ success: true, template });
  }

  if (action === 'grant') {
    const agentId = numberId(body.agentId);
    if (!agentId) return NextResponse.json({ error: '无效的代理商 ID' }, { status: 400 });
    const agent = await prisma.user.findFirst({ where: { id: agentId, role: 'agent' }, select: { id: true, inviterId: true } });
    if (!agent) return NextResponse.json({ error: '代理商不存在' }, { status: 404 });

    const templateId = typeof body.templateId === 'string' && body.templateId ? body.templateId : null;
    const template = templateId
      ? await prisma.agentPermissionTemplate.findUnique({ where: { id: templateId } })
      : null;
    if (templateId && !template) return NextResponse.json({ error: '权限模板不存在' }, { status: 404 });

    let parentPermissions: string[] | null = null;
    let parentDepth = 20;
    if (agent.inviterId) {
      const parent = await getEffectiveAgentGrant(agent.inviterId);
      parentPermissions = parent?.permissions || [];
      parentDepth = parent?.maxDepth || 0;
    }
    const requested = template ? JSON.parse(template.permissions || '[]') : (Array.isArray(body.permissions) ? body.permissions.map(String) : []);
    const permissions = clipAgentPermissions(requested, parentPermissions);
    const requestedDepth = template?.maxDepth ?? boundedDepth(body.maxDepth);
    const maxDepth = agent.inviterId ? Math.min(requestedDepth, Math.max(0, parentDepth - 1)) : requestedDepth;

    const grant = await prisma.agentPermissionGrant.upsert({
      where: { agentId },
      update: {
        templateId,
        permissions: serializePermissions(permissions),
        maxDepth,
        status: body.status === 'revoked' ? 'revoked' : 'active',
        parentAgentId: agent.inviterId && (await prisma.user.findFirst({ where: { id: agent.inviterId, role: 'agent' }, select: { id: true } })) ? agent.inviterId : null,
      },
      create: {
        agentId,
        templateId,
        permissions: serializePermissions(permissions),
        maxDepth,
        status: body.status === 'revoked' ? 'revoked' : 'active',
        parentAgentId: agent.inviterId && (await prisma.user.findFirst({ where: { id: agent.inviterId, role: 'agent' }, select: { id: true } })) ? agent.inviterId : null,
      },
    });
    return NextResponse.json({ success: true, grant: { ...grant, permissions } });
  }

  return NextResponse.json({ error: '未知操作' }, { status: 400 });
}

export async function PUT(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const agentId = numberId(body.agentId);
  if (!agentId) return NextResponse.json({ error: '无效的代理商 ID' }, { status: 400 });
  const grant = await prisma.agentPermissionGrant.findUnique({ where: { agentId } });
  if (!grant) return NextResponse.json({ error: '代理商尚未配置权限' }, { status: 404 });
  const status = body.status === 'revoked' ? 'revoked' : body.status === 'active' ? 'active' : grant.status;
  const updated = await prisma.agentPermissionGrant.update({ where: { agentId }, data: { status } });
  return NextResponse.json({ success: true, grant: updated });
}

export async function DELETE(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const agentId = numberId(body.agentId ?? new URL(request.url).searchParams.get('agentId'));
  if (!agentId) return NextResponse.json({ error: '无效的代理商 ID' }, { status: 400 });
  await prisma.agentPermissionGrant.updateMany({ where: { agentId }, data: { status: 'revoked' } });
  return NextResponse.json({ success: true });
}
