import { prisma } from '@/lib/prisma';

/**
 * 后台「订阅规则」两个开关的服务端权威口径。
 *
 * 这两个键过去是死开关：设置页能改、界面还写着承诺，但全仓没有一行代码读它们
 * —— `POST /api/shop/switch` 永远允许变更、永远按比例折抵，运营者关掉等于没关。
 *
 * **缺行 = 开**（`value !== 'false'`），刻意与 `enable_email_alerts` 那组的
 * `=== 'true'` 相反。理由：接线之前线上的真实行为就是「允许变更 + 折抵」，把缺行
 * 判成关会让所有还没保存过这两个键的库一夜之间失去换套餐能力（回退现有功能）。
 * 所以设置页的渲染口径同步改成 `!== 'false'`：界面显示什么，服务端就是什么，
 * 两个方向都不许撒谎。
 */

export const ALLOW_SUBSCRIPTION_CHANGE_KEY = 'allow_subscription_change';
export const ENABLE_PRORATION_KEY = 'enable_proration';

/**
 * 服务端文案常量：客户端按精确文本匹配，禁止插值。
 *
 * 这条**不要**往 `app/pub/form-copy.ts` 的 `apiErrorTranslations` 里加映射：那张表
 * 只被登录/注册/找回密码/测速这四个公开表单消费（`getApiError`），而换套餐弹窗
 * `components/user-center/subscription/PlanCard.tsx` 是把 `response.msg` 原样渲染的。
 * 加进去等于死代码。用户中心正文的多语言是**全站 702 条硬编码中文**待接线那件事的
 * 一部分（见 `docs/upstream-frontend-spec.md`「未接线范围」），要翻就一起翻，
 * 不给单个新文案开小灶。
 */
export const MSG_SUBSCRIPTION_CHANGE_DISABLED = '订阅变更功能当前已关闭，请联系客服处理';

export type SubscriptionPolicy = {
  /** 「允许用户更改订阅」：关闭后换套餐一律拒绝（含团队结算），续费与新购不受影响。 */
  allowChange: boolean;
  /** 「开启折抵方案」：关闭后换套餐不折抵，按新套餐原价全额结算。 */
  proration: boolean;
};

export function parsePolicyFlag(value: string | null | undefined): boolean {
  return value !== 'false';
}

export async function getSubscriptionPolicy(): Promise<SubscriptionPolicy> {
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: [ALLOW_SUBSCRIPTION_CHANGE_KEY, ENABLE_PRORATION_KEY] } },
  });
  const map = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  return {
    allowChange: parsePolicyFlag(map[ALLOW_SUBSCRIPTION_CHANGE_KEY]),
    proration: parsePolicyFlag(map[ENABLE_PRORATION_KEY]),
  };
}
