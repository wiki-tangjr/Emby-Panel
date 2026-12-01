import { prisma } from '@/lib/prisma';
import UserSecurityPage from '@/components/user-center/UserSecurityPage';
import { whiteLabelText } from '@/lib/white-label-text';

/**
 * Upstream exports `meta = [{ title: "账户安全 - UHD Service" }]`; ours reads the
 * configurable site name so the brand stays ours.
 */
export async function generateMetadata() {
  const setting = await prisma.systemSetting
    .findUnique({ where: { key: 'site_name' }, select: { value: true } })
    .catch(() => null);
  return { title: `账户安全 - ${whiteLabelText(setting?.value) || '视屿影业'}` };
}

export default function Page() {
  return <UserSecurityPage />;
}
