import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { BusinessError } from '@/lib/business-error';
import { PublicError } from '@/lib/safe-error';
import { SecurityFlowError } from '@/lib/security-flow';

type SessionPayload = { id: number; username?: string; role?: string };

/** The seeded admin account has id 0, so never test `id` for truthiness. */
export async function requireFlowUser(): Promise<SessionPayload | null> {
  const session = (await getSession()) as SessionPayload | null;
  if (!session || session.id == null) return null;
  return session;
}

export const UNAUTHORIZED = NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

/**
 * Map a thrown error onto the upstream response shape, keeping the
 * `error_code` the wizard uses to decide whether to reset itself.
 */
export function flowError(error: unknown, fallback: string) {
  if (error instanceof SecurityFlowError || error instanceof BusinessError || error instanceof PublicError) {
    return NextResponse.json(
      // `ok: false` keeps the envelope uniform: upstream's client decides what
      // to toast from `ok`, never from the status code alone.
      {
        ok: false,
        error: error.message,
        msg: error.message,
        error_code: error instanceof SecurityFlowError ? error.errorCode ?? null : null,
      },
      { status: error.status },
    );
  }
  console.error('Security flow failed:', error);
  return NextResponse.json({ ok: false, error: fallback, msg: fallback }, { status: 500 });
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => ({}));
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}
