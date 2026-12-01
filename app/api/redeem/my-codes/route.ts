import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

function safeDetails(details?: string | null) {
  if (!details) return null;
  try {
    return JSON.parse(details);
  } catch {
    return null;
  }
}

export async function GET() {
  const session: any = await getSession();
  if (session?.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const orders = await prisma.order.findMany({
    where: {
      userId: session.id,
      type: 'redeem_generate',
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  const codeValues = orders
    .map((order) => safeDetails(order.details)?.code)
    .filter((code): code is string => Boolean(code));

  const codes = codeValues.length
    ? await prisma.redeemCode.findMany({
        where: { code: { in: codeValues } },
        include: { user: { select: { username: true } } },
      })
    : [];

  const byCode = new Map(codes.map((code) => [code.code, code]));

  return NextResponse.json(
    orders.map((order) => {
      const details = safeDetails(order.details);
      const code = details?.code ? byCode.get(details.code) : null;
      return {
        id: order.id,
        code: details?.code || '-',
        type: details?.type || code?.type || 'balance',
        value: Number(details?.value || code?.value || Math.abs(order.amount || 0)),
        isUsed: Boolean(code?.isUsed),
        usedBy: code?.user?.username || null,
        usedAt: code?.usedAt || null,
        createdAt: order.createdAt,
      };
    })
  );
}
