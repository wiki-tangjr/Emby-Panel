import { prisma } from '@/lib/prisma';

/**
 * 后台「系统设置 → 安全设置 → 注册安全」里两个开关的服务端实现：
 *
 * - `block_gmail_aliases`：「开启后Gmail多别名将无法注册」
 * - `enable_email_whitelist` + `email_whitelist_domains`：「开启后在名单中的邮箱后缀才允许进行注册」
 *
 * 与 `lib/auth-throttle.ts` 同一条原则：**后台是权威，关就是关**。键从未保存时
 * 界面渲染为关，所以生效行为也必须是关；在这里发明默认值等于偷偷改界面语义。
 *
 * 两个刻意的口径决定（都不是照字面最省事的那种，理由写在这里免得以后被"修"回去）：
 *
 * 1. Gmail 别名按**归一化后是否已被占用**判断，而不是按"长得像别名"就拒。
 *    后者会误伤大量真实用户 —— `john.smith@gmail.com` 本身就是一个带点的正常
 *    地址，Gmail 并不认为它是别名。真正要拦的滥用是"一个人用 `+tag` 和加点
 *    变体注册无限个试用号"，所以规则是：把 Gmail 地址归一化（去点、去 `+tag`、
 *    `googlemail.com` 视作 `gmail.com`）后，若已有账号占用同一归一化键就拒。
 *    第一个用该地址注册的人不受影响，第二个别名变体才会被挡。
 * 2. 白名单开启而域名列表为空时**全部拒绝**（fail closed）。界面写的就是"在名单
 *    中的才允许"，空名单里没有谁，所以按字面没人能注册。这是个能自己把注册打死
 *    的配置陷阱，因此在设置页同时给出显式提示（见 app/admin/settings/page.tsx），
 *    而不是改成静默放行 —— 静默放行等于开关是假的。
 *
 * 作用域只有**自助注册**（`/api/auth/register` 与它前面的 `/api/auth/send-code`）。
 * 管理员建号、代理商建号、后台导入都不受这两个开关约束：设置开关的人就是运营方
 * 自己，拦他等于拦自己。
 *
 * 文案必须是稳定字符串：客户端按**精确文本**查 `apiErrorTranslations`
 * （app/pub/form-copy.ts），插值会让所有非中文 locale 静默掉回裸中文。
 */

export const MSG_GMAIL_ALIAS_TAKEN = '该 Gmail 别名邮箱已被注册';
export const MSG_DOMAIN_NOT_ALLOWED = '当前邮箱后缀不允许注册';

/** 与 send-code 路由里那条一致；注册路由此前只靠发码那一步兜格式，这里复用同一条。 */
export const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

export type EmailPolicySettings = {
  blockGmailAliases: boolean;
  whitelistEnabled: boolean;
  whitelistDomains: string[];
};

async function readSettings(keys: string[]) {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  return Object.fromEntries(rows.map((row) => [row.key, row.value])) as Record<string, string>;
}

/** 名单支持逗号/分号/空白/换行分隔，允许带前导 `@`，大小写不敏感。 */
export function parseDomainList(raw: string | undefined | null): string[] {
  return String(raw ?? '')
    .split(/[\s,;，、]+/)
    .map((item) => item.trim().toLowerCase().replace(/^@+/, ''))
    .filter((item) => item.length > 0);
}

export async function readEmailPolicySettings(): Promise<EmailPolicySettings> {
  const settings = await readSettings([
    'block_gmail_aliases',
    'enable_email_whitelist',
    'email_whitelist_domains',
  ]);
  return {
    blockGmailAliases: settings.block_gmail_aliases === 'true',
    whitelistEnabled: settings.enable_email_whitelist === 'true',
    whitelistDomains: parseDomainList(settings.email_whitelist_domains),
  };
}

/** 已 lower-case 的邮箱拆成 `{ local, domain }`；格式不合法时返回 null。 */
function splitEmail(email: string) {
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  return { local: email.slice(0, at), domain: email.slice(at + 1) };
}

/**
 * Gmail 归一化键。非 Gmail 域名返回 null（不参与别名判重）。
 * `john.smith+films@gmail.com` 与 `johnsmith@googlemail.com` 得到同一个键。
 */
export function gmailAliasKey(email: string): string | null {
  const parts = splitEmail(email);
  if (!parts || !GMAIL_DOMAINS.has(parts.domain)) return null;
  const base = parts.local.split('+')[0]?.replace(/\./g, '') ?? '';
  return base ? `gmail:${base}` : null;
}

/**
 * 判断一个（已小写的）邮箱能否用于自助注册。返回 null 表示放行，否则返回要
 * 直接回给前端的稳定文案。
 */
export async function checkEmailPolicy(
  rawEmail: string,
  override?: EmailPolicySettings,
): Promise<string | null> {
  const email = String(rawEmail ?? '').trim().toLowerCase();
  if (!email) return null;

  const settings = override ?? (await readEmailPolicySettings());
  const parts = splitEmail(email);

  if (settings.whitelistEnabled) {
    const domain = parts?.domain ?? '';
    // 空名单 = 谁都不在名单里（fail closed，见文件头注释）。
    if (!domain || !settings.whitelistDomains.includes(domain)) {
      return MSG_DOMAIN_NOT_ALLOWED;
    }
  }

  if (settings.blockGmailAliases && parts) {
    const key = gmailAliasKey(email);
    if (key) {
      // 归一化没法下推到 SQL（SQLite 侧要 replace + substr 组合），所以只把
      // Gmail 域名的地址捞出来在内存里比。集合大小 = 站内 Gmail 账号数，且
      // 仅在开关打开时才付这次查询；只取 email 一列。若将来 Gmail 账号上万，
      // 正确做法是给 User 加一列 emailKey 并建唯一索引，而不是在这里加缓存。
      const candidates = await prisma.user.findMany({
        where: {
          email: { not: null },
          OR: [{ email: { endsWith: '@gmail.com' } }, { email: { endsWith: '@googlemail.com' } }],
        },
        select: { email: true },
      });
      const taken = candidates.some((row) => gmailAliasKey(String(row.email).toLowerCase()) === key);
      if (taken) return MSG_GMAIL_ALIAS_TAKEN;
    }
  }

  return null;
}
