
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { EPay } from '@/lib/payment/epay';
import { Coinbase } from '@/lib/payment/coinbase';
import { MGate } from '@/lib/payment/mgate';
import { cnyFromUsd } from '@/lib/payment/usd-cny';
import {
  DEFAULT_CRYPTO_CNY_RATE,
  MAX_RECHARGE_CNY,
  MIN_RECHARGE_CNY,
  fiatRechargeTotal,
  legacyUsdToCnyPrincipal,
  roundCny,
} from '@/lib/payment/recharge-currency';
import { parsePagination } from '@/lib/pagination';

/** Kept only for old clients that still submit the upstream USD field. */
const LEGACY_MAX_USD = 70;

/**
 * Strict positive-decimal parse.
 *
 * `parseFloat('12abc')` returns 12 and `Number('')` returns 0, so the old
 * checks let malformed input through as a half-valid order. Accept only a plain
 * decimal literal, then enforce the same ceiling the dialog promises.
 */
function parsePositiveAmount(value: unknown, max: number): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0 || value > max) return null;
    return value;
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || !/^\d+(?:\.\d+)?$/.test(text)) return null;
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) return null;
  return parsed;
}

/** Accept only safe positive integer ids; strings are tolerated for legacy clients. */
function parsePositiveId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function parsePaymentConfig(config: string | null): { enableRmb?: boolean; enableCrypto?: boolean; [key: string]: unknown } {
  if (!config) return {};
  try {
    const parsed = JSON.parse(config);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    throw new Error('支付方式配置格式错误');
  }
}

async function createPaymentUrl(paymentMethod: any, order: any) {
  const config = parsePaymentConfig(paymentMethod.config);
  config.notify_domain = paymentMethod.notifyDomain;

  if (paymentMethod.gateway === 'epay') {
    // Read the live operator brand on every checkout, not the hard-coded default.
    const branding = await prisma.systemSetting.findMany({
      where: { key: { in: ['site_name', 'site_title'] } },
      select: { key: true, value: true },
    });
    const brand = Object.fromEntries(branding.map(({ key, value }) => [key, value.trim()]));
    return new EPay(config).purchase(order, brand.site_name || brand.site_title || '视屿影业');
  }

  if (paymentMethod.gateway === 'coinbase') {
    return new Coinbase(config).purchase(order);
  }

  if (paymentMethod.gateway === 'mgate') {
    return new MGate(config).purchase(order);
  }

  throw new Error('暂不支持该支付网关');
}

export async function GET(request: Request) {
  const session = await getSession();
  const userId = parsePositiveId(session?.id);
  if (userId === null) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const { page, pageSize } = parsePagination(
    searchParams.get('page'),
    searchParams.get('pageSize'),
    { fallbackPageSize: 10 },
  );
  const skip = (page - 1) * pageSize;

  try {
    const [total, orders] = await prisma.$transaction([
      prisma.order.count({
        where: {
          userId,
          type: 'recharge'
        }
      }),
      prisma.order.findMany({
        where: {
          userId,
          type: 'recharge'
        },
        orderBy: {
          createdAt: 'desc'
        },
        skip,
        take: pageSize
      })
    ]);

    return NextResponse.json({
      list: orders,
      pagination: {
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize)
      }
    });
  } catch (error: any) {
    console.error('Fetch recharge history failed:', error);
    return NextResponse.json({ error: '充值记录加载失败' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await getSession();
  const userId = parsePositiveId(session?.id);
  if (userId === null) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
    }
    const { amount, amount_usd, amount_cny, pay_type, paymentMethodId } = body as Record<string, unknown>;

    // New clients submit a CNY principal. The old `{amount_usd, amount_cny}`
    // shape is accepted for compatibility, but it is converted to a CNY
    // principal before the order and wallet are written.
    const usdRequested = amount_usd !== undefined && amount_usd !== null && amount_usd !== '';
    const cnyRequested = !usdRequested && amount_cny !== undefined && amount_cny !== null && amount_cny !== '';
    const usdAmount = usdRequested ? parsePositiveAmount(amount_usd, LEGACY_MAX_USD) : null;
    const cnyAmount = cnyRequested ? parsePositiveAmount(amount_cny, MAX_RECHARGE_CNY) : null;
    const legacyAmount = !usdRequested && !cnyRequested ? parsePositiveAmount(amount, MAX_RECHARGE_CNY) : null;

    if (usdRequested && usdAmount === null) {
      return NextResponse.json({ error: '请输入有效充值金额' }, { status: 400 });
    }
    if (cnyRequested && cnyAmount === null) {
      return NextResponse.json({ error: '请输入有效人民币充值金额' }, { status: 400 });
    }
    if (!usdRequested && !cnyRequested && legacyAmount === null) {
      return NextResponse.json({ error: '请输入有效充值金额' }, { status: 400 });
    }

    const requestedMethodId = paymentMethodId !== undefined && paymentMethodId !== null && paymentMethodId !== ''
      ? parsePositiveId(paymentMethodId)
      : null;
    if (paymentMethodId !== undefined && paymentMethodId !== null && paymentMethodId !== '' && requestedMethodId === null) {
      return NextResponse.json({ error: '支付方式不可用，请在后台检查配置' }, { status: 400 });
    }

    const configSetting = await prisma.systemSetting.findUnique({ where: { key: 'payment_types_config' } });
    const paymentConfig = parsePaymentConfig(configSetting?.value ?? null);
    const method = requestedMethodId
      ? await prisma.paymentMethod.findUnique({ where: { id: requestedMethodId } })
      : await prisma.paymentMethod.findFirst({ where: { status: 'active', gateway: 'epay' }, orderBy: { sortOrder: 'asc' } });

    if (!method || method.status !== 'active') {
      return NextResponse.json({ error: '支付方式不可用，请在后台检查配置' }, { status: 400 });
    }
    if (method.gateway === 'epay' && paymentConfig.enableRmb === false) {
      return NextResponse.json({ error: '人民币支付通道暂未开通' }, { status: 400 });
    }
    if ((method.gateway === 'coinbase' || method.gateway === 'mgate') && paymentConfig.enableCrypto === false) {
      return NextResponse.json({ error: '数字货币通道暂未开通' }, { status: 400 });
    }

    const feePercent = Number(method.feePercent) || 0;
    const feeFixed = Number(method.feeFixed) || 0;

    let baseAmount: number; // CNY principal credited to the wallet.
    let totalAmount: number; // CNY amount charged by the gateway.
    let usd2cny: number | null = null;
    let legacyUsd: number | null = null;

    if (usdRequested) {
      const rateSetting = await prisma.systemSetting.findUnique({ where: { key: 'recharge_usd2cny' } });
      const parsedRate = Number(rateSetting?.value);
      usd2cny = Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : DEFAULT_CRYPTO_CNY_RATE;
      legacyUsd = usdAmount as number;
      baseAmount = legacyUsdToCnyPrincipal(legacyUsd, usd2cny);
      totalAmount = cnyFromUsd(legacyUsd, usd2cny, feePercent / 100, feeFixed);

      // Old clients sent the fee-inclusive CNY total alongside the USD input.
      if (amount_cny !== undefined && amount_cny !== null && amount_cny !== '') {
        const clientTotal = parsePositiveAmount(amount_cny, MAX_RECHARGE_CNY);
        if (clientTotal === null || Math.abs(clientTotal - totalAmount) > 0.01) {
          return NextResponse.json({ error: '金额不匹配，请刷新后重试' }, { status: 400 });
        }
      }
    } else {
      baseAmount = (cnyAmount ?? legacyAmount) as number;
      totalAmount = fiatRechargeTotal(baseAmount, feePercent / 100, feeFixed);
    }
    const feeCny = roundCny(totalAmount - baseAmount);

    if (baseAmount < MIN_RECHARGE_CNY) {
      return NextResponse.json({ error: `人民币充值金额不能低于 ¥${MIN_RECHARGE_CNY}` }, { status: 400 });
    }
    if (!Number.isFinite(baseAmount) || baseAmount <= 0
      || !Number.isFinite(totalAmount) || totalAmount <= 0
      || !Number.isFinite(feeCny)) {
      console.error('Invalid recharge amount calculation', { baseAmount, totalAmount, feeCny });
      return NextResponse.json({ error: '充值订单创建失败' }, { status: 500 });
    }

    const details = {
        paymentMethodId: method.id,
        paymentMethodName: method.name,
        gateway: method.gateway,
        // Both the wallet principal and the gateway total are CNY for new orders.
        baseAmount,
        currency: 'CNY',
        feeAmount: feeCny,
        totalAmount,
        amountCny: totalAmount,
        ...(usd2cny !== null ? { usd2cny } : {}),
        ...(legacyUsd !== null ? { legacyUsdAmount: legacyUsd } : {}),
        ...(pay_type ? { payType: String(pay_type) } : {}),
    };

    const order = await prisma.order.create({
        data: {
            userId,
            amount: totalAmount, // Store total amount to be paid
            type: 'recharge',
            status: 'pending', 
            details: JSON.stringify({
              ...details,
              payment_method_id: method.id
            })
        }
    });

    try {
        const payUrl = await createPaymentUrl(method, { ...order, payType: pay_type || undefined });
        return NextResponse.json({
          ...order,
          payUrl,
          url: payUrl,
          // Upstream's `/pay/epay` envelope, which the recharge dialog reads.
          ok: true,
          data: { order_id: order.id, pay_url: payUrl, qr_code: null, amount_cny: totalAmount, currency: 'CNY' },
        });
    } catch (paymentError: unknown) {
        console.error('Create payment URL failed:', paymentError);
        await prisma.order.update({
            where: { id: order.id },
            data: {
                status: 'failed',
                details: JSON.stringify({
                    ...details,
                    payment_method_id: method.id,
                    error: '支付网关创建失败'
                })
            }
        });

        return NextResponse.json({ error: '支付网关创建失败' }, { status: 502 });
    }
  } catch (error: unknown) {
    console.error('Create recharge order failed:', error);
    return NextResponse.json({ error: '充值订单创建失败' }, { status: 500 });
  }
}
