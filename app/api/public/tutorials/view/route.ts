import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { parseDocumentId } from '@/lib/tutorial-validation';

/** Record one tutorial detail view. Kept separate from the read-only GET. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const parsedId = parseDocumentId(body?.id);
    if (!parsedId.ok) return NextResponse.json({ error: parsedId.error }, { status: 400 });

    const result = await prisma.document.updateMany({
      where: { id: parsedId.value, isVisible: true },
      data: { views: { increment: 1 } },
    });
    if (result.count === 0) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Failed to record tutorial view' }, { status: 500 });
  }
}
