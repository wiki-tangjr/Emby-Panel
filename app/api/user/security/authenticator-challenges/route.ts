import { NextResponse } from 'next/server';

import { challengeSentMessage, issueSecurityChallenge } from '@/lib/security-challenge';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

/**
 * Issue the recovery-channel code for the 「启用动态验证码」 dialog, mirroring
 * upstream `POST /users/me/security/authenticator-challenges` with body
 * `{ channel }` only.
 *
 * Upstream deliberately keeps this apart from `recovery-channel-challenges`:
 * the purpose is pinned to `authenticator_bind` here instead of coming from the
 * client, so a caller cannot ask for a binding code and spend it on a removal.
 */
export async function POST(request: Request) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const body = await readJsonBody(request);
    const challenge = await issueSecurityChallenge(session.id, {
      channel: body.channel ? String(body.channel) : undefined,
      purpose: 'authenticator_bind',
    });
    return NextResponse.json({ ok: true, data: { ...challenge, message: challengeSentMessage(challenge.channel) } });
  } catch (error) {
    return flowError(error, '恢复渠道验证码发送失败');
  }
}
