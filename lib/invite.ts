import { prisma } from '@/lib/prisma';

/**
 * Generate a random 6-character invite code (uppercase letters + numbers).
 * Ensures uniqueness in the database.
 */
export async function generateInviteCode(): Promise<string> {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  let isUnique = false;

  while (!isUnique) {
    code = '';
    // Generate 6 random characters
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }

    // Ensure at least one letter and one number for complexity
    if (!/[A-Z]/.test(code) || !/[0-9]/.test(code)) {
        continue;
    }

    // Check uniqueness
    const existing = await prisma.inviteCode.findUnique({
      where: { code },
    });

    if (!existing) {
      isUnique = true;
    }
  }

  return code;
}
