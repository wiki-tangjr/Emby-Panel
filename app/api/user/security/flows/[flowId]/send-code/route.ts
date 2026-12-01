import { NextResponse } from 'next/server';

import { sendFlowCode } from '@/lib/security-flow';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

type Params = { params: Promise<{ flowId: string }> };

/**
 * Step 2a: deliver the recovery-channel code. `channel` picks between the bound
 * email and Telegram chat; for `recovery_channel_change` the `new_email`
 * argument both targets and pins the address being proven.
 */
export async function POST(request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const [{ flowId }, body] = await Promise.all([params, readJsonBody(request)]);
    const data = await sendFlowCode(session.id, flowId, {
      new_email: typeof body.new_email === 'string' ? body.new_email : undefined,
      channel: typeof body.channel === 'string' ? body.channel : undefined,
    });
    return NextResponse.json({ ok: true, data });
  } catch (error) {
    return flowError(error, '验证码发送失败');
  }
}
