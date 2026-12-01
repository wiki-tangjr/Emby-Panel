import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { createApiKeyFromFlow } from '@/lib/security-flow';
import { flowError, readJsonBody } from '@/lib/security-flow-routes';

/**
 * Create a platform API key, mirroring upstream `POST /users/me/api-keys`.
 *
 * The call must carry a `flow_id` for an `api_key_create` flow that already
 * reached the `action` step, so an attacker holding a stolen cookie still has
 * to prove the password and the recovery channel first. The plaintext token is
 * returned exactly once; only its hash is stored.
 */
export async function POST(request: Request) {
  const session = (await getSession()) as { id: number } | null;
  if (!session || session.id == null) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  try {
    const body = await readJsonBody(request);
    const flowId = String(body.flow_id ?? '');
    if (!flowId) return NextResponse.json({ error: '请先完成安全验证' }, { status: 400 });

    const key = await createApiKeyFromFlow(session.id, flowId, String(body.name ?? ''));
    return NextResponse.json({ ok: true, data: key });
  } catch (error) {
    return flowError(error, 'API Key 创建失败');
  }
}
