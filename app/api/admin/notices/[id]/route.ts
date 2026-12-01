import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireContentAdminActor } from '@/lib/admin-security';
import { assertLocalImagePath } from '@/lib/local-assets';

function readOptionalString(
  body: Record<string, unknown>,
  key: string
): { present: boolean; value?: string } {
  if (!(key in body)) return { present: false };
  const value = body[key];
  if (typeof value !== 'string') {
    throw new Error(`invalid ${key}`);
  }
  return { present: true, value };
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const { id: idParam } = await params;
    const id = parseInt(idParam);
    const rawBody: unknown = await request.json();
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const body = rawBody as Record<string, unknown>;
    
    // Get current notice to check type for exclusivity logic
    const currentNotice = await prisma.notice.findUnique({ where: { id } });
    if (!currentNotice) {
      return NextResponse.json({ error: 'Notice not found' }, { status: 404 });
    }

    const typeField = readOptionalString(body, 'type');
    const statusField = readOptionalString(body, 'status');
    const targetType = typeField.present ? typeField.value! : currentNotice.type;
    const targetStatus = statusField.present ? statusField.value! : currentNotice.status;

    // Handle popup exclusivity
    if (targetType === 'popup' && targetStatus === 'active') {
      await prisma.notice.updateMany({
        where: {
          type: 'popup',
          status: 'active',
          id: { not: id },
        },
        data: {
          status: 'inactive',
        },
      });
    }
    
    // Only update fields that are present in the request body
    const updateData: Prisma.NoticeUpdateInput = {};
    const title = readOptionalString(body, 'title');
    const content = readOptionalString(body, 'content');
    if (title.present) updateData.title = title.value!;
    if (content.present) updateData.content = content.value!;
    if (body.img_url !== undefined) updateData.imgUrl = assertLocalImagePath(body.img_url, 'img_url');
    if (typeField.present) updateData.type = typeField.value!;
    if (statusField.present) updateData.status = statusField.value!;
    if (body.createdAt !== undefined) {
      if (typeof body.createdAt !== 'string') {
        return NextResponse.json({ error: 'Invalid createdAt' }, { status: 400 });
      }
      const createdAt = new Date(body.createdAt);
      if (Number.isNaN(createdAt.getTime())) {
        return NextResponse.json({ error: 'Invalid createdAt' }, { status: 400 });
      }
      updateData.createdAt = createdAt; // Update publish time
    }

    const notice = await prisma.notice.update({
      where: { id },
      data: updateData,
    });

    return NextResponse.json(notice);
  } catch (error) {
    if (error instanceof Error && error.message.includes('local image path')) {
      return NextResponse.json({ error: '公告图片必须使用本地路径，例如 /assets/... 或 /uploads/...' }, { status: 400 });
    }
    if (error instanceof Error && error.message.startsWith('invalid ')) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json({ error: 'Failed to update notice' }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const { id: idParam } = await params;
    const id = parseInt(idParam);
    await prisma.notice.delete({
      where: { id },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: 'Failed to delete notice' }, { status: 500 });
  }
}
