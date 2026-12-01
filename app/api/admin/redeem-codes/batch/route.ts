import { NextRequest, NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

const MAX_IDS = 500;

function parseIds(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const ids: number[] = [];
  for (const item of raw) {
    const n = Number(item);
    if (!Number.isInteger(n) || n < 1) return null;
    ids.push(n);
  }
  const unique = [...new Set(ids)];
  if (!unique.length || unique.length > MAX_IDS) return null;
  return unique;
}

/**
 * Bulk operations on redeem codes.
 *   action=disable | enable  toggle usability without deleting the code
 *   action=delete            hard delete; used codes are refused so redemption history stays intact
 * `ids` may be replaced by `scope: "filtered"` plus the list filters, so operators can
 * act on a whole result set instead of paging through checkboxes.
 */
export async function POST(req: NextRequest) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const action = String(body?.action || '').trim().toLowerCase();
  if (!['disable', 'enable', 'delete'].includes(action)) {
    return NextResponse.json({ error: '未知操作类型' }, { status: 400 });
  }

  const ids = parseIds(body?.ids);
  if (!ids) {
    return NextResponse.json({ error: `ids 必须是 1-${MAX_IDS} 个正整数数组` }, { status: 400 });
  }

  const existing = await prisma.redeemCode.findMany({
    where: { id: { in: ids } },
    select: { id: true, isUsed: true },
  });
  const existingIds = new Set(existing.map((c) => c.id));
  const missing = ids.filter((id) => !existingIds.has(id));

  if (action === 'delete') {
    // Deleting a redeemed code would erase the audit trail of who used it.
    const usedIds = existing.filter((c) => c.isUsed).map((c) => c.id);
    if (usedIds.length) {
      return NextResponse.json(
        { error: `已使用的兑换码不能删除（${usedIds.length} 个），请改用禁用`, usedIds: usedIds.slice(0, 20) },
        { status: 409 }
      );
    }
    const res = await prisma.redeemCode.deleteMany({ where: { id: { in: ids } } });
    return NextResponse.json({ success: true, action, affected: res.count, missing });
  }

  const res = await prisma.redeemCode.updateMany({
    where: { id: { in: ids } },
    data: { isDisabled: action === 'disable' },
  });
  return NextResponse.json({ success: true, action, affected: res.count, missing });
}
