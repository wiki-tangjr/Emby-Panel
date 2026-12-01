import type { Prisma } from '@prisma/client';

import { prisma } from '@/lib/prisma';

type ReferralDb = Prisma.TransactionClient | typeof prisma;

export type NormalizedInviterId =
  | { provided: false; id: undefined; error?: undefined }
  | { provided: true; id: number | null; error?: undefined }
  | { provided: true; id: undefined; error: string };

export class ReferralAssignmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReferralAssignmentError';
  }
}

/**
 * Admin forms use `null` to clear an inviter and a numeric id to bind one.
 * Keep malformed values out of Prisma so they produce a client error instead
 * of a foreign-key 500 (or an accidental `0`/fractional assignment).
 */
export function normalizeInviterId(value: unknown): NormalizedInviterId {
  if (value === undefined) return { provided: false, id: undefined };
  if (value === null || value === '') return { provided: true, id: null };

  const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return { provided: true, id: undefined, error: '无效的邀请人' };
  }
  return { provided: true, id: parsed };
}

/**
 * Return a stable client-facing error when a requested inviter would corrupt
 * the referral tree. The ancestor walk rejects self-links, descendant links
 * (which create a cycle), missing rows, and pre-existing loops in the chain.
 */
export async function validateInviterAssignment(
  db: ReferralDb,
  targetUserId: number,
  inviterId: number | null,
): Promise<string | null> {
  if (inviterId === null) return null;
  if (inviterId === targetUserId) return '不能将用户绑定为自己的邀请人';

  const seen = new Set<number>();
  let currentId: number | null = inviterId;
  while (currentId !== null) {
    if (currentId === targetUserId) return '不能将用户绑定到自己的下级用户';
    if (seen.has(currentId)) return '邀请关系存在循环';
    seen.add(currentId);

    const row: { id: number; inviterId: number | null } | null = await db.user.findUnique({
      where: { id: currentId },
      select: { id: true, inviterId: true },
    });
    if (!row) return '无效的邀请人';
    currentId = row.inviterId;
  }

  return null;
}

export async function assertInviterAssignment(
  db: ReferralDb,
  targetUserId: number,
  inviterId: number | null,
) {
  const error = await validateInviterAssignment(db, targetUserId, inviterId);
  if (error) throw new ReferralAssignmentError(error);
}
