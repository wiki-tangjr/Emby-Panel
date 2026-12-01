/**
 * Fail closed before a mail E2E can send to anything outside its local fixture.
 * The product server and the E2E process must receive the same SMTP_* variables.
 * `PANEL_SERVER_NODE_ENV=production` prevents the legacy development spool path
 * from being mistakenly treated as a valid production test sink.
 */
export function inspectMailTestSink(readSetting, env = process.env) {
  const db = (key) => String(readSetting(key) ?? '').trim();
  const effectiveHost = db('smtp_host') || String(env.SMTP_HOST ?? '').trim();
  const capture = env.PANEL_SMTP_CAPTURE === '1';

  if (capture) {
    const keys = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'smtp_encryption'];
    const dbOverrides = keys.filter((key) => db(key));
    const port = Number(env.SMTP_PORT);
    const safe = dbOverrides.length === 0
      && env.SMTP_HOST === '127.0.0.1'
      && Number.isInteger(port) && port >= 1024 && port <= 65535
      && Boolean(env.SMTP_USER && env.SMTP_PASS && env.SMTP_FROM)
      && env.SMTP_ENCRYPTION === 'none'
      && env.MAIL_SPOOL !== '1';
    return {
      safe, mode: safe ? 'capture' : 'unsafe',
      detail: safe ? `local capture 127.0.0.1:${port}` : 'local capture configuration invalid or database SMTP override present',
    };
  }

  const safe = !effectiveHost
    && env.NODE_ENV !== 'production'
    && env.PANEL_SERVER_NODE_ENV !== 'production'
    && env.MAIL_SPOOL !== '1';
  return {
    safe, mode: safe ? 'spool' : 'unsafe',
    detail: safe ? 'development-only spool' : 'no safe local mail sink; refusing to send',
  };
}
