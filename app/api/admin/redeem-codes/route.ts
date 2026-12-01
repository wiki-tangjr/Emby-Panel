
import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { parsePagination } from '@/lib/pagination';
import { randomBytes } from 'crypto';

function generateCode(length = 16) {
  return randomBytes(length / 2).toString('hex').toUpperCase();
}

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(req.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 10 },
  );
  const query = (searchParams.get('query') || '').trim();
  const type = searchParams.get('type') || 'all';
  const status = searchParams.get('status') || 'all';

  const where: any = {};
  if (['traffic', 'balance', 'days'].includes(type)) {
    where.type = type;
  }
  if (status === 'used') {
    where.isUsed = true;
  } else if (status === 'unused') {
    where.isUsed = false;
  } else if (status === 'disabled') {
    where.isDisabled = true;
  } else if (status === 'enabled') {
    where.isDisabled = false;
  }
  if (query) {
    where.OR = [
      { code: { contains: query.toUpperCase() } },
      { user: { is: { username: { contains: query } } } }
    ];
  }

  const [
    codes,
    total,
    totalCodes,
    unusedCodes,
    usedCodes,
    disabledCodes,
    trafficCodes,
    balanceCodes,
    daysCodes
  ] = await Promise.all([
    prisma.redeemCode.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { username: true } } }
    }),
    prisma.redeemCode.count({ where }),
    prisma.redeemCode.count(),
    prisma.redeemCode.count({ where: { isUsed: false } }),
    prisma.redeemCode.count({ where: { isUsed: true } }),
    prisma.redeemCode.count({ where: { isDisabled: true } }),
    prisma.redeemCode.count({ where: { type: 'traffic' } }),
    prisma.redeemCode.count({ where: { type: 'balance' } }),
    prisma.redeemCode.count({ where: { type: 'days' } })
  ]);

  return NextResponse.json({
    list: codes,
    total,
    page,
    pageSize,
    stats: {
      total: totalCodes,
      unused: unusedCodes,
      used: usedCodes,
      disabled: disabledCodes,
      traffic: trafficCodes,
      balance: balanceCodes,
      days: daysCodes
    }
  });
}

export async function POST(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { type, value, count } = await req.json();
  const codeType = String(type || '').trim();
  const codeValue = Number(value);
  const generateCount = Math.min(100, Math.max(1, Math.trunc(Number(count) || 1)));

  if (!['traffic', 'balance', 'days'].includes(codeType)) {
    return NextResponse.json({ error: 'Invalid code type' }, { status: 400 });
  }

  if (!Number.isFinite(codeValue) || codeValue <= 0) {
    return NextResponse.json({ error: 'Invalid code value' }, { status: 400 });
  }

  const createdCodes = [];

  for (let i = 0; i < generateCount; i++) {
    const code = await prisma.redeemCode.create({
      data: {
        code: generateCode(),
        type: codeType,
        value: codeValue
      }
    });
    createdCodes.push(code);
  }

  return NextResponse.json({ count: createdCodes.length, codes: createdCodes });
}

export async function DELETE(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');

  if (!id) return NextResponse.json({ error: 'Missing ID' }, { status: 400 });

  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId < 1) {
    return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
  }

  await prisma.redeemCode.delete({
    where: { id: numericId }
  });
  return NextResponse.json({ success: true });
}
