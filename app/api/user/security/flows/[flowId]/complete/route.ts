import { NextResponse } from 'next/server';

import { revokeUserSessions } from '@/lib/auth';
import { refreshSessionCookie } from '@/lib/cookie-policy';
import { clientIp } from '@/lib/sessions';
import { prisma } from '@/lib/prisma';
import { completeFlow } from '@/lib/security-flow';
import { recordSecurityEvent } from '@/lib/webauthn';
import { flowError, readJsonBody, requireFlowUser, UNAUTHORIZED } from '@/lib/security-flow-routes';

type Params = { params: Promise<{ flowId: string }> };

/**
 * Step 3: apply the change on a fully verified flow. `new_password` finishes a
 * password change; `code` redeems the new-address proof during an email rebind.
 *
 * A password change revokes every other credential, exactly as the dialog
 * promises (「修改成功后，其他网页和媒体客户端会话将被撤销」). Revocation is a
 * watermark bump, so this request's own cookie would die with them - the token
 * is therefore re-signed afterwards and the caller stays logged in on the device
 * that made the change.
 */
export async function POST(request: Request, { params }: Params) {
  const session = await requireFlowUser();
  if (!session) return UNAUTHORIZED;

  try {
    const [{ flowId }, body] = await Promise.all([params, readJsonBody(request)]);
    const data = await completeFlow(session.id, flowId, {
      new_password: typeof body.new_password === 'string' ? body.new_password : undefined,
      code: typeof body.code === 'string' ? body.code : undefined,
      challenge_id: typeof body.challenge_id === 'string' ? body.challenge_id : undefined,
    });

    if (data.purpose === 'password_change') {
      const user = await prisma.user.findUnique({
        where: { id: session.id },
        select: { id: true, username: true, role: true },
      });
      if (!user) return UNAUTHORIZED;
      await revokeUserSessions(user.id);
      await recordSecurityEvent({
        userId: user.id,
        action: 'password_change',
        detail: 'via=security_flow;sessions_revoked=true',
        ip: clientIp(request),
        userAgent: request.headers.get('user-agent'),
      });
      await refreshSessionCookie(request, { id: user.id, username: user.username, role: user.role });
    }

    return NextResponse.json({ ok: true, data });
  } catch (error) {
    return flowError(error, '操作提交失败');
  }
}
