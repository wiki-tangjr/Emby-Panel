import { prisma } from '@/lib/prisma';
import PublicDocs from '@/components/PublicDocs';
import { replaceKnownBrandMarkdown, replaceKnownBrand, whiteLabelEmail, whiteLabelText } from '@/lib/white-label-text';

export default async function DocsPage() {
  const [docs, settings] = await Promise.all([
    prisma.document.findMany({
      where: { isVisible: true },
      orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }],
      take: 24,
    }),
    prisma.systemSetting.findMany({
      where: { key: { in: ['site_name', 'site_contact_email', 'contact_email'] } },
    }).then((rows) => Object.fromEntries(rows.map((item) => [
      item.key,
      item.key === 'site_name' ? whiteLabelText(item.value) : whiteLabelEmail(item.value),
    ]))),
  ]);

  const siteName = settings.site_name || '视屿影业';
  const contactEmail = settings.site_contact_email || settings.contact_email || 'support@shiyu.media';

  return <PublicDocs
    documents={docs.map((doc) => ({
      ...doc,
      title: replaceKnownBrand(doc.title, siteName),
      category: doc.category ? replaceKnownBrand(doc.category, siteName) : null,
      content: replaceKnownBrandMarkdown(doc.content, siteName),
      updatedAt: doc.updatedAt.toISOString(),
    }))}
    siteName={siteName}
    contactEmail={contactEmail}
  />;
}
