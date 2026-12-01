import { NextResponse } from 'next/server';

import { unbindTelegramFromFlow } from '@/lib/security-flow';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

/**
 * Drop the Telegram recovery channel, mirroring upstream
 * `POST /users/me/tg/unbind` with body `{ flow_id }`.
 *
 * Gated behind a `telegram_unbind` flow on the `action` step: the channel being
 * removed can never vouch for its own removal, so identity plus the recovery
 * email are always proven first.
 */
export async function POST(request: Request) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const body = await readJsonBody(request);
    const flowId = String(body.flow_id ?? '');
    if (!flowId) return NextResponse.json({ error: '请先完成安全验证' }, { status: 400 });

    const data = await unbindTelegramFromFlow(session.id, flowId);
    return NextResponse.json({ ok: true, data });
  } catch (error) {
    return flowError(error, 'Telegram 解绑失败');
  }
}
