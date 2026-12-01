import { PublicError } from '@/lib/safe-error';

/** A user-facing business failure that must not be reported as a server error. */
export class BusinessError extends PublicError {}
