import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { PAID_ORDER_STATUSES } from '@/lib/payment/order-types';
import { agentHasPermission, getAgentScopeIds, getEffectiveAgentGrant } from '@/lib/agent-permissions';

type SessionIdentity = { id: number } | null;

async function getAuthUser() {
    const session = (await getSession()) as SessionIdentity;
    if (session?.id == null) return null;

    try {
        const user = await prisma.user.findUnique({
            where: { id: session.id },
            select: { 
                id: true, 
                role: true, 
                agentDiscount: true, 
                agentPlanPrices: true,
                balance: true,
                username: true
            }
        });
        return user?.role === 'agent' ? user : null;
    } catch {
        return null;
    }
}

export async function GET() {
    try {
        const session = (await getSession()) as SessionIdentity;
        if (session?.id == null) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        const user = await getAuthUser();
        if (!user) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        if (!(await agentHasPermission(user.id, 'dashboard.read'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

        const scopeIds = (await getAgentScopeIds(user.id)).filter((id) => id !== user.id);

        // Get total users invited by this agent
        const totalUsers = await prisma.user.count({
            where: { id: { in: scopeIds } }
        });

        // Get today's created users
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayUsers = await prisma.user.count({
            where: { 
                id: { in: scopeIds },
                createdAt: { gte: today }
            }
        });

        const totalConsumption = await prisma.order.aggregate({
            where: {
                userId: { in: scopeIds },
                status: { in: [...PAID_ORDER_STATUSES] }
            },
            _sum: { amount: true }
        });

        let agentPlanPrices: Record<string, unknown> = {};
        if (user.agentPlanPrices) {
            try {
                const parsed: unknown = JSON.parse(user.agentPlanPrices);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    agentPlanPrices = parsed as Record<string, unknown>;
                }
            } catch {
                // A malformed legacy override must not make the dashboard 500.
            }
        }

        return NextResponse.json({
            agentDiscount: user.agentDiscount ?? 1.0, // Default 1.0 (no discount)
            agentPlanPrices,
            totalUsers,
            todayUsers,
            balance: user.balance,
            totalConsumption: totalConsumption._sum?.amount ?? 0
            ,grant: await getEffectiveAgentGrant(user.id)
        });

    } catch (error) {
        console.error('Agent stats error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
