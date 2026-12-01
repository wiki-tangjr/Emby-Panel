import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { uhdClient } from '@/lib/uhd';
import { deleteUserWithRetention } from '@/lib/user-retention';
import { parsePagination } from '@/lib/pagination';
import { encryptCredential } from '@/lib/credential-vault';
import { validateLocalPassword } from '@/lib/password-policy';
import type { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { agentHasPermission, assertAgentOwner, clipAgentPermissions, getEffectiveAgentGrant, getAgentScopeIds, serializePermissions } from '@/lib/agent-permissions';

const AGENT_NOTE_MAX_LENGTH = 500;

function accountStatus(user: { isDisabled: boolean; expireDate: Date | null }) {
    if (user.isDisabled) return 'disabled';
    if (!user.expireDate) return 'pending';
    return user.expireDate > new Date() ? 'active' : 'expired';
}

function parseOptionalDate(value: unknown): Date | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    if (typeof value !== 'string' && !(value instanceof Date)) return undefined;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
}

function parseUserId(value: unknown): number | null {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

async function getAgentAuthUser() {
    const session = await getSession();
    if (session?.id == null) return null;

    try {
        return await prisma.user.findFirst({
            where: { id: session.id, role: 'agent' }
        });
    } catch {
        return null;
    }
}

// Get Agent's users
export async function GET(request: Request) {
    try {
        const authUser = await getAgentAuthUser();
        if (!authUser) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        if (!(await agentHasPermission(authUser.id, 'users.read'))) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const { searchParams } = new URL(request.url);
        const { page, pageSize: limit } = parsePagination(
            searchParams.get('page'),
            searchParams.get('limit'),
            { fallbackPageSize: 10 },
        );
        const search = searchParams.get('search') || '';

        const skip = (page - 1) * limit;

        const scopeIds = (await getAgentScopeIds(authUser.id)).filter((id) => id !== authUser.id);
        const canReadAgents = await agentHasPermission(authUser.id, 'agents.read');
        const where: Prisma.UserWhereInput = {
            id: { in: scopeIds },
            ...(canReadAgents ? {} : { role: { not: 'agent' } }),
            OR: [
                { username: { contains: search } },
                { email: { contains: search } }
            ]
        };

        const [users, total] = await Promise.all([
            prisma.user.findMany({
                where,
                skip,
                take: limit,
                orderBy: { createdAt: 'desc' },
                include: {
                    plan: true
                }
            }),
            prisma.user.count({ where })
        ]);

        return NextResponse.json({
            users: users.map(u => ({
                id: u.id,
                username: u.username,
                email: u.email,
                role: u.role,
                status: accountStatus(u),
                isDisabled: u.isDisabled,
                balance: u.balance,
                planName: u.plan?.name || 'No Plan',
                expireDate: u.expireDate,
                trafficLimit: u.trafficLimit,
                trafficUsed: u.trafficUsed,
                note: u.note,
                inviterId: u.inviterId,
                createdAt: u.createdAt
            })),
            total,
            page,
            totalPages: Math.ceil(total / limit)
        });

    } catch (error) {
        console.error('Agent users error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function PUT(request: Request) {
    try {
        const authUser = await getAgentAuthUser();
        if (!authUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const body = await request.json() as Record<string, unknown>;
        const { id, password, note, email } = body;
        const targetId = parseUserId(id);
        if (targetId === null) {
            return NextResponse.json({ error: '无效的用户 ID' }, { status: 400 });
        }

        if (password !== undefined && password !== null && password !== '' && typeof password !== 'string') {
            return NextResponse.json({ error: '密码格式不正确' }, { status: 400 });
        }
        if (typeof password === 'string' && password !== '') {
            const passwordError = validateLocalPassword(password, { label: 'new' });
            if (passwordError) {
                return NextResponse.json({ error: passwordError }, { status: 400 });
            }
        }

        let normalizedNote: string | undefined;
        if (note !== undefined) {
            if (note !== null && typeof note !== 'string') {
                return NextResponse.json({ error: '备注格式不正确' }, { status: 400 });
            }
            normalizedNote = String(note ?? '').trim();
            if (normalizedNote.length > AGENT_NOTE_MAX_LENGTH) {
                return NextResponse.json({ error: `备注最多 ${AGENT_NOTE_MAX_LENGTH} 个字符` }, { status: 400 });
            }
        }

        const normalizedEmail = email === undefined
            ? undefined
            : email === null || String(email).trim() === ''
                ? null
                : String(email).trim().toLowerCase();
        if (normalizedEmail && !/^\S+@\S+\.\S+$/.test(normalizedEmail)) {
            return NextResponse.json({ error: '邮箱格式不正确' }, { status: 400 });
        }

        const requestedDisabled = typeof body.disabled === 'boolean'
            ? body.disabled
            : body.status === 'disabled'
                ? true
                : body.status === 'active'
                    ? false
                    : undefined;
        const requestedExpireDate = parseOptionalDate(body.expireDate);
        if (body.expireDate !== undefined && requestedExpireDate === undefined) {
            return NextResponse.json({ error: '到期时间格式不正确' }, { status: 400 });
        }

        let days: number | undefined;
        if (body.days !== undefined && body.days !== null && body.days !== '') {
            const parsedDays = Number(body.days);
            if (!Number.isInteger(parsedDays) || parsedDays < -3650 || parsedDays > 3650) {
                return NextResponse.json({ error: '有效期天数不正确' }, { status: 400 });
            }
            days = parsedDays;
        }

        // Verify the target user belongs to this agent
        const targetUser = await prisma.user.findFirst({ where: { id: targetId, role: { not: 'admin' } } });

        if (!targetUser || !(await assertAgentOwner(authUser.id, targetId))) {
            return NextResponse.json({ error: 'User not found or not under your management' }, { status: 403 });
        }
        const isChildAgent = targetUser.role === 'agent';
        const accountFieldsRequested = password !== undefined || note !== undefined || email !== undefined
            || requestedExpireDate !== undefined || days !== undefined;
        if (isChildAgent && accountFieldsRequested && !(await agentHasPermission(authUser.id, 'agents.manage'))) {
            return NextResponse.json({ error: '没有修改下级代理资料的权限' }, { status: 403 });
        }
        if (!isChildAgent && accountFieldsRequested && !(await agentHasPermission(authUser.id, 'users.update'))) {
            return NextResponse.json({ error: '没有修改下级用户资料的权限' }, { status: 403 });
        }
        if (requestedDisabled !== undefined) {
            const allowed = isChildAgent
                ? await agentHasPermission(authUser.id, 'agents.manage')
                : await agentHasPermission(authUser.id, 'users.disable');
            if (!allowed) return NextResponse.json({ error: '没有修改账号状态的权限' }, { status: 403 });
        }
        if (!accountFieldsRequested && requestedDisabled === undefined) {
            return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 });
        }

        const data: Prisma.UserUpdateInput = {};
        const passwordChanged = password !== undefined && password !== null && password !== '';
        if (passwordChanged) {
            const newPassword = String(password);
            data.password = await bcrypt.hash(newPassword, 10);
            data.plainPassword = encryptCredential(newPassword);
            data.sessionsInvalidBefore = new Date();
        }
        if (normalizedNote !== undefined) data.note = normalizedNote;
        if (normalizedEmail !== undefined) data.email = normalizedEmail;
        if (requestedDisabled !== undefined) data.isDisabled = requestedDisabled;
        if (requestedExpireDate !== undefined) {
            data.expireDate = requestedExpireDate;
        } else if (days !== undefined) {
            const base = targetUser.expireDate && targetUser.expireDate > new Date()
                ? targetUser.expireDate
                : new Date();
            const next = new Date(base);
            next.setDate(next.getDate() + days);
            data.expireDate = next;
        }
        if (requestedDisabled === true || passwordChanged) data.sessionsInvalidBefore = new Date();
        // The credential replacement and revocation watermark/rows must commit
        // together. Otherwise a transient failure after the hash update could
        // leave the old sessions valid with the new password already live.
        const updatedUser = await prisma.$transaction(async (tx) => {
            const user = await tx.user.update({
                where: { id: targetId },
                data,
                select: {
                    id: true,
                    username: true,
                    email: true,
                    role: true,
                    isDisabled: true,
                    note: true,
                    balance: true,
                    commissionBalance: true,
                    expireDate: true,
                    createdAt: true,
                    updatedAt: true
                }
            });

            if (passwordChanged || requestedDisabled === true) {
                await tx.session.deleteMany({
                    where: { userId: targetId, credentialType: { in: ['platform', 'stream'] } }
                });
            }

            return user;
        });

        return NextResponse.json({
            success: true,
            user: { ...updatedUser, status: accountStatus(updatedUser) },
        });

    } catch (error) {
        console.error('Agent user update failed:', error);
        return NextResponse.json({ error: 'Failed to update user' }, { status: 500 });
    }
}

export async function DELETE(request: Request) {
    try {
        const authUser = await getAgentAuthUser();
        if (!authUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) return NextResponse.json({ error: 'ID required' }, { status: 400 });
        const targetId = parseUserId(id);
        if (targetId === null) {
            return NextResponse.json({ error: '无效的用户 ID' }, { status: 400 });
        }

        // Verify ownership
        const targetUser = await prisma.user.findFirst({ where: { id: targetId, role: { not: 'admin' } } });

        if (!targetUser || !(await assertAgentOwner(authUser.id, targetId))) {
            return NextResponse.json({ error: 'User not found or permission denied' }, { status: 403 });
        }
        const deletePermission = targetUser.role === 'agent' ? 'agents.manage' : 'users.delete';
        if (!(await agentHasPermission(authUser.id, deletePermission))) {
            return NextResponse.json({ error: '没有删除该账号的权限' }, { status: 403 });
        }

        await deleteUserWithRetention({
            userId: targetUser.id,
            actorId: authUser.id,
            reason: 'agent_member_delete',
            upstreamDelete: targetUser.uhdMemberId
                ? async () => {
                    try {
                        await uhdClient.deleteMember(targetUser.uhdMemberId!);
                    } catch (error) {
                        const status = (error as { response?: { status?: number } })?.response?.status;
                        if (status !== 404) throw error;
                    }
                }
                : undefined,
        });

        return NextResponse.json({ success: true });

    } catch {
        return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 });
    }
}

/** Create a user or a clipped child agent from the agent console. */
export async function POST(request: Request) {
    try {
        const authUser = await getAgentAuthUser();
        if (!authUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const body = await request.json().catch(() => ({})) as Record<string, unknown>;
        const role = body.role === 'agent' ? 'agent' : 'user';
        const permission = role === 'agent' ? 'agents.create' : 'users.create';
        if (!(await agentHasPermission(authUser.id, permission))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        const parentGrant = await getEffectiveAgentGrant(authUser.id);
        if (!parentGrant || parentGrant.status !== 'active') return NextResponse.json({ error: '代理权限已失效' }, { status: 403 });
        if (role === 'agent' && parentGrant.maxDepth <= 0) {
            return NextResponse.json({ error: '当前权限模板不允许继续发展代理商' }, { status: 403 });
        }
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) return NextResponse.json({ error: '用户名格式不正确' }, { status: 400 });
        const passwordError = validateLocalPassword(password, { label: 'new' });
        if (passwordError) return NextResponse.json({ error: passwordError }, { status: 400 });
        const trafficGB = Number(body.trafficGB || 0);
        if (!Number.isFinite(trafficGB) || trafficGB < 0 || trafficGB > 1_000_000) return NextResponse.json({ error: '流量配额不正确' }, { status: 400 });
        if (trafficGB > 0 && (authUser.agentTrafficPool || 0) < trafficGB) return NextResponse.json({ error: '代理流量池余额不足' }, { status: 400 });
        let expireDate: Date | null = null;
        if (body.expireDate !== undefined && body.expireDate !== null && body.expireDate !== '') {
            const parsed = new Date(String(body.expireDate));
            if (Number.isNaN(parsed.getTime())) return NextResponse.json({ error: '到期时间格式不正确' }, { status: 400 });
            expireDate = parsed;
        } else if (body.days !== undefined && body.days !== null && body.days !== '') {
            const days = Number(body.days);
            if (!Number.isInteger(days) || days < 0 || days > 3650) return NextResponse.json({ error: '有效期天数不正确' }, { status: 400 });
            if (days > 0) {
                expireDate = new Date();
                expireDate.setDate(expireDate.getDate() + days);
            }
        }
        const hashed = await bcrypt.hash(password, 10);
        const result = await prisma.$transaction(async (tx) => {
            const created = await tx.user.create({
                data: {
                    username,
                    email: typeof body.email === 'string' && body.email.trim() ? body.email.trim().toLowerCase() : null,
                    password: hashed,
                    plainPassword: encryptCredential(password),
                    role,
                    isDisabled: false,
                    inviterId: authUser.id,
                    balance: 0,
                    commissionBalance: 0,
                    trafficLimit: role === 'agent' ? null : trafficGB || null,
                    trafficUsed: 0,
                    agentTrafficPool: role === 'agent' ? trafficGB : 0,
                    expireDate,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                },
                select: { id: true, username: true, role: true, inviterId: true, trafficLimit: true },
            });
            if (role === 'agent') {
                const requested = Array.isArray(body.permissions) ? body.permissions.map(String) : parentGrant?.permissions || [];
                const clipped = clipAgentPermissions(requested, parentGrant?.permissions || []);
                await tx.agentPermissionGrant.create({
                    data: {
                        agentId: created.id,
                        parentAgentId: authUser.id,
                        permissions: serializePermissions(clipped),
                        maxDepth: Math.max(0, (parentGrant?.maxDepth || 0) - 1),
                        status: 'active',
                    },
                });
            }
            if (trafficGB > 0) {
                const sourceResult = await tx.user.updateMany({
                    where: { id: authUser.id, agentTrafficPool: { gte: trafficGB } },
                    data: { agentTrafficPool: { decrement: trafficGB }, agentTrafficUsed: { increment: trafficGB } },
                });
                if (sourceResult.count !== 1) throw new Error('代理流量池余额不足');
                const source = await tx.user.findUniqueOrThrow({ where: { id: authUser.id } });
                await tx.agentWalletEntry.create({
                    data: {
                        agentId: authUser.id, actorId: authUser.id, kind: 'create_child', trafficDelta: -trafficGB,
                        trafficBefore: authUser.agentTrafficPool, trafficAfter: source.agentTrafficPool,
                        balanceBefore: authUser.balance, balanceAfter: authUser.balance,
                        reference: `user:${created.id}`, note: `创建 ${role === 'agent' ? '代理商' : '用户'} ${username}`,
                    },
                });
            }
            return created;
        });
        return NextResponse.json({ success: true, user: result }, { status: 201 });
    } catch (error: unknown) {
        const message = error instanceof Error && /Unique constraint/i.test(error.message) ? '用户名或邮箱已存在' : '创建失败';
        return NextResponse.json({ error: message }, { status: 400 });
    }
}
