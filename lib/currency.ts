/**
 * 站内资金展示的单一实现。
 *
 * 站内钱包、套餐、佣金、卡密和代理商结算以人民币为主；支付网关的旧字段仍
 * 允许兼容上游的美元请求，但新页面和新订单不再把美元作为用户可见的账本单位。
 * 运营者仍可在后台配置展示标签，未配置时统一回落到人民币。
 */

/** 后台没配过时的钱包符号。 */
export const CURRENCY_SYMBOL_DEFAULT = '¥';

/** 后台没配过时的钱包单位名。 */
export const CURRENCY_UNIT_DEFAULT = 'CNY';

/**
 * 易支付网关实收金额的符号，固定 `¥`。
 *
 * 不跟随 `currency_symbol`：`app/api/recharge/route.ts` 的 `totalAmount` 与
 * `details.amountCny` 恒为人民币，`RechargeDialog` 第 2 步展示的也是这个数。
 */
export const GATEWAY_CNY_SYMBOL = '¥';

/** 符号/单位都是短标签，运营者误粘一段话不该灌进页面上每一个价格。 */
const MAX_LABEL_CHARS = 8;

function normalize(value: unknown, fallback: string, transform?: (text: string) => string): string {
  const text = String(value ?? '').trim();
  if (!text) return fallback;
  const shaped = transform ? transform(text) : text;
  if (!shaped) return fallback;
  return shaped.slice(0, MAX_LABEL_CHARS);
}

/**
 * 钱包金额（余额、佣金、套餐价、卡密面值）使用的符号。
 *
 * 入参就是 `/api/public/config` 或 `/api/admin/site-config` 返回的那张表，
 * 允许 null/undefined —— 未登录、接口失败、键没配过都必须能渲染出确定的符号，
 * 不能让价格变成 `12.00` 这种没有单位的裸数。
 */
export function walletSymbol(config: Record<string, unknown> | null | undefined): string {
  return normalize(config?.currency_symbol, CURRENCY_SYMBOL_DEFAULT);
}

/** 钱包单位名，用于 `钱包余额 (CNY)` 这类带括号的标签。 */
export function walletUnit(config: Record<string, unknown> | null | undefined): string {
  return normalize(config?.currency_unit, CURRENCY_UNIT_DEFAULT, (text) => text.toUpperCase());
}

/**
 * 钱包金额的两个小数展示。
 *
 * 与 `formatPlanPrice`（整数不带小数、其余一位小数）刻意分开：套餐卡是营销价，
 * 余额/佣金/订单是账面钱，账面钱必须显示到分，否则 `¥12` 与 `¥12.49` 看着一样。
 */
export function formatWalletAmount(value: unknown, symbol: string): string {
  const num = Number(value);
  const safe = Number.isFinite(num) ? num : 0;
  return `${symbol}${safe.toFixed(2)}`;
}

/**
 * 一条订单的 `amount` 字段是哪个币种。
 *
 * `Order.amount` 不是单一币种，判据来自两个写入点：
 * - `app/api/recharge/route.ts` 写 `totalAmount`（网关实收，恒 CNY）；
 * - 新数字货币订单也写人民币本金；只有带有 `currency: 'USD'` 的历史订单
 *   仍按旧的代币金额语义展示；
 * - 其余类型（`plan_purchase` / `plan_switch` / `traffic` / `redeem_generate` /
 *   `redeem` / `team_settlement`）全部由钱包扣减而来，是钱包单位。
 *
 * 混币列表（用户中心「最近流水」走 `/api/shop/all-orders`，不分 type 全量返回）
 * 必须逐行判符号，不能整列套一个。
 */
/**
 * 货币单位代码 → 中文币种名，供定价页脚注使用。表里没有的代码原样返回，
 * 这样后台自定义单位时不会被错误翻译。
 */
const CURRENCY_WORDS: Record<string, string> = {
  CNY: '人民币',
  RMB: '人民币',
  USD: '美元',
  EUR: '欧元',
  GBP: '英镑',
  JPY: '日元',
  HKD: '港币',
  TWD: '新台币',
  KRW: '韩元',
  SGD: '新加坡元',
  AUD: '澳元',
  CAD: '加拿大元',
  USDT: 'USDT',
  USDC: 'USDC',
};

/**
 * 把「以上价格以{unit}计」里的占位符换成币种名。
 *
 * 入参是整句脚注而不是单位。找不到 `{unit}` 时原样返回，不做任何改动。
 */
export function localizeCurrencyWord(sentence: string, config: Record<string, unknown> | null | undefined): string {
  if (!sentence.includes('{unit}')) return sentence;
  const code = walletUnit(config);
  return sentence.replace('{unit}', CURRENCY_WORDS[code] || code);
}

export function orderAmountSymbol(
  order: { type?: string | null; details?: string | null } | null | undefined,
  wallet: string,
): string {
  if (!order) return wallet;
  if (order.type !== 'recharge') return wallet;

  try {
    const details = JSON.parse(order.details || '{}') as Record<string, unknown>;
    if (details.gateway === 'crypto') {
      if (details.currency === 'CNY') return wallet;
      const token = String(details.token || details.paymentCurrency || '').trim().toUpperCase();
      return token ? `${token} ` : wallet;
    }
    return GATEWAY_CNY_SYMBOL;
  } catch {
    // details 坏掉时按网关 CNY 处理：recharge 的 amount 绝大多数情况就是它。
    return GATEWAY_CNY_SYMBOL;
  }
}
