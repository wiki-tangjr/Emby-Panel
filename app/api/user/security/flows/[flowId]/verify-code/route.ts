import { NextResponse } from 'next/server';

import { verifyFlowCode } from '@/lib/security-flow';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

type Params = { params: Promise<{ flowId: string }> };

/** Step 2b: redeem the recovery-channel code and unlock the action step. */
export async function POST(request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const [{ flowId }, body] = await Promise.all([params, readJsonBody(request)]);
    const data = await verifyFlowCode(session.id, flowId, {
      code: typeof body.code === 'string' ? body.code : undefined,
      challenge_id: typeof body.challenge_id === 'string' ? body.challenge_id : undefined,
    });
    return NextResponse.json({ ok: true, data });
  } catch (error) {
    return flowError(error, '恢复渠道验证失败');
  }
}
