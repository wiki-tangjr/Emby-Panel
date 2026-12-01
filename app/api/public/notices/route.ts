import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { existingLocalImageOrEmpty } from '@/lib/local-assets.server';
import { replaceKnownBrand, replaceKnownBrandMarkdown, whiteLabelText } from '@/lib/white-label-text';

// Notices are mutable admin content and must reflect publication changes on
// the next customer request rather than a route-handler cache entry.
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [notices, siteSetting] = await Promise.all([
      prisma.notice.findMany({
        where: { status: 'active' },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.systemSetting.findUnique({
        where: { key: 'site_name' },
        select: { value: true },
      }),
    ]);
    const siteName = whiteLabelText(siteSetting?.value) || '视屿影业';

    return NextResponse.json(notices.map((notice) => ({
      ...notice,
      title: replaceKnownBrand(notice.title, siteName),
      content: replaceKnownBrandMarkdown(notice.content, siteName),
      imgUrl: existingLocalImageOrEmpty(notice.imgUrl),
    })));
  } catch (error) {
    console.error('Fetch public notices failed:', error);
    return NextResponse.json({ error: 'Failed to fetch notices' }, { status: 500 });
  }
}
