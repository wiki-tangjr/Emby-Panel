import type { Metadata } from 'next';
import { prisma } from '@/lib/prisma';
import UnsubscribePanel from './UnsubscribePanel';
import { whiteLabelText } from '@/lib/white-label-text';

export async function generateMetadata(): Promise<Metadata> {
  const setting = await prisma.systemSetting
    .findUnique({ where: { key: 'site_name' }, select: { value: true } })
    .catch(() => null);
  const brand = whiteLabelText(setting?.value) || '视屿影业';
  return {
    title: `邮件退订 — ${brand}`,
    description: `${brand} 邮件退订确认页面。`,
  };
}

export default function UnsubscribePage() {
  return <UnsubscribePanel />;
}
