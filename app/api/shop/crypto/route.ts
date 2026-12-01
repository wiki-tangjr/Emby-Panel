import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { findWalletAddress, parseCryptoChains } from '@/lib/payment/crypto';
import {
  DEFAULT_CRYPTO_CNY_RATE,
  MAX_RECHARGE_CNY,
  MIN_RECHARGE_CNY,
  cryptoTokenAmountFromCny,
  legacyUsdToCnyPrincipal,
} from '@/lib/payment/recharge-currency';
import { prisma } from '@/lib/prisma';

/** Upstream's `POST /api/v1/pay/crypto` request body. */
type CryptoRequest = { chain?: unknown; token?: unknown; amount?: unknown; amount_cny?: unknown };

/** Upstream's `POST /api/v1/pay/crypto` success payload. */
type CryptoResult = {
  amount: number;
  amount_cny: number;
  cny_per_token: number;
  token: string;
  chain: string;
  wallet_address: string;
};

function parsePositiveAmount(value: unknown, max: number): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 && value <= max ? value : null;
  }
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) && parsed > 0 && parsed <= max ? parsed : null;
}

/**
 * Open a digital-currency recharge order.
 *
 * Answers with the same envelope and fields as upstream's `POST /pay/crypto` so
 * the copied dialog can render its second step unchanged. Upstream proxies a
 * hosted gateway that also detects the transfer; we only hand out our own
 * deposit address, so the order stays `pending` and an admin settles it from
 * the console (确认到账), which reuses `settleOrder` and therefore credits
 * exactly the principal recorded in `details.baseAmount`.
 *
 * The new contract is `{ amount_cny }`: the wallet is credited in CNY and the
 * server computes the token quantity from the configured CNY/token quote. The
 * old `{ amount }` field remains accepted as a USD-like compatibility request.
 */
export async function POST(request: Request) {
  const session = (await getSession()) as { id?: number } | null;
  if (!session || session.id == null) {
    return NextResponse.json({ ok: false, msg: 'Unauthorized' }, { status: 401 });
  }

  let body: CryptoRequest;
  try {
    body = (await request.json()) as CryptoRequest;
  } catch {
    return NextResponse.json({ ok: false, msg: '请求体格式错误' }, { status: 400 });
  }

  const chain = String(body.chain ?? '').trim().slice(0, 24);
  const token = String(body.token ?? '').trim().toUpperCase().slice(0, 16);
  const hasCnyAmount = body.amount_cny !== undefined && body.amount_cny !== null && body.amount_cny !== '';
  const amountCny = hasCnyAmount ? parsePositiveAmount(body.amount_cny, MAX_RECHARGE_CNY) : null;
  const legacyUsd = hasCnyAmount ? null : parsePositiveAmount(body.amount, 100000);

  if (!chain || !token) {
    return NextResponse.json({ ok: false, msg: '请选择主链和代币' }, { status: 400 });
  }
  if (hasCnyAmount && (amountCny === null || amountCny < MIN_RECHARGE_CNY)) {
    return NextResponse.json({ ok: false, msg: '请输入有效人民币充值金额' }, { status: 400 });
  }
  if (!hasCnyAmount && legacyUsd === null) {
    return NextResponse.json({ ok: false, msg: '请输入有效充值金额' }, { status: 400 });
  }

  try {
    const [chainsSetting, configSetting, cryptoRateSetting, legacyRateSetting] = await Promise.all([
      prisma.systemSetting.findUnique({ where: { key: 'recharge_crypto_chains' } }),
      prisma.systemSetting.findUnique({ where: { key: 'payment_types_config' } }),
      prisma.systemSetting.findUnique({ where: { key: 'recharge_crypto_cny_rate' } }),
      prisma.systemSetting.findUnique({ where: { key: 'recharge_usd2cny' } }),
    ]);

    let enableCrypto = true;
    if (configSetting?.value) {
      try {
        enableCrypto = JSON.parse(configSetting.value)?.enableCrypto !== false;
      } catch {
        // A malformed switch row must not silently enable a disabled channel.
        enableCrypto = false;
      }
    }
    if (!enableCrypto) {
      return NextResponse.json({ ok: false, msg: '数字货币通道暂未开通' }, { status: 400 });
    }

    const chains = parseCryptoChains(chainsSetting?.value ?? null);
    const walletAddress = findWalletAddress(chains, chain, token);
    if (!walletAddress) {
      return NextResponse.json({ ok: false, msg: '所选主链或代币暂不支持' }, { status: 400 });
    }

    const configuredRate = Number(cryptoRateSetting?.value);
    const legacyRate = Number(legacyRateSetting?.value);
    const cnyPerToken = Number.isFinite(configuredRate) && configuredRate > 0
      ? configuredRate
      : Number.isFinite(legacyRate) && legacyRate > 0
        ? legacyRate
        : DEFAULT_CRYPTO_CNY_RATE;
    const principalCny = amountCny ?? legacyUsdToCnyPrincipal(legacyUsd as number, cnyPerToken);
    if (principalCny < MIN_RECHARGE_CNY) {
      return NextResponse.json({ ok: false, msg: `人民币充值金额不能低于 ¥${MIN_RECHARGE_CNY}` }, { status: 400 });
    }
    const tokenAmount = cryptoTokenAmountFromCny(principalCny, cnyPerToken);
    if (!principalCny || !tokenAmount) {
      return NextResponse.json({ ok: false, msg: '充值金额计算失败，请联系管理员' }, { status: 400 });
    }

    const order = await prisma.order.create({
      data: {
        userId: session.id,
        amount: principalCny,
        type: 'recharge',
        status: 'pending',
        details: JSON.stringify({
          gateway: 'crypto',
          chain,
          token,
          wallet_address: walletAddress,
          baseAmount: principalCny,
          currency: 'CNY',
          amountCny: principalCny,
          tokenAmount,
          cnyPerToken,
          ...(legacyUsd !== null ? { legacyUsdAmount: legacyUsd } : {}),
        }),
      },
    });

    const data: CryptoResult = {
      amount: tokenAmount,
      amount_cny: principalCny,
      cny_per_token: cnyPerToken,
      token,
      chain,
      wallet_address: walletAddress,
    };
    return NextResponse.json({ ok: true, data, order_id: order.id });
  } catch (error) {
    console.error('Create crypto recharge order failed:', error);
    return NextResponse.json({ ok: false, msg: '发起支付失败，请重试' }, { status: 500 });
  }
}
