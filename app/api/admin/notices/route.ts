import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireContentAdminActor } from '@/lib/admin-security';
import { assertLocalImagePath, localImageOrEmpty } from '@/lib/local-assets';

export async function GET() {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const notices = await prisma.notice.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json(notices.map((notice) => ({
      ...notice,
      imgUrl: localImageOrEmpty(notice.imgUrl),
    })));
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch notices' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { title, content, img_url, type, status, createdAt } = body;
    const imagePath = assertLocalImagePath(img_url, 'img_url');

    // Handle popup exclusivity
    if (type === 'popup' && status === 'active') {
      await prisma.notice.updateMany({
        where: {
          type: 'popup',
          status: 'active',
        },
        data: {
          status: 'inactive',
        },
      });
    }

    const notice = await prisma.notice.create({
      data: {
        title,
        content,
        imgUrl: imagePath,
        type,
        status,
        createdAt: createdAt ? new Date(createdAt) : undefined,
      },
    });

    return NextResponse.json(notice);
  } catch (error) {
    if (error instanceof Error && error.message.includes('local image path')) {
      return NextResponse.json({ error: '公告图片必须使用本地路径，例如 /assets/... 或 /uploads/...' }, { status: 400 });
    }
    console.error('Create notice error:', error);
    return NextResponse.json({ error: 'Failed to create notice' }, { status: 500 });
  }
}
