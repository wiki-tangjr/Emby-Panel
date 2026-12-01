import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import {
  NOTIFY_TEMPLATE_KEYS,
  DEFAULT_TEMPLATES,
  getNotifyTemplates,
  saveNotifyTemplate,
  type NotifyTemplateKey,
} from '@/lib/notify';

/** PUT persists operator-edited reminder wording plus the de-duplication window. */
export async function PUT(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const updates = body?.templates;
  if (updates !== undefined) {
    if (typeof updates !== 'object' || updates === null || Array.isArray(updates)) {
      return NextResponse.json({ error: 'templates 必须是对象' }, { status: 400 });
    }
    for (const [key, value] of Object.entries<any>(updates)) {
      if (!NOTIFY_TEMPLATE_KEYS.includes(key as NotifyTemplateKey)) {
        return NextResponse.json({ error: `未知模板 ${key}` }, { status: 400 });
      }
      const subject = String(value?.subject ?? '').trim();
      const text = String(value?.body ?? '').trim();
      if (!subject) return NextResponse.json({ error: '邮件标题不能为空' }, { status: 400 });
      if (!text) return NextResponse.json({ error: '通知内容不能为空' }, { status: 400 });
      if (subject.length > 200) return NextResponse.json({ error: '邮件标题最多 200 字符' }, { status: 400 });
      if (text.length > 4000) return NextResponse.json({ error: '通知内容最多 4000 字符' }, { status: 400 });
      await saveNotifyTemplate(key as NotifyTemplateKey, { subject, body: text });
    }
  }

  if (body?.dedupHours !== undefined) {
    const hours = Number(body.dedupHours);
    if (!Number.isInteger(hours) || hours < 0 || hours > 720) {
      return NextResponse.json({ error: 'dedupHours 必须是 0-720 的整数（0 表示不去重）' }, { status: 400 });
    }
    await prisma.systemSetting.upsert({
      where: { key: 'notify_dedup_hours' },
      update: { value: String(hours) },
      create: { key: 'notify_dedup_hours', value: String(hours) },
    });
  }

  const templates = await getNotifyTemplates();
  return NextResponse.json({ success: true, templates, defaults: DEFAULT_TEMPLATES });
}
