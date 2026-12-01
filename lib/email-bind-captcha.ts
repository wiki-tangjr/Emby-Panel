import { prisma } from '@/lib/prisma';

/**
 * 后台「注册安全 → 邮箱验证码」(`enable_email_captcha`) 的服务端实现。
 * 界面承诺：「开启后用户购买完订阅后需要绑定邮箱时通过验证码验证。」
 *
 * 为什么接线点是 profile 路由而不是绑定向导：
 * - `/user/security` 的「绑定邮箱 / 更换邮箱」走 SecurityFlow
 *   (`recovery_channel_change`)，本来就要「确认身份 → 发码 → 验证码」三步，
 *   它一直符合这条承诺，与该开关无关；
 * - `PUT /api/auth/profile` 是**另一条**能写 `User.email` 的路，此前一个验证码
 *   都不要：拿到 cookie 的请求就能把恢复邮箱改成攻击者的地址，随后用
 *   「恢复账户」重置密码。开关打开时这条路必须带上一个**发给该新地址**的验证码；
 *   关闭时维持原行为（键缺失 = 关，见下）。
 *
 * 口径与 `lib/email-policy.ts` 一致：**后台是权威，关就是关**。界面渲染是
 * `=== 'true'`，所以键从未保存时生效行为也必须是关，在这里发明默认值等于偷偷
 * 改界面语义（注意 `email_verification_required` 用的是相反的 `!== 'false'`，
 * 各自匹配自己的界面，不要统一）。
 *
 * 发码复用已有的 `POST /api/auth/send-code`：登录态调用它会跳过注册类名单校验，
 * 那条分支本来就是为「已登录用户改绑邮箱」写的。本模块只负责校验并**一次性**
 * 消费那张码。
 */

/** 6 位数字，与注册/安全流程同一条格式。 */
const CODE_PATTERN = /^\d{6}$/;

export const MSG_CODE_REQUIRED = '请先通过邮箱验证码验证';
export const MSG_CODE_FORMAT = '请输入 6 位验证码';
/** 与注册路由同一条文案，五个 locale 已在 apiErrorTranslations 里备好译文。 */
export const MSG_CODE_INVALID = '验证码无效或已过期';
export const MSG_CODE_LOCKED = '验证码错误次数过多，请稍后再试';

/** 爆破保护窗口与 `VerificationCode` 的 5 分钟 TTL 对齐。 */
const WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export type EmailBindVerdict =
  | { ok: true }
  | { ok: false; error: string; status: number; /** 剩余等待分钟数，文案本身不插值。 */ retryAfterMinutes?: number };

async function readSetting(): Promise<boolean> {
  const row = await prisma.systemSetting.findUnique({ where: { key: 'enable_email_captcha' } });
  return row?.value === 'true';
}

export async function isEmailBindCaptchaEnabled(): Promise<boolean> {
  return readSetting();
}

/** 失败计数复用 `AuthThrottle`；`pruneAuthThrottle()` 的 24h 清理已覆盖这些行。 */
function counterId(userId: number, email: string) {
  return `email-bind:${userId}:${email}`;
}

async function readCounter(userId: number, email: string) {
  return prisma.authThrottle.findUnique({ where: { id: counterId(userId, email) } });
}

async function recordFailure(userId: number, email: string) {
  const id = counterId(userId, email);
  const now = Date.now();
  const existing = await readCounter(userId, email);
  const stale = !existing || now - existing.windowStart.getTime() > WINDOW_MS;
  const attempts = stale ? 1 : existing.attempts + 1;
  const data = {
    attempts,
    windowStart: stale ? new Date(now) : existing.windowStart,
    // 到顶之后不再发码也不再校验，等窗口自然滑走。
    lockedUntil: attempts >= MAX_ATTEMPTS ? new Date(now + WINDOW_MS) : null,
  };
  await prisma.authThrottle
    .upsert({ where: { id }, update: data, create: { id, ...data } })
    .catch(() => undefined);
}

/**
 * 校验并消费一张发给 `email` 的验证码。返回 `null` 表示放行，否则返回要直接回给
 * 前端的稳定文案（客户端按精确文本查 `apiErrorTranslations`，插值会让非中文
 * locale 静默掉回裸中文，所以剩余等待时间走 `retryAfterMinutes` 字段）。
 */
export async function consumeEmailBindCode(
  userId: number,
  email: string,
  rawCode: unknown,
): Promise<EmailBindVerdict> {
  if (!(await readSetting())) return { ok: true };

  const code = String(rawCode ?? '').replace(/\s+/g, '');
  if (!code) return { ok: false, error: MSG_CODE_REQUIRED, status: 400 };
  if (!CODE_PATTERN.test(code)) return { ok: false, error: MSG_CODE_FORMAT, status: 400 };

  const counter = await readCounter(userId, email);
  if (counter) {
    const now = Date.now();
    const fresh = now - counter.windowStart.getTime() <= WINDOW_MS;
    if (fresh && counter.attempts >= MAX_ATTEMPTS) {
      const until = counter.lockedUntil ?? new Date(counter.windowStart.getTime() + WINDOW_MS);
      const minutes = Math.max(1, Math.ceil((until.getTime() - now) / 60_000));
      return { ok: false, error: MSG_CODE_LOCKED, status: 429, retryAfterMinutes: minutes };
    }
  }

  const row = await prisma.verificationCode.findFirst({
    where: { email, code, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) {
    await recordFailure(userId, email);
    return { ok: false, error: MSG_CODE_INVALID, status: 400 };
  }

  // 删码与清计数同生同死：留码 = 可重放，留计数 = 成功后仍被错误计数拖着。
  await prisma
    .$transaction([
      prisma.verificationCode.delete({ where: { id: row.id } }),
      prisma.authThrottle.deleteMany({ where: { id: counterId(userId, email) } }),
    ])
    .catch(() => undefined);
  return { ok: true };
}
