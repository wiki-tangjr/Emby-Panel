import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import {
  CHANNEL_LABELS,
  NOTIFY_CHANNELS,
  NOTIFY_TEMPLATE_KEYS,
  TEMPLATE_LABELS,
  TEMPLATE_VARIABLES,
  DEFAULT_TEMPLATES,
  getNotifyTemplates,
  getNotifyDedupHours,
  runNotification,
} from '@/lib/notify';

/**
 * GET  template/config bundle for the notification dialog (plus channel readiness,
 *      so the UI can warn before an operator tries to send).
 * POST run a reminder batch; `dryRun: true` renders previews without delivering.
 */
export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const [templates, dedupHours, settings] = await Promise.all([
    getNotifyTemplates(),
    getNotifyDedupHours(),
    prisma.systemSetting.findMany({
      where: { key: { in: ['site_name', 'site_url', 'smtp_host', 'smtp_user', 'smtp_pass', 'tg_bot_token'] } },
    }),
  ]);
  const config = Object.fromEntries(settings.map((s) => [s.key, s.value]));
  const emailReady = Boolean(config.smtp_host && config.smtp_user && config.smtp_pass);

  return NextResponse.json({
    templates,
    defaults: DEFAULT_TEMPLATES,
    templateLabels: TEMPLATE_LABELS,
    channelLabels: CHANNEL_LABELS,
    templateKeys: NOTIFY_TEMPLATE_KEYS,
    channels: NOTIFY_CHANNELS,
    variables: TEMPLATE_VARIABLES,
    dedupHours,
    channelReady: { email: emailReady, telegram: Boolean(config.tg_bot_token) },
    // `{renew_url}` renders empty without this, so the UI warns the operator.
    siteUrlConfigured: Boolean((config.site_url || '').trim()),
  });
}

export async function POST(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const template = String(body?.template || '').trim();
  if (!NOTIFY_TEMPLATE_KEYS.includes(template as any)) {
    return NextResponse.json({ error: '未知通知模板' }, { status: 400 });
  }

  const requestedChannels = Array.isArray(body?.channels) ? body.channels : ['email'];
  const channels = requestedChannels.filter((c: unknown) => NOTIFY_CHANNELS.includes(c as any));
  if (!channels.length) {
    return NextResponse.json({ error: '请至少选择一个通知渠道' }, { status: 400 });
  }

  // Explicit ids must be a sane, bounded list; otherwise the lifecycle segment decides.
  let userIds: number[] | undefined;
  if (body?.userIds !== undefined) {
    if (!Array.isArray(body.userIds)) {
      return NextResponse.json({ error: 'userIds 必须是数组' }, { status: 400 });
    }
    const parsed: number[] = [];
    for (const item of body.userIds) {
      const n = Number(item);
      if (!Number.isInteger(n) || n < 0) {
        return NextResponse.json({ error: 'userIds 必须是非负整数数组' }, { status: 400 });
      }
      parsed.push(n);
    }
    const unique = [...new Set(parsed)];
    if (unique.length > 1000) {
      return NextResponse.json({ error: '单次最多通知 1000 位用户' }, { status: 400 });
    }
    userIds = unique;
  }

  const expiringDaysRaw = Number(body?.expiringDays ?? 7);
  if (!Number.isFinite(expiringDaysRaw)) {
    return NextResponse.json({ error: 'expiringDays 必须是数字' }, { status: 400 });
  }

  try {
    const result = await runNotification({
      template: template as any,
      channels: channels as any,
      userIds,
      expiringDays: Math.min(90, Math.max(1, Math.trunc(expiringDaysRaw))),
      dryRun: body?.dryRun === true,
      force: body?.force === true,
      sentBy: auth.actor.id ?? null,
      previewCount: Math.min(5, Math.max(1, Number(body?.previewCount ?? 5))),
    });

    // Trim the per-user attempts for large batches so the response stays small.
    const attempts = result.attempts.slice(0, 50);
    return NextResponse.json({
      ...result,
      attempts,
      attemptsTruncated: result.attempts.length > attempts.length ? result.attempts.length : undefined,
      failures: result.attempts.filter((a) => a.status === 'failed').slice(0, 20),
      skippedReasons: result.attempts
        .filter((a) => a.status === 'skipped')
        .reduce((acc: Record<string, number>, a) => {
          acc[a.message] = (acc[a.message] || 0) + 1;
          return acc;
        }, {}),
    });
  } catch (error: any) {
    console.error('Notification run failed:', error);
    return NextResponse.json({ error: '通知发送失败' }, { status: 500 });
  }
}
