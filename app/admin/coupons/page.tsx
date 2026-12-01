'use client';

import { useState } from 'react';
import clsx from 'clsx';
import { BadgePercent, Receipt } from 'lucide-react';
import CouponListTab from '@/components/admin/CouponListTab';
import CouponUsagesTab from '@/components/admin/CouponUsagesTab';

const TABS = [
  { id: 'list', label: '优惠码', icon: BadgePercent },
  { id: 'usages', label: '优惠码记录', icon: Receipt },
] as const;

type CouponTabId = (typeof TABS)[number]['id'];

/**
 * Upstream splits this into two console routes (财务管理 → 优惠码 / 优惠码记录).
 * We keep one page with the same two views behind tabs, matching how 邀请返利
 * already groups its related tables.
 */
export default function AdminCouponsPage() {
  const [tab, setTab] = useState<CouponTabId>('list');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">优惠码管理</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          套餐折扣优惠码的发行、可用套餐范围与使用记录。
        </p>
      </div>

      <div
        role="tablist"
        aria-label="优惠码视图"
        className="inline-flex w-full flex-wrap gap-1 rounded-2xl border border-gray-100 bg-white p-1.5 shadow-sm dark:border-gray-800 dark:bg-[#161b22] sm:w-auto"
      >
        {TABS.map((item) => {
          const Icon = item.icon;
          const isActive = tab === item.id;
          return (
            <button
              key={item.id}
              role="tab"
              type="button"
              aria-selected={isActive}
              onClick={() => setTab(item.id)}
              className={clsx(
                'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition-colors duration-200',
                isActive
                  ? 'bg-orange-50 text-orange-600 dark:bg-orange-900/20 dark:text-orange-300'
                  : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200',
              )}
            >
              <Icon size={16} />
              {item.label}
            </button>
          );
        })}
      </div>

      {tab === 'list' && <CouponListTab />}
      {tab === 'usages' && <CouponUsagesTab />}
    </div>
  );
}
