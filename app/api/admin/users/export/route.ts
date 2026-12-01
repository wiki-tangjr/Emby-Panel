import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import Papa from 'papaparse';

export async function GET(req: NextRequest) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const searchParams = req.nextUrl.searchParams;
    const idsParam = searchParams.get('ids');
    const format = searchParams.get('format') || 'json';
    
    const exportSelect = {
      id: true,
      username: true,
      email: true,
      role: true,
      adminRole: true,
      uhdMemberId: true,
      note: true,
      planId: true,
      balance: true,
      commissionBalance: true,
      autoRenew: true,
      cancelledAt: true,
      trafficUsed: true,
      trafficLimit: true,
      expireDate: true,
      inviterId: true,
      createdAt: true,
      agentDiscount: true,
      commissionRate: true,
      telegramId: true,
      trafficResetDay: true,
      activeVideoDeliveryLimit: true,
      allowDownload: true,
      teamName: true,
      // Ciphertext, encrypted with the deployment key. The export never
      // contains the bcrypt hash or a plaintext password.
      plainPassword: true,
      inviteCodes: { select: { code: true } },
    } as const;

    let users;

    if (idsParam !== null) {
      const ids = idsParam.split(',').map(id => parseInt(id)).filter(id => !isNaN(id));
      if (ids.length === 0) {
          return NextResponse.json({ error: 'No valid IDs provided' }, { status: 400 });
      }
      users = await prisma.user.findMany({
        where: {
          id: {
            in: ids
          }
        },
        select: exportSelect
      });
    } else {
      // Export all users only when ids param is missing
      users = await prisma.user.findMany({
          select: exportSelect
      });
    }

    // Flatten inviteCodes for CSV format
    const flattenedUsers = users.map((u: any) => {
        const inviteCode = u.inviteCodes && u.inviteCodes.length > 0 ? u.inviteCodes[0].code : '';
        const { inviteCodes, ...rest } = u;
        return {
            ...rest,
            inviteCode // Add as a top-level field
        };
    });

    if (format === 'csv') {
        const csv = Papa.unparse(flattenedUsers);
        return new NextResponse(csv, {
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': `attachment; filename="users-export-${new Date().toISOString().split('T')[0]}.csv"`
            }
        });
    }

    // Return as JSON file
    const json = JSON.stringify(flattenedUsers, null, 2);
    
    return new NextResponse(json, {
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="users-export-${new Date().toISOString().split('T')[0]}.json"`
      }
    });

  } catch (error) {
    console.error('Export users error:', error);
    return NextResponse.json({ error: 'Failed to export users' }, { status: 500 });
  }
}
