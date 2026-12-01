import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { syncUpstreamMembers } from '@/lib/user-sync';

export async function POST() {
  try {
    const auth = await resolveSuperAdminActor();
    if (auth.response) return auth.response;

    const result = await syncUpstreamMembers();

    return NextResponse.json({
      success: true,
      message: `Sync complete. Created: ${result.created}, Updated: ${result.updated}, Missing upstream: ${result.missingUpstream}`,
      stats: {
        created: result.created,
        updated: result.updated,
        missingUpstream: result.missingUpstream,
      },
      missingUpstream: result.missingUpstreamMembers,
    });
  } catch (error: unknown) {
    console.error('Sync error:', error);
    return NextResponse.json({ error: '同步用户失败' }, { status: 500 });
  }
}
