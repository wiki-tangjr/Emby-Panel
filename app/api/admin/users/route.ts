
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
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
import * as fs from 'fs';
import * as path from 'path';

function clampInteger(value: unknown, min: number, max: number) {
  if (value === undefined || value === null || value === '') return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.min(max, Math.max(min, Math.trunc(numeric)));
}

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
      const { searchParams } = new URL(req.url);
      const rawPage = Number(searchParams.get('page') || '1');
      const rawPageSize = Number(searchParams.get('pageSize') || '10');
      // Public callers of this endpoint are the admin table and the inviter
      // picker (five rows). Keep the contract paginated: an unbounded/huge
      // pageSize turns one UI action into a full-table read. Bulk expiry uses
      // the dedicated /expired-ids projection instead.
      const page = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1;
      const pageSize = Number.isFinite(rawPageSize)
          ? Math.min(200, Math.max(1, Math.trunc(rawPageSize)))
          : 10;
      const query = searchParams.get('query') || '';
      const filter = searchParams.get('filter') || '';
      // Lifecycle segment horizon, in days, used by filter=expiring.
      const rawExpiringDays = parseInt(searchParams.get('expiringDays') || '7');
      const expiringDays = Number.isFinite(rawExpiringDays) ? Math.min(90, Math.max(1, rawExpiringDays)) : 7;
      // Support sortBy and order parameters
      const sortBy = searchParams.get('sortBy') || 'id';
      const sortOrder = searchParams.get('order') || 'desc';
      const orderDirection = sortOrder === 'asc' ? 'asc' : 'desc';

      console.log(`Fetching users with page=${page}, pageSize=${pageSize}, hasQuery=${query.length > 0}, filter="${filter}", sortBy="${sortBy}", order="${sortOrder}"`);

      // Construct orderBy object
      let orderBy: any = {};
      if (sortBy === 'plan') {
          orderBy = { plan: { name: orderDirection } };
      } else if (sortBy === 'inviter') {
          orderBy = { invitedBy: { username: orderDirection } };
      } else if (sortBy === 'inviteCount') {
          orderBy = { referrals: { _count: orderDirection } };
      } else if (['id', 'username', 'email', 'role', 'balance', 'commissionBalance', 'trafficUsed', 'expireDate', 'createdAt', 'agentDiscount'].includes(sortBy)) {
          orderBy = { [sortBy]: orderDirection };
      } else {
          orderBy = { id: orderDirection };
      }

      // Special mode: List users with missing passwords
      if (filter === 'missing_password') {
          const skip = (page - 1) * pageSize;
          
          // Use parallel queries instead of transaction to avoid locking
          const [users, total] = await Promise.all([
              prisma.user.findMany({
                  where: {
                      role: 'user',
                      OR: [{ plainPassword: null }, { plainPassword: '' }],
                      uhdMemberId: { not: null }
                  },
                  skip,
                  take: pageSize,
                  // orderBy: { createdAt: 'desc' }, // Keep createdAt desc for missing password list as requested? Or use sort? Let's use sort if provided but default desc.
                  // Actually user requested ID sort.
                  // But for missing_password filter, maybe ID sort is fine too.
                  // Let's apply sort to ID.
                  orderBy: { id: orderDirection },
                  include: {
                      inviteCodes: {
                          select: { code: true },
                          take: 1
                      }
                  }
              }),
              prisma.user.count({
                  where: {
                      role: 'user',
                      OR: [{ plainPassword: null }, { plainPassword: '' }],
                      uhdMemberId: { not: null }
                  }
              })
          ]);

          // Same 设备数 rule as the main list, so a row opened from the
          // missing-password view renders the drawer's read-only block intact.
          const missingSessionCounts = new Map<number, number>();
          if (users.length > 0) {
              try {
                  const grouped = await prisma.session.groupBy({
                      by: ['userId'],
                      where: {
                          userId: { in: users.map(u => u.id) },
                          credentialType: { in: ['platform', 'stream'] },
                          expiresAt: { gt: new Date() }
                      },
                      _count: { _all: true }
                  });
                  for (const row of grouped) missingSessionCounts.set(row.userId, row._count._all);
              } catch (error) {
                  console.warn('Failed to count user sessions:', error);
              }
          }

          const formattedUsers = users.map(u => ({
              id: u.id,
            uhdMemberId: u.uhdMemberId,
            localId: u.id,
              username: u.username,
              email: u.email,
              role: u.role,
              adminRole: u.role === 'admin' ? ((u as any).adminRole === 'media' ? 'media' : 'super') : null,
              inviteCode: u.inviteCodes?.[0]?.code || '-',
              balance: u.balance,
              agentDiscount: u.agentDiscount,
              expireDate: u.expireDate,
              trafficResetDay: u.trafficResetDay,
              createdAt: u.createdAt,
              hasRecoverablePassword: false,
              expireAt: u.expireDate?.toISOString(), // Use local expireDate as fallback
              trafficUsed: 0, // Not available without upstream sync
              trafficLimit: 0, // Not available without upstream sync
              session_count: missingSessionCounts.get(u.id) ?? 0,
              status: 1 // Assume active
          }));

          return NextResponse.json({
              list: formattedUsers,
              total,
              missingPasswordCount: total,
              page,
              pageSize
          });
      }

      // 1. Determine search params for local query
      const whereCondition: any = {
          // role: { notIn: ['admin', 'agent'] } // Removed role restriction
      };

      // Lifecycle segments drive renewal outreach: active / expiring / expired / never.
      const now = new Date();
      if (filter === 'expired') {
          whereCondition.expireDate = { lt: now };
      } else if (filter === 'active') {
          whereCondition.expireDate = { gt: now };
      } else if (filter === 'expiring') {
          whereCondition.expireDate = { gt: now, lte: new Date(now.getTime() + expiringDays * 86_400_000) };
      } else if (filter === 'never') {
          whereCondition.expireDate = null;
      }

      // Default role filtering if not searching
      if (!query && !filter) {
           whereCondition.role = { notIn: ['admin', 'agent'] };
      }

      if (query) {
          whereCondition.OR = [
              { username: { contains: query } },
              { uhdMemberId: { contains: query } },
              { email: { contains: query } },
              { note: { contains: query } }
          ];
          
          // If query is numeric, also search by ID
          if (!isNaN(Number(query))) {
              whereCondition.OR.push({ id: Number(query) });
          }
      }

      // 2. Fetch from Local DB with Pagination
      const [localUsers, total, allAdmins, allAgents, missingPasswordCount, lifecycleStats] = await Promise.all([
          prisma.user.findMany({
              where: whereCondition,
              skip: (page - 1) * pageSize,
              take: pageSize,
              orderBy: orderBy, 
                  include: {
                      plan: true,
                      inviteCodes: {
                          select: { code: true },
                          take: 1
                      },
                      invitedBy: {
                          select: {
                              username: true,
                              id: true,
                              note: true
                          }
                      },
                      _count: {
                          select: { referrals: true }
                      }
                  }
              }),
              prisma.user.count({ where: whereCondition }),
              // Fetch admins ONLY on first page and when no search query
              (page === 1 && !query) ? prisma.user.findMany({
                  where: { role: 'admin' },
                  take: 50, // Limit to 50 admins
                  include: {
                      plan: true,
                      inviteCodes: {
                          select: { code: true },
                          take: 1
                      },
                      invitedBy: { select: { username: true, id: true, note: true } },
                      _count: { select: { referrals: true } }
                  }
              }) : Promise.resolve([]),
              // Fetch agents ONLY on first page and when no search query
              (page === 1 && !query) ? prisma.user.findMany({
                  where: { role: 'agent' },
                  take: 100, // Limit to 100 agents
                  include: {
                      plan: true,
                      inviteCodes: {
                          select: { code: true },
                          take: 1
                      },
                      invitedBy: { select: { username: true, id: true, note: true } },
                      _count: { select: { referrals: true } }
                  }
              }) : Promise.resolve([]),
              // Calculate missing password count (on first page)
              (page === 1 && !query) ? prisma.user.count({
                  where: {
                      role: 'user',
                      OR: [{ plainPassword: null }, { plainPassword: '' }],
                      uhdMemberId: { not: null }
                  }
              }) : Promise.resolve(0),
              // Global lifecycle counts (ignores paging/search) for the renewal dashboard.
              (page === 1 && !query) ? (async () => {
                  const expiringHorizon = new Date(now.getTime() + expiringDays * 86_400_000);
                  const [expired, expiring, active, never] = await Promise.all([
                      prisma.user.count({ where: { role: { notIn: ['admin'] }, expireDate: { lt: now } } }),
                      prisma.user.count({ where: { role: { notIn: ['admin'] }, expireDate: { gt: now, lte: expiringHorizon } } }),
                      prisma.user.count({ where: { role: { notIn: ['admin'] }, expireDate: { gt: now } } }),
                      prisma.user.count({ where: { role: { notIn: ['admin'] }, expireDate: null } })
                  ]);
                  return { expired, expiring, active, never, expiringDays };
              })() : Promise.resolve(null)
          ]);

      // 3. Format Response

      // Upstream's drawer shows 管理员角色 and 设备数 per row. Counting sessions
      // once with a groupBy keeps the list at a single extra query instead of
      // one per user. `platform_api_key` rows are excluded: they are long-lived
      // API keys, not a signed-in device, and upstream's session_count only
      // counts interactive logins.
      const listIds = [
          ...localUsers.map((u: any) => u.id),
          ...allAdmins.map((u: any) => u.id),
          ...allAgents.map((u: any) => u.id)
      ];
      const sessionCounts = new Map<number, number>();
      if (listIds.length > 0) {
          try {
              const grouped = await prisma.session.groupBy({
                  by: ['userId'],
                  where: {
                      userId: { in: listIds },
                      credentialType: { in: ['platform', 'stream'] },
                      expiresAt: { gt: now }
                  },
                  _count: { _all: true }
              });
              for (const row of grouped) {
                  sessionCounts.set(row.userId, row._count._all);
              }
          } catch (error) {
              console.warn('Failed to count user sessions:', error);
          }
      }

      const formatUser = (u: any) => ({
        id: u.id,
        uhdMemberId: u.uhdMemberId,
        localId: u.id,
          username: u.username,
          email: u.email,
          role: u.role,
          // Upstream's `admin_role`: 'super' | 'media' | null. Derived the same
          // way lib/admin-security.describeAdminRole does so the drawer's
          // 管理员角色 row never contradicts the guard that enforces it.
          adminRole: u.role === 'admin' ? (u.adminRole === 'media' ? 'media' : 'super') : null,
          inviteCode: u.inviteCodes?.[0]?.code || '-',
          balance: u.balance,
          commissionBalance: u.commissionBalance || 0,
          planName: u.plan?.name,
          agentDiscount: u.agentDiscount,
          note: u.note,
          expireDate: u.expireDate,
          trafficResetDay: u.trafficResetDay,
          createdAt: u.createdAt,
          hasRecoverablePassword: Boolean(u.plainPassword),
          expireAt: u.expireDate?.toISOString(),
          trafficUsed: u.trafficUsed || 0,
          trafficLimit: u.trafficLimit || 0,
          status: 1,
          session_count: sessionCounts.get(u.id) ?? 0,
          inviter: u.invitedBy ? { username: u.invitedBy.username, id: u.invitedBy.id, note: u.invitedBy.note } : null,
          inviteCount: u._count?.referrals || 0
      });

      const formattedUsers = localUsers.map(formatUser);
      const formattedAdmins = allAdmins.map(formatUser);
      const formattedAgents = allAgents.map(formatUser);

      // Get latest backup time
      let latestBackupTime = null;
      try {
          const backupDir = path.join(process.cwd(), 'backups');
          if (fs.existsSync(backupDir)) {
              const files = fs.readdirSync(backupDir)
                  .filter(file => file.endsWith('.db'))
                  .map(file => {
                      const stats = fs.statSync(path.join(backupDir, file));
                      return { name: file, time: stats.birthtime };
                  })
                  .sort((a, b) => b.time.getTime() - a.time.getTime());
              
              if (files.length > 0) {
                  latestBackupTime = files[0].time.toISOString();
              }
          }
      } catch (e) {
          console.warn('Failed to check latest backup:', e);
      }

      return NextResponse.json({
          list: formattedUsers,
          admins: formattedAdmins,
          agents: formattedAgents,
          total,
          missingPasswordCount,
          lifecycleStats,
          latestBackupTime,
          page,
          pageSize
      });
  } catch (error) {
      console.error('Failed to fetch users:', error);
      return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const body = await req.json();
  const { id, role, agentDiscount, password, username, trafficLimit: reqTrafficLimit, trafficUsed: reqTrafficUsed, days: reqDays, note, expireDate } = body;

  // 1. Fetch current user details
  const user = await prisma.user.findUnique({
      where: { id },
      include: { 
        inviteCodes: true,
        invitedBy: true,
        orders: false, 
        tickets: false
      }
  });

  if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
  }

  // Identity fields are handled by PUT /api/admin/users/:id. Keeping them out
  // of this legacy collection endpoint prevents a rename from ever falling back
  // to the old delete-and-recreate path, which destroyed every local relation.
  if (username !== undefined || password !== undefined) {
      return NextResponse.json(
          { error: '用户名或密码必须通过单用户接口修改' },
          { status: 400 },
      );
  }

  // Normal update
  const updateData: any = {};
  if (role) updateData.role = role;
  if (note !== undefined) updateData.note = note;
  if (agentDiscount !== undefined) updateData.agentDiscount = agentDiscount ? parseFloat(agentDiscount) : null;
  
  if (reqTrafficLimit !== undefined && reqTrafficLimit !== null) {
      const limit = clampInteger(reqTrafficLimit, 1, 4096);
      if (limit !== null) updateData.trafficLimit = limit;
  }
  
  if (reqTrafficUsed !== undefined && reqTrafficUsed !== null) {
      const used = clampInteger(reqTrafficUsed, 0, 4096000);
      if (used !== null) updateData.trafficUsed = used;
  }

  // Handle inviter binding via invite code
  let inviterAssignment: number | null | undefined;
  if (body.bindInviteCode) {
      const invite = await prisma.inviteCode.findUnique({ where: { code: body.bindInviteCode } });
      if (invite) {
          inviterAssignment = invite.ownerId;
          // Note: Usually we don't increment usage for admin binding, but we can if needed.
          // await prisma.inviteCode.update({ where: { id: invite.id }, data: { uses: { increment: 1 } } });
      } else {
          return NextResponse.json({ error: '无效的绑定邀请码' }, { status: 400 });
      }
  } else if (body.inviterId !== undefined) {
      // Direct ID binding (or clearing if null)
      const normalizedInviter = normalizeInviterId(body.inviterId);
      if (normalizedInviter.error) {
          return NextResponse.json({ error: normalizedInviter.error }, { status: 400 });
      }
      inviterAssignment = normalizedInviter.id;
  }
  if (inviterAssignment !== undefined) {
      const referralError = await validateInviterAssignment(prisma, user.id, inviterAssignment);
      if (referralError) {
          return NextResponse.json({ error: referralError }, { status: 400 });
      }
      updateData.inviterId = inviterAssignment;
  }
  // Handle days adjustment locally (will be overridden if sync succeeds with new date)
  let newLocalExpireDate: Date | null = null;
  let uhdExpireDate: Date | null = null;

  // 1. Get accurate upstream expiry first
  if (user.uhdMemberId) {
      try {
          // Use a specialized short-timeout request or standard getMembers
          let uhdRes = await uhdClient.getMembers(1, 10, undefined, user.uhdMemberId);
          let uhdUser = uhdRes.data?.list?.find((u: any) => String(u.id) === String(user.uhdMemberId));
          
          // Fallback to username search if ID lookup fails
          if (!uhdUser) {
               uhdRes = await uhdClient.getMembers(1, 10, user.username);
               uhdUser = uhdRes.data?.list?.find((u: any) => u.name === user.username);
          }

          if (uhdUser && uhdUser.expireAt) {
              const parsedDate = new Date(uhdUser.expireAt);
              if (!isNaN(parsedDate.getTime())) {
                  uhdExpireDate = parsedDate;
              }
          }
      } catch (e) {
          console.warn('[UserUpdate] Failed to fetch latest upstream info:', e);
      }
  }

  // 2. Calculate Target Date and Days Difference
  let daysDiff = 0;
  
  if (reqDays !== undefined) {
      const daysInt = parseInt(reqDays);
      if (!isNaN(daysInt) && daysInt !== 0) {
          const now = new Date();
          // Use upstream date as base if available, else local DB date
          // CRITICAL: Do NOT fallback to 'now' if local date exists, otherwise we lose the "expired" status context
          let baseDate = uhdExpireDate;
          
          if (!baseDate) {
              if (user.expireDate) {
                  const localExpire = new Date(user.expireDate);
                  if (!isNaN(localExpire.getTime())) {
                      baseDate = localExpire;
                      console.log(`[UserUpdate] Using LOCAL expire date as base: ${baseDate.toISOString()}`);
                  }
              }
          }
          
          // Only fallback to now if absolutely no info exists (new user?)
          if (!baseDate || isNaN(baseDate.getTime())) {
              baseDate = now;
              console.log(`[UserUpdate] No expire date found. Defaulting base to NOW: ${baseDate.toISOString()}`);
          }

          // Determine Target Date
          // Strategy: If expired, add expired days to requested days.
          // This ensures: NewExpire = OldExpire + (ReqDays + ExpiredDays) = (OldExpire + ExpiredDays) + ReqDays ≈ Now + ReqDays
          const isExpired = baseDate.getTime() < now.getTime();
          
          let targetDate = new Date();
          let finalDaysToAdd = daysInt;

          if (daysInt > 0 && isExpired) {
              const diffMillis = now.getTime() - baseDate.getTime();
              let expiredDays = Math.ceil(diffMillis / (1000 * 60 * 60 * 24));
              
              // Cap expired days at 7 (upstream limitation)
              // If user expired 30 days ago, upstream only knows about last 7 days.
              // So if we add 90 days, we should add 90 + 7, not 90 + 30.
              if (expiredDays > 7) {
                  console.log(`[UserUpdate] Expired days (${expiredDays}) capped to 7 due to upstream limit.`);
                  expiredDays = 7;
              }
              
              finalDaysToAdd = daysInt + expiredDays;
              
              console.log(`[UserUpdate] User EXPIRED by ${expiredDays} days (capped). Adding ${daysInt} + ${expiredDays} = ${finalDaysToAdd} days.`);
              
              // We must be careful here: 
              // If upstream date is truly -7 days from now.
              // And we send +97 days.
              // Result = Now + 90. Correct.
              
              // BUT if upstream date is actually -30 days from now (even if UI shows 7).
              // And we send +97 days.
              // Result = -30 + 97 = +67 days from now. WRONG. User loses 23 days.
              
              // HOWEVER, user says "Upstream data also only shows expired max 7 days".
              // This implies upstream resets the date or caps it?
              // If upstream date is indeed only -7 days max, then our logic holds.
              // If upstream date CAN be older than 7 days but user CLAIMS it's max 7...
              // We should probably trust the user's domain knowledge.
              
              targetDate = new Date(baseDate.getTime() + (finalDaysToAdd * 24 * 60 * 60 * 1000));
          } else {
              // Extend mode
              targetDate = new Date(baseDate.getTime() + (daysInt * 24 * 60 * 60 * 1000));
              console.log(`[UserUpdate] User ACTIVE. Extending. Base=${baseDate.toISOString()}, Target=${targetDate.toISOString()}`);
          }

          // Update local variable for DB update
          newLocalExpireDate = targetDate;
          updateData.expireDate = targetDate;

          // Calculate the exact difference needed by the upstream API.
          // Upstream logic: NewExpire = OldExpire + daysDiff
          // Therefore: daysDiff = NewExpire - OldExpire = FinalDaysToAdd
          const diffMillis = targetDate.getTime() - baseDate.getTime();
          // We must use Math.round to get the closest integer day, ceil might overshoot by 1 day if there are milliseconds diff
          daysDiff = Math.round(diffMillis / (1000 * 60 * 60 * 24));
          
          // Double check consistency
          if (Math.abs(daysDiff - finalDaysToAdd) > 1) {
             console.warn(`[UserUpdate] Days calc discrepancy: daysDiff=${daysDiff}, finalDaysToAdd=${finalDaysToAdd}. Using daysDiff.`);
          }

          // Safety Check: If we are in "relative update mode" (adding days),
          // we must ignore any expireDate passed from frontend to avoid conflicts.
          // The frontend might pass the old expireDate + days, which is WRONG if user is expired.
          // We trust OUR calculated targetDate.
          if (updateData.expireDate && newLocalExpireDate) {
              console.log(`[UserUpdate] Ignoring frontend expireDate (${updateData.expireDate}) in favor of calculated target (${newLocalExpireDate.toISOString()})`);
              updateData.expireDate = newLocalExpireDate;
          }

          console.log(`[UserUpdate] Computed Sync Days: ${daysDiff} (Req: ${daysInt})`);
      }
  }

  // Handle explicit expireDate. If this request is a relative days update, keep
  // the calculated target date above to avoid applying a stale frontend date.
  let explicitExpireDateForUhd: Date | null = null;
  if (expireDate && reqDays === undefined) {
      explicitExpireDateForUhd = new Date(expireDate);
      updateData.expireDate = explicitExpireDateForUhd;
  }
  
  // Sync with upstream
      if (user.uhdMemberId) {
          const uhdUpdateData: any = {};
          if (reqTrafficLimit !== undefined && reqTrafficLimit !== null) {
              const limit = clampInteger(reqTrafficLimit, 1, 4096);
              if (limit !== null) uhdUpdateData.trafficLimit = limit;
          }
          
          if (reqTrafficUsed !== undefined && reqTrafficUsed !== null) {
              const used = clampInteger(reqTrafficUsed, 0, 4096000);
              if (used !== null) uhdUpdateData.trafficUsed = used;
          }
          
          if (newLocalExpireDate) {
              uhdUpdateData.expireAt = newLocalExpireDate;
          } else if (explicitExpireDateForUhd) {
              uhdUpdateData.expireAt = explicitExpireDateForUhd;
          } else if (daysDiff !== 0) {
              uhdUpdateData.days = daysDiff;
          }
    
          if (Object.keys(uhdUpdateData).length > 0) {
              try {
                  console.log(`Syncing upstream member ${user.uhdMemberId} with:`, uhdUpdateData);
                  const uhdRes = await uhdClient.updateMember(user.uhdMemberId, uhdUpdateData);
                  
                  // Try to sync back the exact expireDate from upstream response
                  const uhdUser = uhdRes.data || uhdRes;
                  if (uhdUser && uhdUser.expireAt) {
                      updateData.expireDate = new Date(uhdUser.expireAt);
                      console.log('Synced expireDate from upstream response:', updateData.expireDate);
                  }
              } catch (e: any) {
                  console.error('Failed to update upstream member:', e);
                  // If explicit days or expireDate sync was requested but failed, abort local update
                  if (uhdUpdateData.days || uhdUpdateData.expireAt) {
                      return NextResponse.json({ error: '上游同步失败，请稍后重试' }, { status: 502 });
                  }
              }
          }
      }

  if (Object.keys(updateData).length > 0) {
      try {
          await withWriteRetry(async (tx) => {
              if (inviterAssignment !== undefined) {
                  await assertInviterAssignment(tx, id, inviterAssignment);
              }
              await tx.user.update({
                  where: { id },
                  data: updateData
              });
          });
      } catch (error) {
          if (error instanceof ReferralAssignmentError) {
              return NextResponse.json({ error: error.message }, { status: 400 });
          }
          throw error;
      }
  }

  return NextResponse.json({ success: true });
}

export async function POST(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
      const body = await req.json();
      const { 
          username, password, days, trafficLimit, 
          inviteCode: providedInviteCode,
          email, balance, note, expireDate: providedExpireDate 
      } = body;

      if (!username || !password || (!days && !providedExpireDate) || !trafficLimit) {
          return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
      }

      if (username.length < 3 || username.length > 16) {
          return NextResponse.json({ error: '用户名长度必须在 3-16 个字符之间' }, { status: 400 });
      }

      if (password.length < 8 || password.length > 32) {
          return NextResponse.json({ error: '密码长度必须在 8-32 个字符之间' }, { status: 400 });
      }

      const finalTrafficLimit = clampInteger(trafficLimit, 1, 4096);
      if (finalTrafficLimit === null) {
          return NextResponse.json({ error: '流量配额必须在 1-4096 GB 之间' }, { status: 400 });
      }

      // Check duplicate
      const existingUser = await prisma.user.findFirst({
          where: { username }
      });
      if (existingUser) {
          return NextResponse.json({ error: `用户名 "${username}" 已存在` }, { status: 400 });
      }

      // Check upstream duplicate
      try {
          // const exists = await uhdClient.checkUserExists(username);
          // if (exists) {
          //     return NextResponse.json({ error: `用户名 "${username}" 在上游已存在，无法使用` }, { status: 400 });
          // }
      } catch (e) {
          console.warn('Failed to check upstream user existence:', e);
      }

      // Check for inviter if invite code provided
      let inviterId = null;
      if (providedInviteCode) {
          const invite = await prisma.inviteCode.findUnique({ where: { code: providedInviteCode } });
          if (invite) {
              inviterId = invite.ownerId;
              // Increment usage
              await prisma.inviteCode.update({
                  where: { id: invite.id },
                  data: { uses: { increment: 1 } }
              });
          } else {
              return NextResponse.json({ error: '无效的邀请码' }, { status: 400 });
          }
      }

      // Calculate expire date
      let finalExpireDate = new Date();
      let finalDays = typeof days === 'number' ? days : 30; // Default fallback

      if (providedExpireDate) {
          finalExpireDate = new Date(providedExpireDate);
          // Recalculate days for upstream API compatibility (approx)
          const diffTime = finalExpireDate.getTime() - new Date().getTime();
          finalDays = Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
      } else if (days) {
          finalExpireDate.setDate(finalExpireDate.getDate() + parseInt(days));
          finalDays = parseInt(days);
      }

      // 1. Create in upstream
      // Note: uhdClient.createMember returns the created member data (or error)
      let uhdRes;
      try {
          uhdRes = await uhdClient.createMember({
              name: username,
              password,
              days: providedExpireDate ? undefined : finalDays,
              expireAt: providedExpireDate ? finalExpireDate : undefined,
              trafficLimit: finalTrafficLimit,
          });
      } catch (e: any) {
           console.error('Upstream create failed:', e);
           // If upstream fails, we might still want to create locally? Or fail?
           // Usually better to fail if it's a proxy system.
           // But for robustness, maybe we proceed if it's just a network error?
           // Let's throw for now as upstream sync is critical.
           throw new Error('远程账号创建失败');
      }
      
      const memberId = uhdRes?.data?.id || uhdRes?.id; // Try to get ID from response
      
      // Create locally
      const hashedPassword = await bcrypt.hash(password, 10);
      const { generateInviteCode } = await import('@/lib/invite');
      const newInviteCode = await generateInviteCode();

      const newUser = await prisma.user.create({
          data: {
              username,
              password: hashedPassword,
              plainPassword: encryptCredential(password),
              role: 'user',
              email: email || null,
              balance: balance ? parseFloat(balance) : 0,
              note: note || null,
              uhdMemberId: memberId ? String(memberId) : null,
              expireDate: finalExpireDate,
              trafficResetDay: new Date().getDate(),
              trafficLimit: finalTrafficLimit,
              trafficUsed: 0,
              inviterId: inviterId, // Bind inviter
              inviteCodes: {
                  create: { code: newInviteCode }
              }
          },
          select: {
              id: true,
              username: true,
              email: true,
              role: true,
              balance: true,
              uhdMemberId: true,
              expireDate: true,
              trafficResetDay: true,
              trafficLimit: true,
              trafficUsed: true,
              createdAt: true,
          }
      });
      
      return NextResponse.json({ success: true, data: uhdRes, user: newUser });

  } catch (error: any) {
      console.error('Create user failed:', error);
      return NextResponse.json({ error: '创建用户失败' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
    const auth = await resolveSuperAdminActor();
    if (auth.response) return auth.response;

    try {
        const body = await req.json();
        const { ids, expired } = body;

        let usersToDelete = [];

        if (expired) {
            // Find all expired users
            usersToDelete = await prisma.user.findMany({
                where: {
                    expireDate: { lt: new Date() },
                    role: { notIn: ['admin'] } // Don't delete admins
                }
            });
        } else if (Array.isArray(ids) && ids.length > 0) {
            usersToDelete = await prisma.user.findMany({
                where: {
                    id: { in: ids },
                    role: { notIn: ['admin'] } // Don't delete admins even if selected
                }
            });
        } else {
            return NextResponse.json({ error: 'No target specified' }, { status: 400 });
        }

        if (usersToDelete.length === 0) {
            return NextResponse.json({ message: 'No users to delete', count: 0 });
        }

        console.log(`Bulk deleting ${usersToDelete.length} users...`);

        // Process deletion (upstream + local)
        // We can do this in parallel chunks to speed up
        const CHUNK_SIZE = 5;
        let successCount = 0;
        let failCount = 0;

        for (let i = 0; i < usersToDelete.length; i += CHUNK_SIZE) {
            const chunk = usersToDelete.slice(i, i + CHUNK_SIZE);
            await Promise.all(chunk.map(async (user) => {
                try {
                    await deleteUserWithRetention({
                        userId: user.id,
                        actorId: Number(auth.actor.id),
                        reason: 'admin_bulk_delete',
                        upstreamDelete: user.uhdMemberId
                            ? async () => {
                                try {
                                    await uhdClient.deleteMember(user.uhdMemberId!);
                                } catch (e: any) {
                                    if (e?.response?.status !== 404) throw e;
                                }
                            }
                            : undefined,
                    });
                    successCount++;
                } catch (e) {
                    console.error(`Failed to delete user ${user.username}:`, e);
                    failCount++;
                }
            }));
        }

        return NextResponse.json({ 
            success: true, 
            count: successCount, 
            failed: failCount,
            message: `成功删除 ${successCount} 个用户` + (failCount > 0 ? `，失败 ${failCount} 个` : '')
        });

    } catch (error: any) {
        console.error('Bulk delete error:', error);
        return NextResponse.json({ error: '批量删除失败' }, { status: 500 });
    }
}
