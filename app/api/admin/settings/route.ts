import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { assertLocalImagePath } from '@/lib/local-assets';
import { existingLocalImageOrEmpty } from '@/lib/local-assets.server';

export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const settings = await prisma.systemSetting.findMany();
  const settingsMap: Record<string, string> = {};
  settings.forEach(s => {
    settingsMap[s.key] = s.key === 'site_logo' || s.key.startsWith('app_icon_')
      ? existingLocalImageOrEmpty(s.value)
      : s.value;
  });
  
  return NextResponse.json(settingsMap);
}

export async function POST(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const body = await req.json();
    const imageSettingKeys = new Set([
      'site_logo',
      'app_icon_android',
      'app_icon_ios',
      'app_icon_windows',
      'app_icon_mac',
      'app_icon_tv',
      'app_icon_apple_tv',
    ]);

    // Upsert all settings
    for (const [key, value] of Object.entries(body)) {
      const normalizedValue = imageSettingKeys.has(key)
        ? assertLocalImagePath(value, key)
        : String(value);
      await prisma.systemSetting.upsert({
          where: { key },
          update: { value: normalizedValue },
          create: { key, value: normalizedValue }
      });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof Error && error.message.includes('local image path')) {
      return NextResponse.json({ error: '图片必须使用本地路径，例如 /logo.png、/assets/... 或 /uploads/...' }, { status: 400 });
    }
    return NextResponse.json({ error: 'Failed to update settings' }, { status: 500 });
  }
}
