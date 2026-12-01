/**
 * Error text that is safe to show to users or persist in operator-facing logs.
 *
 * Only explicit `PublicError` subclasses cross that boundary. Arbitrary errors
 * often contain Prisma details, SQLite paths or gateway response bodies, so the
 * fallback must be used for everything else.
 */
export class PublicError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = new.target.name;
    this.status = status;
  }
}

export function safeErrorDetail(error: unknown, fallback: string): string {
  if (error instanceof PublicError && error.message) return error.message;
  return fallback;
}

export const GENERIC_PAYMENT_NOTIFY_ERROR = '支付回调处理失败';
export const GENERIC_TELEGRAM_UNBIND_ERROR = 'Telegram 解绑失败，请稍后重试';
export const GENERIC_SQLITE_COMMAND_ERROR = 'SQLite command failed';
export const GENERIC_BACKUP_INTEGRITY_ERROR = 'Backup integrity check failed';
