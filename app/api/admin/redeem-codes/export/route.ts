import { NextRequest, NextResponse } from 'next/server';
import Papa from 'papaparse';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

const TYPE_LABEL: Record<string, string> = { traffic: '流量包', balance: '余额卡', days: '时长卡' };
const MAX_ROWS = 20000;

/**
 * CSV export honouring the same filters as the list endpoint, so what an operator
 * sees on screen is what lands in the file.
 */
export async function GET(req: NextRequest) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const sp = req.nextUrl.searchParams;
  const query = (sp.get('query') || '').trim();
  const type = sp.get('type') || 'all';
  const status = sp.get('status') || 'all';

  const where: any = {};
  if (['traffic', 'balance', 'days'].includes(type)) where.type = type;
  if (status === 'used') where.isUsed = true;
  else if (status === 'unused') where.isUsed = false;
  if (status === 'disabled') where.isDisabled = true;
  if (status === 'enabled') where.isDisabled = false;
  if (query) {
    where.OR = [
      { code: { contains: query.toUpperCase() } },
      { user: { is: { username: { contains: query } } } },
    ];
  }

  const codes = await prisma.redeemCode.findMany({
    where,
    take: MAX_ROWS,
    orderBy: { createdAt: 'desc' },
    include: { user: { select: { username: true } } },
  });

  const rows: Record<string, unknown>[] = codes.map((c) => ({
    code: c.code,
    type: TYPE_LABEL[c.type] || c.type,
    value: c.value,
    status: c.isUsed ? '已使用' : c.isDisabled ? '已禁用' : '未使用',
    disabled: c.isDisabled ? 'yes' : 'no',
    usedBy: c.user?.username || '',
    usedAt: c.usedAt ? c.usedAt.toISOString() : '',
    createdAt: c.createdAt.toISOString(),
  }));

  // Always emit a header row so an empty result still downloads a usable file.
  const csv = Papa.unparse({
    fields: ['code', 'type', 'value', 'status', 'disabled', 'usedBy', 'usedAt', 'createdAt'],
    data: rows.map((r) => [r.code, r.type, r.value, r.status, r.disabled, r.usedBy, r.usedAt, r.createdAt]),
  });
  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="redeem-codes-${new Date().toISOString().split('T')[0]}.csv"`,
    },
  });
}
