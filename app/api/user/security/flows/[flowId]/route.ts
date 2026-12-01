import { NextResponse } from 'next/server';

import { getFlow } from '@/lib/security-flow';
import { flowError, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

type Params = { params: Promise<{ flowId: string }> };

/** Read a live flow so the wizard can re-sync after a remount. */
export async function GET(_request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const { flowId } = await params;
    return NextResponse.json({ ok: true, data: await getFlow(session.id, flowId) });
  } catch (error) {
    return flowError(error, '安全验证读取失败');
  }
}
