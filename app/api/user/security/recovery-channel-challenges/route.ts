import { NextResponse } from 'next/server';

import {
  challengeSentMessage,
  isClientChallengePurpose,
  issueSecurityChallenge,
} from '@/lib/security-challenge';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

/**
 * Issue a one-off recovery-channel code for a logged-in sensitive action,
 * mirroring upstream `POST /users/me/security/recovery-channel-challenges`
 * with body `{ channel, purpose }`.
 *
 * This is deliberately separate from the flow wizard's `send-code`: the Passkey
 * removal dialog has no `flow_id`, and a code minted for `passkey_unbind` must
 * never unlock `passkey_recovery` (the branch that revokes every session).
 *
 * Only purposes upstream lets a client name are accepted here. The TOTP binding
 * dialog uses `authenticator-challenges` instead, where the purpose is pinned
 * server-side.
 */
export async function POST(request: Request) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const body = await readJsonBody(request);
    const purpose = body.purpose ? String(body.purpose) : '';
    if (!isClientChallengePurpose(purpose)) {
      return NextResponse.json({ error: '无效参数' }, { status: 400 });
    }
    const challenge = await issueSecurityChallenge(session.id, {
      channel: body.channel ? String(body.channel) : undefined,
      purpose,
    });
    return NextResponse.json({ ok: true, data: { ...challenge, message: challengeSentMessage(challenge.channel) } });
  } catch (error) {
    return flowError(error, '恢复渠道验证码发送失败');
  }
}
