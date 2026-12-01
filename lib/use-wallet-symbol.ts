'use client';

import { useEffect, useState } from 'react';
import { CURRENCY_SYMBOL_DEFAULT, CURRENCY_UNIT_DEFAULT, walletSymbol, walletUnit } from '@/lib/currency';

/**
 * 浏览器端读取钱包货币符号。
 *
 * **为什么不是 Context Provider**：`UserOverviewPage` / `UserInvitePage` /
 * `UserFundOrdersPage` / `UserRedeemPage` / 后台六个页面都要这个符号，但它们的
 * layout 各不相同（`app/user/layout.tsx`、`app/admin/layout.tsx`、`app/pricing`
 * 直接挂 `Header`）。挂 Provider 要动三棵 layout 树并排好与 `LanguageProvider` /
 * `ThemeProvider` 的嵌套顺序；一个带模块级缓存的 hook 改动面小得多，而且
 * `Header` / `Footer` / `pricing` 本来就在各自 fetch `/api/public/config`，
 * 这里只是把「同一份配置的第 N 次读取」合并掉。
 *
 * **缓存是模块级的**：同一次页面渲染里挂 8 个组件也只发 1 次请求，
 * 跨路由跳转复用同一个已解析的 promise（`no-store` 只影响 HTTP 缓存，不影响这里）。
 *
 * **首帧必须是默认符号 `¥` 而不是空串**：配置加载后再替换为后台设置的符号，
 * 如果首帧渲染成 `12.00`（没有符号），`theme-sweep` 会把它当成一个独立的短文本
 * 采样对象，而且用户会看到金额前面闪一下空缺。宁可先画默认符号再纠正。
 */

type WalletCurrency = { symbol: string; unit: string };

const FALLBACK: WalletCurrency = { symbol: CURRENCY_SYMBOL_DEFAULT, unit: CURRENCY_UNIT_DEFAULT };

let cached: Promise<WalletCurrency> | null = null;

function loadWalletCurrency(): Promise<WalletCurrency> {
  if (cached) return cached;

  cached = fetch('/api/public/config', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((config: Record<string, unknown> | null) => {
      if (!config || typeof config !== 'object') return FALLBACK;
      const symbol = walletSymbol(config);
      const unit = walletUnit(config);
      return {
        symbol: symbol || FALLBACK.symbol,
        unit: unit || FALLBACK.unit,
      };
    })
    .catch(() => {
      // 配置接口挂了不该让金额失去单位；同时清掉缓存，下次挂载重试。
      cached = null;
      return FALLBACK;
    });

  return cached;
}

/** 测试与后台保存后调用：丢掉缓存，让下一次挂载重新读配置。 */
export function invalidateWalletCurrency(): void {
  cached = null;
}

export function useWalletCurrency(): WalletCurrency {
  const [currency, setCurrency] = useState<WalletCurrency>(FALLBACK);

  useEffect(() => {
    let alive = true;
    loadWalletCurrency().then((value) => {
      if (alive) setCurrency(value);
    });
    return () => {
      alive = false;
    };
  }, []);

  return currency;
}

/** 只要符号（绝大多数调用点）。 */
export function useWalletSymbol(): string {
  return useWalletCurrency().symbol;
}
