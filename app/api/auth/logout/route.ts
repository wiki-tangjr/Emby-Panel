import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';

import { getSession } from '@/lib/auth';
import { revokeSession } from '@/lib/sessions';

export async function POST() {
  try {
    const cookieStore = await cookies();

    // Drop the Session row so the credential stops validating immediately and
    // disappears from the security page's "活跃会话" list.
    const session = (await getSession()) as { jti?: string } | null;
    const jti = typeof session?.jti === 'string' ? session.jti : null;
    
    // Clear the token cookie
    cookieStore.delete('token');
    
    // Also explicitly set it to empty with expired date just in case
    cookieStore.set('token', '', {
      maxAge: 0,
      path: '/',
      expires: new Date(0)
    });

    if (jti) await revokeSession((session as { id: number }).id, jti).catch(() => undefined);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Logout error:', error);
    return NextResponse.json({ error: 'Logout failed' }, { status: 500 });
  }
}
