import { NextResponse } from 'next/server';

import { getSession } from '@/lib/auth';
import { parseCryptoChains, toPayInfoChains } from '@/lib/payment/crypto';
import {
  DEFAULT_CRYPTO_CNY_RATE,
  MAX_RECHARGE_CNY,
  MIN_RECHARGE_CNY,
} from '@/lib/payment/recharge-currency';
import { prisma } from '@/lib/prisma';

type EpayChannel = { pay_types: string[] };

/** Shape upstream's `GET /api/v1/pay/info` answers with. */
type PayInfo = {
  currency: 'CNY';
  min_cny: number;
  max_cny: number;
  crypto_cny_rate: number;
  usd2cny: number;
  fee_rate: number;
  fee_fixed: number;
  epay: EpayChannel[];
  chains: Array<{ chain: string; supported_tokens: string[] }>;
};

const DEFAULT_USD2CNY = 7.2;
const DEFAULT_PAY_TYPES = ['alipay'];

function parseNumber(value: string | null, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePayTypes(raw: string | null): string[] {
  if (!raw) return DEFAULT_PAY_TYPES;
  try {
    const parsed = JSON.parse(raw);
    const list = (Array.isArray(parsed) ? parsed : []).map((item) => String(item).trim()).filter(Boolean);
    return list.length > 0 ? list : DEFAULT_PAY_TYPES;
  } catch {
    // Comma-separated fallback for hand-edited settings rows.
    const list = raw.split(',').map((item) => item.trim()).filter(Boolean);
    return list.length > 0 ? list : DEFAULT_PAY_TYPES;
  }
}

function parsePaymentConfig(raw: string | null): { enableRmb?: boolean; enableCrypto?: boolean } {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Payment configuration for the recharge dialog.
 *
 * Keeps the old `usd2cny` field for older clients, but new clients consume the
 * explicit CNY fields. Wallet addresses stay server side: only the chain/token
 * names are advertised here, `POST /api/shop/crypto` resolves the address again.
 *
 * Both channels honour the console's `payment_types_config` switches, so turning
 * one off hides it everywhere at once instead of leaving a dead card behind.
 */
export async function GET() {
  const session = (await getSession()) as { id?: number } | null;
  if (!session || session.id == null) {
    return NextResponse.json({ ok: false, msg: 'Unauthorized' }, { status: 401 });
  }

  try {
    const [rateSetting, cryptoRateSetting, payTypeSetting, configSetting, chainsSetting, methods] = await Promise.all([
      prisma.systemSetting.findUnique({ where: { key: 'recharge_usd2cny' } }),
      prisma.systemSetting.findUnique({ where: { key: 'recharge_crypto_cny_rate' } }),
      prisma.systemSetting.findUnique({ where: { key: 'recharge_pay_types' } }),
      prisma.systemSetting.findUnique({ where: { key: 'payment_types_config' } }),
      prisma.systemSetting.findUnique({ where: { key: 'recharge_crypto_chains' } }),
      prisma.paymentMethod.findMany({ where: { status: 'active' }, orderBy: { sortOrder: 'asc' } }),
    ]);

    const config = parsePaymentConfig(configSetting?.value ?? null);
    const enableRmb = config.enableRmb !== false;
    const enableCrypto = config.enableCrypto !== false;

    const epayMethods = enableRmb ? methods.filter((method) => method.gateway === 'epay') : [];
    // Fee is expressed as a rate (0.03 = 3%) upstream, our column stores percent.
    const feePercent = epayMethods[0]?.feePercent ?? 0;
    const feeFixed = epayMethods[0]?.feeFixed ?? 0;
    const legacyUsd2cny = parseNumber(rateSetting?.value ?? null, DEFAULT_USD2CNY);
    const cryptoCnyRate = parseNumber(cryptoRateSetting?.value ?? null, legacyUsd2cny || DEFAULT_CRYPTO_CNY_RATE);

    const data: PayInfo = {
      currency: 'CNY',
      min_cny: MIN_RECHARGE_CNY,
      max_cny: MAX_RECHARGE_CNY,
      crypto_cny_rate: cryptoCnyRate,
      // Compatibility only; no new UI should label a user amount as USD.
      usd2cny: legacyUsd2cny,
      fee_rate: (Number.isFinite(feePercent) ? feePercent : 0) / 100,
      fee_fixed: Number.isFinite(feeFixed) ? feeFixed : 0,
      epay: epayMethods.length > 0 ? [{ pay_types: parsePayTypes(payTypeSetting?.value ?? null) }] : [],
      chains: enableCrypto ? toPayInfoChains(parseCryptoChains(chainsSetting?.value ?? null)) : [],
    };

    return NextResponse.json({ ok: true, data });
  } catch (error) {
    console.error('Fetch pay info failed:', error);
    return NextResponse.json({ ok: false, msg: '加载支付信息失败' }, { status: 500 });
  }
}
