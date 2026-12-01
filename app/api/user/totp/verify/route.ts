import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { BusinessError } from '@/lib/business-error';
import { confirmTotp } from '@/lib/totp-account';

type SessionPayload = { id: number };

/**
 * Confirm the pending authenticator with a live code, mirroring upstream
 * `/users/me/totp/verify`. Only a successful confirmation flips the account to
 * `totp_enabled`.
 */
export async function POST(request: Request) {
  const session = (await getSession()) as SessionPayload | null;
  if (!session || session.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as { code?: string; totp_code?: string };
    await confirmTotp(session.id, String(body.code ?? body.totp_code ?? ''));
    // Upstream's client (`M`) only accepts `{ ok: true }`, and every other
    // security route here already answers with that envelope.
    return NextResponse.json({ ok: true, data: { success: true, totp_enabled: true } });
  } catch (error) {
    if (error instanceof BusinessError) {
      return NextResponse.json(
        { ok: false, error: error.message, msg: error.message },
        { status: error.status },
      );
    }
    console.error('TOTP verify failed:', error);
    return NextResponse.json({ ok: false, error: 'TOTP 绑定失败', msg: 'TOTP 绑定失败' }, { status: 500 });
  }
}
