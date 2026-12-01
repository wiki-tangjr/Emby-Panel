import { NextResponse } from 'next/server';

import { resolveSuperAdminActor } from '@/lib/admin-security';
import { parseServerDateTime } from '@/lib/media-requests';
import { prisma } from '@/lib/prisma';

const fail = (msg: string, status = 200) => NextResponse.json({ ok: false, msg }, { status });
const MAX_REASON = 200;

/**
 * Resolve `:userID` to the username the restriction rows key on. Callers pass a
 * username (topic detail) or the opaque id the list payload exposes, so both
 * are accepted.
 */
async function resolveUserName(raw: string): Promise<string | null> {
  const value = raw.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) {
    const byId = await prisma.user.findUnique({ where: { id: Number(value) }, select: { username: true } });
    if (byId) return byId.username;
  }
  const byName = await prisma.user.findFirst({ where: { username: value }, select: { username: true } });
  return byName?.username ?? null;
}

/**
 * PUT|DELETE /api/admin/media-requests/user-restrictions/[userID]
 * `:userID` is a username or user id (upstream keys restrictions by name).
 * Body `{ reason, expires_at }`: an ISO/`YYYY-MM-DD HH:mm:ss` expiry, or none
 * for a permanent restriction. Writing replaces any previous active row so a
 * user can never hold two conflicting restrictions.
 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ userID: string }> },
) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { userID } = await params;
  if (!String(userID || '').trim()) return fail('无效参数');

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('无效参数');
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return fail('请填写限制原因');
  if (reason.length > MAX_REASON) return fail(`限制原因不能超过 ${MAX_REASON} 字`);

  const expiresAt = parseServerDateTime(body.expires_at);
  if (body.expires_at !== undefined && body.expires_at !== null && !expiresAt) {
    return fail('无效参数');
  }
  if (expiresAt && expiresAt.getTime() <= Date.now()) return fail('到期时间必须晚于当前时间');

  const userName = await resolveUserName(String(userID));
  if (!userName) return fail('用户不存在');

  await prisma.mediaRequestRestriction.deleteMany({ where: { kind: 'user', userName } });

  const record = await prisma.mediaRequestRestriction.create({
    data: {
      kind: 'user',
      userName,
      reason,
      expiresAt,
      createdBy: auth.actor.id,
    },
    select: { id: true, expiresAt: true },
  });

  return NextResponse.json({
    ok: true,
    data: {
      id: record.id,
      user_name: userName,
      reason,
      expires_at: record.expiresAt ? record.expiresAt.toISOString() : null,
    },
  });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ userID: string }> },
) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { userID } = await params;
  const userName = await resolveUserName(String(userID));
  if (!userName) return fail('限制记录不存在');

  const deleted = await prisma.mediaRequestRestriction.deleteMany({
    where: { kind: 'user', userName },
  });
  if (!deleted.count) return fail('限制记录不存在');

  return NextResponse.json({ ok: true });
}
