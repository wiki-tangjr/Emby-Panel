
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { createMember, getMembers } from '@/lib/uhd';
import { decryptCredential, encryptCredential } from '@/lib/credential-vault';
import bcrypt from 'bcryptjs';

export async function POST(req: NextRequest) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const body = await req.json();
    const users = Array.isArray(body) ? body : [body];

    if (users.length === 0) {
      return NextResponse.json({ message: '没有需要导入的用户', success: 0, skipped: 0 });
    }

    // Fetch existing data for checks
    const existingUsers = await prisma.user.findMany({
      select: { id: true, username: true, email: true }
    });
    const existingPlans = await prisma.plan.findMany({
      select: { id: true }
    });

    const existingUserIds = new Set(existingUsers.map(u => u.id));
    const existingUsernames = new Set(existingUsers.map(u => u.username));
    const existingEmails = new Set(existingUsers.map(u => u.email).filter(Boolean));
    const existingPlanIds = new Set(existingPlans.map(p => p.id));

    let successCount = 0;
    let skippedCount = 0;
    const errors: string[] = [];

    // Sort by ID to try to respect creation order
    users.sort((a: any, b: any) => (a.id || 0) - (b.id || 0));

    for (const user of users) {
      try {
        // Basic validation
        if (!user.username) {
            errors.push(`跳过用户 (缺少用户名): ${user.username || 'unknown'}`);
            skippedCount++;
            continue;
        }

        // Import payloads can come from an old plaintext backup or from a newer
        // export whose recovery value is already encrypted. Always decrypt for
        // the upstream call and re-encrypt before the local write.
        const recoverablePassword = decryptCredential(user.plainPassword);

        // Prepare data object
        // Try to sync with upstream (create or find)
        let uhdId = null;
        try {
            if (recoverablePassword) {
                 const expireAt = user.expireDate ? new Date(user.expireDate) : null;
                 const days = expireAt ? Math.max(1, Math.ceil((expireAt.getTime() - Date.now()) / (86400000))) : 30;
                 const traffic = Math.min(4096, Math.max(1, Number(user.trafficLimit) || 1));
                 
                 try {
                     const res = await createMember({
                         name: user.username,
                         password: recoverablePassword,
                         days: expireAt ? undefined : days,
                         expireAt: expireAt || undefined,
                         trafficLimit: traffic,
                     });
                     if (res.data?.id || res.id) {
                         uhdId = String(res.data?.id || res.id);
                     }
                 } catch (e: any) {
                     // Creation failed, likely exists. We'll try to find it below.
                 }
            }
            
            // If creation failed or didn't run, try to find by username to link existing
        if (!uhdId) {
            try {
                const findRes = await getMembers(1, 10, user.username);
                const list = findRes.data?.list || findRes.list || [];
                const found = list.find((u: any) => u.name === user.username);
                if (found) {
                    uhdId = String(found.id);
                }
            } catch (e) {
                // Ignore find error
            }
        }
        } catch (e) {
            console.warn(`Upstream sync process failed for ${user.username}`, e);
        }

        const isExistingUser = existingUserIds.has(user.id);
        if (!isExistingUser && !recoverablePassword) {
            errors.push(`跳过用户 ${user.username} (没有可恢复密码，无法创建本地账号)`);
            skippedCount++;
            continue;
        }

        const userData: any = {
            id: user.id,
            username: user.username,
            // Use the ID we got from upstream, or null
            uhdMemberId: uhdId,
            email: user.email || null, // Handle empty string
            role: user.role || 'user',
            note: user.note || null,
            planId: user.planId && existingPlanIds.has(user.planId) ? user.planId : null,
            balance: user.balance ? parseFloat(user.balance) : 0.0,
            commissionBalance: user.commissionBalance ? parseFloat(user.commissionBalance) : 0.0,
            trafficUsed: user.trafficUsed ? parseFloat(user.trafficUsed) : 0,
            trafficLimit: user.trafficLimit ? parseFloat(user.trafficLimit) : 0,
            expireDate: user.expireDate ? new Date(user.expireDate) : null,
            inviterId: null, // Set to null initially, update later
            createdAt: user.createdAt ? new Date(user.createdAt) : new Date(),
            // Prefer the recoverable credential from the export and regenerate
            // the one-way login hash. Legacy plaintext backups still work.
            // If an older backup omitted the recovery value, preserve any
            // credential already stored for an existing account instead of
            // overwriting it with null.
            ...(recoverablePassword
                ? {
                    password: await bcrypt.hash(recoverablePassword, 10),
                    plainPassword: encryptCredential(recoverablePassword),
                  }
                : {}),
            agentDiscount: user.agentDiscount ? parseFloat(user.agentDiscount) : null,
            agentPlanPrices: user.agentPlanPrices || null,
            telegramId: user.telegramId || null,
            trafficResetDay: user.trafficResetDay ? parseInt(user.trafficResetDay) : null,
            updatedAt: new Date(),
            inviteCodes: user.inviteCode ? {
                connectOrCreate: {
                    where: { code: user.inviteCode },
                    create: { code: user.inviteCode }
                }
            } : undefined
        };

        if (isExistingUser) {
            // Update existing user
            // We need to be careful about unique constraints (username, email)
            // If the user changed username in CSV to something that conflicts with ANOTHER user, this will fail.
            // But usually backup data is self-consistent.
            
            // Remove id from data for update
            const { id, ...updateData } = userData;
            
            await prisma.user.update({
                where: { id: user.id },
                data: updateData
            });
            successCount++;
        } else {
            // Create new user
            // Check conflicts first to avoid DB errors
            if (existingUsernames.has(user.username)) {
                errors.push(`跳过用户 ${user.username} (用户名已存在)`);
                skippedCount++;
                continue;
            }
            if (user.email && existingEmails.has(user.email)) {
                errors.push(`跳过用户 ${user.username} (邮箱 ${user.email} 已存在)`);
                skippedCount++;
                continue;
            }

            await prisma.user.create({
                data: userData
            });
            
            // Update local cache
            existingUserIds.add(user.id);
            existingUsernames.add(user.username);
            if (user.email) existingEmails.add(user.email);
            
            successCount++;
        }

      } catch (e: any) {
        console.error(`Failed to import user ${user.username}:`, e);
        errors.push(`导入用户 ${user.username} 失败`);
        skippedCount++; // Count as skipped/failed
      }
    }

    // Step 2: Update inviterId
    for (const user of users) {
        if (user.inviterId && existingUserIds.has(user.inviterId)) {
            try {
                // Only update if it changed? No, just update.
                await prisma.user.update({
                    where: { id: user.id },
                    data: { inviterId: user.inviterId }
                });
            } catch (e) {
                console.warn(`Failed to link inviter for ${user.username}`, e);
            }
        }
    }

    return NextResponse.json({
      success: true,
      count: successCount,
      skipped: skippedCount,
      errors: errors.length > 0 ? errors : undefined,
      message: `成功处理 ${successCount} 个用户 (包含更新)，跳过/失败 ${skippedCount} 个用户`
    });

  } catch (error: any) {
    console.error('Import users error:', error);
    return NextResponse.json({ error: '导入用户失败' }, { status: 500 });
  }
}
