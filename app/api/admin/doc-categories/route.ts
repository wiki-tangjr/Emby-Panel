import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireContentAdminActor } from '@/lib/admin-security';

const SETTING_KEY = 'tutorial_categories';

export async function GET() {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: SETTING_KEY }
    });
    const categories = setting ? JSON.parse(setting.value) : [];
    return NextResponse.json(categories);
  } catch (error) {
    return NextResponse.json([], { status: 200 });
  }
}

export async function POST(request: Request) {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const categories = await request.json(); // Expect array of strings
    await prisma.systemSetting.upsert({
      where: { key: SETTING_KEY },
      update: { value: JSON.stringify(categories) },
      create: { 
        key: SETTING_KEY, 
        value: JSON.stringify(categories),
        description: 'Tutorial categories list',
        isPublic: true 
      }
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: 'Failed to save categories' }, { status: 500 });
  }
}
