import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { parseDocumentId } from '@/lib/tutorial-validation';
import { replaceKnownBrand, replaceKnownBrandMarkdown, whiteLabelText } from '@/lib/white-label-text';

// Tutorials and their sanitized free text are admin-managed content. Keep the
// public contract live so a brand/link correction is visible immediately.
export const dynamic = 'force-dynamic';

function publicDocument<T extends { title: string; content: string; category: string | null }>(doc: T, siteName: string) {
  return {
    ...doc,
    title: replaceKnownBrand(doc.title, siteName),
    category: doc.category ? replaceKnownBrand(doc.category, siteName) : null,
    content: replaceKnownBrandMarkdown(doc.content, siteName),
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const siteSetting = await prisma.systemSetting.findUnique({
      where: { key: 'site_name' },
      select: { value: true },
    });
    const siteName = whiteLabelText(siteSetting?.value) || '视屿影业';

    if (id !== null) {
      const parsedId = parseDocumentId(id);
      if (!parsedId.ok) return NextResponse.json({ error: parsedId.error }, { status: 400 });
      const doc = await prisma.document.findUnique({
        where: { id: parsedId.value, isVisible: true },
      });
      if (!doc) return NextResponse.json({ error: 'Not found' }, { status: 404 });

      // Reading a document is deliberately side-effect free. The browser calls
      // the dedicated view endpoint once per detail visit; React development
      // strict mode can safely repeat this GET without double-counting.
      return NextResponse.json(publicDocument(doc, siteName));
    }

    const docs = await prisma.document.findMany({
      where: { isVisible: true },
      orderBy: { sortOrder: 'asc' }
    });
    return NextResponse.json(docs.map((doc) => publicDocument(doc, siteName)));
  } catch {
    return NextResponse.json({ error: 'Failed to fetch tutorials' }, { status: 500 });
  }
}
