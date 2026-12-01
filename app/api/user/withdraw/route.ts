import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { notifyAdminEvent } from '@/lib/telegram-notify';
import { getCurrencyDisplay } from '@/lib/currency-server';

const SETTING_KEYS = ['disable_withdraw', 'withdraw_threshold', 'withdraw_methods'] as const;

function parseAmount(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** Rebate-wallet payout settings exposed to the withdraw dialog. */
export async function GET() {
  const session: any = await getSession();
  if (session?.id == null) return NextResponse.json({ error: '请先登录' }, { status: 401 });

  const user = await prisma.user.findUnique({
    where: { id: session.id },
    select: { commissionBalance: true },
  });
  const settings = await prisma.systemSetting.findMany({ where: { key: { in: [...SETTING_KEYS] } } });
  const config = Object.fromEntries(settings.map((item) => [item.key, item.value]));

  const methods = String(config.withdraw_methods || 'USDT, Alipay')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  const threshold = parseAmount(config.withdraw_threshold, 100, 0, 1_000_000);
  // 门槛与佣金余额都是钱包单位，符号必须跟着后台「货币设置」走，否则前端展示
  // 的 `最低提现金额 ¥100.00` 会与服务端守卫里的动态钱包符号打架。
  const { symbol } = await getCurrencyDisplay();

  return NextResponse.json({
    enabled: config.disable_withdraw !== 'true',
    threshold,
    /** 门槛金额的展示形态，前端弹窗直接渲染它，不再自己拼符号。 */
    thresholdLabel: `${symbol}${threshold.toFixed(2)}`,
    currencySymbol: symbol,
    methods,
    commissionBalance: Number(user?.commissionBalance || 0),
  });
}

/** Submit a payout request against the rebate wallet. */
export async function POST(request: Request) {
  const session: any = await getSession();
  if (session?.id == null) return NextResponse.json({ error: '请先登录' }, { status: 401 });

  try {
    const body = await request.json().catch(() => ({}));
    const amount = parseAmount(body.amount, 0, 0, 1_000_000);
    const method = String(body.method || '').trim().slice(0, 40);
    const account = String(body.account || '').trim().slice(0, 200);

    const settings = await prisma.systemSetting.findMany({ where: { key: { in: [...SETTING_KEYS] } } });
    const config = Object.fromEntries(settings.map((item) => [item.key, item.value]));

    if (config.disable_withdraw === 'true') {
      return NextResponse.json({ error: '提现功能已关闭，佣金将直接进入账户余额' }, { status: 403 });
    }
    if (amount <= 0) return NextResponse.json({ error: '请输入有效提现金额' }, { status: 400 });
    if (!account) return NextResponse.json({ error: '请填写收款账号' }, { status: 400 });

    const methods = String(config.withdraw_methods || 'USDT, Alipay')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    if (method && methods.length && !methods.includes(method)) {
      return NextResponse.json({ error: `暂不支持该提现方式，可选：${methods.join('、')}` }, { status: 400 });
    }

    const threshold = parseAmount(config.withdraw_threshold, 100, 0, 1_000_000);
    // 这两条守卫文案是用户唯一能看到的失败原因，符号必须与弹窗里显示的一致。
    const { symbol } = await getCurrencyDisplay();
    if (threshold > 0 && amount < threshold) {
      return NextResponse.json({ error: `提现金额不能低于 ${symbol}${threshold.toFixed(2)}` }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { id: session.id },
      select: { commissionBalance: true },
    });
    const available = Number(user?.commissionBalance || 0);
    if (amount > available) {
      return NextResponse.json({ error: `可提现佣金不足，当前 ${symbol}${available.toFixed(2)}` }, { status: 400 });
    }

    // Reserve the funds on submit so two requests cannot both spend one balance.
    const created = await prisma.$transaction(async (tx) => {
      const claimed = await tx.user.updateMany({
        where: { id: session.id, commissionBalance: { gte: amount } },
        data: { commissionBalance: { decrement: amount } },
      });
      if (claimed.count === 0) return null;
      return tx.withdrawRequest.create({
        data: {
          userId: session.id,
          amount,
          method: method || methods[0] || 'USDT',
          account,
          status: 'pending',
          note: body.note ? String(body.note).slice(0, 500) : null,
        },
      });
    });

    if (!created) {
      return NextResponse.json({ error: '可提现佣金不足' }, { status: 409 });
    }

    // Operator alert (「用户提现申请通知」). A payout needs a human anyway, so
    // this is the notification that actually shortens response time.
    const requester = await prisma.user
      .findUnique({ where: { id: session.id }, select: { username: true } })
      .catch(() => null);
    void notifyAdminEvent({
      kind: 'admin_withdraw',
      userId: session.id,
      username: requester?.username || `#${session.id}`,
      requestId: created.id,
      amount,
      method: created.method,
      account: created.account,
    });

    return NextResponse.json({ ok: true, request: created, message: '提现申请已提交，等待管理员审核' });
  } catch (error) {
    console.error('Create withdraw request failed:', error);
    return NextResponse.json({ error: '提现申请提交失败' }, { status: 500 });
  }
}
