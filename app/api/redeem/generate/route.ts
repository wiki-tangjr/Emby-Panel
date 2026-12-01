import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { BusinessError } from '@/lib/business-error';
import { withWriteRetry } from '@/lib/db-transaction';
import { prisma } from '@/lib/prisma';
import { randomBytes } from 'crypto';
import { getCurrencyDisplay } from '@/lib/currency-server';

function generateCode(length = 16) {
  return randomBytes(length / 2).toString('hex').toUpperCase();
}

async function createUniqueCode() {
  for (let i = 0; i < 8; i += 1) {
    const code = generateCode();
    const existing = await prisma.redeemCode.findUnique({ where: { code } });
    if (!existing) return code;
  }
  throw new Error('生成卡密失败，请重试');
}

export async function POST(request: Request) {
  const session = await getSession();
  if (session?.id == null) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const amount = Number(body.amount || 0);

    if (!Number.isFinite(amount) || amount < 1) {
      return NextResponse.json({ error: '生成金额至少为 1' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({ where: { id: session.id } });
    if (!user) {
      return NextResponse.json({ error: '用户不存在' }, { status: 404 });
    }

    if (Number(user.balance || 0) < amount) {
      return NextResponse.json({ error: '账户余额不足，无法生成卡密' }, { status: 400 });
    }

    const code = await createUniqueCode();
    // 卡密面值直接从余额扣减（下面 `balance: { decrement: amount }`），是钱包单位。
    const { symbol } = await getCurrencyDisplay();
    const result = await withWriteRetry(async (tx) => {
      // Conditional debit is the authoritative balance guard. The pre-check
      // above only provides a fast error; two simultaneous requests must still
      // race here where only requests with enough balance can decrement.
      const charged = await tx.user.updateMany({
        where: { id: user.id, balance: { gte: amount } },
        data: { balance: { decrement: amount } },
      });
      if (charged.count !== 1) throw new BusinessError('账户余额不足，无法生成卡密');

      const redeemCode = await tx.redeemCode.create({
        data: {
          code,
          type: 'balance',
          value: amount,
        },
      });

      await tx.order.create({
        data: {
          userId: user.id,
          amount: -amount,
          type: 'redeem_generate',
          status: 'success',
          details: JSON.stringify({
            code: redeemCode.code,
            redeemCodeId: redeemCode.id,
            type: redeemCode.type,
            value: amount,
            description: `扣费生成余额卡密 ${symbol}${amount.toFixed(2)}`,
          }),
        },
      });

      return redeemCode;
    });

    return NextResponse.json({
      success: true,
      code: result.code,
      message: `已扣费生成卡密：${result.code}`,
    });
  } catch (error: unknown) {
    if (error instanceof BusinessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Generate redeem code failed:', error);
    return NextResponse.json({ error: '生成卡密失败' }, { status: 500 });
  }
}
