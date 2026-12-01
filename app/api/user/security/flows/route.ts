import { NextResponse } from 'next/server';

import {
  createFlow,
  type FlowPurpose,
} from '@/lib/security-flow';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

const PURPOSES: FlowPurpose[] = [
  'password_change',
  'recovery_channel_change',
  'api_key_create',
  'telegram_unbind',
  'authenticator_bind',
];

/**
 * Open a multi-step security operation, mirroring upstream's flow bootstrap.
 * The returned `flow_id` gates every later hop and dies with the flow.
 */
export async function POST(request: Request) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const body = await readJsonBody(request);
    const purpose = String(body.purpose ?? '') as FlowPurpose;
    if (!PURPOSES.includes(purpose)) {
      return NextResponse.json({ error: '无效参数' }, { status: 400 });
    }
    return NextResponse.json({ ok: true, data: await createFlow(session.id, purpose) });
  } catch (error) {
    return flowError(error, '安全验证初始化失败');
  }
}
