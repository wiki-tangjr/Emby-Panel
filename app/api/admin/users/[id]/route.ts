import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { uhdClient } from '@/lib/uhd';
import { decryptCredential, encryptCredential } from '@/lib/credential-vault';
import { deleteUserWithRetention } from '@/lib/user-retention';
import {
  assertInviterAssignment,
  normalizeInviterId,
  ReferralAssignmentError,
  validateInviterAssignment,
} from '@/lib/referral-assignment';
import { withWriteRetry } from '@/lib/db-transaction';
import bcrypt from 'bcryptjs';

function clampInteger(value: unknown, min: number, max: number) {
  if (value === undefined || value === null || value === '') return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.min(max, Math.max(min, Math.trunc(numeric)));
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: idStr } = await params;
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const id = parseInt(idStr);
  if (isNaN(id)) {
    return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
  }

  try {
    const user = await prisma.user.findUnique({ 
        where: { id },
        include: { 
            inviteCodes: true,
            invitedBy: {
                select: { id: true, username: true }
            }
        }
    });
    
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Try to sync with upstream to get fresh traffic data
    let trafficLimit = user.trafficLimit || 0;
    let trafficUsed = user.trafficUsed || 0;
    let expireAt = user.expireDate ? user.expireDate.toISOString() : null;

    if (user.uhdMemberId) {
        try {
            // Use same logic as sync
            let uhdUser = null;
            let uhdRes = await uhdClient.getMembers(1, 100, user.username);
            if (uhdRes.data?.list) {
                uhdUser = uhdRes.data.list.find((u: any) => u.name === user.username);
                if (!uhdUser) {
                    uhdUser = uhdRes.data.list.find((u: any) => u.name.toLowerCase() === user.username.toLowerCase());
                }
            }
            if (!uhdUser) {
                uhdRes = await uhdClient.getMembers(1, 100, undefined, user.uhdMemberId);
                if (uhdRes.data?.list) {
                    uhdUser = uhdRes.data.list.find((u: any) => String(u.id) === String(user.uhdMemberId));
                }
            }

            if (uhdUser) {
                const updates: any = {};

                if (uhdUser.trafficLimit != null) {
                    trafficLimit = uhdUser.trafficLimit;
                    updates.trafficLimit = trafficLimit;
                }
                
                if (uhdUser.trafficUsed != null) {
                    trafficUsed = uhdUser.trafficUsed;
                    updates.trafficUsed = trafficUsed;
                }

                if (uhdUser.expireAt) {
                    expireAt = uhdUser.expireAt;
                    updates.expireDate = new Date(uhdUser.expireAt);
                }
                
                // Update local DB asynchronously (fire and forget)
                // Or synchronously if we want to ensure consistency
                if (Object.keys(updates).length > 0) {
                    await prisma.user.update({
                        where: { id },
                        data: updates
                    });
                }
            }
        } catch (e) {
            console.warn(`Failed to fetch fresh upstream data for user ${user.username}:`, e);
        }
    }

    // Never spread the Prisma row: it contains the bcrypt hash, the encrypted
    // recovery credential and the TOTP secret.
    const {
        password: _password,
        plainPassword: _plainPassword,
        totpSecret: _totpSecret,
        ...safeUser
    } = user as any;

    return NextResponse.json({
        ...safeUser,
        hasRecoverablePassword: Boolean(user.plainPassword),
        trafficLimit,
        trafficUsed,
        expireAt,
        inviter: user.invitedBy,
        inviteCode: user.inviteCodes?.[0]?.code || ''
    });

  } catch (error: any) {
    console.error('Get user error:', error);
    return NextResponse.json({ error: '获取用户失败' }, { status: 500 });
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: idStr } = await params;
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const id = Number.parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id },
      include: { inviteCodes: true, invitedBy: true },
    });
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const body = await req.json();
    const {
      days, trafficLimit, trafficUsed, password, username,
      email, balance, commissionBalance, createdAt, inviterId, inviteCode, expireDate, note,
      bindInviteCode, admin_role,
    } = body;

    let requestedAdminRole: string | null | undefined;
    if (admin_role !== undefined) {
      if (admin_role !== 'media' && admin_role !== 'super' && admin_role !== null) {
        return NextResponse.json({ error: '无效参数' }, { status: 400 });
      }
      requestedAdminRole = admin_role;
    }

    if (inviteCode !== undefined) {
      if (!inviteCode || !/^[A-Z0-9]{6}$/.test(inviteCode)) {
        return NextResponse.json({ error: '邀请码格式错误：必须为6位大写字母或数字' }, { status: 400 });
      }
      const conflict = await prisma.inviteCode.findUnique({ where: { code: inviteCode } });
      if (conflict && conflict.ownerId !== user.id) {
        return NextResponse.json({ error: '邀请码已存在' }, { status: 400 });
      }
    }

    let finalInviterId: number | null | undefined = inviterId;
    if (!finalInviterId && bindInviteCode) {
      const inviter = await prisma.inviteCode.findUnique({
        where: { code: bindInviteCode },
        select: { ownerId: true },
      });
      if (inviter) {
        finalInviterId = inviter.ownerId;
      } else {
        const userInviter = await prisma.user.findFirst({ where: { username: bindInviteCode } });
        if (!userInviter) {
          return NextResponse.json({ error: '无效的绑定邀请码' }, { status: 400 });
        }
        finalInviterId = userInviter.id;
      }
    }
    const normalizedInviter = normalizeInviterId(finalInviterId);
    if (normalizedInviter.error) {
      return NextResponse.json({ error: normalizedInviter.error }, { status: 400 });
    }
    finalInviterId = normalizedInviter.id;
    if (normalizedInviter.provided && finalInviterId !== null && finalInviterId !== undefined) {
      const referralError = await validateInviterAssignment(prisma, user.id, finalInviterId);
      if (referralError) {
        return NextResponse.json({ error: referralError }, { status: 400 });
      }
    }

    const normalizedUsername = username === undefined ? user.username : String(username).trim();
    const isUsernameChanged = normalizedUsername !== user.username;
    const isPasswordChanged = typeof password === 'string' && password.length > 0;
    const oldRecoverablePassword = decryptCredential(user.plainPassword);
    const effectivePassword = isPasswordChanged ? String(password) : oldRecoverablePassword;

    if (isUsernameChanged && (normalizedUsername.length < 3 || normalizedUsername.length > 16)) {
      return NextResponse.json({ error: '用户名长度必须在 3-16 个字符之间' }, { status: 400 });
    }
    if (isPasswordChanged && (String(password).length < 8 || String(password).length > 32)) {
      return NextResponse.json({ error: 'Password length must be between 8 and 32 characters' }, { status: 400 });
    }
    if (isUsernameChanged && !effectivePassword) {
      return NextResponse.json({ error: 'Cannot update username: Original password not found. Please provide a new password.' }, { status: 400 });
    }

    if (isUsernameChanged) {
      const localConflict = await prisma.user.findFirst({
        where: { username: normalizedUsername, id: { not: user.id } },
        select: { id: true },
      });
      if (localConflict) {
        return NextResponse.json({ error: `用户名 "${normalizedUsername}" 已被使用` }, { status: 400 });
      }

      let upstreamConflict = false;
      try {
        const upstreamList = await uhdClient.getMembers(1, 100, normalizedUsername);
        upstreamConflict = Boolean(upstreamList.data?.list?.some((member: any) => member.name === normalizedUsername));
      } catch (error) {
        console.error('Failed to check upstream username:', error);
        return NextResponse.json({ error: '连接上游服务器失败，未修改用户。' }, { status: 502 });
      }
      if (upstreamConflict) {
        return NextResponse.json({ error: `用户名 "${normalizedUsername}" 在上游已存在，无法使用` }, { status: 400 });
      }
    }

    const localUpdateData: Record<string, any> = {};
    if (isUsernameChanged) localUpdateData.username = normalizedUsername;
    if (email !== undefined) localUpdateData.email = email || null;
    if (requestedAdminRole !== undefined) {
      if (requestedAdminRole === 'media') {
        localUpdateData.role = 'admin';
        localUpdateData.adminRole = 'media';
      } else if (requestedAdminRole === 'super') {
        localUpdateData.role = 'admin';
        localUpdateData.adminRole = 'super';
      } else {
        localUpdateData.adminRole = null;
      }
    }
    if (balance !== undefined) localUpdateData.balance = Number(balance);
    if (commissionBalance !== undefined) localUpdateData.commissionBalance = Number(commissionBalance);
    if (createdAt !== undefined) localUpdateData.createdAt = new Date(createdAt);
    if (finalInviterId !== undefined) localUpdateData.inviterId = finalInviterId ? finalInviterId : null;
    if (note !== undefined) localUpdateData.note = note;

    const explicitExpireDate = expireDate ? new Date(expireDate) : null;
    if (explicitExpireDate && !Number.isNaN(explicitExpireDate.getTime())) {
      localUpdateData.expireDate = explicitExpireDate;
    } else if (days !== undefined) {
      const daysDiff = Number.parseInt(String(days), 10);
      if (Number.isFinite(daysDiff) && daysDiff !== 0) {
        const base = user.expireDate && user.expireDate > new Date() ? user.expireDate : new Date();
        const newExpireDate = new Date(base);
        newExpireDate.setDate(newExpireDate.getDate() + daysDiff);
        localUpdateData.expireDate = newExpireDate;
      }
    }

    const limit = clampInteger(trafficLimit, 1, 4096);
    if (limit !== null) localUpdateData.trafficLimit = limit;
    const used = clampInteger(trafficUsed, 0, 4096000);
    if (used !== null) localUpdateData.trafficUsed = used;

    if (isPasswordChanged) {
      const passwordValue = String(password);
      if (user.uhdMemberId) {
        await uhdClient.updateMember(user.uhdMemberId, { password: passwordValue });
      }
      localUpdateData.password = await bcrypt.hash(passwordValue, 10);
      localUpdateData.plainPassword = encryptCredential(passwordValue);
      localUpdateData.sessionsInvalidBefore = new Date();
    }

    if (isUsernameChanged) {
      const upstreamId = user.uhdMemberId ? String(user.uhdMemberId) : null;
      let remoteMember: any = null;
      if (upstreamId) {
        try {
          const byId = await uhdClient.getMembers(1, 100, undefined, upstreamId);
          remoteMember = byId.data?.list?.find((member: any) => String(member.id) === upstreamId) || null;
        } catch (error) {
          console.error('Failed to read upstream member before rename:', error);
          return NextResponse.json({ error: '连接上游服务器失败，未修改用户。' }, { status: 502 });
        }
      }

      const targetExpireDate = localUpdateData.expireDate instanceof Date
        ? localUpdateData.expireDate
        : remoteMember?.expireAt
          ? new Date(remoteMember.expireAt)
          : user.expireDate;
      const targetTrafficLimit = limit ?? remoteMember?.trafficLimit ?? user.trafficLimit ?? 100;
      const targetTrafficUsed = used ?? remoteMember?.trafficUsed ?? user.trafficUsed ?? 0;
      const targetRenewDay = remoteMember?.renew_day ?? user.trafficResetDay ?? undefined;
      const targetStreamLimit = remoteMember?.activeVideoDeliveryLimit ?? user.activeVideoDeliveryLimit ?? undefined;

      const newUhdId = await (async () => {
        if (upstreamId) {
          try {
            await uhdClient.deleteMember(upstreamId);
          } catch (error: any) {
            if (error?.response?.status !== 404) {
              console.error('Failed to delete old upstream member during rename:', error);
              throw new Error('上游原账号删除失败，本地数据未修改');
            }
          }
        }

        try {
          const createRes = await uhdClient.createMember({
            name: normalizedUsername,
            password: effectivePassword as string,
            expireAt: targetExpireDate || undefined,
            trafficLimit: targetTrafficLimit,
            renewDay: targetRenewDay,
            activeVideoDeliveryLimit: targetStreamLimit,
          });
          const createdId = createRes.data?.id || createRes.id || createRes.data?.memberId || createRes.memberId;
          if (!createdId) throw new Error('上游未返回新成员 ID');
          return String(createdId);
        } catch (createError) {
          console.error('Failed to rebuild upstream member during rename:', createError);
          if (upstreamId && oldRecoverablePassword) {
            try {
              await uhdClient.createMember({
                name: user.username,
                password: oldRecoverablePassword,
                expireAt: user.expireDate || undefined,
                trafficLimit: user.trafficLimit ?? 100,
                renewDay: user.trafficResetDay ?? undefined,
                activeVideoDeliveryLimit: user.activeVideoDeliveryLimit ?? undefined,
              });
              console.warn('Old upstream member was restored after rename failure');
            } catch (restoreError) {
              console.error('Failed to restore old upstream member after rename failure:', restoreError);
            }
          }
          throw new Error('上游账号重建失败，本地数据未修改');
        }
      })();

      if (targetTrafficUsed > 0 || targetRenewDay != null || targetStreamLimit != null) {
        try {
          await uhdClient.updateMember(newUhdId, {
            trafficUsed: targetTrafficUsed,
            renewDay: targetRenewDay,
            activeVideoDeliveryLimit: targetStreamLimit,
          });
        } catch (error) {
          // The upstream account already has the right identity and limits. A
          // usage-detail retry must not leave the local row pointing at the old
          // (already deleted) member id.
          console.error('Failed to restore upstream member usage after rename:', error);
        }
      }

      localUpdateData.uhdMemberId = newUhdId;
      localUpdateData.expireDate = targetExpireDate || user.expireDate;
      localUpdateData.trafficLimit = targetTrafficLimit;
      localUpdateData.trafficUsed = targetTrafficUsed;
    } else {
      const upstreamUpdate: Record<string, any> = {};
      if (limit !== null) upstreamUpdate.trafficLimit = limit;
      if (used !== null) upstreamUpdate.trafficUsed = used;
      if (explicitExpireDate) upstreamUpdate.expireAt = explicitExpireDate;
      else if (localUpdateData.expireDate instanceof Date && days !== undefined) upstreamUpdate.days = Number.parseInt(String(days), 10);

      if (user.uhdMemberId && Object.keys(upstreamUpdate).length > 0) {
        await uhdClient.updateMember(user.uhdMemberId, upstreamUpdate);
      }
    }

    try {
      await withWriteRetry(async (tx) => {
        if (normalizedInviter.provided && finalInviterId !== null && finalInviterId !== undefined) {
          await assertInviterAssignment(tx, user.id, finalInviterId);
        }
        if (Object.keys(localUpdateData).length > 0) {
          await tx.user.update({ where: { id: user.id }, data: localUpdateData });
        }
        if (inviteCode !== undefined) {
          const existingCode = await tx.inviteCode.findFirst({ where: { ownerId: user.id } });
          if (existingCode) {
            await tx.inviteCode.update({ where: { id: existingCode.id }, data: { code: inviteCode } });
          } else if (inviteCode) {
            await tx.inviteCode.create({ data: { code: inviteCode, ownerId: user.id, uses: 0 } });
          }
        }
      });
    } catch (error) {
      if (error instanceof ReferralAssignmentError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      if (isUsernameChanged && localUpdateData.uhdMemberId && oldRecoverablePassword) {
        try {
          await uhdClient.deleteMember(String(localUpdateData.uhdMemberId));
          await uhdClient.createMember({
            name: user.username,
            password: oldRecoverablePassword,
            expireAt: user.expireDate || undefined,
            trafficLimit: user.trafficLimit ?? 100,
            renewDay: user.trafficResetDay ?? undefined,
            activeVideoDeliveryLimit: user.activeVideoDeliveryLimit ?? undefined,
          });
        } catch (rollbackError) {
          console.error('Failed to roll back upstream rename after local update error:', rollbackError);
        }
      }
      throw error;
    }

    return NextResponse.json({ success: true, id: user.id });
  } catch (error: any) {
    console.error('Update user error:', error);
    return NextResponse.json({ error: '更新用户失败' }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: idStr } = await params;
  const id = parseInt(idStr);

  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  if (isNaN(id)) {
    return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
  }

  try {
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    await deleteUserWithRetention({
      userId: id,
      actorId: Number(auth.actor.id),
      reason: 'admin_user_delete',
      upstreamDelete: user.uhdMemberId
        ? async () => {
            try {
              await uhdClient.deleteMember(user.uhdMemberId!);
            } catch (error: any) {
              if (error?.response?.status !== 404) throw error;
            }
          }
        : undefined,
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Delete user error:', error);
    return NextResponse.json({ error: '删除用户失败' }, { status: 500 });
  }
}
