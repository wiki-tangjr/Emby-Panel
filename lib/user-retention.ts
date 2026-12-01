import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { prisma } from '@/lib/prisma';

const RETENTION_DIR = path.join(process.cwd(), 'backups', 'user-retention');
const SNAPSHOT_VERSION = 1;

export type UserDeletionReason =
  | 'admin_user_delete'
  | 'admin_bulk_delete'
  | 'team_member_delete'
  | 'agent_member_delete';

export type UserRetentionReference = {
  file: string;
  path: string;
  sha256: string;
  createdAt: string;
  counts: Record<string, number>;
};

function jsonReplacer(_key: string, value: unknown) {
  return typeof value === 'bigint' ? value.toString() : value;
}

function sanitizeFilenamePart(value: string) {
  const sanitized = value.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return (sanitized || 'user').slice(0, 48);
}

function safeUser(user: any) {
  return {
    id: user.id,
    username: user.username,
    uhdMemberId: user.uhdMemberId,
    email: user.email,
    role: user.role,
    adminRole: user.adminRole,
    note: user.note,
    planId: user.planId,
    balance: user.balance,
    commissionBalance: user.commissionBalance,
    autoRenew: user.autoRenew,
    cancelledAt: user.cancelledAt,
    trafficUsed: user.trafficUsed,
    trafficLimit: user.trafficLimit,
    expireDate: user.expireDate,
    inviterId: user.inviterId,
    createdAt: user.createdAt,
    agentDiscount: user.agentDiscount,
    commissionRate: user.commissionRate,
    agentPlanPrices: user.agentPlanPrices,
    telegramId: user.telegramId,
    trafficResetDay: user.trafficResetDay,
    activeVideoDeliveryLimit: user.activeVideoDeliveryLimit,
    allowDownload: user.allowDownload,
    teamName: user.teamName,
    lastSyncAt: user.lastSyncAt,
    sessionsInvalidBefore: user.sessionsInvalidBefore,
    totpEnabledAt: user.totpEnabledAt,
    updatedAt: user.updatedAt,
  };
}

/**
 * Persist the customer-owned copy before a destructive account operation.
 *
 * Upstream deliberately does not retain customer data, so the local database is
 * the only authoritative copy. The snapshot is assembled in one read
 * transaction, written to a unique 0600 temporary file, checked, and then
 * atomically renamed. Secrets and credentials are intentionally omitted.
 */
export async function archiveUserBeforeDeletion(
  userId: number,
  actorId: number | null,
  reason: UserDeletionReason,
): Promise<UserRetentionReference> {
  const payload = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error('User not found');

    const orders = await tx.order.findMany({ where: { userId }, orderBy: { id: 'asc' } });
    const orderIds = orders.map((order) => order.id);
    const [paymentLogs, tickets, inviteCodes, couponUsages, redeemCodes, commissionsEarned, commissionsGiven] =
      await Promise.all([
        orderIds.length
          ? tx.paymentLog.findMany({ where: { orderId: { in: orderIds } }, orderBy: { id: 'asc' } })
          : Promise.resolve([]),
        tx.ticket.findMany({
          where: { userId },
          include: { messages: { orderBy: { id: 'asc' } } },
          orderBy: { id: 'asc' },
        }),
        tx.inviteCode.findMany({ where: { ownerId: userId }, orderBy: { id: 'asc' } }),
        tx.couponUsage.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
        tx.redeemCode.findMany({
          where: orderIds.length
            ? { OR: [{ usedBy: userId }, { orderId: { in: orderIds } }] }
            : { usedBy: userId },
          orderBy: { id: 'asc' },
        }),
        tx.commissionLog.findMany({ where: { inviterId: userId }, orderBy: { id: 'asc' } }),
        tx.commissionLog.findMany({ where: { inviteeId: userId }, orderBy: { id: 'asc' } }),
      ]);

    const [withdrawals, notifyLogs, sessions, passkeys, speedTests, mediaFavorites, playbackStates, securityEvents, mediaRequests] =
      await Promise.all([
        tx.withdrawRequest.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
        tx.notifyLog.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
        tx.session.findMany({
          where: { userId },
          select: {
            id: true,
            credentialType: true,
            deviceName: true,
            ip: true,
            locked: true,
            lastActiveAt: true,
            expiresAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        tx.passkey.findMany({
          where: { userId },
          select: {
            id: true,
            name: true,
            counter: true,
            transports: true,
            aaguid: true,
            deviceType: true,
            backedUp: true,
            lastUsedAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        tx.speedTestSession.findMany({
          where: { userId },
          select: {
            id: true,
            lineId: true,
            sizeMib: true,
            status: true,
            peakMbps: true,
            averageMbps: true,
            elapsedMs: true,
            sampleCount: true,
            serverBytes: true,
            ip: true,
            userAgent: true,
            reportedAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        tx.mediaFavorite.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
        tx.mediaPlaybackState.findMany({ where: { userId }, orderBy: { updatedAt: 'asc' } }),
        tx.securityEvent.findMany({
          where: { userId },
          select: {
            id: true,
            actorId: true,
            actorKind: true,
            action: true,
            reason: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        tx.mediaRequestItem.findMany({
          where: { userId },
          include: { topic: true, records: { orderBy: { createdAt: 'asc' } } },
          orderBy: { createdAt: 'asc' },
        }),
      ]);

    const [securityFlows, telegramBindTokens, recoveryChallenges, securityChallenges, webauthnCeremonies] =
      await Promise.all([
        tx.securityFlow.findMany({
          where: { userId },
          select: { id: true, purpose: true, step: true, channel: true, expiresAt: true, createdAt: true, updatedAt: true },
          orderBy: { createdAt: 'asc' },
        }),
        tx.telegramBindToken.findMany({
          where: { userId },
          select: { id: true, chatId: true, consumedAt: true, expiresAt: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
        tx.recoveryChallenge.findMany({
          where: { userId },
          select: { id: true, username: true, email: true, expiresAt: true, attempts: true, consumedAt: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
        tx.securityChallenge.findMany({
          where: { userId },
          select: { id: true, channel: true, purpose: true, target: true, expiresAt: true, attempts: true, consumedAt: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
        tx.webAuthnCeremony.findMany({
          where: { userId },
          select: { id: true, kind: true, purpose: true, passkeyId: true, expiresAt: true, consumedAt: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
      ]);

    const counts = {
      orders: orders.length,
      paymentLogs: paymentLogs.length,
      tickets: tickets.length,
      ticketMessages: tickets.reduce((sum, ticket) => sum + ticket.messages.length, 0),
      inviteCodes: inviteCodes.length,
      couponUsages: couponUsages.length,
      redeemCodes: redeemCodes.length,
      commissionsEarned: commissionsEarned.length,
      commissionsGiven: commissionsGiven.length,
      withdrawals: withdrawals.length,
      notifyLogs: notifyLogs.length,
      sessions: sessions.length,
      passkeys: passkeys.length,
      speedTests: speedTests.length,
      mediaFavorites: mediaFavorites.length,
      playbackStates: playbackStates.length,
      securityEvents: securityEvents.length,
      mediaRequests: mediaRequests.length,
      securityFlows: securityFlows.length,
      telegramBindTokens: telegramBindTokens.length,
      recoveryChallenges: recoveryChallenges.length,
      securityChallenges: securityChallenges.length,
      webauthnCeremonies: webauthnCeremonies.length,
    };

    return {
      version: SNAPSHOT_VERSION,
      kind: 'user-deletion-retention',
      createdAt: new Date().toISOString(),
      userId,
      username: user.username,
      actorId,
      reason,
      user: safeUser(user),
      orders,
      paymentLogs,
      tickets,
      inviteCodes,
      couponUsages,
      redeemCodes,
      commissionsEarned,
      commissionsGiven,
      withdrawals,
      notifyLogs,
      sessions,
      passkeys,
      speedTests,
      mediaFavorites,
      playbackStates,
      securityEvents,
      mediaRequests,
      securityFlows,
      telegramBindTokens,
      recoveryChallenges,
      securityChallenges,
      webauthnCeremonies,
      counts,
    };
  }, { timeout: 20_000 });

  const body = JSON.stringify(payload, jsonReplacer, 2);
  const sha256 = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  const stamp = payload.createdAt.replace(/[:.]/g, '-');
  const base = `user-${userId}-${sanitizeFilenamePart(payload.username)}-${stamp}-${crypto.randomBytes(4).toString('hex')}`;
  const file = `${base}.json`;
  const finalPath = path.join(RETENTION_DIR, file);
  const tempPath = `${finalPath}.tmp`;
  const contents = `${JSON.stringify({ ...payload, snapshotSha256: sha256 }, jsonReplacer, 2)}\n`;

  fs.mkdirSync(RETENTION_DIR, { recursive: true, mode: 0o700 });
  // mkdir mode only applies when the directory is first created. Tighten an
  // older permissive directory too, so the immutable customer snapshots cannot
  // become readable because of a pre-existing 0755 parent.
  fs.chmodSync(RETENTION_DIR, 0o700);
  try {
    fs.writeFileSync(tempPath, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    const parsed = JSON.parse(fs.readFileSync(tempPath, 'utf8'));
    if (parsed.snapshotSha256 !== sha256 || parsed.userId !== userId) {
      throw new Error('Retention snapshot verification failed');
    }
    fs.renameSync(tempPath, finalPath);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {}
    throw error;
  }

  return { file, path: finalPath, sha256, createdAt: payload.createdAt, counts: payload.counts };
}

/**
 * Archive first, then remove the local account and its private runtime rows in
 * one transaction. SecurityEvent has no foreign key and is deliberately kept;
 * it records that the deletion was retained and where the immutable copy lives.
 */
export async function deleteUserWithRetention(input: {
  userId: number;
  actorId: number | null;
  reason: UserDeletionReason;
  /**
   * Best-effort remote teardown. It runs only after the immutable snapshot has
   * been written and verified, so a remote failure can never make the local
   * customer record unrecoverable.
   *
   * `strictUpstream` opts out of that best-effort behaviour: the upstream error
   * is rethrown instead of logged, and the local row is left untouched. Team /
   * member deletion needs this because the local mirror is the only handle on a
   * still-live upstream account -- swallowing the failure there deletes our map
   * row and strands an upstream member nobody can reach from the panel again
   * (2026-09-22: `DELETE /api/members/:id` returned 200 while the stub upstream
   * refused, and the local member row was gone).
   */
  upstreamDelete?: () => Promise<void>;
  /** Rethrow upstream deletion failures instead of deferring them. */
  strictUpstream?: boolean;
}) {
  const { userId, actorId, reason, upstreamDelete, strictUpstream = false } = input;
  const snapshot = await archiveUserBeforeDeletion(userId, actorId, reason);

  if (upstreamDelete) {
    try {
      await upstreamDelete();
    } catch (error) {
      if (strictUpstream) throw error;
      // Upstream is not the retention authority. Keep the local row and the
      // snapshot flow moving so the customer record remains recoverable even
      // while the remote account is reconciled later.
      console.error('Upstream deletion deferred after retention snapshot:', error);
    }
  }

  try {
    await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) throw new Error('User not found');

      const orders = await tx.order.findMany({ where: { userId }, select: { id: true } });
      const orderIds = orders.map((order) => order.id);

      await tx.securityEvent.create({
        data: {
          id: crypto.randomUUID(),
          userId,
          actorId,
          actorKind: 'admin',
          action: 'user_deleted_retained',
          reason,
          detail: JSON.stringify({ snapshot: snapshot.file, sha256: snapshot.sha256, counts: snapshot.counts }),
          status: 'ok',
        },
      });

      await tx.securityFlow.deleteMany({ where: { userId } });
      await tx.telegramBindToken.deleteMany({ where: { userId } });
      await tx.recoveryChallenge.deleteMany({ where: { userId } });
      await tx.securityChallenge.deleteMany({ where: { userId } });
      await tx.webAuthnCeremony.deleteMany({ where: { userId } });
      if (user.email) await tx.verificationCode.deleteMany({ where: { email: user.email } });
      await tx.authThrottle.deleteMany({ where: { id: `login:${user.username}` } });

      await tx.session.deleteMany({ where: { userId } });
      await tx.passkey.deleteMany({ where: { userId } });
      await tx.speedTestSession.deleteMany({ where: { userId } });
      await tx.mediaFavorite.deleteMany({ where: { userId } });
      await tx.mediaPlaybackState.deleteMany({ where: { userId } });
      await tx.notifyLog.deleteMany({ where: { userId } });
      await tx.withdrawRequest.deleteMany({ where: { userId } });
      await tx.commissionLog.deleteMany({ where: { OR: [{ inviterId: userId }, { inviteeId: userId }] } });
      await tx.order.deleteMany({ where: { userId } });
      if (orderIds.length) await tx.paymentLog.deleteMany({ where: { orderId: { in: orderIds } } });
      await tx.ticket.deleteMany({ where: { userId } });
      await tx.couponUsage.deleteMany({ where: { userId } });
      await tx.inviteCode.deleteMany({ where: { ownerId: userId } });

      const mediaRequests = await tx.mediaRequestItem.findMany({
        where: { userId },
        select: { id: true, topicId: true },
      });
      if (mediaRequests.length) {
        await tx.mediaRequestItem.deleteMany({ where: { id: { in: mediaRequests.map((item) => item.id) } } });
        await tx.mediaRequestTopic.deleteMany({
          where: {
            id: { in: [...new Set(mediaRequests.map((item) => item.topicId))] },
            items: { none: {} },
          },
        });
      }

      await tx.redeemCode.updateMany({ where: { usedBy: userId }, data: { usedBy: null } });
      if (orderIds.length) {
        await tx.redeemCode.updateMany({ where: { orderId: { in: orderIds } }, data: { orderId: null } });
      }
      await tx.user.updateMany({ where: { inviterId: userId }, data: { inviterId: null } });
      await tx.user.delete({ where: { id: userId } });
    }, { timeout: 20_000 });
  } catch (error) {
    // The snapshot is the customer-owned recovery copy. Never delete it after a
    // failed local transaction: the remote teardown may already have succeeded,
    // so removing the snapshot here would destroy the only surviving record.
    console.error('Local user cleanup failed after retention snapshot:', error);
    throw error;
  }

  return snapshot;
}
