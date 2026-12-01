import { NextResponse } from 'next/server';

import { verifyIdentity } from '@/lib/security-flow';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

type Params = { params: Promise<{ flowId: string }> };

/** Step 1 of the flow: current password (+ authenticator code when bound). */
export async function POST(request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const [{ flowId }, body] = await Promise.all([params, readJsonBody(request)]);
    const data = await verifyIdentity(session.id, flowId, {
      password: typeof body.password === 'string' ? body.password : undefined,
      totp_code: typeof body.totp_code === 'string' ? body.totp_code : undefined,
      reauthentication_token:
        typeof body.reauthentication_token === 'string' ? body.reauthentication_token : undefined,
    });
    return NextResponse.json({ ok: true, data });
  } catch (error) {
    return flowError(error, '当前身份验证失败');
  }
}
