import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(req.url);
  const code = searchParams.get('code');

  if (!code) {
      return NextResponse.json({ error: 'Invite code is required' }, { status: 400 });
  }

  try {
      const invite = await prisma.inviteCode.findUnique({
          where: { code },
          include: {
              owner: {
                  select: { username: true, id: true }
              }
          }
      });

      if (invite) {
          return NextResponse.json({ 
              exists: true, 
              owner: invite.owner ? invite.owner.username : 'Unknown',
              uses: invite.uses
          });
      } else {
          return NextResponse.json({ exists: false });
      }
  } catch (error) {
      console.error('Check invite code failed:', error);
      return NextResponse.json({ error: 'Failed to check invite code' }, { status: 500 });
  }
}
