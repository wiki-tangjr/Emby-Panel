import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
      // Find top 5 agents by number of referrals
      // Since we don't have a direct "binding history" table, we can approximate "frequent agents"
      // by looking at who has the most referrals (current bindings).
      // Or we could look at recent bindings if we had a history log.
      // Given the schema, "most referrals" is the best proxy for "popular agents".
      
      const topAgents = await prisma.user.findMany({
          where: {
              role: 'agent'
          },
          orderBy: {
              referrals: {
                  _count: 'desc'
              }
          },
          take: 5,
          select: {
              id: true,
              username: true,
              uhdMemberId: true,
              role: true,
              inviteCodes: {
                  select: { code: true },
                  take: 1
              },
              _count: {
                  select: { referrals: true }
              }
          }
      });

      const formattedAgents = topAgents.map(u => ({
          id: u.uhdMemberId || u.id,
          localId: u.id,
          username: u.username,
          role: u.role,
          inviteCode: u.inviteCodes?.[0]?.code || '',
          referralCount: u._count.referrals
      }));

      return NextResponse.json({ list: formattedAgents });

  } catch (error) {
      console.error('Failed to fetch frequent agents:', error);
      return NextResponse.json({ error: 'Failed to fetch frequent agents' }, { status: 500 });
  }
}
