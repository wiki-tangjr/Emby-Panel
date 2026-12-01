import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { clientIp } from '@/lib/sessions';
import { initiateTotp, isTotpEnabled } from '@/lib/totp-account';
import { flowError, readJsonBody } from '@/lib/security-flow-routes';
import { SecurityFlowError } from '@/lib/security-flow';
import { proveStandaloneIdentity, proveStandaloneRecovery } from '@/lib/standalone-proof';
import { recordSecurityEvent } from '@/lib/webauthn';

/**
 * Start (or restart) authenticator binding for the signed-in user, mirroring
 * upstream `/users/me/totp/initiate`: returns the base32 `secret` plus a
 * `qr_url` data URI the dialog renders directly.
 *
 * Upstream's 「启用动态验证码」 dialog proves *two* things before handing out a
 * secret - a recovery-channel code (`requireRecoveryProof()`) and the current
 * login (`requireLoginProof("base")`, i.e. password or a Passkey assertion,
 * plus a live code when an authenticator is already bound). Both are enforced
 * here so a hijacked cookie cannot rebind the authenticator and lock the real
 * owner out.
 */
export async function POST(request: Request) {
  const session = await getSession();
  // The seeded admin account has id 0, so never test `id` for truthiness.
  if (!session || session.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await readJsonBody(request);

    // Identity first, recovery second - the same order as 「添加 Telegram」 and
    // 「移除动态验证码」. Consuming the emailed code before checking the password
    // would burn it on every typo and force the user to wait for a new one.
    const { passkeyUsed } = await proveStandaloneIdentity(session.id, 'authenticator_bind', 'base', {
      password: str(body.password),
      totp_code: str(body.totp_code),
      reauthentication_token: str(body.reauthentication_token),
    });
    await proveStandaloneRecovery(session.id, 'authenticator_bind', {
      recovery_challenge_id: str(body.recovery_challenge_id),
      recovery_channel: str(body.recovery_channel),
      recovery_code: str(body.recovery_code),
    });

    if (await isTotpEnabled(session.id)) {
      throw new SecurityFlowError('动态验证码已启用，请先移除后再重新绑定');
    }

    const result = await initiateTotp(session.id);
    if (passkeyUsed) {
      await recordSecurityEvent({
        userId: session.id,
        action: 'totp_initiate_reauth',
        detail: 'purpose=authenticator_bind;method=passkey',
        ip: clientIp(request),
        userAgent: request.headers.get('user-agent'),
      });
    }
    // Upstream answers `{ ok, data: { secret, qr_url } }`; we also pass the raw
    // otpauth URL because our QR is drawn client-side from it.
    return NextResponse.json({
      ok: true,
      data: { secret: result.secret, qr_url: result.qr_url, otpauth_url: result.otpauth_url },
    });
  } catch (error) {
    return flowError(error, 'TOTP 初始化失败');
  }
}

function str(value: unknown) {
  return typeof value === 'string' ? value : '';
}
