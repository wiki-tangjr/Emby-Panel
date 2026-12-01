import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireContentAdminActor } from '@/lib/admin-security';
import { parseDocumentCreate, parseDocumentId, parseDocumentUpdate } from '@/lib/tutorial-validation';

function isNotFoundError(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'P2025';
}

// Get all docs
export async function GET() {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const docs = await prisma.document.findMany({
      orderBy: { sortOrder: 'asc' }
    });
    return NextResponse.json(docs);
  } catch {
    return NextResponse.json({ error: 'Failed to fetch docs' }, { status: 500 });
  }
}

// Create new doc
export async function POST(request: Request) {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const body: unknown = await request.json().catch(() => null);
    const parsed = parseDocumentCreate(body);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const doc = await prisma.document.create({
      data: parsed.value,
    });
    return NextResponse.json(doc);
  } catch {
    return NextResponse.json({ error: 'Failed to create doc' }, { status: 500 });
  }
}

// Update or Delete doc
export async function PUT(request: Request) {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const body: unknown = await request.json().catch(() => null);
    const parsed = parseDocumentUpdate(body);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const doc = await prisma.document.update({
      where: { id: parsed.value.id },
      data: parsed.value.data,
    });
    return NextResponse.json(doc);
  } catch (error) {
    if (isNotFoundError(error)) return NextResponse.json({ error: '教程不存在' }, { status: 404 });
    return NextResponse.json({ error: 'Failed to update doc' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    
    const parsed = parseDocumentId(id);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

    await prisma.document.delete({
      where: { id: parsed.value },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (isNotFoundError(error)) return NextResponse.json({ error: '教程不存在' }, { status: 404 });
    return NextResponse.json({ error: 'Failed to delete doc' }, { status: 500 });
  }
}
