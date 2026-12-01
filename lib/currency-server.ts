import { prisma } from '@/lib/prisma';
import {
  CURRENCY_SYMBOL_DEFAULT,
  CURRENCY_UNIT_DEFAULT,
  walletSymbol,
  walletUnit,
} from '@/lib/currency';

/**
 * 服务端读取「货币设置」，供 API 路由拼错误文案与通知正文用。
 *
 * 与 `lib/currency.ts` 的纯函数分开，是因为这里要查库，而那份纯函数必须能被
 * 浏览器端（无 prisma）和服务端同时 import。两边共用同一组默认常量与同一套
 * 归一化规则，所以后台、前台、通知三处的符号不会各算一套。
 *
 * 读不到行（运营者从没保存过这两个键）或查库失败都必须回落到默认符号：
 * 报错文案里缺了货币符号会让「提现金额不能低于 100」这种守卫失去意义，
 * 但更不能因为一次数据库抖动就 500 掉一个本来合法的提现请求。
 */
export type CurrencyDisplay = {
  /** 钱包金额符号（余额、佣金、套餐价）。 */
  symbol: string;
  /** 钱包单位名（默认 `CNY`），用于 `钱包余额 (CNY)` 这类标签。 */
  unit: string;
};

const CURRENCY_KEYS = ['currency_symbol', 'currency_unit'] as const;

export async function getCurrencyDisplay(): Promise<CurrencyDisplay> {
  let config: Record<string, string> = {};
  try {
    const rows = await prisma.systemSetting.findMany({
      where: { key: { in: [...CURRENCY_KEYS] } },
    });
    config = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  } catch (error) {
    console.error('[currency] failed to read currency settings, using defaults:', error);
  }

  return {
    symbol: walletSymbol(config) || CURRENCY_SYMBOL_DEFAULT,
    unit: walletUnit(config) || CURRENCY_UNIT_DEFAULT,
  };
}
