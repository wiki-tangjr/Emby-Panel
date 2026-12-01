import { prisma } from '@/lib/prisma';
import {
  getNotifyDedupHours,
  runNotification,
  selectExpiringUsers,
  selectLowTrafficUsers,
  LIFECYCLE_EXPIRING_DAYS,
  LIFECYCLE_TRAFFIC_LOW_RATIO,
  type NotifyTemplateKey,
} from '@/lib/notify';

/**
 * 自动邮件提醒（后台「邮箱设置 → 通知与测试 → 邮件提醒功能」= `enable_email_alerts`）。
 *
 * 这个开关此前是死开关：设置页能改，但**没有任何定时任务读它**。运营者打开后
 * 以为用户会自动收到到期 / 流量提醒，实际上只有他手动去「通知中心」点发送才会发。
 * 接线后由小时级 sweep 自动执行，界面写的那句承诺才成立：
 * 「开启后用户订阅即将到期（7天内）或流量不足（低于20%）时会收到邮件通知」。
 *
 * 三条设计原则（每条都对应一个已经踩过的坑）：
 *
 * 1. **后台渲染就是规格，关就是关**。界面是 `settings['enable_email_alerts'] === 'true'`，
 *    即键**从未保存时显示为关**，所以生效行为也必须是关。在这里发明「默认开」等于
 *    偷偷改界面语义，也会让没配 SMTP 的站点在升级后突然开始往 spool 里灌邮件。
 *    （注意这与 `tg_notify_*` 那组的 `!== 'false'` 口径**相反**，各自匹配自己的界面。）
 *
 * 2. **去重必须在投递前判，不能让 runNotification 判**。`runNotification` 会为
 *    **每个 attempt 写一行 NotifyLog，包括 skipped**——那是为「运营者手动点一次、
 *    要看清每个人为什么没收到」设计的。直接把它挂上小时级定时器，结果是每个已通知
 *    过的用户每小时多一行「N 小时内已发送过，自动跳过」，一天 23 行、一个月近 700 行，
 *    审计表被自己的去重记录淹没。所以这里先按 `NotifyLog(status='sent')` 自行过滤，
 *    只把**真正要发的人**交给 runNotification。
 *
 * 3. **模板、变量、脱敏、静默期一律复用 `lib/notify.ts`**，不另写一套文案。
 *    于是「通知中心」里编辑的模板对自动提醒同样生效，dryRun 预览所见即自动所发；
 *    静默期也与手动发送**共享**——运营者两小时前刚手动发过到期提醒，sweep 不会重发。
 */

/** 界面承诺的两个阈值。定义在 lib/notify.ts 里，手动通知与本自动 sweep 共用同一份，
 *  以免「预览选中的人群」与「半夜自动发出的人群」悄悄分叉。
 *  到期窗口是 7 天（Telegram 那边界面写的是 3 天，两条承诺各自独立）。 */
export const EMAIL_EXPIRY_REMINDER_DAYS = LIFECYCLE_EXPIRING_DAYS;
export const EMAIL_TRAFFIC_LOW_RATIO = LIFECYCLE_TRAFFIC_LOW_RATIO;

/** 单次交给 runNotification 的最大人数：定时器不该一口气吃掉整库。 */
const CHUNK = 200;

export type EmailAlertSweepResult = {
  /** 开关是否生效。false 时其余计数全为 0（不是「扫了但没人合格」）。 */
  enabled: boolean;
  scanned: number;
  expirySent: number;
  trafficSent: number;
  /** 命中窗口但没绑邮箱：无处可投，只计数不写审计行（否则每小时刷一行）。 */
  skippedNoEmail: number;
  /** 静默期内已发过：投递前就被过滤掉，同样不写审计行。 */
  deduped: number;
  failures: number;
};

const EMPTY: Omit<EmailAlertSweepResult, 'enabled'> = {
  scanned: 0, expirySent: 0, trafficSent: 0, skippedNoEmail: 0, deduped: 0, failures: 0,
};

async function getSettings(keys: string[]) {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  return Object.fromEntries(rows.map((row) => [row.key, (row.value ?? '').trim()])) as Record<string, string>;
}

/**
 * 静默期过滤：返回其中**尚未在本窗口内收到过该模板邮件**的用户 id。
 * 与 runNotification 内部同一张表、同一口径（template + channel='email' + status='sent'），
 * 所以手动发送与自动提醒共享静默期，不会互相重复轰炸同一个人。
 */
async function notYetSent(userIds: number[], template: NotifyTemplateKey, hours: number) {
  if (hours <= 0) return userIds;
  const since = new Date(Date.now() - hours * 3_600_000);
  const rows = await prisma.notifyLog.findMany({
    where: { userId: { in: userIds }, template, channel: 'email', status: 'sent', createdAt: { gte: since } },
    select: { userId: true },
  });
  const sent = new Set(rows.map((r) => r.userId));
  return userIds.filter((id) => !sent.has(id));
}

/** 分块投递：runNotification 的 API 入口限 1000 人，这里主动收窄到 CHUNK 并累加结果。 */
async function deliverChunked(template: NotifyTemplateKey, userIds: number[], sentBy: number | null) {
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < userIds.length; i += CHUNK) {
    const slice = userIds.slice(i, i + CHUNK);
    const result = await runNotification({ template, channels: ['email'], userIds: slice, sentBy });
    sent += result.sent;
    failed += result.failed;
  }
  return { sent, failed };
}

/**
 * 跑一轮自动邮件提醒。可重复调用（NotifyLog 静默期就是幂等依据），
 * 任何异常都不该冒泡到定时器之外——提醒发不出去不能拖垮进程。
 *
 * @param sentBy 触发者。定时器不传（null = 系统自动），后台「立即扫描」传当前
 *   管理员 id。审计日志因此能区分「半夜自动发的」与「运营者手动点出来的」——
 *   否则两条路径写的行长得一模一样，出问题时查不出是谁按的按钮。
 */
export async function runEmailAlertSweep(sentBy: number | null = null): Promise<EmailAlertSweepResult> {
  const result: EmailAlertSweepResult = { enabled: false, ...EMPTY };
  try {
    const settings = await getSettings(['enable_email_alerts']);
    // 界面是 `=== 'true'`：未保存 = 关。见模块头原则 1。
    if (settings.enable_email_alerts !== 'true') return result;
    result.enabled = true;

    const hours = await getNotifyDedupHours();

    // 人群定义来自 lib/notify.ts 的 selector：与运营者在「通知中心」按生命周期
    // 分组发送时选中的是同一批人（到期取 (now, now+7d]，流量取剩余 < 20%）。
    const [expiring, lowTraffic] = await Promise.all([
      selectExpiringUsers('expiring', EMAIL_EXPIRY_REMINDER_DAYS),
      selectLowTrafficUsers(),
    ]);

    // 两类提醒可能命中同一个人（快到期且流量也见底）：各自独立去重、独立发送，
    // 这是两个不同的事实，合并成一封会丢掉其中一个模板的可编辑性。
    result.scanned = new Set([...expiring, ...lowTraffic].map((u) => u.id)).size;

    for (const group of [
      { rows: expiring, template: 'expiring' as NotifyTemplateKey, counter: 'expirySent' as const },
      { rows: lowTraffic, template: 'traffic_low' as NotifyTemplateKey, counter: 'trafficSent' as const },
    ]) {
      const noEmail = group.rows.filter((u) => !(u.email || '').trim());
      result.skippedNoEmail += noEmail.length;

      const withEmail = group.rows.filter((u) => (u.email || '').trim()).map((u) => u.id);
      const fresh = await notYetSent(withEmail, group.template, hours);
      result.deduped += withEmail.length - fresh.length;
      if (!fresh.length) continue;

      const outcome = await deliverChunked(group.template, fresh, sentBy);
      result[group.counter] += outcome.sent;
      result.failures += outcome.failed;
    }

    return result;
  } catch (error) {
    console.error('[EmailAlerts] sweep failed:', error);
    result.failures += 1;
    return result;
  }
}

let alertInterval: NodeJS.Timeout | null = null;

/** 小时级 sweep，生命周期规则与 initAutoRenewService / initTelegramNotifyService 一致。 */
export function initEmailAlertService(intervalMs = 60 * 60 * 1000) {
  if (alertInterval) {
    clearInterval(alertInterval);
    alertInterval = null;
  }
  alertInterval = setInterval(() => {
    void runEmailAlertSweep()
      .then((result) => {
        if (result.enabled && result.scanned > 0) {
          console.log(
            `[EmailAlerts] scanned=${result.scanned} expirySent=${result.expirySent} ` +
            `trafficSent=${result.trafficSent} deduped=${result.deduped} failures=${result.failures}`
          );
        }
      })
      .catch((error) => console.error('[EmailAlerts] sweep failed:', error));
  }, intervalMs);
  // 别让一次性进程（build、跑测脚本）因为这个定时器退不出去。
  alertInterval.unref?.();
  console.log(`[EmailAlerts] Scheduled every ${Math.round(intervalMs / 60000)} minutes`);
}
